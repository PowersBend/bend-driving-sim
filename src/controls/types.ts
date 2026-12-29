export type ControlMode = 'keyboard' | 'touch' | 'wheel'

/** Device-independent driving input. */
export interface DriveInput {
  /** -1 full left, +1 full right. */
  steer: number
  throttle: number
  brake: number
  /** True when steer is a real wheel position, false for on/off buttons. */
  analogSteer: boolean
}

export interface InputSource {
  update(dt: number, out: DriveInput): void
  /** Removes every listener and DOM node the source created. */
  dispose(): void
}

const PRESS_RATE = 2.2
const RELEASE_RATE = 6

/** Turns an on/off pedal into a progressive one. */
export function rampPedal(value: number, pressed: boolean, dt: number): number {
  return pressed ? Math.min(1, value + PRESS_RATE * dt) : Math.max(0, value - RELEASE_RATE * dt)
}
