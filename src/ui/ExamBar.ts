import type { EventBus } from '../events.ts'
import type { ExamView } from '../modes/ExamRoute.ts'
import { button, el } from './dom.ts'

const ARROWS = { left: '↰', right: '↱', roundabout: '↻', arrive: '⚑' }

/** Mode 2's screens: the choice of coaching or exam, the next direction, and the replay banner. */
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
    this.choose.setAttribute('aria-label', 'Driving Instructor or Exam')
    const top = el('div', 'sheet-top')
    top.append(el('h2', '', 'Driving Instructor / Exam'), button('hud-button', '✕', 'Back to Free Drive', () => bus.emit('examCommand', { type: 'close' })))
    this.choose.append(top, el('p', 'sheet-lead',
      'About 11 minutes from downtown to the Reed Market roundabout, with stop signs, lights, a flashing yellow arrow on 3rd Street and roundabouts. Finish early whenever you like.'), this.problem)
    for (const [kind, title, about] of [
      ['guided', 'Guided Drive', 'Coaching after every maneuver'],
      ['exam', 'Practice Exam', 'No hints on how you did until the end'],
    ] as const) {
      const choice = button('welcome-choice', '', title, () => bus.emit('examCommand', { type: 'start', kind }))
      choice.append(el('b', '', title), el('span', '', about))
      this.choose.append(choice)
    }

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
