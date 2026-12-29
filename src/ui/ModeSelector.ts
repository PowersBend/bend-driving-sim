import type { ControlMode } from '../controls/types.ts'
import type { EventBus, FeedbackSettings, TrafficDensity } from '../events.ts'

const MODES: { mode: ControlMode; title: string; detail: string }[] = [
  { mode: 'keyboard', title: 'PC Keyboard', detail: 'W / S gas and brake, A / D steer, or arrows' },
  { mode: 'touch', title: 'Mobile Touch', detail: 'On-screen steering buttons and pedals' },
  { mode: 'wheel', title: 'USB Wheel / Gamepad', detail: 'Plug it in, then press any button' },
]

const FEEDBACK: { key: keyof FeedbackSettings; label: string }[] = [
  { key: 'sound', label: 'Sounds' },
  { key: 'voice', label: 'Voice' },
]

const DENSITIES: { density: TrafficDensity; label: string }[] = [
  { density: 'off', label: 'Off' },
  { density: 'light', label: 'Light' },
  { density: 'rush', label: 'Bend Rush' },
]

/** The Controls button and its small panel: control modes, traffic, sound switches and the key legend. Driving continues while it is open. */
export class ModeSelector {
  private button = document.createElement('button')
  private panel = document.createElement('div')
  private options = new Map<ControlMode, HTMLButtonElement>()

  constructor(toolbar: HTMLElement, bus: EventBus) {
    this.button.type = 'button'
    this.button.className = 'hud-button'
    this.button.textContent = 'Controls'
    this.button.setAttribute('aria-controls', 'controls-panel')
    this.button.addEventListener('click', () => {
      this.button.blur()
      this.setOpen(Boolean(this.panel.hidden))
    })

    this.panel.id = 'controls-panel'
    this.panel.className = 'controls-panel'
    this.panel.setAttribute('role', 'dialog')
    this.panel.setAttribute('aria-label', 'Controls')
    for (const { mode, title, detail } of MODES) {
      const option = document.createElement('button')
      option.type = 'button'
      option.className = 'mode-option'
      const strong = document.createElement('strong')
      strong.textContent = title
      const span = document.createElement('span')
      span.textContent = detail
      option.append(strong, span)
      option.addEventListener('click', () => {
        option.blur()
        this.setOpen(false)
        bus.emit('modeSelected', mode)
      })
      this.options.set(mode, option)
      this.panel.append(option)
    }
    const traffic = document.createElement('div')
    traffic.className = 'density-row'
    traffic.setAttribute('role', 'group')
    traffic.setAttribute('aria-label', 'Traffic density')
    const heading = document.createElement('span')
    heading.textContent = 'Traffic'
    traffic.append(heading)
    for (const { density, label } of DENSITIES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'mode-option'
      button.textContent = label
      button.addEventListener('click', () => {
        button.blur()
        bus.emit('densitySelected', density)
      })
      bus.on('densityChanged', (chosen) => button.setAttribute('aria-pressed', String(chosen === density)))
      traffic.append(button)
    }
    this.panel.append(traffic)
    const switches = document.createElement('div')
    switches.className = 'feedback-row'
    for (const { key, label } of FEEDBACK) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'mode-option'
      button.addEventListener('click', () => {
        button.blur()
        bus.emit('feedbackToggled', key)
      })
      bus.on('feedbackChanged', (settings) => {
        button.textContent = `${label}: ${settings[key] ? 'on' : 'off'}`
        button.setAttribute('aria-pressed', String(settings[key]))
      })
      switches.append(button)
    }
    this.panel.append(switches)
    const legend = document.createElement('p')
    legend.className = 'mode-keys'
    legend.innerHTML = `
      <kbd>Q</kbd> / <kbd>E</kbd> turn signals<br>
      Reverse: stop, lift off, then hold <kbd>S</kbd> (brake)<br>
      Drive again: <kbd>W</kbd> (gas)<br>
      <kbd>F</kbd> Drive / Reverse (when stopped)<br>
      <kbd>R</kbd> rewind 5 seconds &nbsp; <kbd>M</kbd> map<br>
      <kbd>C</kbd> camera &nbsp; <kbd>H</kbd> debug panel<br>
      <kbd>G</kbd> watch the textbook demo<br>
      <kbd>P</kbd> plan a route from above<br>
      <kbd>Z</kbd> / <kbd>X</kbd> look left / right<br>
      <kbd>B</kbd> look back (with Z or X: blind spot)<br>
      Drag to look around (touch: upper screen)<br>
      <kbd>V</kbd> lock outside view<br>
      Wheel or gamepad: D-pad looks around`
    this.panel.append(legend)
    toolbar.append(this.button, this.panel)
    this.setOpen(false)

    bus.on('modeChanged', (mode) => {
      for (const [id, option] of this.options) option.setAttribute('aria-pressed', String(id === mode))
    })
    bus.on('mapChanged', () => this.setOpen(false))
    bus.on('plannerChanged', ({ phase }) => {
      if (phase === 'planning' && !this.panel.hidden) this.setOpen(false)
    })
  }

  private setOpen(open: boolean): void {
    this.panel.hidden = !open
    this.button.setAttribute('aria-expanded', String(open))
    if (open) window.addEventListener('keydown', this.onKeyDown)
    else window.removeEventListener('keydown', this.onKeyDown)
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Escape') this.setOpen(false)
  }
}
