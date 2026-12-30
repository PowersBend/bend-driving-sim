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

/** Where the driver wants to look. Separate from driving, and ignored by physics. */
export interface LookInput {
  left: boolean
  right: boolean
  back: boolean
  /** True while a mouse button or finger is dragging the view. */
  dragging: boolean
  /** Pointer movement since the last update, in CSS pixels. */
  dragX: number
  dragY: number
  /** Gamepad look stick, -1 to 1; positive is right and down. */
  stickX: number
  stickY: number
}

export function clearLook(look: LookInput): void {
  look.left = look.right = look.back = look.dragging = false
  look.dragX = look.dragY = look.stickX = look.stickY = 0
}

export interface InputSource {
  update(dt: number, out: DriveInput, look: LookInput): void
  /** Removes every listener and DOM node the source created. */
  dispose(): void
}

const PRESS_RATE = 2.2
/** A quarter second to full braking: quick enough to feel crisp, slow enough to dab. */
export const BRAKE_RATE = 4
const RELEASE_RATE = 6

/** Turns an on/off pedal into a progressive one. */
export function rampPedal(value: number, pressed: boolean, dt: number, rate = PRESS_RATE): number {
  return pressed ? Math.min(1, value + rate * dt) : Math.max(0, value - RELEASE_RATE * dt)
}
