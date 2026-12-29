import type { EventBus } from '../events.ts'
import { isPhone } from './isPhone.ts'

/** Starts and stops the ghost instructor's demonstration. */
export class DemoButton {
  constructor(parent: HTMLElement, bus: EventBus) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'hud-button'
    const label = isPhone() ? 'Demo' : 'Watch Textbook Demo'
    button.textContent = label
    button.title = 'Watch Textbook Demo (G)'
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => {
      bus.emit('action', 'ghostDemo')
      // Otherwise Space or Enter would press it again while driving.
      button.blur()
    })
    bus.on('demoChanged', (active) => {
      button.textContent = active ? 'Stop Demo' : label
      button.setAttribute('aria-pressed', String(active))
    })
    parent.append(button)
  }
}
