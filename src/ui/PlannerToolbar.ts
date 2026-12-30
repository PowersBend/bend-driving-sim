import type { EventBus, PinKind, PlannerView } from '../events.ts'
import { isPhone } from './isPhone.ts'

const CHIPS: { kind: PinKind; icon: string; label: string; short: string }[] = [
  { kind: 'signalLeft', icon: '↰', label: 'Signal Left', short: 'Left' },
  { kind: 'signalRight', icon: '↱', label: 'Signal Right', short: 'Right' },
  { kind: 'fullStop', icon: '⬣', label: 'Full Stop', short: 'Stop' },
  { kind: 'yield', icon: '▽', label: 'Yield', short: 'Yield' },
  { kind: 'bikeLane', icon: '⚭', label: 'Check Bike Lane', short: 'Bikes' },
  { kind: 'mirrors', icon: '◉', label: 'Check Mirrors', short: 'Mirrors' },
]
/** Pixels a press may move and still be a tap. */
const TAP = 8

/** The Plan Route button, and the slim bars that replace the driving buttons while planning. */
export class PlannerToolbar {
  private bus: EventBus
  private open = document.createElement('button')
  private root = document.createElement('div')
  private tip = document.createElement('p')
  private chips = new Map<PinKind, HTMLButtonElement>()
  private chipRow = document.createElement('div')
  private remove: HTMLButtonElement
  private clear: HTMLButtonElement
  private preview: HTMLButtonElement
  private drive: HTMLButtonElement
  private lesson = false

  constructor(toolbar: HTMLElement, parent: HTMLElement, bus: EventBus) {
    this.bus = bus
    const phone = isPhone()
    this.open.type = 'button'
    this.open.className = 'hud-button'
    this.open.textContent = phone ? 'Plan' : 'Sketch Route'
    this.open.title = 'Sketch a route from above'
    this.open.addEventListener('click', () => {
      this.open.blur()
      bus.emit('courseCommand', { type: 'sketch' })
    })
    this.open.hidden = true
    bus.on('freeformChanged', (on) => {
      this.open.hidden = !on
    })
    toolbar.append(this.open)

    this.root.className = 'planner'
    this.root.hidden = true
    const top = document.createElement('div')
    top.className = 'planner-top'
    this.tip.className = 'planner-tip'
    this.tip.setAttribute('role', 'status')
    this.clear = this.button('Clear', 'Erase the route and its pins', () => bus.emit('plannerCommand', { type: 'clear' }))
    const close = this.button('✕', 'Close (P)', () => bus.emit('action', 'togglePlanner'))
    top.append(this.tip, this.clear, close)

    const bottom = document.createElement('div')
    bottom.className = 'planner-bottom'
    this.chipRow.className = 'planner-chips'
    for (const { kind, icon, label, short } of CHIPS) this.chipRow.append(this.chip(kind, icon, label, phone ? short : label))
    const buttons = document.createElement('div')
    buttons.className = 'planner-chips'
    this.remove = this.button('Remove Pin', 'Remove the selected pin (Delete)', () => bus.emit('plannerCommand', { type: 'remove' }))
    this.preview = this.button('Preview Ghost', 'Watch the ghost drive your plan', () => bus.emit('plannerCommand', { type: 'preview' }))
    this.drive = this.button('Drive Plan', 'Drive this plan yourself', () => {
      if (this.lesson) bus.emit('courseCommand', { type: 'startTraffic' })
      else bus.emit('plannerCommand', { type: 'drive' })
    })
    this.drive.classList.add('planner-go')
    buttons.append(this.remove, this.preview, this.drive)
    bottom.append(this.chipRow, buttons)
    this.root.append(top, bottom)
    parent.append(this.root)

    bus.on('plannerChanged', (view) => {
      const planning = view.phase === 'planning' || view.phase === 'preview'
      this.root.hidden = !planning
      // A lesson playing out has its own bar, and wants the same room.
      parent.classList.toggle('planning', planning || view.phase === 'running')
      this.open.setAttribute('aria-pressed', String(view.phase === 'driving'))
      if (planning) this.show(view)
    })
  }

  private show({ phase, tip, hasRoute, armed, selected, pins, chips, lesson }: PlannerView): void {
    if (this.tip.textContent !== tip) this.tip.textContent = tip
    this.tip.dataset.tier = pins.find((p) => p.id === selected)?.tier ?? ''
    const editing = phase === 'planning'
    this.lesson = lesson
    this.preview.hidden = lesson
    this.drive.textContent = lesson ? 'Start Traffic' : 'Drive Plan'
    this.drive.title = lesson ? 'Set everyone in motion' : 'Drive this plan yourself'
    this.drive.setAttribute('aria-label', `${this.drive.textContent}: ${this.drive.title}`)
    for (const [kind, chip] of this.chips) {
      chip.hidden = !chips.includes(kind)
      chip.setAttribute('aria-pressed', String(kind === armed))
      chip.disabled = !hasRoute || !editing
    }
    this.clear.disabled = !hasRoute || !editing
    this.remove.hidden = selected === null
    this.preview.disabled = this.drive.disabled = !hasRoute
    this.preview.textContent = editing ? 'Preview Ghost' : 'Stop Preview'
  }

  private button(text: string, title: string, press: () => void): HTMLButtonElement {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'hud-button'
    el.textContent = text
    el.title = title
    el.setAttribute('aria-label', title)
    el.addEventListener('click', () => {
      el.blur()
      press()
    })
    return el
  }

  /** A chip can be tapped and then placed, or dragged straight onto the road. */
  private chip(kind: PinKind, icon: string, label: string, text: string): HTMLButtonElement {
    const el = this.button('', label, () => {})
    el.classList.add('planner-chip')
    el.dataset.kind = kind
    const mark = document.createElement('i')
    mark.textContent = icon
    mark.setAttribute('aria-hidden', 'true')
    el.append(mark, text)
    let start: { x: number; y: number } | null = null
    let dragging = false
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      el.setPointerCapture(e.pointerId)
      start = { x: e.clientX, y: e.clientY }
      dragging = false
    })
    el.addEventListener('pointermove', (e) => {
      if (!start) return
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP) dragging = true
      if (dragging) this.bus.emit('plannerCommand', { type: 'dragChip', kind, x: e.clientX, y: e.clientY })
    })
    el.addEventListener('pointerup', (e) => {
      if (start && dragging) this.bus.emit('plannerCommand', { type: 'dropChip', kind, x: e.clientX, y: e.clientY })
      start = null
    })
    el.addEventListener('pointercancel', (e) => {
      if (start && dragging) this.bus.emit('plannerCommand', { type: 'dropChip', kind, x: e.clientX, y: e.clientY })
      start = null
    })
    // Clicks also come from Enter and Space.
    el.addEventListener('click', () => {
      if (!dragging) this.bus.emit('plannerCommand', { type: 'arm', kind })
      dragging = false
    })
    this.chips.set(kind, el)
    return el
  }
}
