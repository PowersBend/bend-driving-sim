/**
 * Silent coaching before the fact: one calm line about the next junction, and what to look at on the road.
 * Knows nothing of the screen or Three.js.
 */
import type { Cue, EventBus, TrainingKey, TrainingSettings } from '../events.ts'
import type { SignalState } from '../physics/VehiclePhysics.ts'
import { FEET } from '../rules/rules.ts'
import { lanesOf, Route, SIGNAL_LEAD, type Choice, type DrivePath, type Mark, type RoadNetwork } from '../world/laneGraph.ts'
import type { NavApproach, Point3 } from '../world/navTypes.ts'
import { leftLight, throughLight } from '../world/signalPhases.ts'
import type { Movement } from '../world/TrafficManager.ts'

/** Someone the driver may have to wait for. `now` means going ahead would cut them off. */
export interface Watched {
  body: { x: number; y: number; z: number }
  now: boolean
}

export interface CoPilotCar {
  x: number
  z: number
  heading: number
  speed: number
  signal: SignalState
}

export interface CoPilotWorld {
  network: RoadNetwork
  /** Everyone with the right of way over a driver on this approach. */
  priority(approach: NavApproach, movement: Movement): Watched[]
  /** Cyclists that a right turn would cut off. */
  riders(car: CoPilotCar): Watched[]
  walkers(walkId: string): { x: number; y: number; z: number }[]
}

export interface Trip {
  /** The set route, or null to work it out from the lane and the turn signal. */
  path: DrivePath | null
  s: number
  car: CoPilotCar
  time: number
}

/** What to draw. `id` changes when the shape does. */
export interface Sightlines {
  /** The last 100 feet before a turn. */
  zone: { id: string; path: DrivePath; from: number; to: number; signaled: boolean } | null
  watch: readonly Watched[]
  /** The driver's own lane through a turn made from two or more lanes. */
  guide: { id: string; points: readonly Point3[]; width: number } | null
}

type Turn = Extract<Mark, { kind: 'turn' }>
type Control = Extract<Mark, { kind: 'control' }>

const SETTINGS_KEY = 'bend-sim.training'
/** Cues begin this far out: 200 feet. */
export const CUE_RANGE = 200 * FEET
const WALK_RANGE = 45
const LOOK_AHEAD = 130
const THINK_MS = 200
/** Seconds to read the cue and reach for the lever, so the signal is on by 100 feet. */
const REACT = 1.3
const HALF_CAR = 2.4
/** A turn and a line this close together are one junction. */
const SAME_JUNCTION = 30
const NOTHING: Sightlines = { zone: null, watch: [], guide: null }

export class CoPilot {
  sight: Sightlines = NOTHING
  private bus: EventBus
  private world: CoPilotWorld
  private settings: TrainingSettings
  private thought = -Infinity
  private shown = ''

  constructor(bus: EventBus, world: CoPilotWorld) {
    this.bus = bus
    this.world = world
    this.settings = { cues: true, sightlines: true, ...load(), locked: false }
    bus.on('trainingToggled', (key) => this.toggle(key))
    bus.on('examChanged', ({ phase, kind }) => {
      const locked = phase === 'driving' && kind === 'exam'
      if (locked === this.settings.locked) return
      this.settings = { ...this.settings, locked }
      this.announce()
    })
  }

  /** Announces saved settings. Call once everything is listening. */
  start(): void {
    this.announce()
  }

  /** Call every frame. A null trip means nobody is driving. `now` is in milliseconds. */
  update(trip: Trip | null, now: number): void {
    const { cues, sightlines, locked } = this.settings
    if (!trip || locked || !(cues || sightlines)) {
      this.clear()
      return
    }
    if (now - this.thought < THINK_MS) return
    this.thought = now
    const { cue, sight } = advise(trip, this.world)
    this.sight = sightlines ? sight : NOTHING
    this.say(cues ? cue : null)
  }

  private toggle(key: TrainingKey): void {
    if (this.settings.locked) return
    this.settings = { ...this.settings, [key]: !this.settings[key] }
    save({ cues: this.settings.cues, sightlines: this.settings.sightlines })
    this.announce()
  }

  private announce(): void {
    this.thought = -Infinity
    this.clear()
    this.bus.emit('trainingChanged', this.settings)
  }

  private clear(): void {
    this.sight = NOTHING
    this.say(null)
  }

  private say(cue: Cue | null): void {
    const text = cue ? `${cue.tone}${cue.title}${cue.text}` : ''
    if (text === this.shown) return
    this.shown = text
    this.bus.emit('cueChanged', cue)
  }
}

/** The one thing to say, and everything to point at. */
export function advise(trip: Trip, world: CoPilotWorld): { cue: Cue | null; sight: Sightlines } {
  const { car } = trip
  const ahead = trip.path ? { path: trip.path, s: trip.s } : guessPath(world.network, car)
  if (!ahead) return { cue: null, sight: NOTHING }
  const { path, s } = ahead
  const front = s + HALF_CAR

  const turn = path.marks.find((m): m is Turn => m.kind === 'turn' && !m.slight && m.end > s + 2)
  const control = path.marks.find((m): m is Control => m.kind === 'control' && m.s > front - 0.5)
  const exit = !!turn && turn.lead < 20
  const joined = !!turn && !exit && !!control && Math.abs(turn.begin - control.s) < SAME_JUNCTION
  const toTurn = turn ? turn.begin - front : Infinity
  const toLine = control ? control.s - front : Infinity
  // The nearer of the two is the one to talk about.
  const turning = joined || toTurn < toLine ? turn! : null
  const line = joined || toLine <= toTurn ? control! : null
  const gap = Math.min(joined ? Math.max(0, Math.min(toTurn, toLine)) : Infinity, turning ? toTurn : Infinity, line ? toLine : Infinity)

  const watch: Watched[] = []
  const facts = junction(turning, line, exit, gap, trip, world, path, watch)

  // People in a crosswalk come first, unless a red light stops the car before it gets there.
  let person: Cue | null = null
  for (const mark of path.marks) {
    if (mark.kind !== 'walk' || mark.s < front - 0.5 || mark.s - front > WALK_RANGE) continue
    const people = world.walkers(mark.walk.id)
    for (const body of people) watch.push({ body, now: true })
    if (!people.length || person || (facts?.stopFirst && toLine < mark.s - front)) continue
    const right = -(people[0].x - car.x) * Math.cos(car.heading) + (people[0].z - car.z) * Math.sin(car.heading)
    const where = right > 2 ? 'on the right' : right < -2 ? 'on the left' : 'ahead'
    person = {
      tone: 'yield', title: `Pedestrian ${where}`,
      text: `Stop behind the ${mark.walk.style === 'none' ? 'corner (every corner is a crosswalk)' : 'crosswalk'} and wait until they clear your lane and the next one`,
    }
  }

  const sight: Sightlines = { zone: null, watch, guide: null }
  if (turn && !exit && toTurn > -1 && toTurn < CUE_RANGE + SIGNAL_LEAD) {
    sight.zone = {
      id: `${turn.side}:${where(path, turn.begin)}`, path, from: Math.max(0, turn.begin - SIGNAL_LEAD), to: turn.begin, signaled: car.signal === turn.side,
    }
  }
  sight.guide = laneGuide(path, turn, s, car)
  return { cue: person ?? facts?.cue ?? null, sight }
}

interface Facts {
  cue: Cue | null
  /** The car has to stop at the line whatever is beyond it. */
  stopFirst: boolean
}

function junction(turn: Turn | null, line: Control | null, exit: boolean, gap: number, trip: Trip, world: CoPilotWorld, path: DrivePath, watch: Watched[]): Facts | null {
  const { car, time } = trip
  if (!(gap > -1 && gap < CUE_RANGE)) return null
  const speed = Math.abs(car.speed)
  const feet = distance(gap)
  const cue = (title: string, parts: string[], tone: Cue['tone'] = 'plan', stopFirst = false): Facts => ({ cue: { tone, title, text: sentence(parts) }, stopFirst })

  if (turn && exit) {
    if (gap > 25) return null
    return cue('Your exit is next', [car.signal === 'right' ? 'keep the right blinker on' : 'right blinker on now', 'watch for people in the crosswalk'])
  }

  const side = turn?.side ?? 'straight'
  const parts: string[] = []
  if (turn && car.signal !== turn.side) {
    const early = SIGNAL_LEAD + Math.max(4, speed * REACT)
    parts.push(gap <= early ? `turn on your ${turn.side} blinker now` : `get ready to signal ${turn.side} at 100 ft`)
  }
  const link = line && world.network.links.get(line.ref.approach.link)
  const approach = line?.ref.approach
  if (side === 'left' && approach?.leftTurn) {
    if (approach.leftTurn.guides?.length) parts.push('stay on your side of the dashed line')
    else if (approach.leftTurn.dedicatedLane && gap > 12) parts.push(link?.lanes.some((l) => l.direction === 'both') ? 'enter the center turn bay' : 'use the left-turn lane')
  }
  if (side === 'right') {
    const riders = world.riders(car)
    watch.push(...riders)
    if (riders.length) return cue(`Right turn ${feet}`, [...parts, 'let the cyclist beside you go first'], 'yield')
    if (link?.bikeLanes[approach!.direction === 'forward' ? 'right' : 'left']) parts.push('check over your right shoulder for bikes')
  }
  const name = side === 'straight' ? '' : `${side === 'left' ? 'Left' : 'Right'} turn`
  if (!line || !approach) {
    parts.push('slow down and yield to people crossing')
    return cue(`${name} ${feet}`, parts)
  }

  const { control, plan, index } = line.ref
  const blocked = (movement: Movement) => {
    const others = world.priority(approach, movement)
    watch.push(...others)
    return others.some((o) => o.now)
  }
  const waiting = gap < 3 && speed < 0.5

  if (control.type === 'give_way') {
    if (!control.roundabout) {
      return blocked('cross') ? cue(`Yield sign ${feet}`, [...parts, 'wait: cross traffic goes first'], 'yield') : cue(`Yield sign ${feet}`, [...parts, 'slow down and look both ways'])
    }
    const lane = laneName(path, line, world.network)
    if (blocked('enterRoundabout')) return cue(`Roundabout ${feet}`, ['yield to the car coming from your left', 'then go when there is a gap'], 'yield')
    return cue(`Roundabout ${feet}`, [...(lane ? [lane] : []), 'slow down and yield to traffic from your left'])
  }

  if (!plan) {
    const title = control.allWay ? `${control.approaches.length === 4 ? '4' : 'All'}-way stop` : 'Stop sign'
    const busy = blocked('cross')
    if (waiting) {
      return busy ? cue(title, [...parts, control.allWay ? 'wait: they stopped first' : 'wait: cross traffic goes first'], 'yield', true)
        : cue(title, [...parts, 'look left, right, then left again', 'go when it is clear'], 'plan', true)
    }
    return cue(`${title} ${feet}`, [...parts, 'full stop behind the white line', control.allWay ? 'first to stop goes first' : 'then yield to cross traffic'], 'plan', true)
  }

  const light = side === 'left' ? leftLight(plan, index, time) : throughLight(plan, index, time)
  const arrow = side === 'left' && plan.approaches[index].left !== 'circular'
  if (light === 'red') {
    const title = name ? `${name}, red light` : 'Red light'
    // ORS 811.360: after a full stop, right turns, and left turns onto a one-way street.
    const legal = side === 'right' || (side === 'left' && ontoOneWay(path, turn!, world.network))
    if (!legal) return cue(title, [...parts, 'stop at the line and wait for green'], 'plan', true)
    if (blocked('turnOnRed')) return cue(title, [...parts, 'stay stopped: they have the green'], 'yield', true)
    return cue(title, [...parts, 'stop fully', side === 'left' ? 'then left on red is legal onto this one-way' : 'then you may go when it is clear'], 'plan', true)
  }
  if (light === 'yellow') {
    // About as hard as anyone should have to brake.
    const room = gap > (speed * speed) / (2 * 3.5)
    return cue('Yellow light', [...parts, room ? 'stop behind the white line' : 'too close to stop, so carry on through'], 'plan', room)
  }
  if (side === 'left') {
    if (arrow && light === 'green') return cue(`${name} ${feet}`, [...parts, 'green arrow: your turn'])
    const oncoming = control.approaches.some((a) => Math.cos(a.heading - approach.heading) < -0.7)
    if (!oncoming) return cue(`${name} ${feet}`, [...parts, 'yield to people crossing'])
    const what = arrow ? 'flashing yellow' : 'green'
    if (blocked('turnLeft')) return cue(`${name} ${feet}`, [...parts, `wait: oncoming traffic goes first on ${what}`], 'yield')
    return cue(`${name} ${feet}`, [...parts, `yield to oncoming traffic on ${what}`])
  }
  if (side === 'right') return cue(`${name} ${feet}`, [...parts, 'yield to people crossing'])
  return { cue: null, stopFirst: false }
}

/** With no set route: on along the lane, turning at the next junction if the driver is signaling. */
function guessPath(network: RoadNetwork, car: CoPilotCar): { path: Route; s: number } | null {
  const found = network.locate(car.x, car.z, car.heading, 5)
  if (!found) return null
  let turned = false
  const straightest = (exits: Choice[]) => exits.reduce<Choice | null>((best, e) => (!best || Math.abs(e.bend) < Math.abs(best.bend) ? e : best), null)
  const path = new Route(network, found.leg, found.lane, found.s, (from, exits) => {
    // Once in a roundabout there is no telling which way out she wants.
    if (from.link.roundabout) return null
    const wanted = turned || car.signal === 'off' ? undefined : exits.find((e) => e.side === car.signal && !e.link.roundabout)
    if (wanted) turned = true
    return wanted ?? straightest(exits)
  })
  path.extend(LOOK_AHEAD)
  return { path, s: 0 }
}

const spot = { x: 0, y: 0, z: 0, heading: 0 }

function where(path: DrivePath, s: number): string {
  path.sample(s, spot)
  return `${Math.round(spot.x)},${Math.round(spot.z)}`
}

function ontoOneWay(path: DrivePath, turn: Turn, network: RoadNetwork): boolean {
  path.sample(Math.min(turn.end + 5, path.end), spot)
  return !!network.locate(spot.x, spot.z, spot.heading, 4)?.leg.link.oneway
}

/** Which lane the route takes into a roundabout, where there is a choice. */
function laneName(path: DrivePath, line: Control, network: RoadNetwork): string {
  path.sample(line.s - 3, spot)
  const found = network.locate(spot.x, spot.z, spot.heading, 4)
  if (!found) return ''
  const count = lanesOf(found.leg).length
  if (count < 2) return ''
  return found.lane === 0 ? 'use the left lane' : found.lane === count - 1 ? 'use the right lane' : ''
}

function laneGuide(path: DrivePath, turn: Turn | undefined, s: number, car: CoPilotCar): Sightlines['guide'] {
  if (!turn || turn.side !== 'left' || turn.begin - s > CUE_RANGE) return null
  const mark = path.marks.find((m): m is Control => m.kind === 'control' && Math.abs(m.s - turn.begin) < SAME_JUNCTION && !!m.ref.approach.leftTurn?.guides?.length)
  const guides = mark?.ref.approach.leftTurn?.guides
  if (!mark || !guides) return null
  // The lane she lines up with; once past the line, the one nearest to her.
  const { heading } = mark.ref.approach
  const beside = (g: readonly Point3[]) => s < mark.s
    ? Math.abs((g[0][0] - car.x) * Math.cos(heading) - (g[0][2] - car.z) * Math.sin(heading))
    : Math.min(...g.map(([x, , z]) => Math.hypot(x - car.x, z - car.z)))
  const lane = guides.reduce((best, g, i) => (beside(g) < beside(guides[best]) ? i : best), 0)
  const width = Math.hypot(guides[1][0][0] - guides[0][0][0], guides[1][0][2] - guides[0][0][2])
  return { id: `${mark.ref.approach.id}:${lane}`, points: guides[lane], width }
}

const distance = (meters: number) => {
  const feet = Math.round(Math.max(0, meters) / FEET / 25) * 25
  return feet < 25 ? 'here' : `in ${feet} ft`
}

const sentence = (parts: string[]) => {
  const text = parts.join(', ')
  return text ? text[0].toUpperCase() + text.slice(1) : ''
}

// Storage can be blocked, for example in private windows. Choices then last until the page closes.
function load(): Partial<TrainingSettings> | null {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<TrainingSettings> | null
  } catch {
    return null
  }
}

function save(value: Partial<TrainingSettings>): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(value))
  } catch {
    // Not saved; see above.
  }
}
