import type { EventBus } from '../events.ts'
import { el } from './dom.ts'

/** One calm line at the top of the windshield about what is coming up. Never spoken. */
export class CoPilotBanner {
  constructor(parent: HTMLElement, bus: EventBus) {
    const root = el('div', 'cue-banner')
    const title = el('b')
    const text = el('span')
    root.setAttribute('role', 'status')
    root.append(title, text)
    root.hidden = true
    parent.append(root)
    bus.on('cueChanged', (cue) => {
      root.hidden = !cue
      if (!cue) return
      root.dataset.tone = cue.tone
      title.textContent = cue.title
      text.textContent = cue.text
    })
  }
}
