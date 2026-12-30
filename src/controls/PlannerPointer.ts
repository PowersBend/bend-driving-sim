/** What the planner's pointer and keys ask for. Positions are client pixels. */
export interface PlannerGestures {
  /** True if the press took hold of something. Otherwise the drag moves the map. */
  press(x: number, y: number): boolean
  drag(x: number, y: number): void
  release(): void
  /** A second finger turned the stroke into a camera move. */
  cancel(): void
  pan(dx: number, dy: number): void
  /** Turn and tilt, in pixels dragged. */
  orbit(dx: number, dy: number): void
  /** Turn by an angle in radians. */
  twist(angle: number): void
  /** Above 1 moves closer. */
  zoom(factor: number): void
  remove(): void
  close(): void
}

const PAN_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
  KeyA: [1, 0], KeyD: [-1, 0], KeyW: [0, 1], KeyS: [0, -1],
}
/** Pixels a second. */
const PAN_SPEED = 700
/** While drawing this close to the edge of the view, as a fraction of its size, the map follows. */
const EDGE = 0.1

interface Finger { x: number; y: number }

/**
 * Mouse, touch and keys for the route planner. One finger or the left button draws, or slides the map if
 * there is nothing to draw with there; two fingers, the other buttons and the wheel move the camera. Mounted only while planning, in place of the driving controls.
 */
export class PlannerPointer {
  private view: HTMLElement
  private to: PlannerGestures
  private fingers = new Map<number, Finger>()
  private mode: 'draw' | 'orbit' | 'pan' | 'pinch' | null = null
  private held = new Set<string>()

  constructor(view: HTMLElement, gestures: PlannerGestures) {
    this.view = view
    this.to = gestures
    view.addEventListener('pointerdown', this.onDown)
    view.addEventListener('pointermove', this.onMove)
    view.addEventListener('lostpointercapture', this.onUp)
    view.addEventListener('contextmenu', this.onMenu)
    view.addEventListener('wheel', this.onWheel, { passive: false })
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  dispose(): void {
    const { view } = this
    view.removeEventListener('pointerdown', this.onDown)
    view.removeEventListener('pointermove', this.onMove)
    view.removeEventListener('lostpointercapture', this.onUp)
    view.removeEventListener('contextmenu', this.onMenu)
    view.removeEventListener('wheel', this.onWheel)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    for (const id of this.fingers.keys()) if (view.hasPointerCapture(id)) view.releasePointerCapture(id)
  }

  /** Call once per frame, for held keys and drawing at the edge of the view. */
  update(dt: number): void {
    let x = 0
    let y = 0
    for (const code of this.held) {
      x += PAN_KEYS[code][0]
      y += PAN_KEYS[code][1]
    }
    if (this.mode === 'draw') {
      const [finger] = this.fingers.values()
      const { left, top, width, height } = this.view.getBoundingClientRect()
      const u = (finger.x - left) / width
      const v = (finger.y - top) / height
      x += u < EDGE ? 1 : u > 1 - EDGE ? -1 : 0
      y += v < EDGE ? 1 : v > 1 - EDGE ? -1 : 0
      if (x || y) this.to.drag(finger.x, finger.y)
    }
    if (x || y) this.to.pan(x * PAN_SPEED * dt, y * PAN_SPEED * dt)
  }

  private onDown = (e: PointerEvent): void => {
    if (this.fingers.size >= 2) return
    e.preventDefault()
    this.view.setPointerCapture(e.pointerId)
    this.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (this.fingers.size === 2) {
      if (this.mode === 'draw') this.to.cancel()
      this.mode = 'pinch'
    } else if (e.button === 2) this.mode = 'orbit'
    else if (e.button === 1) this.mode = 'pan'
    else this.mode = this.to.press(e.clientX, e.clientY) ? 'draw' : 'pan'
  }

  private onMove = (e: PointerEvent): void => {
    const finger = this.fingers.get(e.pointerId)
    if (!finger) return
    const dx = e.clientX - finger.x
    const dy = e.clientY - finger.y
    if (this.mode === 'pinch') this.pinch(finger, e.clientX, e.clientY)
    finger.x = e.clientX
    finger.y = e.clientY
    if (this.mode === 'draw') this.to.drag(finger.x, finger.y)
    else if (this.mode === 'orbit') this.to.orbit(dx, dy)
    else if (this.mode === 'pan') this.to.pan(dx, dy)
  }

  /** One of two fingers moved: slide, spread and twist all follow it. */
  private pinch(finger: Finger, x: number, y: number): void {
    const other = [...this.fingers.values()].find((f) => f !== finger)
    if (!other) return
    const before = Math.hypot(finger.x - other.x, finger.y - other.y)
    const after = Math.hypot(x - other.x, y - other.y)
    this.to.pan((x - finger.x) / 2, (y - finger.y) / 2)
    if (before < 20 || after < 20) return
    this.to.zoom(after / before)
    const turn = Math.atan2(y - other.y, x - other.x) - Math.atan2(finger.y - other.y, finger.x - other.x)
    this.to.twist(Math.atan2(Math.sin(turn), Math.cos(turn)))
  }

  private onUp = (e: PointerEvent): void => {
    if (!this.fingers.delete(e.pointerId)) return
    const { mode } = this
    // After a pinch, the finger left behind does nothing until it is lifted too.
    this.mode = null
    if (mode === 'draw') this.to.release()
  }

  private onMenu = (e: Event): void => {
    e.preventDefault()
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    // Some mice report lines instead of pixels.
    this.to.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)))
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (PAN_KEYS[e.code]) {
      e.preventDefault()
      this.held.add(e.code)
    } else if (e.repeat) return
    else if (e.code === 'KeyP' || e.code === 'Escape') this.to.close()
    else if (e.code === 'Delete' || e.code === 'Backspace') this.to.remove()
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code)
  }

  private onBlur = (): void => {
    this.held.clear()
  }
}
