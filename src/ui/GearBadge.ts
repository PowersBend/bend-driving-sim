import type { EventBus } from '../events.ts'

/** A big "R" on screen whenever the car is in Reverse, so it is never a surprise. */
export class GearBadge {
  constructor(parent: HTMLElement, bus: EventBus) {
    const badge = document.createElement('div')
    badge.className = 'gear-badge'
    badge.textContent = 'R'
    badge.setAttribute('role', 'status')
    badge.setAttribute('aria-label', 'Reverse')
    badge.hidden = true
    parent.append(badge)
    bus.on('telemetry', ({ gear }) => {
      if (badge.hidden === (gear === 'R')) badge.hidden = gear !== 'R'
    })
  }
}
