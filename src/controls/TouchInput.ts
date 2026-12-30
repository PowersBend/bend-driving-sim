import type { Action, EventBus } from '../events.ts'
import { BRAKE_RATE, rampPedal, type DriveInput, type InputSource } from './types.ts'

type Hold = 'left' | 'right' | 'throttle' | 'brake'

export class TouchInput implements InputSource {
  private root = document.createElement('div')
  private held: Record<Hold, boolean> = { left: false, right: false, throttle: false, brake: false }
  private throttle = 0
  private brake = 0
  private bus: EventBus

  constructor(parent: HTMLElement, bus: EventBus) {
    this.bus = bus
    this.root.className = 'touch-controls'
    this.root.addEventListener('contextmenu', (e) => e.preventDefault())

    const steering = this.cluster('touch-left')
    this.row(steering,
      this.actionButton('↰', 'Left turn signal', 'signalLeft'),
      this.actionButton('↱', 'Right turn signal', 'signalRight'))
    this.row(steering,
      this.holdButton('◀', 'Steer left', 'left'),
      this.holdButton('▶', 'Steer right', 'right'))

    const pedals = this.cluster('touch-right')
    this.row(pedals,
      this.actionButton('D/R', 'Shift between Drive and Reverse', 'toggleGear'),
      this.actionButton('View', 'Change camera', 'toggleCamera'))
    this.row(pedals,
      this.holdButton('Brake', 'Brake', 'brake'),
      this.holdButton('Gas', 'Gas', 'throttle'))

    parent.append(this.root)
  }

  update(dt: number, out: DriveInput): void {
    this.throttle = rampPedal(this.throttle, this.held.throttle, dt)
    this.brake = rampPedal(this.brake, this.held.brake, dt, BRAKE_RATE)
    out.steer = Number(this.held.right) - Number(this.held.left)
    out.throttle = this.throttle
    out.brake = this.brake
    out.analogSteer = false
  }

  /** All listeners are on nodes inside root, so removing it releases them too. */
  dispose(): void {
    this.root.remove()
  }

  private cluster(className: string): HTMLElement {
    const el = document.createElement('div')
    el.className = className
    this.root.append(el)
    return el
  }

  private row(parent: HTMLElement, ...buttons: HTMLElement[]): void {
    const el = document.createElement('div')
    el.className = 'touch-row'
    el.append(...buttons)
    parent.append(el)
  }

  private button(text: string, label: string, className: string): HTMLButtonElement {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = text
    el.className = className
    el.setAttribute('aria-label', label)
    return el
  }

  private holdButton(text: string, label: string, hold: Hold): HTMLButtonElement {
    const el = this.button(text, label, 'touch-hold')
    const set = (down: boolean) => {
      this.held[hold] = down
      el.classList.toggle('pressed', down)
    }
    el.addEventListener('pointerdown', (e) => {
      // Capture keeps the pedal down if the finger slides off the button.
      el.setPointerCapture(e.pointerId)
      set(true)
    })
    el.addEventListener('lostpointercapture', () => set(false))
    return el
  }

  private actionButton(text: string, label: string, action: Action): HTMLButtonElement {
    const el = this.button(text, label, 'touch-action')
    el.addEventListener('pointerdown', () => this.bus.emit('action', action))
    return el
  }
}
