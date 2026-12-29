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

interface EventMap {
  action: Action
  /** The driver picked a control mode. */
  modeSelected: ControlMode
  /** The active control mode changed, by choice or by detection. */
  modeChanged: ControlMode
  telemetry: Telemetry
  mapChanged: MapView
  spawnRequested: SpawnPoint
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
  }

  on<K extends keyof EventMap>(event: K, handler: Handler<K>): void {
    this.handlers[event].add(handler)
  }

  emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void {
    for (const handler of this.handlers[event]) handler(payload)
  }
}
