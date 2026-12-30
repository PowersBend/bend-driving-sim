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
    goal: 'Stop at the white line, wait for your turn, then drive straight across.', law: 'ORS 811.260(15)',
    start: { x: 967.8, z: -1993.2, heading: 1.57 },
    approach: `${OLNEY}:0`, back: 38, go: ['straight'], length: 83,
    chips: ['fullStop', 'yield', 'mirrors'],
    hint: 'Tap Full Stop, then tap your path at the white line. When you are ready, press Start Traffic.',
    watch: 'Whoever stops first goes first. Let the car that got here before you go, then press GO!',
    key: ['fullStop'],
    cars: [
      { tag: 'first', kind: 'wagon', approach: `${OLNEY}:1`, back: 24, go: ['straight'], speed: 4 },
      { tag: 'second', kind: 'pickup', approach: `${OLNEY}:1`, back: 33, go: ['straight'], speed: 5 },
      { tag: 'third', kind: 'sedan', approach: `${OLNEY}:2`, back: 36, go: ['straight'], speed: 5 },
    ],
    walkers: [],
    hazards: [
      { tag: 'first', why: 'Good eye! This car will stop before you do, so it goes first.' },
      { tag: 'second', why: 'Good eye! This car will stop after you do, so you go before it.' },
    ],
    lesson: 'At an all-way stop, whoever stops first goes first. If two cars stop at the same time, the one on the right goes first.',
  },
  {
    id: 2, tier: 1, title: '100-Foot Signal & Bike Lane', place: 'NW Colorado Ave & NW Bond St',
    goal: 'Signal early, let the bikes go by, then turn right.', law: 'ORS 811.335 & 811.050',
    start: { x: -190.2, z: -593.7, heading: -1.56 },
    approach: `${COLORADO}:0`, back: 38, go: ['right'], length: 78,
    chips: ['signalRight', 'bikeLane', 'fullStop'],
    hint: 'Put Signal Right on the gold part of your path. Then put Check Bike Lane just before the turn, and press Start Traffic.',
    watch: 'Bikes going straight go before you turn. Wait until the bike lane next to you is empty, then press GO!',
    key: ['signalRight', 'bikeLane'],
    light: { to: 'green', lead: 1 },
    cars: [
      { tag: 'rider', kind: 'cyclist', approach: `${COLORADO}:0`, back: 42, go: ['straight'], speed: 5 },
      { tag: 'rider2', kind: 'cyclist', approach: `${COLORADO}:0`, back: 54, go: ['straight'], speed: 5 },
    ],
    walkers: [],
    hazards: [
      { tag: 'rider', why: 'Good eye! This rider is in your blind spot, and your turn crosses the bike lane.' },
      { tag: 'rider2', why: 'Good eye! Where there is one bike, there is often another right behind it.' },
    ],
    lesson: 'Turn your signal on at least 100 feet before you turn. Then look over your right shoulder and let any bikes go first.',
  },
  {
    id: 3, tier: 1, title: 'Flashing Yellow Left Arrow', place: 'NE 3rd St & NE Franklin Ave',
    goal: 'Wait for a big gap in the cars coming toward you, then turn left.', law: 'ORS 811.260(13)',
    start: { x: 883.9, z: -941.8, heading: -3.13 },
    approach: `${FRANKLIN}:3`, back: 38, go: ['left'], length: 90,
    chips: ['signalLeft', 'yield', 'fullStop'],
    hint: 'Put Signal Left on the gold part of your path. Then put Yield at the white line, and press Start Traffic.',
    watch: 'A flashing yellow arrow means you can turn, but cars coming toward you go first. Wait for a big gap, then press GO!',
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
      { tag: 'oncoming', why: 'Good eye! This car is coming toward you, and it goes first.' },
      { tag: 'oncoming2', why: 'Good eye! Cars are coming in two lanes. Make sure both are clear before you turn.' },
    ],
    lesson: 'On a flashing yellow arrow you can turn left, but cars coming toward you always go first. Wait for a gap of at least five seconds.',
  },
  {
    id: 4, tier: 1, title: 'Two-Lane Roundabout', place: 'Reed Market Rd & Bond St',
    goal: 'Wait for a gap, enter the circle, and leave at the second exit.', law: 'ORS 811.260(16) & 811.400',
    start: { x: -203.2, z: 751.7, heading: -1.97 },
    approach: REED_EAST, back: 38, go: [2], length: 115,
    chips: ['yield', 'signalRight', 'mirrors'],
    hint: 'Put Yield where you enter the circle. Put Signal Right just after the first exit (Bond Street), then press Start Traffic.',
    watch: 'Cars already in the circle go first. Look left, wait until both lanes are clear, then press GO!',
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
      { tag: 'circle', why: 'Good eye! This car gets into the circle before you and will come from your left.' },
      { tag: 'circle2', why: 'Good eye! This car is close behind the first one, so there is not enough room to go between them.' },
    ],
    lesson: 'Let cars in both lanes of the circle go first. After you pass the exit before yours, signal right to show you are leaving.',
  },
  {
    id: 5, tier: 1, title: 'Pedestrian in the Crosswalk', place: 'NW Bond St, downtown',
    goal: 'Stop for the people crossing the street, then keep going straight.', law: 'ORS 811.028',
    start: { x: 12.0, z: -1223.5, heading: 2.47 },
    approach: `${BOND_OREGON}:2`, back: 129, go: ['straight'], length: 63,
    chips: ['yield', 'fullStop', 'mirrors'],
    hint: 'Put Yield or Full Stop just before the second crosswalk, where people are waiting. Then press Start Traffic.',
    watch: 'Wait until nobody is in your lane or the lane next to it. Then press GO!',
    key: ['yield'],
    cars: [],
    walkers: [
      { tag: 'walker', walk: 'crosswalk:12089659218', from: 1, after: 3 },
      { tag: 'walker2', walk: 'crosswalk:12089659218', from: -1, after: 6 },
    ],
    hazards: [
      { tag: 'walker', why: 'Good eye! This person is waiting at the crosswalk and is about to step out.' },
      { tag: 'walker2', why: 'Good eye! Someone is crossing from the other side too. Always check both sides.' },
    ],
    lesson: 'Stop for people in the crosswalk. Stay stopped until they are out of your lane and the lane next to it.',
  },
  {
    id: 6, tier: 2, title: 'Downtown Chain', place: 'Franklin Ave → Bond St → Oregon Ave',
    goal: 'Turn left onto Bond, stop for people crossing, then turn right onto Oregon.', law: 'ORS 811.335, 811.260 & 811.028',
    start: { x: -81.4, z: -1190.1, heading: 0.90 },
    approach: `${BOND_FRANKLIN}:0`, back: 38, go: ['left', 'right'], length: 302,
    chips: ['signalLeft', 'signalRight', 'fullStop', 'yield', 'bikeLane', 'mirrors'],
    hint: 'Go one step at a time. Left turn: Signal Left, then Yield. Crosswalks: Yield. Right turn: Signal Right, then Check Bike Lane.',
    watch: 'Your car waits at each Yield, Full Stop or bike check. When it is clear, press GO! Press Pause if you need time to think.',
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
      { tag: 'oncoming', why: 'Good eye! This car gets a green light when you do, and it goes before your left turn.' },
      { tag: 'walker', why: 'Good eye! This person will be crossing Bond Street about when you get there.' },
    ],
    lesson: 'Take it one step at a time. Finish one turn or crosswalk, then look ahead for the next.',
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
