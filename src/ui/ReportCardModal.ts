import type { EventBus } from '../events.ts'
import type { ReportCard } from '../modes/ExamRoute.ts'
import { button, el, TIER_NAMES } from './dom.ts'

/** The Oregon report card at the end of Mode 2. Driving is paused while it is open. */
export class ReportCardModal {
  private bus: EventBus
  private root = el('div', 'report-overlay')
  private sheet = el('section', 'sheet report')

  constructor(parent: HTMLElement, bus: EventBus) {
    this.bus = bus
    this.root.hidden = true
    this.sheet.setAttribute('role', 'dialog')
    this.sheet.setAttribute('aria-modal', 'true')
    this.sheet.setAttribute('aria-label', 'Oregon DMV Report Card')
    this.root.append(this.sheet)
    parent.append(this.root)
    bus.on('reportReady', (card) => this.fill(card))
    bus.on('examChanged', ({ phase }) => {
      this.root.hidden = phase !== 'report'
    })
  }

  private fill({ kind, mission, complete, average, tier, passed, categories, misses }: ReportCard): void {
    const { sheet, bus } = this
    sheet.replaceChildren()
    sheet.dataset.tier = tier ?? ''
    const top = el('div', 'report-top')
    const heading = el('div')
    heading.append(el('p', 'sheet-kicker', mission), el('h2', '', 'Oregon DMV Report Card'))
    const score = el('div', 'report-score')
    score.append(el('strong', '', average === null ? '–' : `${Math.round(average)}%`), el('span', '', tier ? TIER_NAMES[tier] : 'Not graded'))
    top.append(heading, score)
    const verdict = average === null ? 'Nothing to grade yet. Drive a little further next time.'
      : passed ? (kind === 'exam' ? 'That would be a pass. Beautiful driving!' : 'Mission complete. Beautiful driving!')
        : !complete ? 'You finished early, so this covers only what you drove.'
          : kind === 'guided' ? 'Mission finished. Watch the replays below to polish these.'
            : 'Not a pass this time. Watch the replays below, then try again.'
    sheet.append(top, el('p', 'sheet-lead', verdict))

    const table = el('ul', 'grade-list')
    for (const c of categories) {
      const row = el('li')
      row.dataset.tier = c.tier ?? ''
      const text = el('div')
      text.append(el('b', '', c.name), el('span', '', c.covers))
      row.append(el('strong', '', c.tier ? TIER_NAMES[c.tier] : '–'), text,
        el('em', '', c.count ? `${c.percent}% of ${c.count}` : 'Did not come up'))
      table.append(row)
    }
    sheet.append(table)

    if (misses.length) {
      sheet.append(el('h3', '', 'To work on'))
      const list = el('ul', 'grade-list')
      misses.forEach((miss, index) => {
        const row = el('li')
        row.dataset.tier = miss.tier
        const text = el('div')
        text.append(el('b', '', miss.title), el('span', '', miss.note), el('small', '', miss.citation))
        row.append(el('strong', '', TIER_NAMES[miss.tier]), text)
        if (miss.replay) row.append(button('hud-button', 'Watch Ghost Replay', `Watch Ghost Replay: ${miss.title}`, () => bus.emit('examCommand', { type: 'replay', index })))
        list.append(row)
      })
      sheet.append(list)
    }
    const buttons = el('div', 'sheet-row')
    const again = button('hud-button planner-go', 'Choose a Mission', '', () => bus.emit('examCommand', { type: 'again' }))
    buttons.append(again, button('hud-button', 'Free Drive', '', () => bus.emit('examCommand', { type: 'close' })))
    sheet.append(buttons, el('p', 'report-fine', 'For practice only. This is not an official Oregon DMV score.'))
    sheet.scrollTop = 0
  }
}
