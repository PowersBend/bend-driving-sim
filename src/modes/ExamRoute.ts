/**
 * Mode 2: a guided drive or a mock exam along a set route through Bend, with a report card at the end.
 * Plans the route, follows the car along it, and keeps what the rules engine scored.
 */
import type { EventBus, ScoreEvent, ScoreRule, ScoreTier } from '../events.ts'
import type { TileNav } from '../world/navTypes.ts'
import {
  lanesOf, legKey, lengthOf, RoadNetwork, Route, type Choice, type DrivePath, type Leg, type Mark,
} from '../world/laneGraph.ts'
import { FEET } from '../rules/rules.ts'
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
  /** The whole route was driven. */
  complete: boolean
  average: number | null
  tier: ScoreTier | null
  passed: boolean
  categories: ReportCategory[]
  misses: ReportMiss[]
}

const CATEGORIES: { name: string; covers: string; rules: readonly ScoreRule[] }[] = [
  { name: 'Signaling', covers: 'Turns and lane changes', rules: ['turnSignal', 'laneChange'] },
  { name: 'Stops and lights', covers: 'Stop signs and red lights', rules: ['stopSign', 'redLight'] },
  { name: 'Yielding', covers: 'Flashing yellow arrows, people walking, cyclists', rules: ['flashingYellow', 'crosswalk', 'bikeLane'] },
  { name: 'Roundabouts', covers: 'Yielding in, signaling out', rules: ['roundabout'] },
]
/** Reed Market Road & Bond Street. */
const ROUNDABOUT = { x: -252, z: 731, reach: 90 }
const PASS = 80
/** Stages of the route: a stop sign, a flashing yellow left, into the roundabout, past an exit, and out. */
const STAGES = 5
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

/** One tier for an average. */
export const tierFor = (percent: number): ScoreTier => (percent >= 95 ? 'gold' : percent >= PASS ? 'green' : percent >= 50 ? 'yellow' : 'red')

export interface Exam {
  path: PlannedPath
  steps: ExamStep[]
  /** Where each stage is finished, in meters. */
  stages: number[]
}

/** The shortest pleasant way from a car through every stage not done yet. */
export function planExam(network: RoadNetwork, car: Placed, done = 0): Exam | null {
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
      if (node.stage === STAGES) {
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
        reach(exit, advance(network, leg, exits, exit, node.stage), node.cost + length * slow + (turning ? TURN_COST : 0), node)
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
function advance(network: RoadNetwork, leg: Leg, exits: readonly Choice[], next: Choice, stage: number): number {
  const ref = network.control(leg)
  if (stage === 0) return ref?.control.type === 'stop' && ref.control.source !== 'inferred' ? 1 : 0
  if (stage === 1) {
    return next.side === 'left' && ref?.approach.leftTurn?.signal === 'flashing_yellow_arrow' && /\b3rd St/.test(leg.link.name ?? '') ? 2 : 1
  }
  if (stage === 2) {
    const here = ref?.control.roundabout && Math.hypot(ref.control.position[0] - ROUNDABOUT.x, ref.control.position[2] - ROUNDABOUT.z) < ROUNDABOUT.reach
    return here && next.link.roundabout ? 3 : 2
  }
  // Around past at least one way out, so there is something to signal.
  if (stage === 3) return leg.link.roundabout && next.link.roundabout && exits.some((e) => !e.link.roundabout) ? 4 : 3
  return leg.link.roundabout && !next.link.roundabout ? 5 : stage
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
    // A little further down the last street, to finish well clear of the roundabout.
    return i < legs.length + 6 ? exits.find((e) => e.side === 'straight' && !e.link.roundabout) ?? null : null
  }, false, (leg) => lanes.get(legKey(leg)))
  route.extend(Infinity)
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  route.sample(0, spot)
  const right = -(car.x - spot.x) * Math.cos(spot.heading) + (car.z - spot.z) * Math.sin(spot.heading)
  const exitsRing = route.marks.filter((m) => m.kind === 'turn' && m.lead < 20)
  const last = exitsRing[exitsRing.length - 1]
  const length = Math.min(route.end - 2, last.s + PAST_END)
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
  private announced = ''
  private complete = false
  private attempt = 0

  constructor(bus: EventBus, loadTiles: () => Promise<TileNav[]>) {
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

  /** Offers the choice between coaching and an exam. */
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

  /** Plans the route from `car`. False if it was called off or could not load. */
  async start(kind: ExamKind, car: Placed): Promise<boolean> {
    this.kind = kind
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
    this.exam = this.loaded ? planExam(this.network, car) : null
    if (!this.exam) {
      this.failed = true
      this.to('choose')
      return false
    }
    this.s = this.odd = this.stage = 0
    this.lastTry = -Infinity
    this.scored = []
    this.trail = []
    this.complete = false
    this.announced = ''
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
    if (near.distance < OFF_ROUTE) {
      this.s = near.s
      while (this.stage < exam.stages.length && exam.stages[this.stage] < this.s - 25) this.stage++
      if (this.s > exam.path.end - 6) {
        this.complete = true
        this.finish()
        return
      }
    } else if (time - this.lastTry > REROUTE_EVERY) {
      this.lastTry = time
      const again = planExam(this.network, car, this.stage)
      if (again) {
        // What was already done stays done.
        for (let k = 0; k < this.stage; k++) again.stages[k] = -Infinity
        this.exam = again
        this.s = 0
        this.bus.emit('guide', 'Rerouting. Carry on when it is safe.')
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
      kind: this.kind, complete: this.complete, average, tier: average === null ? null : tierFor(average),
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
    this.bus.emit('examChanged', { phase: this.phase, kind: this.kind, step: step?.kind ?? null, text: onSign(text), distance, failed: this.failed })
    if (!step || step.kind === 'arrive') return
    // Said once from afar, and again when it is time to act.
    const range = away < 75 ? 'near' : away < 260 ? 'far' : ''
    const key = `${step.s}|${range}`
    if (!range || key === this.announced) return
    this.announced = key
    this.bus.emit('guide', `In ${distance.replace('ft', 'feet').replace('mi', 'miles')}, ${text[0].toLowerCase()}${text.slice(1)}.`)
  }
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
