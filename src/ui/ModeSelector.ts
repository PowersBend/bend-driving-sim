import type { ControlMode } from '../controls/types.ts'
import type { EventBus } from '../events.ts'

const MODES: { mode: ControlMode; title: string; detail: string }[] = [
  { mode: 'keyboard', title: 'PC Keyboard', detail: 'W / S gas and brake, A / D steer (or arrow keys)' },
  { mode: 'touch', title: 'Mobile Touch', detail: 'On-screen steering buttons and pedals' },
  { mode: 'wheel', title: 'USB Steering Wheel / Pedals', detail: 'Plug it in, then press any wheel button' },
]

/** Startup overlay for choosing controls, plus the button that brings it back. */
export class ModeSelector {
  private overlay = document.createElement('div')
  private reopen = document.createElement('button')
  private bus: EventBus

  constructor(parent: HTMLElement, bus: EventBus) {
    this.bus = bus
    this.overlay.className = 'mode-overlay'
    this.overlay.setAttribute('role', 'dialog')
    this.overlay.setAttribute('aria-modal', 'true')
    this.overlay.setAttribute('aria-labelledby', 'mode-title')

    const panel = document.createElement('div')
    panel.className = 'mode-panel'
    panel.innerHTML = `
      <h1 id="mode-title">How are you driving?</h1>
      <div class="mode-options"></div>
      <p class="mode-keys">
        <kbd>Q</kbd> / <kbd>E</kbd> turn signals &nbsp; <kbd>F</kbd> Drive / Reverse (when stopped)<br>
        <kbd>R</kbd> rewind 5 seconds &nbsp; <kbd>C</kbd> camera &nbsp; <kbd>H</kbd> debug panel<br>
        <kbd>Z</kbd> / <kbd>X</kbd> look left / right &nbsp; <kbd>B</kbd> look back (with Z or X: blind spot)<br>
        Drag to look around (touch: upper screen) &nbsp; <kbd>V</kbd> lock outside view<br>
        Wheel or gamepad: D-pad looks left, right and back
      </p>`
    const options = panel.querySelector('.mode-options')!
    for (const { mode, title, detail } of MODES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'mode-option'
      button.dataset.mode = mode
      const strong = document.createElement('strong')
      strong.textContent = title
      const span = document.createElement('span')
      span.textContent = detail
      button.append(strong, span)
      button.addEventListener('click', () => this.choose(mode))
      options.append(button)
    }
    this.overlay.append(panel)

    this.reopen.type = 'button'
    this.reopen.className = 'hud-button controls-button'
    this.reopen.textContent = 'Controls'
    this.reopen.addEventListener('click', () => {
      this.open()
      bus.emit('modeSelectorOpened', undefined)
    })
    parent.append(this.overlay, this.reopen)
    this.open()
  }

  private open(): void {
    this.overlay.hidden = false
    this.reopen.hidden = true
    const suggested: ControlMode = matchMedia('(pointer: coarse)').matches ? 'touch' : 'keyboard'
    this.overlay.querySelector<HTMLButtonElement>(`[data-mode="${suggested}"]`)?.focus()
  }

  private choose(mode: ControlMode): void {
    this.overlay.hidden = true
    this.reopen.hidden = false
    this.bus.emit('modeSelected', mode)
  }
}
