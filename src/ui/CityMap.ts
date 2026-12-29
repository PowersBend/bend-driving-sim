import type { EventBus, MapView } from '../events.ts'
import type { CityMapData, MapRoad, RoadClass } from '../world/cityMap.ts'

/** Drawn in this order. Widths are meters, with a floor in screen pixels so roads never vanish. */
const STYLES: Record<RoadClass, { color: string; width: number; minPx: number; minScale: number; labelScale: number }> = {
  service: { color: '#4a5560', width: 5, minPx: 0.5, minScale: 0.5, labelScale: 2.5 },
  local: { color: '#8a959f', width: 8, minPx: 1, minScale: 0, labelScale: 0.8 },
  collector: { color: '#c9d1d8', width: 10, minPx: 1.5, minScale: 0, labelScale: 0.35 },
  arterial: { color: '#f2d58a', width: 13, minPx: 2.5, minScale: 0, labelScale: 0.18 },
  highway: { color: '#f08c5a', width: 15, minPx: 3, minScale: 0, labelScale: 0.18 },
}
const CLASS_ORDER = Object.keys(STYLES) as RoadClass[]

/** Pixels per meter. */
const MIN_SCALE = 0.1
const MAX_SCALE = 8
const START_SCALE = 0.7
/** A press that moves less than this many pixels is a click, not a pan. */
const CLICK_SLOP = 6
/** How close to a road, in pixels and at least in meters, a click must be. */
const REACH_PX = 16
const REACH_METERS = 8
const FONT = '12px system-ui, sans-serif'
const HINT = 'Click a road to move there. On two-way streets, click the side you want to drive on.'

interface Label {
  name: string
  roadClass: RoadClass
  x: number
  z: number
  angle: number
}

/** Full-screen overhead map: pan, zoom, and click a road to move the car there. */
export class CityMap {
  private button = document.createElement('button')
  private overlay = document.createElement('div')
  private canvas = document.createElement('canvas')
  private status = document.createElement('p')
  private bus: EventBus
  private load: () => Promise<CityMapData>
  private data: CityMapData | null = null
  private paths = new Map<RoadClass, Path2D>()
  private labels: Label[] = []
  private car: MapView = { open: false, x: 0, z: 0, heading: 0 }
  private centerX = 0
  private centerZ = 0
  private scale = START_SCALE
  private width = 0
  private height = 0
  private frame = 0
  private pointers = new Map<number, { x: number; y: number }>()
  private travel = 0
  private resizer = new ResizeObserver(() => this.resize())

  constructor(toolbar: HTMLElement, parent: HTMLElement, bus: EventBus, load: () => Promise<CityMapData>) {
    this.bus = bus
    this.load = load

    this.button.type = 'button'
    this.button.className = 'hud-button'
    this.button.textContent = 'Map (M)'
    this.button.addEventListener('click', () => {
      this.button.blur()
      bus.emit('action', 'toggleMap')
    })

    this.overlay.className = 'map-overlay'
    this.overlay.hidden = true
    this.overlay.setAttribute('role', 'dialog')
    this.overlay.setAttribute('aria-modal', 'true')
    this.overlay.setAttribute('aria-label', 'Map of Bend')
    const bar = document.createElement('div')
    bar.className = 'map-bar'
    this.status.setAttribute('role', 'status')
    bar.append(this.status,
      this.control('−', 'Zoom out', () => this.zoom(1 / 1.5)),
      this.control('+', 'Zoom in', () => this.zoom(1.5)),
      this.control('Find car', 'Center on the car', () => this.centerOnCar()),
      this.control('Close', 'Close the map', () => bus.emit('action', 'toggleMap')))
    this.canvas.className = 'map-canvas'
    this.overlay.append(bar, this.canvas)
    toolbar.append(this.button)
    parent.append(this.overlay)

    this.canvas.addEventListener('wheel', this.onWheel, { passive: false })
    this.canvas.addEventListener('pointerdown', this.onPointerDown)
    this.canvas.addEventListener('pointermove', this.onPointerMove)
    this.canvas.addEventListener('pointerup', this.onPointerUp)
    this.canvas.addEventListener('pointercancel', this.onPointerCancel)
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault())

    bus.on('mapChanged', (view) => (view.open ? this.open(view) : this.close()))  }

  private control(text: string, label: string, press: () => void): HTMLButtonElement {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = text
    el.setAttribute('aria-label', label)
    el.addEventListener('click', () => {
      press()
      // Keeps Space and Enter from repeating the press while driving.
      el.blur()
    })
    return el
  }

  private open(view: MapView): void {
    this.car = view
    this.overlay.hidden = false
    this.pointers.clear()
    this.centerOnCar()
    this.resizer.observe(this.canvas)
    window.addEventListener('keydown', this.onKeyDown)
    this.status.textContent = this.data ? HINT : 'Loading the map…'
    if (!this.data) {
      this.load()
        .then((data) => this.setData(data))
        .catch((error: unknown) => {
          console.warn('The city map did not load.', error)
          this.status.textContent = 'The map did not load. Close it and try again.'
        })
    }
  }

  private close(): void {
    this.overlay.hidden = true
    this.resizer.disconnect()
    window.removeEventListener('keydown', this.onKeyDown)
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private setData(data: CityMapData): void {
    if (this.data) return
    this.data = data
    for (const roadClass of CLASS_ORDER) this.paths.set(roadClass, new Path2D())
    for (const road of data.roads) {
      const path = this.paths.get(road.roadClass)!
      road.centerline.forEach(([x, , z], i) => (i ? path.lineTo(x, z) : path.moveTo(x, z)))
    }
    this.labels = buildLabels(data.roads)
    this.status.textContent = HINT
    this.redraw()
  }

  private centerOnCar(): void {
    this.centerX = this.car.x
    this.centerZ = this.car.z
    this.redraw()
  }

  private resize(): void {
    const ratio = Math.min(devicePixelRatio, 2)
    this.width = this.canvas.clientWidth
    this.height = this.canvas.clientHeight
    this.canvas.width = Math.round(this.width * ratio)
    this.canvas.height = Math.round(this.height * ratio)
    this.redraw()
  }

  /** Zooms about a point on the canvas, so what is under the cursor stays there. */
  private zoom(factor: number, px = this.width / 2, py = this.height / 2): void {
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * factor))
    const shift = 1 / this.scale - 1 / next
    this.centerX += (px - this.width / 2) * shift
    this.centerZ += (py - this.height / 2) * shift
    this.scale = next
    this.redraw()
  }

  private redraw(): void {
    if (!this.overlay.hidden) this.frame ||= requestAnimationFrame(() => this.draw())
  }

  /** North is up: screen right is +X (east) and screen down is +Z (south). */
  private draw(): void {
    this.frame = 0
    const ctx = this.canvas.getContext('2d')
    if (!ctx || !this.width) return
    const ratio = this.canvas.width / this.width
    const { scale } = this
    const toX = (x: number) => (x - this.centerX) * scale + this.width / 2
    const toY = (z: number) => (z - this.centerZ) * scale + this.height / 2

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    ctx.setTransform(scale * ratio, 0, 0, scale * ratio, toX(0) * ratio, toY(0) * ratio)
    ctx.lineCap = ctx.lineJoin = 'round'
    for (const roadClass of CLASS_ORDER) {
      const style = STYLES[roadClass]
      const path = this.paths.get(roadClass)
      if (!path || scale < style.minScale) continue
      ctx.strokeStyle = style.color
      ctx.lineWidth = Math.max(style.width, style.minPx / scale)
      ctx.stroke(path)
    }

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.font = FONT
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineWidth = 3
    ctx.strokeStyle = '#10151a'
    const taken: DOMRect[] = []
    /** Writes text unless it would overlap something already written. */
    const write = (text: string, x: number, y: number, angle: number, color: string) => {
      if (x < 0 || y < 0 || x > this.width || y > this.height) return
      const w = ctx.measureText(text).width + 8
      const cos = Math.abs(Math.cos(angle))
      const sin = Math.abs(Math.sin(angle))
      const box = new DOMRect(x - (w * cos + 16 * sin) / 2, y - (w * sin + 16 * cos) / 2,
        w * cos + 16 * sin, w * sin + 16 * cos)
      if (taken.some((o) => box.left < o.right && box.right > o.left && box.top < o.bottom && box.bottom > o.top)) return
      taken.push(box)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(angle)
      ctx.strokeText(text, 0, 0)
      ctx.fillStyle = color
      ctx.fillText(text, 0, 0)
      ctx.restore()
    }

    // Landmarks go first so street names give way to them.
    for (const { name, x, z } of this.data?.landmarks ?? []) {
      ctx.beginPath()
      ctx.arc(toX(x), toY(z), 5, 0, 2 * Math.PI)
      ctx.fillStyle = '#5fd0ff'
      ctx.fill()
      write(name, toX(x), toY(z) - 14, 0, '#5fd0ff')
    }
    for (const label of this.labels) {
      if (scale >= STYLES[label.roadClass].labelScale) {
        write(label.name, toX(label.x), toY(label.z), label.angle, '#ffffff')
      }
    }
    this.drawCar(ctx, toX(this.car.x), toY(this.car.z))
    ctx.fillStyle = '#c3ccd4'
    ctx.fillText('▲ N', this.width - 24, 18)
  }

  private drawCar(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    ctx.save()
    ctx.translate(x, y)
    // The arrow is drawn pointing down the screen, which is heading 0 (south).
    ctx.rotate(-this.car.heading)
    ctx.beginPath()
    ctx.moveTo(0, 13)
    ctx.lineTo(9, -9)
    ctx.lineTo(0, -4)
    ctx.lineTo(-9, -9)
    ctx.closePath()
    ctx.fillStyle = '#ffa62b'
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  private pick(px: number, py: number): void {
    if (!this.data) return
    const x = this.centerX + (px - this.width / 2) / this.scale
    const z = this.centerZ + (py - this.height / 2) / this.scale
    const visible = new Set(CLASS_ORDER.filter((c) => this.scale >= STYLES[c].minScale))
    const spawn = this.data.spawnNear(x, z, Math.max(REACH_METERS, REACH_PX / this.scale), visible)
    if (spawn) this.bus.emit('spawnRequested', spawn)
    else this.status.textContent = 'No road there. Click closer to a road.'
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Escape' && !e.repeat) this.bus.emit('action', 'toggleMap')
  }

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault()
    // Line-based wheels report far smaller numbers than pixel-based ones.
    const pixels = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 30 : e.deltaY
    this.zoom(Math.exp(-pixels * 0.0015), e.offsetX, e.offsetY)
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return
    this.canvas.setPointerCapture(e.pointerId)
    // A second finger makes the gesture a pinch, never a click.
    this.travel = this.pointers.size ? CLICK_SLOP : 0
    this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY })
  }

  private onPointerMove = (e: PointerEvent): void => {
    const pointer = this.pointers.get(e.pointerId)
    if (!pointer) return
    const dx = e.offsetX - pointer.x
    const dy = e.offsetY - pointer.y
    const other = [...this.pointers].find(([id]) => id !== e.pointerId)?.[1]
    const before = other ? Math.hypot(pointer.x - other.x, pointer.y - other.y) : 0
    pointer.x = e.offsetX
    pointer.y = e.offsetY
    this.travel += Math.hypot(dx, dy)
    if (this.travel < CLICK_SLOP) return
    this.canvas.classList.add('dragging')
    // With two fingers, each one moves the midpoint by half as much.
    const share = other ? 0.5 : 1
    this.centerX -= (dx * share) / this.scale
    this.centerZ -= (dy * share) / this.scale
    if (other && before > 0) {
      const after = Math.hypot(pointer.x - other.x, pointer.y - other.y)
      this.zoom(after / before, (pointer.x + other.x) / 2, (pointer.y + other.y) / 2)
    }
    this.redraw()
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return
    this.canvas.classList.remove('dragging')
    if (!this.pointers.size && this.travel < CLICK_SLOP) this.pick(e.offsetX, e.offsetY)
  }

  private onPointerCancel = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId)
    this.canvas.classList.remove('dragging')
  }
}

/** One label spot per stretch of named road, longest first so main stretches win the space. */
function buildLabels(roads: MapRoad[]): Label[] {
  const found: (Label & { rank: number; length: number })[] = []
  for (const { name, roadClass, centerline } of roads) {
    if (!name) continue
    let length = 0
    let longest = 0
    let at = 1
    for (let i = 1; i < centerline.length; i++) {
      const step = Math.hypot(centerline[i][0] - centerline[i - 1][0], centerline[i][2] - centerline[i - 1][2])
      length += step
      if (step > longest) {
        longest = step
        at = i
      }
    }
    if (!longest) continue
    const [ax, , az] = centerline[at - 1]
    const [bx, , bz] = centerline[at]
    let angle = Math.atan2(bz - az, bx - ax)
    // Keep text upright.
    if (angle > Math.PI / 2) angle -= Math.PI
    else if (angle < -Math.PI / 2) angle += Math.PI
    found.push({
      name: name.replace(/^(North|South)(east|west) /, (_, a: string, b: string) => `${a[0]}${b[0].toUpperCase()} `),
      roadClass, x: (ax + bx) / 2, z: (az + bz) / 2, angle, rank: CLASS_ORDER.indexOf(roadClass), length,
    })
  }
  return found.sort((a, b) => b.rank - a.rank || b.length - a.length)
}
