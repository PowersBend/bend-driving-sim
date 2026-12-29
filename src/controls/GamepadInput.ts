import type { Action, EventBus } from '../events.ts'
import type { DriveInput, InputSource, LookInput } from './types.ts'

type Pedal =
  | { kind: 'axis'; index: number; released: number; pressed: number }
  | { kind: 'button'; index: number }

/** Reported as four buttons, or as one "hat" axis that steps clockwise from -1 (up) to 1 (up-left). */
type DPad =
  | { kind: 'buttons'; down: number; left: number; right: number }
  | { kind: 'hat'; axis: number }

interface WheelProfile {
  name: string
  matches(pad: Gamepad): boolean
  steerAxis: number
  throttle: Pedal
  brake: Pedal
  buttons: Record<number, Action>
  /** Stick that turns the view: [sideways, up-down] axis numbers. */
  lookAxes?: [number, number]
  /** Turns the head left, right and back. */
  lookPad: DPad
}

/**
 * First match wins. Wheel brands number their axes differently: to support a new one,
 * read the live axis numbers in the Debug HUD and add a profile above the fallback.
 */
const PROFILES: WheelProfile[] = [
  {
    name: 'Standard gamepad',
    matches: (pad) => pad.mapping === 'standard',
    steerAxis: 0,
    throttle: { kind: 'button', index: 7 },
    brake: { kind: 'button', index: 6 },
    buttons: { 4: 'signalLeft', 5: 'signalRight', 0: 'toggleGear', 2: 'rewind', 3: 'toggleCamera' },
    lookAxes: [2, 3],
    lookPad: { kind: 'buttons', down: 13, left: 14, right: 15 },
  },
  {
    // Logitech layout, also used as the fallback for unknown wheels.
    name: 'Wheel',
    matches: () => true,
    steerAxis: 0,
    throttle: { kind: 'axis', index: 2, released: 1, pressed: -1 },
    brake: { kind: 'axis', index: 5, released: 1, pressed: -1 },
    buttons: { 5: 'signalLeft', 4: 'signalRight', 0: 'toggleGear', 1: 'rewind', 3: 'toggleCamera' },
    lookPad: { kind: 'hat', axis: 9 },
  },
]

const STEER_DEADZONE = 0.01
// Look sticks rest less precisely than steering axes.
const LOOK_DEADZONE = 0.15

export function findGamepad(): Gamepad | null {
  // getGamepads is missing when the page is not in a secure context.
  return navigator.getGamepads?.().find((pad) => pad?.connected) ?? null
}

export function describeGamepad(showAxes: boolean): string {
  const pad = findGamepad()
  if (!pad) return 'Not connected'
  const name = pad.id.replace(/\s*\(.*$/, '') || 'Unknown device'
  if (!showAxes) return `Connected: ${name}`
  const axes = pad.axes.map((value, i) => `${i}:${value.toFixed(1)}`).join(' ')
  return `Connected: ${name} [${axes}]`
}

export class GamepadInput implements InputSource {
  private bus: EventBus
  private padKey = ''
  private armedAxes = new Set<number>()
  private wasPressed = new Map<number, boolean>()

  constructor(bus: EventBus) {
    this.bus = bus
  }

  update(_dt: number, out: DriveInput, look: LookInput): void {
    out.steer = 0
    out.throttle = 0
    out.brake = 0
    out.analogSteer = true

    const pad = findGamepad()
    const key = pad ? `${pad.index}:${pad.id}` : ''
    if (key !== this.padKey) {
      this.padKey = key
      this.armedAxes.clear()
      this.wasPressed.clear()
    }
    if (!pad) return

    const profile = PROFILES.find((p) => p.matches(pad))!
    const steer = pad.axes[profile.steerAxis] ?? 0
    out.steer = Math.abs(steer) < STEER_DEADZONE ? 0 : Math.max(-1, Math.min(1, steer))
    out.throttle = this.readPedal(pad, profile.throttle)
    out.brake = this.readPedal(pad, profile.brake)
    if (profile.lookAxes) {
      const [x, y] = profile.lookAxes.map((axis) => pad.axes[axis] ?? 0)
      if (Math.hypot(x, y) > LOOK_DEADZONE) {
        look.stickX = x
        look.stickY = y
      }
    }

    this.readLookPad(pad, profile.lookPad, look)

    for (const [index, action] of Object.entries(profile.buttons)) {
      const i = Number(index)
      const pressed = pad.buttons[i]?.pressed ?? false
      if (pressed && this.wasPressed.get(i) === false) this.bus.emit('action', action)
      this.wasPressed.set(i, pressed)
    }
  }

  dispose(): void {
    // Polling only: no listeners to remove.
  }

  /** Adds to any look keys already held. */
  private readLookPad(pad: Gamepad, dpad: DPad, look: LookInput): void {
    if (dpad.kind === 'buttons') {
      look.left ||= pad.buttons[dpad.left]?.pressed ?? false
      look.right ||= pad.buttons[dpad.right]?.pressed ?? false
      look.back ||= pad.buttons[dpad.down]?.pressed ?? false
      return
    }
    // Eighths of a turn clockwise from up. Released pads read outside 0-7, or between steps.
    const turn = ((pad.axes[dpad.axis] ?? NaN) + 1) * 3.5
    const step = Math.round(turn)
    if (!(Math.abs(turn - step) < 0.15) || step < 0 || step > 7) return
    look.right ||= step >= 1 && step <= 3
    look.back ||= step >= 3 && step <= 5
    look.left ||= step >= 5
  }

  private readPedal(pad: Gamepad, pedal: Pedal): number {
    if (pedal.kind === 'button') return pad.buttons[pedal.index]?.value ?? 0
    const raw = pad.axes[pedal.index]
    if (raw === undefined) return 0
    const amount = Math.max(0, Math.min(1, (raw - pedal.released) / (pedal.pressed - pedal.released)))
    // Browsers report 0 (half pressed) until a pedal first moves, so ignore it until seen released.
    if (amount < 0.1) this.armedAxes.add(pedal.index)
    return this.armedAxes.has(pedal.index) && amount > 0.02 ? amount : 0
  }
}
