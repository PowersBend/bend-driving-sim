import type { EventBus, ScoreEvent } from '../events.ts'

const SHOW_MS = 4500
/** When another score is waiting, each one still gets this long. */
const MIN_MS = 1800

/** Shows each score briefly at the bottom of the screen, below the driver's view of the road. */
export class ScoreToast {
  private root = document.createElement('div')
  private badge = document.createElement('strong')
  private title = document.createElement('b')
  private detail = document.createElement('span')
  private queue: ScoreEvent[] = []
  private timer = 0
  private shownAt = 0

  constructor(parent: HTMLElement, bus: EventBus) {
    this.root.className = 'score-toast'
    this.root.setAttribute('role', 'status')
    const text = document.createElement('div')
    text.append(this.title, this.detail)
    this.root.append(this.badge, text)
    this.root.hidden = true
    parent.append(this.root)

    bus.on('score', (score) => {
      this.queue.push(score)
      if (this.root.hidden) this.next()
      else this.after(Math.max(0, this.shownAt + MIN_MS - performance.now()))
    })
    bus.on('bumped', () => {
      this.show('note', '⟲', 'Bumped a building', 'Press R or Rewind to go back 5 seconds')
      this.after(SHOW_MS)
    })
    bus.on('coach', (line) => {
      // A grade on screen keeps its turn; the line is still spoken.
      if (!this.root.hidden && this.root.dataset.tier !== 'note') return
      this.show('note', '◆', line, 'Textbook demo')
      this.after(SHOW_MS)
    })
    bus.on('scoresRewound', ({ removed, count, average }) => {
      this.queue.length = 0
      this.show('rewound', '⟲', removed === 1 ? 'Score taken back' : `${removed} scores taken back`,
        count ? `Average ${Math.round(average)}%` : 'Try it again')
      this.after(SHOW_MS)
    })
  }

  private next = (): void => {
    const score = this.queue.shift()
    if (!score) {
      this.root.hidden = true
      return
    }
    const facts = [score.measured, score.citation, `Average ${Math.round(score.average)}%`]
    this.show(score.tier, `${score.percent}%`, score.title, facts.filter(Boolean).join(' · '))
    this.after(this.queue.length ? MIN_MS : SHOW_MS)
  }

  private show(tier: string, badge: string, title: string, detail: string): void {
    this.root.dataset.tier = tier
    this.badge.textContent = badge
    this.title.textContent = title
    this.detail.textContent = detail
    this.root.hidden = false
    this.shownAt = performance.now()
  }

  private after(ms: number): void {
    clearTimeout(this.timer)
    this.timer = window.setTimeout(this.next, ms)
  }
}
