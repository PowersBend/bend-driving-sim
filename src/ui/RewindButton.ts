import type { EventBus } from '../events.ts'

export class RewindButton {
  constructor(parent: HTMLElement, bus: EventBus) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'hud-button rewind-button'
    button.textContent = '⟲ Rewind 5s'
    button.addEventListener('click', () => {
      bus.emit('action', 'rewind')
      // Otherwise Space or Enter would trigger another rewind while driving.
      button.blur()
    })
    parent.append(button)
  }
}
