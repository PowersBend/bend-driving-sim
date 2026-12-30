import type { EventBus } from '../events.ts'
import type { ExamView } from '../modes/ExamRoute.ts'
import { MISSIONS } from '../modes/missions.ts'
import { button, el } from './dom.ts'

const ARROWS = { left: '↰', right: '↱', roundabout: '↻', arrive: '⚑' }

/** Mode 2's screens: the mission menu, the next direction, and the replay banner. */
export class ExamBar {
  private choose = el('section', 'sheet exam-choose')
  private problem = el('p', 'sheet-lead', 'The city map did not load. Check your connection and try again.')
  private loading = el('p', 'hud-note', 'Planning your route through Bend…')
  private bar = el('div', 'exam-bar')
  private arrow = el('i')
  private distance = el('b')
  private text = el('span')
  private replay = el('div', 'exam-bar')

  constructor(corner: HTMLElement, parent: HTMLElement, bus: EventBus) {
    this.choose.setAttribute('role', 'dialog')
    this.choose.setAttribute('aria-label', 'Guided Drives and Road Test')
    const top = el('div', 'sheet-top')
    top.append(el('h2', '', 'Guided Drives & Road Test'), button('hud-button', '✕', 'Back to Free Drive', () => bus.emit('examCommand', { type: 'close' })))
    this.choose.append(top, el('p', 'sheet-lead', 'Short, real Bend drives. Finish early whenever you like.'), this.problem)
    const list = el('div', 'lesson-list')
    for (const { id, title, focus, about, minutes, test } of MISSIONS) {
      const row = button(test ? 'lesson-row mission-test' : 'lesson-row', '', title, () => bus.emit('examCommand', { type: 'start', id }))
      const words = el('span')
      words.append(el('b', '', title), el('small', 'mission-focus', focus), el('small', '', about))
      row.append(el('i', '', test ? '★' : String(id)), words, el('em', '', minutes))
      list.append(row)
    }
    this.choose.append(list)

    this.arrow.setAttribute('aria-hidden', 'true')
    const words = el('div')
    words.setAttribute('role', 'status')
    words.append(this.distance, this.text)
    this.bar.append(this.arrow, words, button('hud-button', 'Finish & Grade', 'End the drive and see the report card', () => bus.emit('examCommand', { type: 'finish' })))
    this.replay.append(el('span', '', 'Ghost Replay: the right way'), button('hud-button', 'Back to Report', '', () => bus.emit('examCommand', { type: 'endReplay' })))
    corner.append(this.bar, this.replay)
    parent.append(this.choose, this.loading)
    for (const part of [this.choose, this.loading, this.bar, this.replay]) part.hidden = true
    bus.on('examChanged', (view) => this.show(view))
  }

  private show({ phase, step, text, distance, failed }: ExamView): void {
    this.choose.hidden = phase !== 'choose'
    this.problem.hidden = !failed
    this.loading.hidden = phase !== 'loading'
    this.bar.hidden = phase !== 'driving'
    this.replay.hidden = phase !== 'replay'
    this.arrow.textContent = step ? ARROWS[step] : ''
    this.distance.textContent = distance
    this.text.textContent = text
  }
}
