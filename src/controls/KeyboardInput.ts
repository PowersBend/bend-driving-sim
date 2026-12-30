import { BRAKE_RATE, rampPedal, type DriveInput, type InputSource } from './types.ts'

const KEYS = {
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
}
const DRIVE_KEYS = new Set(Object.values(KEYS).flat())

export class KeyboardInput implements InputSource {
  private held = new Set<string>()
  private throttle = 0
  private brake = 0

  constructor() {
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  update(dt: number, out: DriveInput): void {
    this.throttle = rampPedal(this.throttle, this.isHeld(KEYS.throttle), dt)
    this.brake = rampPedal(this.brake, this.isHeld(KEYS.brake), dt, BRAKE_RATE)
    out.steer = Number(this.isHeld(KEYS.right)) - Number(this.isHeld(KEYS.left))
    out.throttle = this.throttle
    out.brake = this.brake
    out.analogSteer = false
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
  }

  private isHeld(codes: string[]): boolean {
    return codes.some((code) => this.held.has(code))
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!DRIVE_KEYS.has(e.code) || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    this.held.add(e.code)
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code)
  }

  // Keyup is never delivered after losing focus, so release everything.
  private onBlur = (): void => {
    this.held.clear()
  }
}
