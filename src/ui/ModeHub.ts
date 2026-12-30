import type { EventBus, GameMode } from '../events.ts'
import { button, el, remember, remembered } from './dom.ts'
import { isPhone } from './isPhone.ts'

const MODES: { mode: GameMode; title: string; label: string; short: string; about: string }[] = [
  { mode: 'tutorials', title: 'Mode 1: Intersection Tutorials', label: 'Tutorials', short: 'Learn', about: 'Plan six real Bend intersections from above' },
  { mode: 'exam', title: 'Mode 2: Guided Drives & Road Test', label: 'Missions', short: 'Missions', about: 'Five short Bend drives, ending in the DMV Road Test' },
  { mode: 'free', title: 'Mode 3: Free Drive', label: 'Free Drive', short: 'Drive', about: 'Go anywhere in Bend' },
]
const SEEN_KEY = 'bend-sim.welcomed'

/** The three-way mode switch in the top bar, and a small welcome card on the first visit. */
export class ModeHub {
  private welcome: HTMLElement | null = null
  private bus: EventBus

  constructor(toolbar: HTMLElement, parent: HTMLElement, bus: EventBus) {
    this.bus = bus
    const pill = el('div', 'mode-pill')
    pill.setAttribute('role', 'group')
    pill.setAttribute('aria-label', 'Game mode')
    const phone = isPhone()
    for (const { mode, title, label, short } of MODES) {
      const segment = button('', phone ? short : label, title, () => this.choose(mode))
      segment.setAttribute('aria-pressed', String(mode === 'free'))
      bus.on('gameModeChanged', (now) => segment.setAttribute('aria-pressed', String(now === mode)))
      pill.append(segment)
    }
    toolbar.append(pill)
    if (!remembered(SEEN_KEY)) this.greet(parent)
  }

  private choose(mode: GameMode): void {
    this.dismiss()
    this.bus.emit('gameModeSelected', mode)
  }

  private greet(parent: HTMLElement): void {
    const card = (this.welcome = el('section', 'welcome'))
    card.setAttribute('aria-label', 'Welcome')
    const top = el('div', 'welcome-top')
    top.append(el('strong', '', 'Welcome to Bend!'), button('welcome-close', '✕', 'Close, and just drive', () => this.dismiss()))
    card.append(top)
    for (const { mode, title, about } of MODES) {
      const choice = button('welcome-choice', '', title, () => this.choose(mode))
      choice.append(el('b', '', title), el('span', '', about))
      card.append(choice)
    }
    parent.append(card)
    this.bus.on('gameModeChanged', () => this.dismiss())
    // Driving off is an answer too.
    this.bus.on('telemetry', ({ speedMph }) => {
      if (this.welcome && speedMph > 4) this.dismiss()
    })
  }

  private dismiss(): void {
    if (!this.welcome) return
    this.welcome.remove()
    this.welcome = null
    remember(SEEN_KEY, 'yes')
  }
}
