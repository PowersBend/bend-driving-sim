import type { LookInput } from './types.ts'

type Direction = 'left' | 'right' | 'back'

const KEYS: Record<string, Direction> = { KeyZ: 'left', KeyX: 'right', KeyB: 'back' }
/** A press shorter than this is a tap, which holds the glance for GLANCE_TIME (seconds). */
const TAP_TIME = 0.25
const GLANCE_TIME = 0.9

/** Look keys and pointer drag on the 3D view. Works alongside every control mode. */
export class LookControls {
  private view: HTMLElement
  private heldFor = new Map<Direction, number>()
  private glance = new Map<Direction, number>()
  private pointer: number | null = null
  private lastX = 0
  private lastY = 0
  private dragX = 0
  private dragY = 0

  constructor(view: HTMLElement) {
    this.view = view
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
    view.addEventListener('pointerdown', this.onPointerDown)
    view.addEventListener('pointermove', this.onPointerMove)
    view.addEventListener('lostpointercapture', this.onPointerEnd)
    view.addEventListener('contextmenu', this.onContextMenu)
  }

  update(dt: number, out: LookInput): void {
    for (const [direction, time] of this.heldFor) this.heldFor.set(direction, time + dt)
    for (const [direction, left] of this.glance) {
      if (left <= dt) this.glance.delete(direction)
      else this.glance.set(direction, left - dt)
    }
    out.left = this.isActive('left')
    out.right = this.isActive('right')
    out.back = this.isActive('back')
    out.dragging = this.pointer !== null
    out.dragX = this.dragX
    out.dragY = this.dragY
    out.stickX = 0
    out.stickY = 0
    this.dragX = 0
    this.dragY = 0
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    this.view.removeEventListener('pointerdown', this.onPointerDown)
    this.view.removeEventListener('pointermove', this.onPointerMove)
    this.view.removeEventListener('lostpointercapture', this.onPointerEnd)
    this.view.removeEventListener('contextmenu', this.onContextMenu)
    if (this.pointer !== null && this.view.hasPointerCapture(this.pointer)) {
      this.view.releasePointerCapture(this.pointer)
    }
  }

  private isActive(direction: Direction): boolean {
    return this.heldFor.has(direction) || this.glance.has(direction)
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const direction = KEYS[e.code]
    if (!direction || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    // A new look replaces any glance still being held from an earlier tap.
    this.glance.clear()
    this.heldFor.set(direction, 0)
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    const direction = KEYS[e.code]
    const time = direction && this.heldFor.get(direction)
    if (time === undefined) return
    this.heldFor.delete(direction)
    if (time < TAP_TIME) this.glance.set(direction, GLANCE_TIME)
  }

  private onBlur = (): void => {
    this.heldFor.clear()
    this.glance.clear()
  }

  private onPointerDown = (e: PointerEvent): void => {
    // Left or right mouse button, or the first finger. Other fingers stay free for pedals.
    if (this.pointer !== null || (e.button !== 0 && e.button !== 2)) return
    e.preventDefault()
    this.view.setPointerCapture(e.pointerId)
    this.pointer = e.pointerId
    this.lastX = e.clientX
    this.lastY = e.clientY
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.pointer) return
    this.dragX += e.clientX - this.lastX
    this.dragY += e.clientY - this.lastY
    this.lastX = e.clientX
    this.lastY = e.clientY
  }

  private onPointerEnd = (e: PointerEvent): void => {
    if (e.pointerId === this.pointer) this.pointer = null
  }

  private onContextMenu = (e: Event): void => {
    e.preventDefault()
  }
}
