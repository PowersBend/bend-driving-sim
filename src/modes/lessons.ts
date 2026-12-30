/** The tutorial course: where each lesson happens, who is on the road, and what it teaches. */
import type { PinKind } from '../events.ts'
import {
  follow, lanesOf, lengthOf, projectOn, Route, routeAlong, upstream, type Go, type Leg, type RoadNetwork,
} from '../world/laneGraph.ts'
import type { StagedWalker } from '../world/PedestrianManager.ts'
import { leftLight, throughLight } from '../world/signalPhases.ts'
import type { StagedVehicle } from '../world/TrafficManager.ts'
import type { Placed } from './planPath.ts'

export interface Hazard {
  /** The tag of a staged vehicle or walker. */
  tag: string
  /** Said when the learner spots it. */
  why: string
}

export interface Lesson {
  id: number
  tier: 1 | 2
  title: string
  place: string
  goal: string
  law: string
  /** Where the car starts: the middle of its lane in the nav files. A test keeps this true after a rebake. */
  start: { x: number; z: number; heading: number }
  /** The approach the lesson starts on, and how many meters before its stop line. */
  approach: string
  back: number
  go: readonly Go[]
  /** Meters from the start to the flag. */
  length: number
  chips: readonly PinKind[]
  hint: string
  /** What to watch for once traffic starts. */
  watch: string
  /** Pins the lesson is about. Leaving one out is explained on the card. */
  key: readonly PinKind[]
  /** Starts the clock this many seconds before a light at the start approach turns. */
  light?: { to: 'green' | 'flashing_yellow'; lead: number }
  /** Seconds traffic has already been moving when the lesson begins, so the scene is mid-flow. */
  roll?: number
  cars: StagedVehicle[]
  walkers: StagedWalker[]
  hazards: Hazard[]
  /** The idea to take away. */
  lesson: string
}

const OLNEY = 'stop:38559908'
const COLORADO = 'traffic_signals:38481535'
const FRANKLIN = 'traffic_signals:38514448'
const BROOKSWOOD = 'give_way:7658008605:0'
const REED_EAST = 'give_way:3285271738:0'
const REED_WEST = 'give_way:7662881738:0'
const BOND_FRANKLIN = 'traffic_signals:38471830'
const BOND_OREGON = 'traffic_signals:38487303'

export const LESSONS: readonly Lesson[] = [
  {
    id: 1, tier: 1, title: 'All-Way Stop', place: 'NE 4th St & NE Olney Ave',
    goal: 'Go straight across, in turn.', law: 'ORS 811.260(15)',
    start: { x: 955.8, z: -1993.2, heading: 1.57 },
    approach: `${OLNEY}:0`, back: 50, go: ['straight'], length: 85,
    chips: ['fullStop', 'yield', 'mirrors'],
    hint: 'Pin a Full Stop at the white line.',
    watch: 'First to stop goes first. Let the car that stopped before you go, then press GO!',
    key: ['fullStop'],
    cars: [
      { tag: 'first', kind: 'wagon', approach: `${OLNEY}:1`, back: 36, go: ['straight'], speed: 4 },
      { tag: 'second', kind: 'pickup', approach: `${OLNEY}:1`, back: 45, go: ['straight'], speed: 5 },
      { tag: 'third', kind: 'sedan', approach: `${OLNEY}:2`, back: 48, go: ['straight'], speed: 5 },
    ],
    walkers: [],
    hazards: [
      { tag: 'first', why: 'Good eye! This car will reach its line before you, so it goes first.' },
      { tag: 'second', why: 'Good eye! It has to wait its turn: it will stop at the line after you do.' },
    ],
    lesson: 'At an all-way stop, the first to stop goes first. If two stop together, the driver on the right goes first.',
  },
  {
    id: 2, tier: 1, title: '100-Foot Signal & Bike Lane', place: 'NW Colorado Ave & NW Bond St',
    goal: 'Turn right without cutting off the cyclist.', law: 'ORS 811.335 & 811.050',
    start: { x: -170.2, z: -593.8, heading: -1.56 },
    approach: `${COLORADO}:0`, back: 58, go: ['right'], length: 95,
    chips: ['signalRight', 'bikeLane', 'fullStop'],
    hint: 'Pin Signal Right in the gold stretch, then Check Bike Lane just before the turn.',
    watch: 'Riders in the bike lane go first. When the lane beside you is clear, press GO!',
    key: ['signalRight', 'bikeLane'],
    light: { to: 'green', lead: 1 },
    cars: [
      { tag: 'rider', kind: 'cyclist', approach: `${COLORADO}:0`, back: 62, go: ['straight'], speed: 5 },
      { tag: 'rider2', kind: 'cyclist', approach: `${COLORADO}:0`, back: 74, go: ['straight'], speed: 5 },
    ],
    walkers: [],
    hazards: [
      { tag: 'rider', why: 'Good eye! They are in your blind spot, and you will turn right across their lane.' },
      { tag: 'rider2', why: 'Good eye! There is often a second rider behind the first.' },
    ],
    lesson: 'Signal at least 100 feet before you turn. Then look over your right shoulder, because the bike lane goes first.',
  },
  {
    id: 3, tier: 1, title: 'Flashing Yellow Left Arrow', place: 'NE 3rd St & NE Franklin Ave',
    goal: 'Turn left through a gap in oncoming traffic.', law: 'ORS 811.260(13)',
    start: { x: 884.1, z: -921.8, heading: -3.13 },
    approach: `${FRANKLIN}:3`, back: 58, go: ['left'], length: 100,
    chips: ['signalLeft', 'yield', 'fullStop'],
    hint: 'Pin Signal Left in the gold stretch, then Yield at the line.',
    watch: 'Flashing yellow means you may turn, but oncoming cars go first. Wait for a big gap, then press GO!',
    key: ['signalLeft', 'yield'],
    light: { to: 'flashing_yellow', lead: 5 },
    cars: [
      { tag: 'oncoming', kind: 'sedan', approach: `${FRANKLIN}:0`, back: 1, lane: 0, go: ['straight'], speed: 0 },
      { tag: 'oncoming2', kind: 'pickup', approach: `${FRANKLIN}:0`, back: 1, lane: 1, go: ['straight'], speed: 0 },
      { tag: '', kind: 'wagon', approach: `${FRANKLIN}:0`, back: 9, lane: 0, go: ['straight'], speed: 0 },
      { tag: '', kind: 'van', approach: `${FRANKLIN}:0`, back: 60, lane: 1, at: 5, go: ['straight'] },
      { tag: '', kind: 'sedan', approach: `${FRANKLIN}:0`, back: 95, lane: 0, at: 5, go: ['straight'] },
    ],
    walkers: [],
    hazards: [
      { tag: 'oncoming', why: 'Good eye! It is coming straight at you and has the right of way.' },
      { tag: 'oncoming2', why: 'Good eye! There are two oncoming lanes. Check that both are clear.' },
    ],
    lesson: 'A flashing yellow arrow lets you turn, but oncoming traffic always goes first. A safe gap is about five seconds or more.',
  },
  {
    id: 4, tier: 1, title: 'Two-Lane Roundabout', place: 'Reed Market Rd & Bond St',
    goal: 'Go around to Reed Market Road, the second exit.', law: 'ORS 811.260(16) & 811.400',
    start: { x: -193.8, z: 755.0, heading: -1.84 },
    approach: REED_EAST, back: 48, go: [2], length: 128,
    chips: ['yield', 'signalRight', 'mirrors'],
    hint: 'Pin Yield at the entry, then Signal Right just after you pass the Bond Street exit.',
    watch: 'Everyone already in the circle goes first, in both lanes. When it is clear, press GO!',
    key: ['yield', 'signalRight'],
    roll: 4.5,
    cars: [
      { tag: 'circle', kind: 'wagon', approach: BROOKSWOOD, back: 14, lane: 1, go: [3], speed: 6 },
      { tag: 'circle2', kind: 'sedan', approach: BROOKSWOOD, back: 34, lane: 0, go: [3], speed: 8 },
      { tag: '', kind: 'pickup', approach: BROOKSWOOD, back: 58, lane: 1, at: 2, go: [2], speed: 9 },
      { tag: '', kind: 'sedan', approach: BROOKSWOOD, back: 80, lane: 0, at: 4, go: [3], speed: 9 },
      { tag: '', kind: 'van', approach: BROOKSWOOD, back: 85, lane: 1, at: 7.5, go: [3], speed: 9 },
      { tag: '', kind: 'wagon', approach: REED_WEST, back: 30, lane: 1, at: 1, go: [1], speed: 7 },
    ],
    walkers: [],
    hazards: [
      { tag: 'circle', why: 'Good eye! It enters before you and will come around from your left.' },
      { tag: 'circle2', why: 'Good eye! It is close behind the first one, so the gap between them is too small.' },
    ],
    lesson: 'Yield to both lanes of the circle. Then signal right as you pass the exit before yours.',
  },
  {
    id: 5, tier: 1, title: 'Pedestrian in the Crosswalk', place: 'NW Bond St, downtown',
    goal: 'Let people cross, then carry on.', law: 'ORS 811.028',
    start: { x: 7.0, z: -1217.2, heading: 2.47 },
    approach: `${BOND_OREGON}:2`, back: 137, go: ['straight'], length: 82,
    chips: ['yield', 'fullStop', 'mirrors'],
    hint: 'Pin Yield (or Full Stop) just before the crosswalk.',
    watch: 'Wait until people clear your lane and the lane beside it. Then press GO!',
    key: ['yield'],
    cars: [],
    walkers: [
      { tag: 'walker', walk: 'crosswalk:12089659218', from: 1, after: 3 },
      { tag: 'walker2', walk: 'crosswalk:12089659218', from: -1, after: 6 },
    ],
    hazards: [
      { tag: 'walker', why: 'Good eye! Someone at the curb by a crosswalk is about to step out.' },
      { tag: 'walker2', why: 'Good eye! Always check both sides of the street.' },
    ],
    lesson: 'Stop, and stay stopped, until everyone has cleared your lane and the lane next to it.',
  },
  {
    id: 6, tier: 2, title: 'Downtown Chain', place: 'Franklin Ave → Bond St → Oregon Ave',
    goal: 'Left onto Bond, past the crosswalk, then right onto Oregon.', law: 'ORS 811.335, 811.260 & 811.028',
    start: { x: -90.9, z: -1197.5, heading: 0.91 },
    approach: `${BOND_FRANKLIN}:0`, back: 50, go: ['left', 'right'], length: 315,
    chips: ['signalLeft', 'signalRight', 'fullStop', 'yield', 'bikeLane', 'mirrors'],
    hint: 'Plan every step: signal and yield for the left, yield at the crosswalk, then signal for the right.',
    watch: 'The car waits at each Yield or Stop you pinned. Use Pause any time you need a moment.',
    key: ['signalLeft', 'yield', 'signalRight'],
    light: { to: 'green', lead: 4 },
    cars: [
      { tag: 'oncoming', kind: 'sedan', approach: `${BOND_FRANKLIN}:1`, back: 1, go: ['straight'], speed: 0 },
      { tag: '', kind: 'wagon', approach: `${BOND_FRANKLIN}:1`, back: 48, at: 3, go: ['straight'] },
    ],
    walkers: [
      { tag: 'walker', walk: 'crosswalk:12089659218', from: 1, after: 30 },
      { tag: 'walker2', walk: 'crosswalk:12820790199', from: -1, after: 26 },
    ],
    hazards: [
      { tag: 'oncoming', why: 'Good eye! It is waiting for the same green, and goes before your left turn.' },
      { tag: 'walker', why: 'Good eye! They will be crossing Bond about when you get there.' },
    ],
    lesson: 'One intersection at a time: finish each step, then look for the next.',
  },
]

export interface Scene {
  start: Placed
  goal: { x: number; y: number; z: number; heading: number }
  /** The way through that the lesson has in mind. */
  route: Route
  /** What the camera should show: the whole way from the car to the flag. */
  spots: { x: number; z: number }[]
}

const legOf = (network: RoadNetwork, approach: string): Leg | undefined => {
  for (const leg of network.legs()) if (network.control(leg)?.approach.id === approach) return leg
  return undefined
}

/** Works out where a lesson starts and ends. Null until the map around it has loaded. */
export function sceneFor(network: RoadNetwork, lesson: Lesson): Scene | null {
  const leg = legOf(network, lesson.approach)
  if (!leg) return null
  const points = lanesOf(leg)[0].points
  const [x, , z] = network.control(leg)!.approach.stopLine.center
  const total = lengthOf(points)
  const tail = total - projectOn(points, x, z).s
  const legs = upstream(network, leg, lesson.back + tail + 5)
  const run = legs.reduce((sum, l) => sum + lengthOf(lanesOf(l)[0].points), 0)
  const lanes = lanesOf(legs[0]).length
  const lane = lesson.go[0] === 'left' ? 0 : lanes - 1
  const route = routeAlong(network, legs, lane, Math.max(0, run - tail - lesson.back), follow(network, lesson.go))
  route.extend(lesson.length + 60)
  if (route.end < lesson.length) return null
  const spot = () => ({ x: 0, y: 0, z: 0, heading: 0 })
  const start = spot()
  const goal = spot()
  route.sample(0, start)
  route.sample(lesson.length, goal)
  const p = spot()
  const spots: Scene['spots'] = []
  for (let s = 0; s <= lesson.length; s += 5) {
    route.sample(s, p)
    spots.push({ x: p.x, z: p.z })
  }
  spots.push({ x: goal.x, z: goal.z })
  return { start, goal, route, spots }
}

/** The first clock time from `from` on at which the lesson's light is where it should be. */
export function clockFor(network: RoadNetwork, lesson: Lesson, from: number): number {
  const { light } = lesson
  const leg = light && legOf(network, lesson.approach)
  const ref = leg && network.control(leg)
  if (!light || !ref?.plan) return from
  const { plan, index } = ref
  const showing = (t: number) => (light.to === 'green' ? throughLight(plan, index, t) : leftLight(plan, index, t)) === light.to
  for (let t = from + light.lead; t < from + light.lead + 2 * plan.cycle; t += 0.1) {
    if (showing(t) && !showing(t - 0.1)) return t - light.lead
  }
  return from
}
