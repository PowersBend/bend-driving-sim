/**
 * Which lanes lead where, and drivable paths through them. Shared by traffic and the ghost instructor.
 * No Three.js here, so tests can drive it.
 */
import type { NavApproach, NavControl, NavCrosswalk, NavLane, NavLink, NavSignalZone, Point3, TileNav, TravelDirection } from './navTypes.ts'
import { planSignals, type SignalPlan } from './signalPhases.ts'

/** A link driven one way. */
export interface Leg {
  link: NavLink
  direction: TravelDirection
}

export type TurnSide = 'left' | 'right' | 'straight'

export interface Choice extends Leg {
  /** Radians of turn onto this leg; positive is left. */
  bend: number
  side: TurnSide
}

export interface ControlRef {
  control: NavControl
  approach: NavApproach
  /** Index in the control, for signal timing. */
  index: number
  plan: SignalPlan | null
}

/** Something a driver on a route must notice, `s` meters along it. */
export type Mark =
  | { kind: 'control'; s: number; ref: ControlRef; side: TurnSide }
  | { kind: 'walk'; s: number; walk: NavCrosswalk }
  /**
   * Signal `side` from `lead` meters before `s` until `end`. The rules measure the signal from `begin`,
   * and `room` is how much road the map leaves for it. `slight` bends and forks are courtesy signals only.
   */
  | { kind: 'turn'; s: number; end: number; lead: number; side: 'left' | 'right'; begin: number; room: number; slight: boolean }

/** What a driver needs to know about a path. `s` is meters along it. */
export interface DrivePath {
  readonly end: number
  readonly complete: boolean
  readonly marks: readonly Mark[]
  sample(s: number, out: { x: number; y: number; z: number; heading: number }): void
  speedAt(s: number, ahead: number, decel?: number): number
}

/** ORS 811.335: at least the last 100 feet. */
export const SIGNAL_LEAD = 30.48
/** Roundabout exits are close together, so the signal starts just past the exit before. */
const RING_EXIT_LEAD = 14
/** Lines this close together belong to one intersection, as in the rules. */
const SAME_JUNCTION = 25
/** The rules count a turn once the car has come around 60 degrees. Lane headings are rough, so allow for that. */
const FULL_TURN = (50 * Math.PI) / 180
const SPACING = 2
const MPH = 0.44704
/** Sideways acceleration that other drivers are content with. */
const CURVE_ACCEL = 2.2
const U_TURN = (150 * Math.PI) / 180
const TURN = (30 * Math.PI) / 180
/** Cyclists ride this far right of the travel lane's edge. */
const BIKE_OUT = 0.8

export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

export const startNode = ({ link, direction }: Leg) => (direction === 'forward' ? link.from : link.to)
export const endNode = ({ link, direction }: Leg) => (direction === 'forward' ? link.to : link.from)

export const legKey = ({ link, direction }: Leg) => `${link.id}:${direction}`

/** This direction's lanes, left to right as the driver sees them. */
export function lanesOf({ link, direction }: Leg): NavLane[] {
  const index = (lane: NavLane) => Number(lane.id.slice(lane.id.lastIndexOf(':') + 2))
  return link.lanes.filter((lane) => lane.direction === direction).sort((a, b) => index(a) - index(b))
}

export class RoadNetwork {
  readonly links = new Map<string, NavLink>()
  /** Legs that start at each node. */
  private out = new Map<string, Leg[]>()
  private controls = new Map<string, ControlRef>()
  private walks = new Map<string, NavCrosswalk[]>()
  private zones = new Map<string, NavSignalZone>()
  readonly crosswalks: NavCrosswalk[] = []

  load(tiles: Iterable<TileNav>): void {
    this.links.clear()
    this.out.clear()
    this.controls.clear()
    this.walks.clear()
    this.zones.clear()
    this.crosswalks.length = 0
    for (const nav of tiles) {
      for (const link of nav.links) this.links.set(link.id, link)
      for (const control of nav.controls) {
        const plan = control.type === 'traffic_signals' ? planSignals(control) : null
        control.approaches.forEach((approach, index) => {
          this.controls.set(`${approach.link}:${approach.direction}`, { control, approach, index, plan })
        })
      }
      for (const zone of nav.signalZones) this.zones.set(`${zone.link}:${zone.direction}`, zone)
      for (const walk of nav.crosswalks) {
        this.crosswalks.push(walk)
        const list = this.walks.get(walk.link)
        if (list) list.push(walk)
        else this.walks.set(walk.link, [walk])
      }
    }
    for (const link of this.links.values()) {
      if (link.highway === 'service') continue
      for (const direction of ['forward', 'backward'] as const) {
        const leg = { link, direction }
        if (!lanesOf(leg).length) continue
        const node = startNode(leg)
        const list = this.out.get(node)
        if (list) list.push(leg)
        else this.out.set(node, [leg])
      }
    }
  }

  control(leg: Leg): ControlRef | undefined {
    return this.controls.get(legKey(leg))
  }

  signalZone(leg: Leg): NavSignalZone | undefined {
    return this.zones.get(legKey(leg))
  }

  crosswalksOn(link: NavLink): readonly NavCrosswalk[] {
    return this.walks.get(link.id) ?? []
  }

  /** Where a driver may go from the end of a leg. */
  exits(leg: Leg): Choice[] {
    const arriving = endHeading(lanesOf(leg)[0].points)
    const found: Choice[] = []
    for (const next of this.out.get(endNode(leg)) ?? []) {
      if (next.link === leg.link) continue
      const bend = wrap(startHeading(lanesOf(next)[0].points) - arriving)
      if (Math.abs(bend) > U_TURN) continue
      found.push({ ...next, bend, side: bend > TURN ? 'left' : bend < -TURN ? 'right' : 'straight' })
    }
    return found
  }

  /** Every leg that can be driven. */
  *legs(): Iterable<Leg> {
    for (const list of this.out.values()) yield* list
  }

  /** The lane nearest a car going its way, with the meters along it. */
  locate(x: number, z: number, heading: number, reach = 6): { leg: Leg; lane: number; s: number } | null {
    let best: { leg: Leg; lane: number; s: number } | null = null
    let distance = reach
    for (const leg of this.legs()) {
      lanesOf(leg).forEach((lane, index) => {
        const hit = projectOn(lane.points, x, z)
        if (hit.distance >= distance || Math.abs(wrap(hit.heading - heading)) > Math.PI / 3) return
        distance = hit.distance
        best = { leg, lane: index, s: hit.s }
      })
    }
    return best
  }
}

/** Picks where to go next; null ends the route. */
export type Chooser = (from: Leg, exits: Choice[]) => Choice | null

/** What to do at a junction: turn, or at a roundabout, which way out to take (1 is the first). */
export type Go = 'left' | 'right' | 'straight' | number

/** Follows directions given one per controlled junction, and carries straight on otherwise. */
export function follow(network: RoadNetwork, directions: readonly Go[]): Chooser {
  let step = 0
  let out = 0
  const straightest = (exits: Choice[]) => exits.reduce<Choice | null>((best, e) => (!best || Math.abs(e.bend) < Math.abs(best.bend) ? e : best), null)
  return (from, exits) => {
    const ring = exits.find((e) => e.link.roundabout)
    const off = exits.find((e) => !e.link.roundabout)
    if (from.link.roundabout) {
      if (!off || (ring && --out > 0)) return ring ?? null
      return off
    }
    const go = network.control(from) || ring ? directions[step++] : undefined
    if (ring) {
      out = typeof go === 'number' ? go : 2
      return ring
    }
    return (go && exits.find((e) => e.side === go)) || straightest(exits)
  }
}

/** The legs a driver comes along to reach the end of `leg`, going back at least `meters`. */
export function upstream(network: RoadNetwork, leg: Leg, meters: number): Leg[] {
  const legs = [leg]
  let length = lengthOf(lanesOf(leg)[0].points)
  while (length < meters && legs.length < 40) {
    let best: Leg | null = null
    let bend = Infinity
    for (const before of network.legs()) {
      if (endNode(before) !== startNode(legs[0]) || before.link.roundabout) continue
      const exit = network.exits(before).find((e) => legKey(e) === legKey(legs[0]))
      if (!exit || Math.abs(exit.bend) >= bend) continue
      best = before
      bend = Math.abs(exit.bend)
    }
    if (!best || bend > TURN * 1.5) break
    legs.unshift(best)
    length += lengthOf(lanesOf(best)[0].points)
  }
  return legs
}

/** A route that comes along `legs`, then does as `then` says. */
export function routeAlong(network: RoadNetwork, legs: readonly Leg[], lane: number, from: number, then: Chooser, bike = false): Route {
  let i = 0
  return new Route(network, legs[0], lane, from, (at, exits) => {
    const next = legs[++i]
    return next ? exits.find((e) => legKey(e) === legKey(next)) ?? null : then(at, exits)
  }, bike)
}

interface Pending {
  leg: Leg
  lane: number
  /** Meters of this lane already covered by the turn into it. */
  from: number
  next: Choice | null
}

/**
 * A path along lanes that grows as it is driven. `s` is meters from where it began and never restarts,
 * so a position stays valid while the path behind it is thrown away.
 */
export class Route implements DrivePath {
  private x: number[] = []
  private y: number[] = []
  private z: number[] = []
  private at: number[] = []
  private limit: number[] = []
  readonly marks: Mark[] = []
  /** Stretches on a roundabout, as [from, to] pairs. */
  private rings: [number, number][] = []
  private pending: Pending | null
  private network: RoadNetwork
  private choose: Chooser
  private bike: boolean
  private laneFor?: (leg: Leg) => number | undefined

  /** `laneFor` can name the lane to take on a leg, when what comes much later matters. */
  constructor(network: RoadNetwork, leg: Leg, lane: number, from: number, choose: Chooser, bike = false, laneFor?: (leg: Leg) => number | undefined) {
    this.laneFor = laneFor
    this.network = network
    this.choose = choose
    this.bike = bike
    this.pending = { leg, lane, from, next: choose(leg, network.exits(leg)) }
  }

  /** Meters built so far. */
  get end(): number {
    return this.at.length ? this.at[this.at.length - 1] : 0
  }

  /** True when there is no more road to add. */
  get complete(): boolean {
    return this.pending === null
  }

  extend(until: number): void {
    while (this.pending && this.end < until) this.addLeg()
  }

  /** Forgets the path behind `s`. */
  trim(s: number): void {
    let drop = 0
    while (drop < this.at.length - 2 && this.at[drop + 1] < s) drop++
    if (drop < 64) return
    for (const list of [this.x, this.y, this.z, this.at, this.limit]) list.splice(0, drop)
    while (this.marks.length && markEnd(this.marks[0]) < s) this.marks.shift()
    while (this.rings.length && this.rings[0][1] < s) this.rings.shift()
  }

  /** Position and heading `s` meters along, written into `out`. */
  sample(s: number, out: { x: number; y: number; z: number; heading: number }): void {
    const i = this.index(s)
    const a = this.at[i]
    const span = this.at[i + 1] - a || 1
    const t = Math.max(0, Math.min(1, (s - a) / span))
    out.x = this.x[i] + (this.x[i + 1] - this.x[i]) * t
    out.y = this.y[i] + (this.y[i + 1] - this.y[i]) * t
    out.z = this.z[i] + (this.z[i + 1] - this.z[i]) * t
    out.heading = Math.atan2(this.x[i + 1] - this.x[i], this.z[i + 1] - this.z[i])
  }

  /** Speed to be doing at `s`, allowing for curves and slower roads within `ahead` meters. */
  speedAt(s: number, ahead: number, decel = 2): number {
    let best = Infinity
    for (let i = this.index(s); i < this.at.length && this.at[i] <= s + ahead; i++) {
      best = Math.min(best, Math.sqrt(this.limit[i] ** 2 + 2 * decel * Math.max(0, this.at[i] - s)))
    }
    return best === Infinity ? 0 : best
  }

  onRing(s: number): boolean {
    for (const [from, to] of this.rings) if (s >= from && s <= to) return true
    return false
  }

  private index(s: number): number {
    let lo = 0
    let hi = this.at.length - 2
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.at[mid] <= s) lo = mid
      else hi = mid - 1
    }
    return Math.max(0, lo)
  }

  private lanePoints(leg: Leg, lane: number): readonly Point3[] {
    const lanes = lanesOf(leg)
    if (!this.bike) return lanes[Math.min(lane, lanes.length - 1)].points
    const right = lanes[lanes.length - 1]
    return shift(right.points, right.width / 2 + BIKE_OUT)
  }

  private addLeg(): void {
    const { leg, lane, from, next } = this.pending!
    const points = this.lanePoints(leg, lane)
    const length = lengthOf(points)
    const speed = leg.link.speedMph * MPH
    const cut = next ? cutFor(this.network, leg, length, next.bend) : 0
    const to = Math.max(from, length - cut)
    const startS = this.end
    this.append(slice(points, from, to), speed)
    // Where a distance along this lane falls on the path.
    const place = (along: number) => startS + along - from
    const legEnd = this.end

    const ref = this.network.control(leg)
    let lineS = NaN
    if (ref) {
      lineS = place(projectOn(points, ref.approach.stopLine.center[0], ref.approach.stopLine.center[2]).s)
      this.marks.push({ kind: 'control', s: lineS, ref, side: next?.side ?? 'straight' })
    }
    for (const walk of this.network.crosswalksOn(leg.link)) {
      const s = place(projectOn(points, walk.position[0], walk.position[2]).s)
      // The turn into this lane covers its first few meters, crosswalk included.
      if (s >= startS - (startS ? Math.max(4, from) : 4)) this.marks.push({ kind: 'walk', s, walk })
    }
    if (leg.link.roundabout) this.rings.push([startS, legEnd])

    if (!next) {
      this.pending = null
      this.marks.sort((a, b) => a.s - b.s)
      return
    }

    // Choose one road further ahead, to be in the right lane for that turn.
    const after = this.choose(next, this.network.exits(next))
    const lanes = lanesOf(next)
    const dual = next.side === 'left' ? this.dualLane(startS, legEnd, lineS) : null
    const target = dual?.lane ?? this.laneFor?.(next) ?? (after?.side === 'left' ? 0 : after?.side === 'right' ? lanes.length - 1
      : next.side === 'left' ? 0 : next.side === 'right' ? lanes.length - 1 : Math.min(lane, lanes.length - 1))
    const onward = this.lanePoints(next, target)
    const into = cutFor(this.network, leg, lengthOf(onward), next.bend)
    const tail = slice(points, from, to)
    const head = slice(onward, into, lengthOf(onward))
    // Headings come from the lane up to here, since a turn may leave only a single point of it.
    if (dual) {
      this.dropAfter(dual.from)
      this.append(dual.points, speed)
      const end = dual.points[dual.points.length - 1]
      this.pending = { leg: next, lane: target, from: projectOn(onward, end[0], end[2]).s + 0.5, next: after }
    } else {
      this.append(connector(tail[tail.length - 1], head[0], endHeading(slice(points, 0, Math.max(to, 1))), startHeading(head)), speed)
      this.pending = { leg: next, lane: target, from: into, next: after }
    }

    if (leg.link.roundabout && !next.link.roundabout) {
      this.marks.push({ kind: 'turn', s: legEnd, end: this.end + 4, lead: RING_EXIT_LEAD, side: 'right', begin: legEnd, room: Infinity, slight: false })
    } else if (next.side !== 'straight' && !next.link.roundabout && !leg.link.roundabout) {
      const s = lineS === lineS ? lineS : legEnd
      const zone = this.network.signalZone(leg)
      const edge = zone?.points[zone.points.length - 1]
      // Between the halves of a divided road, the turn began at the light before it.
      const light = this.marks.find((m) => m.kind === 'control' && !!m.ref.plan && m.s < startS && m.s > legEnd - SAME_JUNCTION)
      const begin = light ? light.s : edge ? place(projectOn(points, edge[0], edge[2]).s) : s
      this.marks.push({
        kind: 'turn', s, end: this.end, lead: SIGNAL_LEAD, side: next.side, begin, room: zone && !zone.complete ? zone.length : Infinity,
        slight: Math.abs(next.bend) < FULL_TURN || (!light && !zone?.turns.includes(next.side)),
      })
    }
    this.marks.sort((a, b) => a.s - b.s)
  }

  /** Where a left turn is made from several lanes at once, the mapped path for the lane this route is in. */
  private dualLane(startS: number, legEnd: number, lineS: number): { from: number; lane: number; points: readonly Point3[] } | null {
    if (this.bike) return null
    // On a divided road the light was at the leg before this one.
    const light = this.marks.find((m) => m.kind === 'control' && !!m.ref.approach.leftTurn?.guides
      && (m.s === lineS || (m.s < startS && m.s > legEnd - SAME_JUNCTION)))
    if (light?.kind !== 'control' || light.s < this.at[0]) return null
    const at = { x: 0, y: 0, z: 0, heading: 0 }
    this.sample(light.s, at)
    const guides = light.ref.approach.leftTurn!.guides!
    const away = guides.map(([[x, , z]]) => Math.hypot(x - at.x, z - at.z))
    const lane = away.indexOf(Math.min(...away))
    return away[lane] > 2 ? null : { from: light.s, lane, points: guides[lane] }
  }

  /** Takes back the path beyond `s`, to lay a better one. */
  private dropAfter(s: number): void {
    let keep = this.at.length
    while (keep > 1 && this.at[keep - 1] > s - 0.5) keep--
    for (const list of [this.x, this.y, this.z, this.at, this.limit]) list.length = keep
  }

  /** Adds points, filled in to an even spacing, with a speed limit at each. */
  private append(points: readonly Point3[], speed: number): void {
    const first = Math.max(0, this.x.length - 1)
    for (const [px, py, pz] of points) {
      const n = this.x.length
      if (!n) {
        this.push(px, py, pz, 0, speed)
        continue
      }
      const gap = Math.hypot(px - this.x[n - 1], pz - this.z[n - 1])
      if (gap < 0.05) continue
      const steps = Math.ceil(gap / SPACING)
      const [ax, ay, az, start] = [this.x[n - 1], this.y[n - 1], this.z[n - 1], this.at[n - 1]]
      for (let k = 1; k <= steps; k++) {
        const t = k / steps
        this.push(ax + (px - ax) * t, ay + (py - ay) * t, az + (pz - az) * t, start + gap * t, speed)
      }
    }
    for (let i = Math.max(1, first - 1); i < this.x.length - 1; i++) {
      const a = Math.max(0, i - 2)
      const b = Math.min(this.x.length - 1, i + 2)
      const bend = Math.abs(wrap(
        Math.atan2(this.x[b] - this.x[i], this.z[b] - this.z[i]) - Math.atan2(this.x[i] - this.x[a], this.z[i] - this.z[a])))
      const run = (this.at[b] - this.at[a]) / 2
      if (bend > 0.05 && run > 0.1) this.limit[i] = Math.min(this.limit[i], Math.sqrt((CURVE_ACCEL * run) / bend))
    }
  }

  private push(x: number, y: number, z: number, s: number, speed: number): void {
    this.x.push(x)
    this.y.push(y)
    this.z.push(z)
    this.at.push(s)
    this.limit.push(speed)
  }
}

const markEnd = (mark: Mark) => (mark.kind === 'turn' ? mark.end : mark.s)

/** How much of each lane end the turn through a node replaces. Sharper than square needs more room. */
function cutFor(network: RoadNetwork, leg: Leg, length: number, bend: number): number {
  const sharp = Math.max(0, Math.abs(bend) - Math.PI / 2)
  const reach = leg.link.roundabout ? 3 : network.exits(leg).length > 1 ? 8 + 10 * sharp : 2
  return Math.min(reach, length * 0.45)
}

/** A smooth curve from the end of one piece of lane to the start of the next. */
function connector(a: Point3, b: Point3, h0: number, h1: number): Point3[] {
  let cx = (a[0] + b[0]) / 2
  let cz = (a[2] + b[2]) / 2
  // For a real turn, bend around where the two lane directions cross.
  const cross = Math.sin(h1 - h0)
  if (Math.abs(cross) > 0.25) {
    const t = ((b[0] - a[0]) * Math.cos(h1) - (b[2] - a[2]) * Math.sin(h1)) / -cross
    const u = ((b[0] - a[0]) * Math.cos(h0) - (b[2] - a[2]) * Math.sin(h0)) / -cross
    if (t > 0 && t < 30 && u < 0 && u > -30) {
      cx = a[0] + Math.sin(h0) * t
      cz = a[2] + Math.cos(h0) * t
    }
  }
  const steps = 10
  return Array.from({ length: steps + 1 }, (_, i): Point3 => {
    const t = i / steps
    const k0 = (1 - t) ** 2
    const k1 = 2 * t * (1 - t)
    const k2 = t ** 2
    return [k0 * a[0] + k1 * cx + k2 * b[0], a[1] + (b[1] - a[1]) * t, k0 * a[2] + k1 * cz + k2 * b[2]]
  })
}

export function startHeading(points: readonly Point3[]): number {
  let i = 1
  while (i < points.length - 1 && Math.hypot(points[i][0] - points[0][0], points[i][2] - points[0][2]) < 4) i++
  return Math.atan2(points[i][0] - points[0][0], points[i][2] - points[0][2])
}

export function endHeading(points: readonly Point3[]): number {
  const end = points[points.length - 1]
  let i = points.length - 2
  while (i > 0 && Math.hypot(end[0] - points[i][0], end[2] - points[i][2]) < 4) i--
  return Math.atan2(end[0] - points[i][0], end[2] - points[i][2])
}

export function lengthOf(points: readonly Point3[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2])
  return total
}

/** The part of a path between two distances along it. Never empty. */
function slice(points: readonly Point3[], from: number, to: number): Point3[] {
  const out: Point3[] = []
  let s = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const length = Math.hypot(b[0] - a[0], b[2] - a[2])
    if (length === 0) continue
    const lerp = (d: number): Point3 => {
      const t = Math.max(0, Math.min(1, (d - s) / length))
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    }
    if (s + length >= from && s <= to) {
      if (!out.length) out.push(lerp(from))
      out.push(lerp(Math.min(to, s + length)))
    }
    s += length
  }
  return out.length ? out : [points[points.length - 1]]
}

/** A path moved sideways; positive is right of travel. */
function shift(points: readonly Point3[], right: number): Point3[] {
  return points.map(([x, y, z], i): Point3 => {
    const a = points[Math.max(0, i - 1)]
    const b = points[Math.min(points.length - 1, i + 1)]
    const length = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1
    return [x - ((b[2] - a[2]) / length) * right, y, z + ((b[0] - a[0]) / length) * right]
  })
}

export function projectOn(points: readonly Point3[], x: number, z: number): { distance: number; s: number; heading: number } {
  const best = { distance: Infinity, s: 0, heading: 0 }
  let s = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const dx = points[i][0] - a[0]
    const dz = points[i][2] - a[2]
    const length = Math.hypot(dx, dz)
    if (length === 0) continue
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (length * length)))
    const distance = Math.hypot(x - a[0] - t * dx, z - a[2] - t * dz)
    if (distance < best.distance) {
      best.distance = distance
      best.s = s + t * length
      best.heading = Math.atan2(dx, dz)
    }
    s += length
  }
  return best
}
