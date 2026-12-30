/** Mode 2's drives as data. Each is a list of goals that `planExam` finds the shortest way through. */
import type { StagedVehicle } from '../world/TrafficManager.ts'

/** Something a route must do before it moves on to the next goal. */
export type Goal =
  /** Go through this control, from one side of it if given, or through any mapped stop sign. */
  | { kind: 'pass'; control: string; approach?: string }
  | { kind: 'stop' }
  | { kind: 'turn'; side: 'left' | 'right'; control?: string; street?: RegExp; arrow?: boolean }
  /** Into a roundabout (near a place, if given), around past at least one way out, and out. */
  | { kind: 'enter'; near?: { x: number; z: number } }
  | { kind: 'around' }
  | { kind: 'leave' }

/** Someone who always turns up on a mission, so it teaches what it promises. */
export type Extra =
  /** Crosses at the first crosswalk without a signal. */
  | { kind: 'walker' }
  /** Rides in the bike lane beside the approach to a right turn. */
  | { kind: 'rider'; approach: string; go: StagedVehicle['go'] }

export interface Mission {
  id: number
  title: string
  focus: string
  about: string
  minutes: string
  /** The Road Test runs with no cues, no highlights and no verdicts until the end. */
  test: boolean
  start: { x: number; z: number; heading: number }
  goals: readonly Goal[]
  /** Start the clock so that the first light has just changed to this as the car arrives. */
  firstLight?: 'red' | 'flashing_yellow'
  extras?: readonly Extra[]
}

/** Around a roundabout past at least one way out. */
const around = (near?: { x: number; z: number }, exits = 1): Goal[] => [
  { kind: 'enter', near }, ...Array.from({ length: exits }, (): Goal => ({ kind: 'around' })), { kind: 'leave' }]
const left = (control: string): Goal => ({ kind: 'turn', side: 'left', control: `traffic_signals:${control}` })
const right = (control: string): Goal => ({ kind: 'turn', side: 'right', control: `traffic_signals:${control}` })
const REED_MARKET_BOND = { x: -252, z: 731 }
const REED_MARKET_WEST = { x: -660, z: 722 }
/** NE 15th Street and Highway 20: the one mapped left turn made from two lanes at once. */
const DUAL_LEFT = 'traffic_signals:4132081121'

export const MISSIONS: readonly Mission[] = [
  {
    id: 1, title: 'The Coffee Run', focus: 'Downtown one-ways & crosswalks', minutes: '4 min', test: false,
    about: 'Bond and Wall, people crossing, and Oregon\'s left turn on red onto a one-way street.',
    start: { x: 40, z: -1381, heading: 0.9 }, firstLight: 'red', extras: [{ kind: 'walker' }],
    goals: [left('38487303'), left('492913979'), left('38477475'), left('38258172'), left('38471830'), right('38487303')],
  },
  {
    id: 2, title: '3rd Street Rush', focus: 'Center turn bay, flashing arrows & a dual left', minutes: '5-6 min', test: false,
    about: 'A flashing yellow left from 3rd, then two left-turn lanes side by side at 15th and Highway 20.',
    start: { x: 882, z: -1105, heading: 0 }, firstLight: 'flashing_yellow',
    goals: [left('38514448'), { kind: 'pass', control: DUAL_LEFT, approach: `${DUAL_LEFT}:1` }, { kind: 'turn', side: 'left' }],
  },
  {
    id: 3, title: 'The Reed Market Roundabout Challenge', focus: 'Yielding in, lane choice & exit signals', minutes: '3-4 min', test: false,
    about: 'Four times through the roundabouts on Reed Market Road, taking a different way out.',
    start: { x: -30, z: 800, heading: -Math.PI / 2 },
    goals: [...around(REED_MARKET_BOND), ...around(REED_MARKET_WEST, 2), ...around(REED_MARKET_BOND), ...around()],
  },
  {
    id: 4, title: 'Bike-Lane & Neighborhood Safety', focus: '4-way stops, shoulder checks & cyclists', minutes: '3-4 min', test: false,
    about: 'The 4-way stop at 4th and Olney, then right turns across the bike lane on 8th Street.',
    start: { x: 882, z: -1800, heading: Math.PI }, extras: [{ kind: 'rider', approach: 'traffic_signals:38561954:3', go: ['straight'] }],
    goals: [right('38506956'), { kind: 'pass', control: 'stop:38559908' }, right('38538476'), right('38561954')],
  },
  {
    id: 5, title: 'The Bend DMV Road Test', focus: 'Capstone checkride', minutes: '5-6 min', test: true,
    about: 'A bit of everything with cues and highlights off. Earn your Oregon DMV Report Card.',
    start: { x: 1022, z: -1900, heading: Math.PI },
    goals: [{ kind: 'stop' }, { kind: 'turn', side: 'left', street: /\b3rd St/, arrow: true }, ...around()],
  },
]
