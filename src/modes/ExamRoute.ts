/**
 * Mode 2: a guided drive or a mock exam along a set route through Bend, with a report card at the end.
 * Plans the route, follows the car along it, and keeps what the rules engine scored.
 */
import type { EventBus, ScoreEvent, ScoreRule, ScoreTier } from '../events.ts'
import type { NavCrosswalk, TileNav } from '../world/navTypes.ts'
import { leftLight, throughLight } from '../world/signalPhases.ts'
import type { StagedVehicle } from '../world/TrafficManager.ts'
import {
  lanesOf, legKey, lengthOf, RoadNetwork, Route, type Choice, type DrivePath, type Leg, type Mark,
} from '../world/laneGraph.ts'
import { FEET } from '../rules/rules.ts'
import { MISSIONS, type Extra, type Goal, type Mission } from './missions.ts'
import { PlannedPath, planFromSketch, type Placed } from './planPath.ts'

export type ExamKind = 'guided' | 'exam'
export type ExamPhase = 'off' | 'choose' | 'loading' | 'driving' | 'report' | 'replay'

export interface ExamStep {
  kind: 'left' | 'right' | 'roundabout' | 'arrive'
  /** Meters along the path. */
  s: number
  street: string
  /** Which way out of a roundabout, counting from the entry. */
  exit: number
}

export interface ExamView {
  phase: ExamPhase
  kind: ExamKind
  /** The next thing to do, and how far off it is. */
  step: ExamStep['kind'] | null
  text: string
  distance: string
  failed: boolean
  mission: string
}

/** What a mission needs done in the world around it. */
export interface MissionHost {
  /** Puts the car somewhere at rest, and moves the signal clock on to `clock`. */
  place(spot: { x: number; y: number; z: number; heading: number }, clock: number): void
  now(): number
  /** Sends someone across a crosswalk, or a vehicle down the road. */
  cross(walk: NavCrosswalk): void
  send(vehicle: StagedVehicle): void
}

export interface ReportMiss {
  tier: ScoreTier
  title: string
  note: string
  citation: string
  /** The ghost can show the right way through. */
  replay: boolean
}

export interface ReportCategory {
  name: string
  covers: string
  /** Null if nothing of the kind came up. */
  tier: ScoreTier | null
  percent: number
  count: number
}

export interface ReportCard {
  kind: ExamKind
  mission: string
  /** The whole route was driven. */
  complete: boolean
  average: number | null
  tier: ScoreTier | null
  passed: boolean
  categories: ReportCategory[]
  misses: ReportMiss[]
}

const CATEGORIES: { name: string; covers: string; rules: readonly ScoreRule[] }[] = [
  { name: 'Signals and lanes', covers: 'Turns, lane changes, dual left turns', rules: ['turnSignal', 'laneChange', 'turnLane'] },
  { name: 'Stops and lights', covers: 'Stop signs and red lights', rules: ['stopSign', 'redLight'] },
  { name: 'Yielding', covers: 'Flashing yellow arrows, people walking, cyclists', rules: ['flashingYellow', 'crosswalk', 'bikeLane'] },
  { name: 'Roundabouts', covers: 'Yielding in, signaling out', rules: ['roundabout'] },
]
/** How near a named roundabout its entries are. */
const RING_REACH = 90
const PASS = 80
const PAST_END = 80
/** Extra meters a turn is worth avoiding. */
const TURN_COST = 200
const OFF_ROUTE = 25
const REROUTE_EVERY = 3
const TRAIL_STEP = 2
const TRAIL_LENGTH = 200
/** The replay starts this far before the mistake and ends this far past it. */
const REPLAY_BEFORE = 95
const REPLAY_AFTER = 45
/** How far ahead of the car a mission's extras appear, and how far from the line a cyclist starts. */
const WALKER_AHEAD = 62
const RIDER_AHEAD = 160
const RIDER_BACK = 70

/** One tier for an average. */
export const tierFor = (percent: number): ScoreTier => (percent >= 95 ? 'gold' : percent >= PASS ? 'green' : percent >= 50 ? 'yellow' : 'red')

export interface Exam {
  path: PlannedPath
  steps: ExamStep[]
  /** Where each stage is finished, in meters. */
  stages: number[]
}

/** The shortest pleasant way from a car through every goal not reached yet, in order. */
export function planExam(network: RoadNetwork, car: Placed, goals: readonly Goal[], done = 0): Exam | null {
  const found = network.locate(car.x, car.z, car.heading, 9)
  if (!found) return null
  interface Node { leg: Leg; stage: number; cost: number; back: Node | null; done: boolean }
  const nodes = new Map<string, Node>()
  const queue: Node[][] = []
  const reach = (leg: Leg, stage: number, cost: number, back: Node | null) => {
    const key = `${legKey(leg)}|${stage}`
    const old = nodes.get(key)
    if (old && old.cost <= cost) return
    const node = { leg, stage, cost, back, done: false }
    nodes.set(key, node)
    ;(queue[Math.floor(cost / 5)] ??= []).push(node)
  }
  reach(found.leg, done, 0, null)
  let end: Node | null = null
  for (let b = 0; b < queue.length && !end; b++) {
    const bucket = queue[b]
    for (let k = 0; bucket && k < bucket.length; k++) {
      const node = bucket[k]
      if (node.done || nodes.get(`${legKey(node.leg)}|${node.stage}`) !== node) continue
      node.done = true
      if (node.stage === goals.length) {
        end = node
        break
      }
      const { leg } = node
      const exits = network.exits(leg)
      const length = lengthOf(lanesOf(leg)[0].points)
      for (const exit of exits) {
        if (exit.link.highway.startsWith('trunk') || exit.link.highway.startsWith('motorway')) continue
        const turning = exit.side !== 'straight' && !leg.link.roundabout && !exit.link.roundabout
        const slow = leg.link.highway === 'residential' ? 1.6 : 1
        reach(exit, advance(network, leg, exits, exit, goals, node.stage), node.cost + length * slow + (turning ? TURN_COST : 0), node)
      }
    }
  }
  if (!end) return null

  const legs: Leg[] = []
  const stageLegs: number[] = []
  for (let node: Node | null = end; node; node = node.back) {
    legs.unshift(node.leg)
    stageLegs.unshift(node.stage)
  }
  return build(network, legs, stageLegs, found, car)
}

/** The stage reached by going from one leg to the next. */
function advance(network: RoadNetwork, leg: Leg, exits: readonly Choice[], next: Choice, goals: readonly Goal[], stage: number): number {
  return stage < goals.length && reaches(network, leg, exits, next, goals[stage]) ? stage + 1 : stage
}

function reaches(network: RoadNetwork, leg: Leg, exits: readonly Choice[], next: Choice, goal: Goal): boolean {
  const ref = network.control(leg)
  switch (goal.kind) {
    case 'pass': return ref?.control.id === goal.control && (!goal.approach || ref.approach.id === goal.approach)
    case 'stop': return ref?.control.type === 'stop' && ref.control.source !== 'inferred'
    case 'turn': return next.side === goal.side && !next.link.roundabout && !leg.link.roundabout
      && (!goal.control || ref?.control.id === goal.control)
      && (!goal.street || goal.street.test(leg.link.name ?? ''))
      && (!goal.arrow || ref?.approach.leftTurn?.signal === 'flashing_yellow_arrow')
    case 'enter': return !!ref?.control.roundabout && next.link.roundabout
      && (!goal.near || Math.hypot(ref.control.position[0] - goal.near.x, ref.control.position[2] - goal.near.z) < RING_REACH)
    // Around past at least one way out, so there is something to signal.
    case 'around': return leg.link.roundabout && next.link.roundabout && exits.some((e) => !e.link.roundabout)
    case 'leave': return leg.link.roundabout && !next.link.roundabout
  }
}

function build(network: RoadNetwork, legs: Leg[], stageLegs: number[], found: { lane: number; s: number }, car: Placed): Exam {
  // The lane to be in all along each street: the one its next turn is made from. Fewer lane changes that way.
  const lanes = new Map<string, number>()
  let side: 'left' | 'right' | null = null
  for (let n = legs.length - 1; n > 0; n--) {
    if (legs[n].link.roundabout) side = null
    else if (side) lanes.set(legKey(legs[n]), side === 'left' ? 0 : lanesOf(legs[n]).length - 1)
    const turn = network.exits(legs[n - 1]).find((e) => legKey(e) === legKey(legs[n]))?.side
    if (!legs[n].link.roundabout && !legs[n - 1].link.roundabout && turn && turn !== 'straight') side = turn
  }
  let i = 0
  const route = new Route(network, legs[0], found.lane, found.s, (_from, exits) => {
    const next = legs[++i]
    if (next) return exits.find((e) => legKey(e) === legKey(next)) ?? null
    // A little further down the last street, to finish well clear of the last junction.
    return i < legs.length + 6 ? exits.find((e) => e.side === 'straight' && !e.link.roundabout) ?? null : null
  }, false, (leg) => lanes.get(legKey(leg)))
  route.extend(Infinity)
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  route.sample(0, spot)
  const right = -(car.x - spot.x) * Math.cos(spot.heading) + (car.z - spot.z) * Math.sin(spot.heading)
  // Where the last leg begins, going by the lanes driven.
  let last = -found.s
  for (const leg of legs.slice(0, -1)) last += lengthOf(lanesOf(leg)[0].points)
  const turn = route.marks.findLast((m) => m.kind === 'turn' && m.end < last + 30)
  const length = Math.min(route.end - 2, Math.max(last, turn?.kind === 'turn' ? turn.end : 0) + PAST_END)
  const path = new PlannedPath(route, length, right, 0, 25, false)

  // How many ways out each roundabout is taken past, in order.
  const outs: number[] = []
  legs.forEach((leg, n) => {
    if (leg.link.roundabout && !legs[n - 1]?.link.roundabout) outs.push(0)
    if (leg.link.roundabout && network.exits(leg).some((e) => !e.link.roundabout)) outs[outs.length - 1]++
  })
  const streetAt = (s: number) => {
    path.sample(Math.min(s, path.end - 1), spot)
    return network.locate(spot.x, spot.z, spot.heading, 5)?.leg.link.name ?? ''
  }
  const steps: ExamStep[] = []
  const stages: number[] = []
  let ring = 0
  path.marks.forEach((mark, n) => {
    if (mark.kind !== 'turn') return
    if (mark.lead < 20) {
      const entry = path.marks.slice(0, n).findLast((m) => m.kind === 'control' && m.ref.control.type === 'give_way')
      steps.push({ kind: 'roundabout', s: entry && mark.s - entry.s < 130 ? entry.s : mark.s - 40, street: streetAt(mark.end + 14), exit: outs[ring++] ?? 1 })
    } else if (!mark.slight) {
      steps.push({ kind: mark.side, s: mark.s, street: streetAt(mark.end + 10), exit: 0 })
    }
  })
  steps.push({ kind: 'arrive', s: path.end, street: '', exit: 0 })
  // Only needed to know what is left if the car wanders off, so the marks are close enough.
  let along = 0
  stageLegs.forEach((stage, n) => {
    if (n && stage > stageLegs[n - 1]) for (let k = stageLegs[n - 1]; k < stage; k++) stages[k] = along - found.s
    along += lengthOf(lanesOf(legs[n])[0].points)
  })
  return { path, steps, stages }
}

/** A path from partway along another. */
export class Tail implements DrivePath {
  readonly complete = true
  readonly marks: Mark[]
  private base: DrivePath
  private from: number

  constructor(base: DrivePath, from: number) {
    this.base = base
    this.from = from
    this.marks = base.marks.filter((m) => m.s > from + 1).map((m): Mark => (
      m.kind === 'turn' ? { ...m, s: m.s - from, begin: m.begin - from, end: m.end - from } : { ...m, s: m.s - from }))
  }

  get end(): number {
    return this.base.end - this.from
  }

  sample(s: number, out: { x: number; y: number; z: number; heading: number }): void {
    this.base.sample(s + this.from, out)
  }

  speedAt(s: number, ahead: number, decel?: number): number {
    return this.base.speedAt(s + this.from, ahead, decel)
  }
}

interface Scored {
  score: ScoreEvent
  path: DrivePath | null
  /** How far along `path` the replay should start and end. */
  from: number
  to: number
}

export class ExamRoute {
  phase: ExamPhase = 'off'
  kind: ExamKind = 'guided'
  mission: Mission = MISSIONS[0]
  /** The car has left the route and it has not been replanned yet. */
  strayed = false
  exam: Exam | null = null
  /** Meters along the route. */
  s = 0
  readonly network = new RoadNetwork()
  private bus: EventBus
  private loadTiles: () => Promise<TileNav[]>
  private loaded = false
  private scored: Scored[] = []
  private trail: { x: number; z: number; y: number; heading: number; time: number }[] = []
  private odd = 0
  private lastTry = 0
  private stage = 0
  private failed = false
  private shown = ''
  private complete = false
  private attempt = 0
  private extras: Extra[] = []
  private host: MissionHost

  constructor(bus: EventBus, loadTiles: () => Promise<TileNav[]>, host: MissionHost) {
    this.host = host
    this.bus = bus
    this.loadTiles = loadTiles
    bus.on('score', (score) => {
      if (this.phase === 'driving') this.scored.push({ score, ...this.wayThrough() })
    })
    bus.on('scoresRewound', ({ removed }) => {
      if (this.phase === 'driving') this.scored.splice(Math.max(0, this.scored.length - removed))
    })
  }

  get active(): boolean {
    return this.phase !== 'off'
  }

  /** Offers the five missions. */
  choose(): void {
    this.attempt++
    this.exam = null
    this.failed = false
    this.to('choose')
  }

  exit(): void {
    if (!this.active) return
    this.attempt++
    this.exam = null
    this.to('off')
  }

  /** Plans a mission and puts the car at its start. False if it was called off or could not load. */
  async start(id: number): Promise<boolean> {
    this.mission = MISSIONS.find((m) => m.id === id) ?? MISSIONS[0]
    this.kind = this.mission.test ? 'exam' : 'guided'
    const attempt = ++this.attempt
    this.failed = false
    this.to('loading')
    try {
      if (!this.loaded) this.network.load(await this.loadTiles())
      this.loaded = true
    } catch (error) {
      console.warn('The city map did not load.', error)
    }
    if (attempt !== this.attempt) return false
    const spot = this.loaded ? startOf(this.network, this.mission) : null
    this.exam = spot && planExam(this.network, spot, this.mission.goals)
    if (!this.exam || !spot) {
      this.failed = true
      this.to('choose')
      return false
    }
    this.s = this.odd = this.stage = 0
    this.lastTry = -Infinity
    this.scored = []
    this.trail = []
    this.complete = false
    this.strayed = false
    this.extras = [...(this.mission.extras ?? [])]
    this.host.place(spot, this.mission.firstLight ? clockFor(this.exam.path, this.host.now(), this.mission.firstLight) : this.host.now())
    this.to('driving')
    return true
  }

  /** Follows the car. Call once per physics step. */
  step(car: Placed, time: number): void {
    const { exam } = this
    if (this.phase !== 'driving' || !exam) return
    const last = this.trail[this.trail.length - 1]
    if (!last || Math.hypot(car.x - last.x, car.z - last.z) >= TRAIL_STEP) {
      this.trail.push({ x: car.x, y: car.y, z: car.z, heading: car.heading, time })
      if (this.trail.length > TRAIL_LENGTH) this.trail.shift()
    }
    if (++this.odd % 12) return
    const near = exam.path.nearest(car.x, car.z, this.s - 60, this.s + 60)
    this.strayed = near.distance >= OFF_ROUTE
    if (!this.strayed) {
      this.s = near.s
      this.sendExtras(exam)
      while (this.stage < exam.stages.length && exam.stages[this.stage] < this.s - 25) this.stage++
      if (this.s > exam.path.end - 6) {
        this.complete = true
        this.finish()
        return
      }
    } else if (time - this.lastTry > REROUTE_EVERY) {
      this.lastTry = time
      const again = planExam(this.network, car, this.mission.goals, this.stage)
      if (again) {
        // What was already done stays done.
        for (let k = 0; k < this.stage; k++) again.stages[k] = -Infinity
        this.exam = again
        this.s = 0
        this.bus.emit('coach', 'New route from here. Carry on when it is safe.')
      }
    }
    this.refresh()
  }

  /** Forgets where the car was after `time`. */
  rewind(time: number): void {
    while (this.trail.length && this.trail[this.trail.length - 1].time > time) this.trail.pop()
  }

  /** Ends the drive and grades it. */
  finish(): void {
    if (this.phase !== 'driving') return
    this.to('report')
    this.bus.emit('reportReady', this.report())
  }

  report(): ReportCard {
    const scores = this.scored.map((entry) => entry.score)
    const mean = (list: readonly ScoreEvent[]) => list.reduce((sum, s) => sum + s.percent, 0) / (list.length || 1)
    const average = scores.length ? mean(scores) : null
    const categories = CATEGORIES.map(({ name, covers, rules }): ReportCategory => {
      const own = scores.filter((s) => rules.includes(s.rule))
      return { name, covers, count: own.length, percent: Math.round(mean(own)), tier: own.length ? tierFor(mean(own)) : null }
    })
    return {
      kind: this.kind, mission: this.mission.title, complete: this.complete, average, tier: average === null ? null : tierFor(average),
      passed: this.complete && average !== null && average >= PASS && !scores.some((s) => s.tier === 'red'),
      categories,
      misses: this.misses().map(({ score, path }) => ({
        tier: score.tier, title: score.title, note: score.message.replace(/^Tip: /, ''), citation: score.citation, replay: !!path,
      })),
    }
  }

  /** What the ghost should drive to show a missed maneuver done right. */
  replay(index: number): { path: DrivePath; finish: number } | null {
    const miss = this.misses()[index]
    if (!miss?.path) return null
    this.to('replay')
    return { path: new Tail(miss.path, miss.from), finish: miss.to - miss.from }
  }

  endReplay(): void {
    if (this.phase !== 'replay') return
    this.to('report')
    this.bus.emit('reportReady', this.report())
  }

  // -- inside

  /** Brings on the people a mission promises, once the car is near enough to meet them. */
  private sendExtras({ path }: Exam): void {
    this.extras = this.extras.filter((extra) => {
      if (extra.kind === 'walker') {
        const mark = path.marks.find((m) => m.kind === 'walk' && !m.walk.signalized && m.walk.style !== 'none' && m.s > this.s + WALKER_AHEAD - 15)
        if (mark?.kind !== 'walk' || mark.s - this.s > WALKER_AHEAD) return true
        this.host.cross(mark.walk)
        return false
      }
      const mark = path.marks.find((m) => m.kind === 'control' && m.ref.approach.id === extra.approach)
      if (!mark || mark.s - this.s > RIDER_AHEAD) return !!mark
      this.host.send({ tag: 'mission-rider', kind: 'cyclist', approach: extra.approach, back: RIDER_BACK, go: extra.go })
      return false
    })
  }

  private misses(): Scored[] {
    return this.scored.filter(({ score }) => score.tier === 'red' || score.tier === 'yellow')
  }

  /** The road through the maneuver just graded: the route itself, or the way the car went if that was elsewhere. */
  private wayThrough(): Omit<Scored, 'score'> {
    const last = this.trail[this.trail.length - 1]
    const path = this.exam?.path
    if (!last) return { path: null, from: 0, to: 0 }
    if (path && path.nearest(last.x, last.z, this.s - 30, this.s + 30).distance < 6) {
      return { path, from: Math.max(0, this.s - REPLAY_BEFORE), to: Math.min(path.end - 2, this.s + REPLAY_AFTER) }
    }
    const recent = this.trail.slice(-Math.ceil(REPLAY_BEFORE / TRAIL_STEP))
    const match = planFromSketch(this.network, recent.slice(1), recent[0])
    return match.ok ? { path: match.path, from: 0, to: match.path.end - 1 } : { path: null, from: 0, to: 0 }
  }

  private to(phase: ExamPhase): void {
    this.phase = phase
    this.shown = ''
    this.refresh()
  }

  private refresh(): void {
    const { exam } = this
    const step = this.phase === 'driving' ? exam?.steps.find((t) => t.s > this.s + 1) ?? null : null
    const away = step ? step.s - this.s : 0
    const distance = step ? distanceText(away) : ''
    const state = `${this.phase}|${this.failed}|${step?.s}|${distance}`
    if (state === this.shown) return
    this.shown = state
    const text = step ? stepText(step) : ''
    this.bus.emit('examChanged', { phase: this.phase, kind: this.kind, step: step?.kind ?? null, text: onSign(text), distance, failed: this.failed, mission: this.mission.title })
  }
}

/** The start of a mission, in the middle of its lane. */
function startOf(network: RoadNetwork, { start }: Mission): (Placed & { y: number }) | null {
  const found = network.locate(start.x, start.z, start.heading, 25)
  if (!found) return null
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  const route = new Route(network, found.leg, found.lane, found.s, () => null)
  route.extend(Infinity)
  route.sample(0, spot)
  return spot
}

/** A time to start so that the first light has just changed to `want` as the car comes up to it. */
function clockFor(path: PlannedPath, now: number, want: 'red' | 'flashing_yellow'): number {
  const mark = path.marks.find((m) => m.kind === 'control' && !!m.ref.plan)
  if (mark?.kind !== 'control' || !mark.ref.plan) return now
  const { plan, index } = mark.ref
  const arrive = 3 + mark.s / 8
  const shows = (t: number) => (want === 'red' ? throughLight(plan, index, t) : leftLight(plan, index, t)) === want
  for (let t = now; t < now + plan.cycle; t += 0.5) {
    if (!shows(t + arrive - 3.5) && shows(t + arrive - 3)) return t
  }
  return now
}

function stepText({ kind, street, exit }: ExamStep): string {
  if (kind === 'arrive') return 'Finish'
  const onto = street ? ` onto ${street}` : ''
  if (kind === 'roundabout') return `At the roundabout, take exit ${exit}${onto}`
  return `Turn ${kind}${onto}`
}

const SHORT: [RegExp, string][] = [
  [/\bNorth(east|west)\b/, 'N$1'], [/\bSouth(east|west)\b/, 'S$1'], [/\bStreet\b/, 'St'], [/\bAvenue\b/, 'Ave'], [/\bBoulevard\b/, 'Blvd'],
  [/\bRoad\b/, 'Rd'], [/\bDrive\b/, 'Dr'], [/([NS])east\b/, '$1E'], [/([NS])west\b/, '$1W'],
]
/** As written on a street sign. */
const onSign = (text: string) => SHORT.reduce((line, [long, short]) => line.replace(long, short), text)

/** Rounded, so it does not flicker. */
export function distanceText(meters: number): string {
  const feet = meters / FEET
  if (feet >= 1000) return `${(feet / 5280).toFixed(1)} mi`
  return `${Math.max(50, Math.round(feet / 50) * 50)} ft`
}
