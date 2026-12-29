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

interface EventMap {
  action: Action
  modeSelected: ControlMode
  modeSelectorOpened: undefined
  telemetry: Telemetry
}

type Handler<K extends keyof EventMap> = (payload: EventMap[K]) => void

export class EventBus {
  private handlers: { [K in keyof EventMap]: Set<Handler<K>> } = {
    action: new Set(),
    modeSelected: new Set(),
    modeSelectorOpened: new Set(),
    telemetry: new Set(),
  }

  on<K extends keyof EventMap>(event: K, handler: Handler<K>): void {
    this.handlers[event].add(handler)
  }

  emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void {
    for (const handler of this.handlers[event]) handler(payload)
  }
}
