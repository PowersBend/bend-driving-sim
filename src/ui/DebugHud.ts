import type { EventBus, Telemetry } from '../events.ts'
import { isPhone } from './isPhone.ts'

const REFRESH_MS = 100
const ROWS = ['Speed', 'Gear', 'Steering', 'Blinker', 'Gamepad'] as const

export class DebugHud {
  private body = document.createElement('dl')
  private toggleButton = document.createElement('button')
  private values = {} as Record<(typeof ROWS)[number], HTMLElement>
  private lastRefresh = 0
  private lastBlink = ''

  constructor(parent: HTMLElement, bus: EventBus) {
    const root = document.createElement('div')
    root.className = 'debug-hud'
    this.toggleButton.type = 'button'
    this.toggleButton.textContent = 'Debug'
    this.toggleButton.setAttribute('aria-expanded', 'true')
    if (isPhone()) this.toggle()
    this.toggleButton.addEventListener('click', () => {
      this.toggle()
      this.toggleButton.blur()
    })
    for (const label of ROWS) {
      const term = document.createElement('dt')
      term.textContent = label
      const value = document.createElement('dd')
      this.values[label] = value
      this.body.append(term, value)
    }
    root.append(this.toggleButton, this.body)
    parent.append(root)

    bus.on('telemetry', (t) => this.render(t))
    bus.on('action', (action) => {
      if (action === 'toggleDebugHud') this.toggle()
    })
  }

  private toggle(): void {
    this.body.hidden = !this.body.hidden
    this.toggleButton.setAttribute('aria-expanded', String(!this.body.hidden))
  }

  private render(t: Telemetry): void {
    if (this.body.hidden) return
    const now = performance.now()
    const blink = `${t.signal}${t.signalLit}`
    // Blinker changes show at once; the numbers refresh slowly enough to read.
    if (now - this.lastRefresh < REFRESH_MS && blink === this.lastBlink) return
    this.lastRefresh = now
    this.lastBlink = blink

    this.values.Speed.textContent = `${Math.abs(t.speedMph).toFixed(0)} mph`
    this.values.Gear.textContent = t.gear === 'D' ? 'Drive' : 'Reverse'
    this.values.Steering.textContent = describeSteering(t)
    this.values.Blinker.textContent = { off: 'Off', left: '← Left', right: 'Right →' }[t.signal]
    this.values.Blinker.classList.toggle('lit', t.signalLit)
    this.values.Gamepad.textContent = t.gamepadStatus
  }
}

function describeSteering(t: Telemetry): string {
  const angle = Math.abs(t.steerDeg)
  if (angle < 0.1) return 'Centered'
  const side = t.steerDeg > 0 ? 'right' : 'left'
  return `${angle.toFixed(1)}° ${side} (wheel ${Math.abs(t.steeringWheelDeg).toFixed(0)}°)`
}
