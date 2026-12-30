import type { ControlMode } from './controls/types.ts'
import type { ExamView, ReportCard } from './modes/ExamRoute.ts'
import type { CourseView } from './modes/TutorialCourse.ts'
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
  | 'togglePlanner'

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
export type ScoreRule = 'turnSignal' | 'laneChange' | 'stopSign' | 'redLight' | 'roundabout' | 'flashingYellow' | 'crosswalk' | 'bikeLane' | 'turnLane'

/** One graded maneuver. */
export interface ScoreEvent {
  rule: ScoreRule
  tier: ScoreTier
  percent: number
  title: string
  /** A calm coaching line. */
  message: string
  /** The Oregon law behind the rule. */
  citation: string
  /** What was measured, such as "105 ft". Empty if there is nothing to show. */
  measured: string
  /** Average of every score so far, this one included. */
  average: number
  count: number
  /** Where the car was. */
  x: number
  z: number
}

export type TrafficDensity = 'off' | 'light' | 'rush'

export interface FeedbackSettings {
  sound: boolean
}

/** The silent training aids. */
export type TrainingKey = 'cues' | 'sightlines'
export interface TrainingSettings {
  cues: boolean
  sightlines: boolean
  /** Both are off and stay off, for the Road Test. */
  locked: boolean
}

/** What to do next, before it is time to do it. */
export interface Cue {
  /** 'yield' when someone else goes first right now. */
  tone: 'plan' | 'yield'
  title: string
  text: string
}

export type PinKind = 'signalLeft' | 'signalRight' | 'fullStop' | 'yield' | 'mirrors' | 'bikeLane'

/** An action the learner pinned to her planned route. */
export interface PlanPin {
  id: number
  kind: PinKind
  /** Meters along the plan where the front bumper should be. */
  s: number
  x: number
  y: number
  z: number
  heading: number
  /** How well it is placed while planning, or how well it was done while driving. Null if not judged. */
  tier: ScoreTier | null
  /** Short enough to float beside the pin, such as "108 ft". */
  label: string
  note: string
  /** The ghost has carried it out. */
  lit: boolean
}

/** Something the law asks for that has no pin. */
export interface MissingPin {
  kind: PinKind
  x: number
  y: number
  z: number
}

/** 'driving' means her plan is on the road and being graded. 'running' means a lesson is playing it out. */
export type PlannerPhase = 'off' | 'planning' | 'preview' | 'running' | 'driving'

export interface PlannerView {
  phase: PlannerPhase
  hasRoute: boolean
  /** The chip waiting to be placed. */
  armed: PinKind | null
  selected: number | null
  pins: readonly PlanPin[]
  missing: readonly MissingPin[]
  tip: string
  /** The pins on offer, and whether this is a lesson rather than a free sketch. */
  chips: readonly PinKind[]
  lesson: boolean
}

export type PlannerCommand =
  | { type: 'arm'; kind: PinKind }
  /** A chip dragged over the view, in client pixels. */
  | { type: 'dragChip' | 'dropChip'; kind: PinKind; x: number; y: number }
  | { type: 'clear' | 'remove' | 'preview' | 'drive' }

/** One planned action, graded against how it was driven. Separate from the Oregon scores. */
export interface PlanStep {
  tier: ScoreTier
  percent: number
  title: string
  detail: string
}

/** What the learner is doing: lessons seen from above, the guided route or exam, or just driving. */
export type GameMode = 'tutorials' | 'exam' | 'free'

export type CourseCommand =
  | { type: 'start'; id: number }
  | { type: 'menu' | 'exit' | 'retry' | 'next' | 'startTraffic' | 'go' | 'pause' | 'driveIt' | 'sketch' }

export type ExamCommand =
  | { type: 'start'; id: number }
  | { type: 'replay'; index: number }
  | { type: 'finish' | 'endReplay' | 'close' | 'again' }

export interface EventMap {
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
  /** The driver switched the sound on or off. */
  feedbackToggled: keyof FeedbackSettings
  feedbackChanged: FeedbackSettings
  trainingToggled: TrainingKey
  trainingChanged: TrainingSettings
  cueChanged: Cue | null
  mascotUnlocked: void
  /** The car touched a building, this fast into the wall (m/s). */
  bumped: number
  /** The driver picked how busy the streets are. */
  densitySelected: TrafficDensity
  densityChanged: TrafficDensity
  /** The ghost instructor started or finished a demonstration. */
  demoChanged: boolean
  /** A line from the ghost instructor, shown on screen. */
  coach: string
  plannerChanged: PlannerView
  plannerCommand: PlannerCommand
  planStep: PlanStep
  gameModeSelected: GameMode
  gameModeChanged: GameMode
  courseChanged: CourseView
  courseCommand: CourseCommand
  /** The freeform sketch tool was switched on or off. */
  freeformChanged: boolean
  examChanged: ExamView
  examCommand: ExamCommand
  reportReady: ReportCard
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
    trainingToggled: new Set(),
    trainingChanged: new Set(),
    cueChanged: new Set(),
    mascotUnlocked: new Set(),
    bumped: new Set(),
    densitySelected: new Set(),
    densityChanged: new Set(),
    demoChanged: new Set(),
    coach: new Set(),
    plannerChanged: new Set(),
    plannerCommand: new Set(),
    planStep: new Set(),
    gameModeSelected: new Set(),
    gameModeChanged: new Set(),
    courseChanged: new Set(),
    courseCommand: new Set(),
    freeformChanged: new Set(),
    examChanged: new Set(),
    examCommand: new Set(),
    reportReady: new Set(),
  }

  on<K extends keyof EventMap>(event: K, handler: Handler<K>): void {
    this.handlers[event].add(handler)
  }

  emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void {
    for (const handler of this.handlers[event]) handler(payload)
  }
}
