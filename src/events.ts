import type { ControlMode } from './controls/types.ts'
import type { Gear, SignalState } from './physics/VehiclePhysics.ts'

/** One-shot driver commands, shared by keys, paddles, touch and HUD buttons. */
export type Action =
  | 'signalLeft'
  | 'signalRight'
  | 'rewind'
  | 'toggleCamera'
  | 'toggleLookLock'
  | 'toggleGear'
  | 'toggleDebugHud'
  | 'toggleMap'
  | 'ghostDemo'

export interface Telemetry {
  speedMph: number
  /** Road-wheel angle in degrees; positive is right. */
  steerDeg: number
  steeringWheelDeg: number
  signal: SignalState
  signalLit: boolean
  gear: Gear
  gamepadStatus: string
}

/** A spot on a road, facing its direction of travel. */
export interface SpawnPoint {
  x: number
  y: number
  z: number
  heading: number
}

/** The map opening or closing, with where the car is on it. */
export interface MapView {
  open: boolean
  x: number
  z: number
  heading: number
}

export type ScoreTier = 'gold' | 'green' | 'yellow' | 'red'
export type ScoreRule = 'turnSignal' | 'laneChange' | 'stopSign' | 'redLight' | 'roundabout' | 'flashingYellow' | 'crosswalk'

/** One graded maneuver. */
export interface ScoreEvent {
  rule: ScoreRule
  tier: ScoreTier
  percent: number
  title: string
  /** A calm coaching line, written to be read aloud. */
  message: string
  /** The Oregon law behind the rule. */
  citation: string
  /** What was measured, such as "105 ft". Empty if there is nothing to show. */
  measured: string
  /** Average of every score so far, this one included. */
  average: number
  count: number
}

export type TrafficDensity = 'off' | 'light' | 'rush'

export interface FeedbackSettings {
  sound: boolean
  voice: boolean
}

interface EventMap {
  action: Action
  /** The driver picked a control mode. */
  modeSelected: ControlMode
  /** The active control mode changed, by choice or by detection. */
  modeChanged: ControlMode
  telemetry: Telemetry
  mapChanged: MapView
  spawnRequested: SpawnPoint
  score: ScoreEvent
  /** Rewinding took back scores from the rewound seconds. */
  scoresRewound: { removed: number; average: number; count: number }
  /** The driver switched sound or voice on or off. */
  feedbackToggled: keyof FeedbackSettings
  feedbackChanged: FeedbackSettings
  mascotUnlocked: void
  /** The car touched a building, this fast into the wall (m/s). */
  bumped: number
  /** The driver picked how busy the streets are. */
  densitySelected: TrafficDensity
  densityChanged: TrafficDensity
  /** The ghost instructor started or finished a demonstration. */
  demoChanged: boolean
  /** A line from the ghost instructor, shown and read aloud. */
  coach: string
}

type Handler<K extends keyof EventMap> = (payload: EventMap[K]) => void

export class EventBus {
  private handlers: { [K in keyof EventMap]: Set<Handler<K>> } = {
    action: new Set(),
    modeSelected: new Set(),
    modeChanged: new Set(),
    telemetry: new Set(),
    mapChanged: new Set(),
    spawnRequested: new Set(),
    score: new Set(),
    scoresRewound: new Set(),
    feedbackToggled: new Set(),
    feedbackChanged: new Set(),
    mascotUnlocked: new Set(),
    bumped: new Set(),
    densitySelected: new Set(),
    densityChanged: new Set(),
    demoChanged: new Set(),
    coach: new Set(),
  }

  on<K extends keyof EventMap>(event: K, handler: Handler<K>): void {
    this.handlers[event].add(handler)
  }

  emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void {
    for (const handler of this.handlers[event]) handler(payload)
  }
}
