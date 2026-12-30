import type { EventBus } from '../events.ts'

const SHOW_MS = 4500
/** When another score is waiting, each one still gets this long. */
const MIN_MS = 1800

interface Card {
  tier: string
  badge: string
  title: string
  detail: string
  /** The coaching line, also spoken when the voice is on. */
  tip?: string
  /** Graded against the learner's plan, not the law. */
  plan?: boolean
}

/** Shows each score briefly at the bottom of the screen, below the driver's view of the road. */
export class ScoreToast {
  private root = document.createElement('div')
  private badge = document.createElement('strong')
  private title = document.createElement('b')
  private detail = document.createElement('span')
  private tip = document.createElement('span')
  private queue: Card[] = []
  /** The learner's own plan is on the road or on screen. */
  private planning = false
  private showingPlan = false
  private quiet = false
  private timer = 0
  private shownAt = 0

  constructor(parent: HTMLElement, bus: EventBus) {
    this.root.className = 'score-toast'
    this.root.setAttribute('role', 'status')
    const text = document.createElement('div')
    text.append(this.title, this.tip, this.detail)
    this.root.append(this.badge, text)
    this.root.hidden = true
    parent.append(this.root)

    bus.on('examChanged', ({ phase, kind }) => {
      // An exam keeps its verdicts for the end.
      this.quiet = phase === 'driving' && kind === 'exam'
      if (phase === 'driving' || phase === 'replay') return
      clearTimeout(this.timer)
      this.queue.length = 0
      this.root.hidden = true
    })
    bus.on('score', (score) => {
      if (this.quiet) return
      const facts = [score.measured, score.citation, `Average ${Math.round(score.average)}%`]
      this.add({ tier: score.tier, badge: `${score.percent}%`, title: score.title, detail: facts.filter(Boolean).join(' · '), tip: score.message })
    })
    bus.on('planStep', ({ tier, percent, title, detail }) => this.add({ tier, badge: `${percent}%`, title, detail: `Your plan · ${detail}`, plan: true }))
    bus.on('action', (action) => {
      if (action !== 'rewind') return
      // Plan grades from the rewound seconds no longer stand.
      this.queue = this.queue.filter((card) => !card.plan)
      if (this.showingPlan && !this.root.hidden) this.after(0)
    })
    bus.on('plannerChanged', ({ phase }) => {
      this.planning = phase !== 'off'
      // The planner's own bar has the floor.
      if (phase === 'planning' && !this.root.hidden) {
        clearTimeout(this.timer)
        this.queue.length = 0
        this.root.hidden = true
      }
    })
    bus.on('bumped', () => {
      this.show('note', '⟲', 'Bumped a building', 'Press R or Rewind to go back 5 seconds')
      this.after(SHOW_MS)
    })
    bus.on('coach', (line) => {
      const detail = this.planning ? 'Your plan' : 'Your instructor'
      // A grade on screen keeps its turn, and the line follows it.
      if (!this.root.hidden && this.root.dataset.tier !== 'note') {
        this.queue = this.queue.filter((card) => card.tier !== 'note')
        this.add({ tier: 'note', badge: '◆', title: line, detail, plan: this.planning })
        return
      }
      this.show('note', '◆', line, detail)
      this.after(SHOW_MS)
    })
    bus.on('scoresRewound', ({ removed, count, average }) => {
      if (this.quiet) return
      this.queue.length = 0
      this.show('rewound', '⟲', removed === 1 ? 'Score taken back' : `${removed} scores taken back`,
        count ? `Average ${Math.round(average)}%` : 'Try it again')
      this.after(SHOW_MS)
    })
  }

  private add(card: Card): void {
    this.queue.push(card)
    if (this.root.hidden) this.next()
    else this.after(Math.max(0, this.shownAt + MIN_MS - performance.now()))
  }

  private next = (): void => {
    const card = this.queue.shift()
    if (!card) {
      this.root.hidden = true
      return
    }
    this.show(card.tier, card.badge, card.title, card.detail, card.tip)
    this.showingPlan = !!card.plan
    this.after(this.queue.length ? MIN_MS : SHOW_MS)
  }

  private show(tier: string, badge: string, title: string, detail: string, tip = ''): void {
    this.root.dataset.tier = tier
    this.showingPlan = false
    this.badge.textContent = badge
    this.title.textContent = title
    this.detail.textContent = detail
    this.tip.textContent = tip
    this.tip.hidden = !tip
    this.root.hidden = false
    this.shownAt = performance.now()
  }

  private after(ms: number): void {
    clearTimeout(this.timer)
    this.timer = window.setTimeout(this.next, ms)
  }
}
