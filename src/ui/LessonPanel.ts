import type { CourseCommand, EventBus } from '../events.ts'
import type { CourseView, LessonCard } from '../modes/TutorialCourse.ts'
import { button, el, remember, remembered, TIER_NAMES } from './dom.ts'

const FREEFORM_KEY = 'bend-sim.freeform'

/** Everything a tutorial shows beyond the planner's own bar: the lesson list, the GO bar and the coaching card. */
export class LessonPanel {
  private bus: EventBus
  private menu = el('section', 'sheet lesson-menu')
  private list = el('div', 'lesson-list')
  private sketch: HTMLButtonElement
  private loading = el('p', 'hud-note', 'Loading this part of Bend…')
  private title = el('p', 'lesson-title')
  private bar = el('div', 'lesson-bar')
  private tip = el('p', 'planner-tip')
  private go: HTMLButtonElement
  private pause: HTMLButtonElement
  private card = el('section', 'sheet lesson-card')
  private view: CourseView | null = null

  constructor(parent: HTMLElement, bus: EventBus) {
    this.bus = bus
    const send = (type: Exclude<CourseCommand['type'], 'start'>) => () => bus.emit('courseCommand', { type })

    this.menu.setAttribute('role', 'dialog')
    this.menu.setAttribute('aria-label', 'Intersection Tutorials')
    const top = el('div', 'sheet-top')
    top.append(el('h2', '', 'Intersection Tutorials'), button('hud-button', '✕', 'Back to driving', send('exit')))
    const keep = el('label', 'lesson-freeform')
    const box = el('input')
    box.type = 'checkbox'
    box.checked = remembered(FREEFORM_KEY) === 'on'
    keep.append(box, 'Keep Freeform Sketch Tool')
    this.sketch = button('hud-button', 'Open Sketch Tool', 'Sketch any route from where you are parked', send('sketch'))
    this.sketch.hidden = !box.checked
    box.addEventListener('change', () => {
      box.blur()
      remember(FREEFORM_KEY, box.checked ? 'on' : 'off')
      this.sketch.hidden = !box.checked
      bus.emit('freeformChanged', box.checked)
    })
    const foot = el('div', 'sheet-row')
    foot.append(keep, this.sketch)
    this.menu.append(top, el('p', 'sheet-lead', 'Plan it from above, pick your moment, then see how it went.'), this.list, foot)

    this.tip.setAttribute('role', 'status')
    this.go = button('hud-button lesson-go', 'GO!', 'Go now (Space)', send('go'))
    this.pause = button('hud-button', 'Pause', 'Hold the car where it is', send('pause'))
    const buttons = el('div', 'planner-chips')
    buttons.append(button('hud-button', 'Start Over', 'Go back to the plan', send('retry')), this.pause, this.go)
    this.bar.append(this.tip, buttons)
    this.card.setAttribute('role', 'dialog')
    this.card.setAttribute('aria-label', 'How it went')
    parent.append(this.title, this.bar, this.loading, this.menu, this.card)
    for (const part of [this.menu, this.loading, this.title, this.bar, this.card]) part.hidden = true

    bus.on('courseChanged', (view) => this.show(view))
    bus.on('plannerChanged', ({ tip, lesson }) => {
      if (lesson && this.tip.textContent !== tip) this.tip.textContent = tip
    })
    bus.emit('freeformChanged', box.checked)
  }

  private show(view: CourseView): void {
    const { phase, current } = view
    const before = this.view?.phase
    this.view = view
    this.menu.hidden = phase !== 'menu'
    this.loading.hidden = phase !== 'loading'
    this.title.hidden = phase !== 'planning'
    this.bar.hidden = phase !== 'running'
    this.card.hidden = phase !== 'card'
    if (phase === 'planning' && current) this.title.textContent = `Lesson ${current.id}: ${current.title} · ${current.goal}`
    if (phase === 'running') {
      this.go.disabled = !view.canGo && !view.paused
      this.go.classList.toggle('ready', view.waiting)
      this.go.textContent = view.paused ? 'Resume' : 'GO!'
      this.pause.hidden = current?.tier !== 2
      this.pause.disabled = view.paused
    }
    if (phase === before) return
    if (phase === 'menu') this.fillMenu(view)
    if (phase === 'card' && view.card) this.fillCard(view.card, view)
    if (phase === 'off') window.removeEventListener('keydown', this.onKeyDown)
    else window.addEventListener('keydown', this.onKeyDown)
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const phase = this.view?.phase
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    if (phase === 'running' && e.code === 'Space') {
      e.preventDefault()
      this.bus.emit('courseCommand', { type: 'go' })
    } else if ((phase === 'menu' && (e.code === 'Escape' || e.code === 'KeyP'))) this.bus.emit('courseCommand', { type: 'exit' })
    else if ((phase === 'card' || phase === 'loading') && e.code === 'Escape') this.bus.emit('courseCommand', { type: 'menu' })
  }

  private fillMenu({ lessons }: CourseView): void {
    this.list.replaceChildren()
    for (const tier of [1, 2] as const) {
      const own = lessons.filter((l) => l.tier === tier)
      const locked = own.every((l) => l.locked)
      this.list.append(el('h3', '', tier === 1 ? 'Tier 1: One intersection' : `Tier 2: Several in a row${locked ? ' (pass all of Tier 1 to unlock)' : ''}`))
      for (const { id, title, place, passed, locked: shut } of own) {
        const row = button('lesson-row', '', '', () => this.bus.emit('courseCommand', { type: 'start', id }))
        row.disabled = shut
        const text = el('span')
        text.append(el('b', '', title), el('small', '', place))
        const mark = el('i', passed ? 'passed' : '', passed ? '★' : shut ? '🔒' : String(id))
        mark.setAttribute('aria-hidden', 'true')
        row.append(mark, text)
        if (passed) row.append(el('em', '', 'Passed'))
        this.list.append(row)
      }
    }
  }

  private fillCard(card: LessonCard, { current }: CourseView): void {
    this.card.replaceChildren()
    this.card.dataset.tier = card.passed ? 'gold' : 'yellow'
    const send = (type: Exclude<CourseCommand['type'], 'start'>) => () => this.bus.emit('courseCommand', { type })
    this.card.append(el('p', 'sheet-kicker', current ? `Lesson ${current.id}: ${current.title}` : ''), el('h2', '', card.title), el('p', 'lesson-timing', card.timing))
    if (card.lines.length) {
      const list = el('ul', 'grade-list')
      for (const { tier, title, note, citation } of card.lines) {
        const item = el('li')
        item.dataset.tier = tier
        const text = el('div')
        text.append(el('b', '', title), el('span', '', note), el('small', '', citation))
        item.append(el('strong', '', TIER_NAMES[tier]), text)
        list.append(item)
      }
      this.card.append(list)
    }
    const rule = el('p', 'lesson-rule', card.lesson)
    if (current) rule.append(el('small', '', current.law))
    this.card.append(rule)
    if (card.hazards) {
      this.card.append(el('p', 'lesson-spotted', card.spotted ? `Hazards spotted: ${card.spotted} of ${card.hazards}. Sharp eyes!`
        : 'Bonus: next time, tap the pulsing rings to spot hazards.'))
    }
    if (card.unlocked) this.card.append(el('p', 'lesson-spotted', 'Tier 2 is unlocked!'))
    const row = el('div', 'sheet-row')
    const retry = button('hud-button', 'Retry', 'Try the same scene again', send('retry'))
    row.append(retry)
    if (card.next) {
      const next = button('hud-button', 'Next Lesson →', '', send('next'))
      ;(card.passed ? next : retry).classList.add('planner-go')
      row.append(next)
    } else retry.classList.toggle('planner-go', !card.passed)
    row.append(button('hud-button', 'Drive This Scene in Cockpit View', '', send('driveIt')), button('hud-button', 'All Lessons', '', send('menu')))
    this.card.append(row)
  }
}
