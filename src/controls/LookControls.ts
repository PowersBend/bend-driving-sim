import type { LookInput } from './types.ts'

type Direction = 'left' | 'right' | 'back'

const KEYS: Record<string, Direction> = { KeyZ: 'left', KeyX: 'right', KeyB: 'back' }
/** In touch mode, look drags start in this top part of the view, clear of the pedals and steering. */
const TOUCH_ZONE = 0.6

/** Look keys and pointer drag on the 3D view. Works alongside every control mode. */
export class LookControls {
  private view: HTMLElement
  private touchMode: boolean
  private held = new Set<Direction>()
  private pointer: number | null = null
  private lastX = 0
  private lastY = 0
  private dragX = 0
  private dragY = 0

  constructor(view: HTMLElement, touchMode: boolean) {
    this.view = view
    this.touchMode = touchMode
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
    view.addEventListener('pointerdown', this.onPointerDown)
    view.addEventListener('pointermove', this.onPointerMove)
    view.addEventListener('lostpointercapture', this.onPointerEnd)
    view.addEventListener('contextmenu', this.onContextMenu)
  }

  update(out: LookInput): void {
    out.left = this.held.has('left')
    out.right = this.held.has('right')
    out.back = this.held.has('back')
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

  private onKeyDown = (e: KeyboardEvent): void => {
    const direction = KEYS[e.code]
    if (!direction || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    this.held.add(direction)
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    const direction = KEYS[e.code]
    if (direction) this.held.delete(direction)
  }

  private onBlur = (): void => {
    this.held.clear()
  }

  private onPointerDown = (e: PointerEvent): void => {
    // Left or right mouse button, or the first finger. Other fingers stay free for pedals.
    if (this.pointer !== null || (e.button !== 0 && e.button !== 2)) return
    if (this.touchMode && e.pointerType === 'touch') {
      const { top, height } = this.view.getBoundingClientRect()
      if (e.clientY - top > height * TOUCH_ZONE) return
    }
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
