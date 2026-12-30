/**
 * Turns a rough sketch into a drivable path: matches it to connected lanes, then draws a Catmull-Rom
 * spline through points on their centerlines. Pure math, so tests can drive it.
 */
import type { PinKind, ScoreTier } from '../events.ts'
import { FEET, FULL_ROOM_FEET, gradeSignal } from '../rules/rules.ts'
import {
  lanesOf, legKey, lengthOf, projectOn, Route, wrap, type Choice, type ControlRef, type DrivePath, type Leg, type Mark, type RoadNetwork,
} from '../world/laneGraph.ts'

export interface Spot { x: number; z: number }
export interface Placed extends Spot { y: number; heading: number }

/** Where a signal is needed. `at` is where the rules measure it from. */
export interface SignalTarget {
  kind: 'turn' | 'exit' | 'lane'
  side: 'left' | 'right'
  at: number
  end: number
  /** Meters of road there are to signal on. */
  room: number
  /** A slight bend or fork, where a signal is kind but not required. */
  optional: boolean
}

const SKETCH_STEP = 4
const CONTROL_STEP = 4
const FINE = 4
/** How far a pen stroke may stray from the lane it means. */
const REACH = 22
const RING_REACH = 32
const BAD = 9
/** This many bad samples in a row is a mistake, not an unsteady hand. */
const BAD_RUN = 4
const WORST = 25
/** The sketch must begin this close to the car. */
const START_REACH = 60
const LANE_CHANGE = 35
const LANE_CHANGE_MIN = 20
const EXIT_LATE = 3
const EXIT_EARLY = 28
/** Where a driver stops: front bumper just behind the line. */
export const BEHIND_LINE = 0.9
/** From the middle of a crosswalk, for the bumper to wait clear of it. */
export const BEHIND_WALK = 3

export type Match = { ok: true; path: PlannedPath } | { ok: false; reason: string }

export class PlannedPath implements DrivePath {
  readonly complete = true
  readonly marks: Mark[]
  readonly targets: SignalTarget[]
  /** Stretches where a signal should begin, as [from, to]. */
  readonly goldZones: [number, number][]
  private route: Route
  private x: number[] = []
  private y: number[] = []
  private z: number[] = []
  private at: number[] = []
  /** Distance along the route below each point. */
  private under: number[] = []

  /** `side` is how far right of the route the car starts, eased out between `from` and `from + over`. */
  constructor(route: Route, length: number, side: number, from: number, over: number, changesLane: boolean) {
    this.route = route
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    const knots: [number, number, number, number][] = []
    const count = Math.max(2, Math.ceil(length / CONTROL_STEP))
    for (let i = 0; i <= count; i++) {
      const s = (length * i) / count
      route.sample(s, spot)
      const t = Math.max(0, Math.min(1, (s - from) / over))
      const right = side * (1 - t * t * (3 - 2 * t))
      knots.push([spot.x - Math.cos(spot.heading) * right, spot.y, spot.z + Math.sin(spot.heading) * right, s])
    }
    for (let i = 0; i < count; i++) {
      const around = [knots[Math.max(0, i - 1)], knots[i], knots[i + 1], knots[Math.min(count, i + 2)]]
      for (let k = i ? 1 : 0; k <= FINE; k++) this.push(around, k / FINE)
    }

    const map = (s: number) => this.fromRoute(s)
    this.marks = route.marks.filter((m) => m.s > 1 && m.s <= length).map((m): Mark => (
      m.kind === 'turn' ? { ...m, s: map(m.s), begin: map(m.begin), end: map(m.end) } : { ...m, s: map(m.s) }))
    this.targets = changesLane
      ? [{ kind: 'lane', side: side > 0 ? 'left' : 'right', at: map(from + 4), end: map(from + over), room: map(from + 4), optional: false }] : []
    let last = -Infinity
    for (const m of this.marks) {
      if (m.kind !== 'turn') continue
      const exit = m.lead < 20
      this.targets.push({
        kind: exit ? 'exit' : 'turn', side: m.side, at: exit ? m.s : m.begin,
        // Wide exits take longer to leave, and the signal has to last until then.
        end: exit ? m.end + 6 : m.end,
        room: exit ? Infinity : Math.min(m.room, m.begin - last),
        optional: m.slight,
      })
      if (!m.slight) last = m.end - 2
    }
    this.goldZones = this.targets.filter((t) => !t.optional).map(({ kind, at, room }): [number, number] => (
      kind === 'exit' ? [at - 14, at - EXIT_LATE]
        : room / FEET < FULL_ROOM_FEET ? [at - room, at - room * 0.8] : [at - 130 * FEET, at - 90 * FEET]))
      .filter(([, to]) => to > 0)
  }

  get end(): number {
    return this.at[this.at.length - 1]
  }

  sample(s: number, out: { x: number; y: number; z: number; heading: number }): void {
    const i = below(this.at, s)
    const t = Math.max(0, Math.min(1, (s - this.at[i]) / (this.at[i + 1] - this.at[i] || 1)))
    out.x = this.x[i] + (this.x[i + 1] - this.x[i]) * t
    out.y = this.y[i] + (this.y[i + 1] - this.y[i]) * t
    out.z = this.z[i] + (this.z[i + 1] - this.z[i]) * t
    out.heading = Math.atan2(this.x[i + 1] - this.x[i], this.z[i + 1] - this.z[i])
  }

  speedAt(s: number, ahead: number, decel?: number): number {
    const i = below(this.at, s)
    const t = (s - this.at[i]) / (this.at[i + 1] - this.at[i] || 1)
    return this.route.speedAt(this.under[i] + (this.under[i + 1] - this.under[i]) * t, ahead, decel)
  }

  /** The nearest place on the path, looking only between two distances along it. */
  nearest(x: number, z: number, from = 0, to = this.end): { s: number; distance: number } {
    const best = { s: Math.max(0, from), distance: Infinity }
    for (let i = below(this.at, from); i < this.at.length - 1 && this.at[i] <= to; i++) {
      const dx = this.x[i + 1] - this.x[i]
      const dz = this.z[i + 1] - this.z[i]
      const t = Math.max(0, Math.min(1, ((x - this.x[i]) * dx + (z - this.z[i]) * dz) / (dx * dx + dz * dz || 1)))
      const distance = Math.hypot(x - this.x[i] - t * dx, z - this.z[i] - t * dz)
      if (distance >= best.distance) continue
      best.distance = distance
      best.s = this.at[i] + (this.at[i + 1] - this.at[i]) * t
    }
    return best
  }

  private push([a, b, c, d]: [number, number, number, number][], t: number): void {
    const curve = (n: number) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t
      + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t * t * t)
    const [x, z] = [curve(0), curve(2)]
    const n = this.x.length
    this.at.push(n ? this.at[n - 1] + Math.hypot(x - this.x[n - 1], z - this.z[n - 1]) : 0)
    this.x.push(x)
    this.y.push(b[1] + (c[1] - b[1]) * t)
    this.z.push(z)
    this.under.push(b[3] + (c[3] - b[3]) * t)
  }

  private fromRoute(s: number): number {
    const i = below(this.under, s)
    return this.at[i] + ((this.at[i + 1] - this.at[i]) * (s - this.under[i])) / (this.under[i + 1] - this.under[i])
  }
}

/** Index of the stretch of a rising list that holds a value. */
function below(list: readonly number[], value: number): number {
  let lo = 0
  let hi = list.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (list[mid] <= value) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** Evenly spaced points along a stroke, with the shake of the hand averaged out. */
export function smoothStroke(stroke: readonly Spot[]): Spot[] {
  const even: Spot[] = []
  let carry = 0
  stroke.forEach((p, i) => {
    if (!i) {
      even.push({ x: p.x, z: p.z })
      return
    }
    const a = stroke[i - 1]
    const gap = Math.hypot(p.x - a.x, p.z - a.z)
    let d = SKETCH_STEP - carry
    for (; d <= gap; d += SKETCH_STEP) even.push({ x: a.x + ((p.x - a.x) * d) / gap, z: a.z + ((p.z - a.z) * d) / gap })
    carry = gap - (d - SKETCH_STEP)
  })
  return even.map((p, i) => {
    const a = even[i - 1]
    const b = even[i + 1]
    return a && b ? { x: (a.x + 2 * p.x + b.x) / 4, z: (a.z + 2 * p.z + b.z) / 4 } : p
  })
}

/** Snaps a sketch to the lanes it means, starting from the car. */
export function planFromSketch(network: RoadNetwork, stroke: readonly Spot[], car: Placed): Match {
  const fail = (reason: string): Match => ({ ok: false, reason })
  const found = network.locate(car.x, car.z, car.heading, 9)
  if (!found) return fail('Your car needs to be on a street, facing the way traffic goes, before you plan.')

  // Anything drawn behind the car is dropped, and a gap in front of it is filled in.
  const ahead = (p: Spot) => (p.x - car.x) * Math.sin(car.heading) + (p.z - car.z) * Math.cos(car.heading)
  let first = 0
  while (first < stroke.length && ahead(stroke[first]) < 2 && Math.hypot(stroke[first].x - car.x, stroke[first].z - car.z) < START_REACH) first++
  const start = stroke[first]
  if (!start) return fail('Draw from your car toward where you want to go.')
  if (Math.hypot(start.x - car.x, start.z - car.z) > START_REACH) return fail('Start your line at your car, then draw where you want to go.')
  const samples = smoothStroke([car, ...stroke.slice(first)])
  if (samples.length < 4) return fail('Draw a longer line, all the way through the intersection.')

  const legs = matchLegs(network, samples, found.leg)
  if (typeof legs === 'string') return fail(legs)
  return buildPath(network, legs, found, samples[samples.length - 1], car)
}

function buildPath(network: RoadNetwork, legs: Leg[], found: { lane: number; s: number }, last: Spot, car: Placed): Match {
  const [leg] = legs
  let step = 0
  // The route asks once per leg, in order.
  const choose = (_from: Leg, exits: Choice[]): Choice | null => {
    const next = legs[++step]
    return next ? exits.find((e) => legKey(e) === legKey(next)) ?? null : null
  }
  const lanes = lanesOf(leg)
  const side = legs[1] && network.exits(leg).find((e) => legKey(e) === legKey(legs[1]))?.side
  const lane = side === 'left' ? 0 : side === 'right' ? lanes.length - 1 : found.lane
  const from = projectOn(lanes[lane].points, car.x, car.z).s
  const route = new Route(network, leg, lane, from, choose)
  route.extend(Infinity)

  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  let length = route.end
  let nearest = Infinity
  for (let s = Math.max(0, route.end - lengthOf(lanesOf(legs[legs.length - 1])[0].points) - 5); s <= route.end; s++) {
    route.sample(s, spot)
    const distance = Math.hypot(spot.x - last.x, spot.z - last.z)
    if (distance > nearest) continue
    nearest = distance
    length = s
  }
  // Carry a turn through to the end.
  for (const m of route.marks) if (m.kind === 'turn' && m.s < length + 4) length = Math.max(length, m.end + 8)
  length = Math.min(length, route.end)
  if (length < 12) return { ok: false, reason: 'Draw a longer line, all the way through the intersection.' }

  route.sample(0, spot)
  const right = -(car.x - spot.x) * Math.cos(spot.heading) + (car.z - spot.z) * Math.sin(spot.heading)
  if (lane === found.lane) return { ok: true, path: new PlannedPath(route, length, right, 0, Math.min(25, length), false) }
  const until = route.marks.find((m) => m.s > 1 && m.kind !== 'walk')?.s ?? length
  if (until < LANE_CHANGE_MIN) {
    return { ok: false, reason: `There is no room left to move into the ${side} lane. Go straight here, and turn at the next street.` }
  }
  const over = Math.min(LANE_CHANGE, Math.max(15, until / 2))
  return { ok: true, path: new PlannedPath(route, length, right, Math.max(0, Math.min(40, until - over - 10)), over, true) }
}

interface Hit { cost: number; s: number; length: number }

/** The connected legs that fit a sketch best, by a shortest-path search over (sample, leg), or why none do. */
function matchLegs(network: RoadNetwork, samples: readonly Spot[], start: Leg): Leg[] | string {
  const n = samples.length
  const headings = samples.map((_, i) => {
    const a = samples[Math.max(0, i - 1)]
    const b = samples[Math.min(n - 1, i + 1)]
    return Math.atan2(b.x - a.x, b.z - a.z)
  })
  const hits = new Map<string, Hit>()
  const fit = (i: number, leg: Leg): Hit => {
    const key = `${i}|${legKey(leg)}`
    const known = hits.get(key)
    if (known) return known
    const { x, z } = samples[i]
    let best = { distance: Infinity, s: 0, heading: 0 }
    let points = leg.link.centerline
    for (const lane of lanesOf(leg)) {
      const hit = projectOn(lane.points, x, z)
      if (hit.distance >= best.distance) continue
      best = hit
      points = lane.points
    }
    const ring = leg.link.roundabout
    // People cut across the middle of a roundabout when they sketch it.
    const cost = best.distance > (ring ? RING_REACH : REACH) ? Infinity
      : Math.min(WORST, (best.distance / (ring ? 7 : 4)) ** 2 + (wrap(best.heading - headings[i]) / 0.6) ** 2)
    const hit = { cost, s: best.s, length: lengthOf(points) }
    hits.set(key, hit)
    return hit
  }

  interface Node { i: number; leg: Leg; cost: number; back: Node | null; done: boolean }
  const nodes = new Map<string, Node>()
  // Costs are small, so whole-number buckets make a simple queue.
  const queue: Node[][] = []
  const reach = (i: number, leg: Leg, cost: number, back: Node | null) => {
    if (cost === Infinity) return
    const key = `${i}|${legKey(leg)}`
    const old = nodes.get(key)
    if (old && (old.done || old.cost <= cost)) return
    const node = { i, leg, cost, back, done: false }
    nodes.set(key, node)
    ;(queue[Math.floor(cost * 4)] ??= []).push(node)
  }
  reach(0, start, 0, null)
  let end: Node | null = null
  let furthest = 0
  for (let b = 0; b < queue.length && !end; b++) {
    const bucket = queue[b]
    for (let k = 0; bucket && k < bucket.length; k++) {
      const node = bucket[k]
      const { i, leg, cost } = node
      if (nodes.get(`${i}|${legKey(leg)}`) !== node) continue
      node.done = true
      furthest = Math.max(furthest, i)
      if (i === n - 1) {
        end = node
        break
      }
      const here = fit(i, leg)
      const next = fit(i + 1, leg)
      reach(i + 1, leg, cost + next.cost + Math.max(0, here.s - next.s - 1), node)
      for (const exit of network.exits(leg)) {
        const there = fit(i, exit)
        if (there.cost < Infinity) reach(i, exit, cost + 0.3 + 0.15 * (here.length - here.s + there.s), node)
      }
    }
  }
  if (!end) return explain(network, samples[furthest], headings[furthest])

  const legs: Leg[] = []
  const costs: number[] = []
  for (let node: Node | null = end; node; node = node.back) {
    if (!legs.length || legKey(legs[0]) !== legKey(node.leg)) legs.unshift(node.leg)
    if (!node.back || node.back.i !== node.i) costs[node.i] = fit(node.i, node.leg).cost
  }
  for (let i = 0, run = 0; i < n; i++) {
    run = costs[i] > BAD ? run + 1 : 0
    if (run >= BAD_RUN) return explain(network, samples[i - 1], headings[i - 1])
  }
  return legs
}

/** Says, kindly, what is wrong with a sketch at a point. */
function explain(network: RoadNetwork, { x, z }: Spot, heading: number): string {
  let nearest = 11
  let bend = 0
  let leg: Leg | null = null
  let ring = false
  for (const l of network.legs()) {
    const hit = projectOn(lanesOf(l)[0].points, x, z)
    if (l.link.roundabout && hit.distance < 24) ring = true
    if (hit.distance >= nearest) continue
    nearest = hit.distance
    bend = Math.abs(wrap(hit.heading - heading))
    leg = l
  }
  if (ring) return 'Roundabouts run counterclockwise. Enter to the right, and draw around the circle to your exit.'
  if (!leg) return 'That line leaves the road. Keep it on the pavement.'
  if (leg.link.oneway && bend > Math.PI / 2) return 'That is the wrong way on a one-way street. Try another street.'
  return 'Those lanes do not connect that way. Draw through the intersection onto the street you want.'
}

/** Where to aim the planning camera: the next intersection or roundabout, or a little way down the road. */
export function nextJunction(network: RoadNetwork, car: Placed): Spot {
  const found = network.locate(car.x, car.z, car.heading, 9)
  if (found) {
    const picked = new Set<string>()
    const route = new Route(network, found.leg, found.lane, found.s, (from, exits) => {
      if (picked.has(legKey(from))) return null
      picked.add(legKey(from))
      return exits.find((e) => e.link.roundabout) ?? exits.find((e) => e.side === 'straight') ?? exits[0] ?? null
    })
    route.extend(140)
    const mark = route.marks.find((m) => m.kind === 'control' && m.s > 4)
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    route.sample(mark && mark.s < 130 ? mark.s + 10 : 50, spot)
    return spot
  }
  return { x: car.x + Math.sin(car.heading) * 40, z: car.z + Math.cos(car.heading) * 40 }
}

// -- pins

export interface Verdict { tier: ScoreTier | null; label: string; note: string }

const signalSide = (kind: PinKind) => (kind === 'signalLeft' ? 'left' : kind === 'signalRight' ? 'right' : null)
const feetText = (meters: number) => `${Math.round(meters / FEET)} ft`

type ControlMark = { s: number; ref: ControlRef }

/** The stop line, yield line or light nearest a place on the path. */
export function controlNear(path: PlannedPath, s: number, reach: number): ControlMark | null {
  let best: ControlMark | null = null
  for (const m of path.marks) {
    if (m.kind === 'control' && Math.abs(m.s - s) < Math.min(reach, best ? Math.abs(best.s - s) : Infinity)) best = m
  }
  return best
}

/** The crosswalk a driver at `s` would be waiting behind. */
export const walkAfter = (path: PlannedPath, s: number) => path.marks.find((m) => m.kind === 'walk' && m.s - s > 1.6 && m.s - s < 15)

/** What a signal to one side at `s` would be for: the next turn, passing over slight bends the other way. */
export const targetFor = (path: PlannedPath, side: 'left' | 'right', s: number): SignalTarget | null =>
  path.targets.find((t) => t.at >= s && (t.side === side || !t.optional)) ?? null

/** How long a signal switched on at `s` stays on. A lane change into a turn needs only one. */
export function signalUntil(path: PlannedPath, side: 'left' | 'right', s: number): number {
  const target = targetFor(path, side, s)
  if (!target || target.side !== side) return s + 30
  const after = path.targets[path.targets.indexOf(target) + 1]
  return target.kind === 'lane' && after?.side === side && after.kind === 'turn' ? after.end : target.end
}

/** Feedback on where a pin sits. */
export function judgePin(path: PlannedPath, kind: PinKind, s: number, pins: readonly { kind: PinKind; s: number }[]): Verdict {
  const side = signalSide(kind)
  if (side) return judgeSignal(path, side, s)
  if (kind === 'mirrors') {
    const next = Math.min(...pins.filter((p) => p.kind !== 'mirrors' && p.s >= s).map((p) => p.s), ...path.marks.filter((m) => m.kind === 'control' && m.s > s).map((m) => m.s))
    return next - s < 45 ? { tier: 'gold', label: 'Mirrors', note: 'Checking just before you signal or slow down. Perfect.' }
      : { tier: 'green', label: 'Mirrors', note: 'A good habit anywhere. It helps most just before you signal or slow down.' }
  }

  if (kind === 'bikeLane') {
    const turn = path.targets.find((t) => t.kind === 'turn' && t.side === 'right' && t.at >= s - 1)
    if (!turn) return { tier: 'yellow', label: 'Bike lane', note: 'This matters most just before a right turn, and there is none after this point.' }
    return turn.at - s < 25 ? { tier: 'gold', label: 'Bike lane', note: 'Just before you turn across the bike lane. Riders there go first.' }
      : { tier: 'green', label: feetText(turn.at - s), note: `${feetText(turn.at - s)} before your turn. Move it closer, so nobody rides up after you look.` }
  }

  const near = controlNear(path, s, 60)
  const walk = walkAfter(path, s)
  const gap = near ? near.s - s : 0
  if (kind === 'yield') {
    if (near?.ref.control.type === 'give_way' && gap > -1.5 && gap < 60) {
      return gap < 20 ? { tier: 'gold', label: 'Yield', note: near.ref.control.roundabout ? 'Right at the entry. Cars already in the circle go first.' : 'Right where you need to look and be ready to stop.' }
        : { tier: 'green', label: feetText(gap), note: `${feetText(gap)} before the yield line. Move it closer.` }
    }
    if (near?.ref.plan && gap > -1.5 && gap < 20) return { tier: 'gold', label: 'Yield', note: 'On a green or flashing yellow, a left turn yields to oncoming traffic.' }
    if (near && near.ref.control.type === 'stop' && gap > -1.5 && gap < 20) return { tier: 'red', label: 'Stop sign', note: 'This is a stop sign, so yielding is not enough. Use Full Stop.' }
    if (walk) return { tier: 'gold', label: 'Yield', note: 'Good spot to watch for people at the crosswalk.' }
    return { tier: 'yellow', label: 'Yield', note: 'Nobody to yield to here. Try the entry line or a crosswalk.' }
  }

  if (walk && (!near || Math.abs(gap) > 12)) return { tier: 'gold', label: 'Stop', note: 'Behind the crosswalk, where you can wait for people to clear.' }
  if (!near || Math.abs(gap) > 45) return { tier: 'yellow', label: 'Stop', note: 'There is no stop line here. Stopping in the road surprises drivers behind you.' }
  if (near.ref.control.type === 'give_way') return { tier: 'green', label: 'Stop', note: 'This is a yield, so stop only if someone is coming.' }
  const what = near.ref.plan ? 'on a red light' : 'at the stop sign'
  if (gap < 0) return { tier: gap > -3 ? 'green' : 'red', label: 'Past line', note: 'Past the white line. Pull it back so your bumper stays behind.' }
  if (gap <= 3) return { tier: 'gold', label: 'At line', note: `Bumper just behind the line ${what}. Oregon Gold!` }
  return { tier: gap <= 6 ? 'green' : 'yellow', label: feetText(gap), note: `${feetText(gap)} short of the line. Move up until your bumper is just behind it.` }
}

function judgeSignal(path: PlannedPath, side: 'left' | 'right', s: number): Verdict {
  const target = targetFor(path, side, s)
  if (!target) return { tier: 'red', label: 'No turn', note: 'There is no turn after this point. Move it back before your turn.' }
  const what = target.kind === 'lane' ? 'lane change' : target.kind === 'exit' ? 'exit' : 'turn'
  if (target.side !== side) return { tier: 'red', label: 'Wrong side', note: `Your next ${what} is to the ${target.side}, so signal ${target.side}.` }
  const gap = target.at - s
  if (target.kind === 'exit') {
    if (gap > EXIT_EARLY) return { tier: 'yellow', label: 'Too early', note: 'Wait until you pass the exit before yours, or drivers will think you are leaving sooner.' }
    if (gap < EXIT_LATE) return { tier: 'green', label: 'Late', note: 'A little late. Signal as you pass the exit before yours.' }
    return { tier: 'gold', label: 'Exit', note: 'Just past the exit before yours. Oregon Gold!' }
  }
  const feet = gap / FEET
  const room = target.room / FEET
  const tier = gradeSignal(feet, room)
  const text = feetText(gap)
  const note = tier === 'gold'
    ? room < FULL_ROOM_FEET ? `${text} before your ${what}: early enough for this short block. Oregon Gold!`
      : feet < 100 ? `${text} before your ${what}. Gold zone, but Oregon law asks for at least 100 ft, so go a touch earlier.`
        : `${text} before your ${what}. Oregon Gold zone!`
    : feet > 130 ? `${text} before your ${what} is early. Aim for 100 to 130 ft.`
      : `${text} before your ${what} is late. Oregon law asks for at least 100 ft.`
  return { tier, label: text, note }
}

/** What the law asks for along the path that no pin covers. */
export function missingPins(path: PlannedPath, pins: readonly { kind: PinKind; s: number }[]): { kind: PinKind; s: number }[] {
  const missing: { kind: PinKind; s: number }[] = []
  let covered: SignalTarget | null = null
  const targets = path.targets.filter((t) => !t.optional)
  targets.forEach((target, i) => {
    const before = targets[i - 1]
    const kind = target.side === 'left' ? 'signalLeft' : 'signalRight'
    const own = pins.some((p) => p.kind === kind && p.s <= target.at && (!before || p.s > before.at))
    if (own || (before && covered === before && before.kind === 'lane' && before.side === target.side)) covered = target
    else missing.push({ kind, s: Math.max(4, target.kind === 'exit' ? target.at - 10 : target.at - Math.min(33, target.room)) })
  })
  for (const m of path.marks) {
    if (m.kind !== 'control' || m.ref.plan) continue
    const kind = m.ref.control.type === 'stop' ? 'fullStop' : 'yield'
    const close = kind === 'fullStop' ? 6 : 25
    if (!pins.some((p) => (p.kind === kind || p.kind === 'fullStop') && m.s - p.s > -3 && m.s - p.s < close)) missing.push({ kind, s: m.s - BEHIND_LINE })
  }
  return missing
}
