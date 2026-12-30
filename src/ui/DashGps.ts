import type { EventBus } from '../events.ts'
import type { ExamView } from '../modes/ExamRoute.ts'
import type { DrivePath } from '../world/laneGraph.ts'

const WIDTH = 512
const HEIGHT = 288
/** Pixels per meter. */
const SCALE = 1.35
const REDRAW_MS = 200

/** Draws the dashboard GPS: the route ahead with the car's heading up, and the next direction. */
export class DashGps {
  readonly canvas = document.createElement('canvas')
  private g: CanvasRenderingContext2D
  private view: ExamView | null = null
  private drawnAt = 0
  private idle = false
  private spot = { x: 0, y: 0, z: 0, heading: 0 }

  constructor(bus: EventBus) {
    this.canvas.width = WIDTH
    this.canvas.height = HEIGHT
    this.g = this.canvas.getContext('2d')!
    bus.on('examChanged', (view) => {
      this.view = view
    })
  }

  /** Redraws a few times a second. True if the picture changed. */
  update(now: number, path: DrivePath | null, s: number, car: { x: number; z: number; heading: number }): boolean {
    const routing = this.view?.phase === 'driving' && !!path
    if (routing ? now - this.drawnAt < REDRAW_MS : this.idle) return false
    this.drawnAt = now
    this.idle = !routing
    const { g } = this
    g.fillStyle = '#0f1a24'
    g.fillRect(0, 0, WIDTH, HEIGHT)
    g.textAlign = 'center'
    if (!routing) {
      g.fillStyle = '#7d93a6'
      g.font = '600 34px system-ui, sans-serif'
      g.fillText('Bend, Oregon', WIDTH / 2, 138)
      g.font = '24px system-ui, sans-serif'
      g.fillText('No route set', WIDTH / 2, 176)
      return true
    }

    // The car sits low on the map, so most of it shows what is ahead.
    const sin = Math.sin(car.heading)
    const cos = Math.cos(car.heading)
    g.lineCap = g.lineJoin = 'round'
    for (const [width, color] of [[26, '#24455e'], [12, '#35e0ff']] as const) {
      g.beginPath()
      for (let d = Math.max(0, s - 40); d < Math.min(path.end, s + 220); d += 4) {
        path.sample(d, this.spot)
        const dx = this.spot.x - car.x
        const dz = this.spot.z - car.z
        g.lineTo(WIDTH / 2 - (dx * cos - dz * sin) * SCALE, 232 - (dx * sin + dz * cos) * SCALE)
      }
      g.lineWidth = width
      g.strokeStyle = color
      g.stroke()
    }
    g.fillStyle = '#ffcf4a'
    g.beginPath()
    for (const [x, y] of [[0, -20], [14, 16], [0, 8], [-14, 16]]) g.lineTo(WIDTH / 2 + x, 232 + y)
    g.fill()

    const { text, distance } = this.view!
    g.fillStyle = 'rgb(12 20 28 / 88%)'
    g.fillRect(0, 0, WIDTH, 78)
    g.fillStyle = '#ffffff'
    g.font = '700 32px system-ui, sans-serif'
    g.fillText(distance, WIDTH / 2, 33, WIDTH - 20)
    g.fillStyle = '#cfe0ee'
    g.font = '24px system-ui, sans-serif'
    g.fillText(text, WIDTH / 2, 64, WIDTH - 20)
    return true
  }
}
