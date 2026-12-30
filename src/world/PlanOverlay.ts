import * as THREE from 'three'
import type { PinKind, PlannerView, PlanPin } from '../events.ts'
import type { DrivePath } from './laneGraph.ts'

type HeightAt = (x: number, z: number, from: number) => number
type RibbonPath = DrivePath & { readonly goldZones: readonly (readonly [number, number])[] }

const CYAN = new THREE.Color(0x22dcff)
const GOLD = new THREE.Color(0xffc62e)
const PEN = new THREE.Color(0xffffff)
/** Half widths of the bright core and of the glow around it. */
const CORE = 0.32
const GLOW = 1.25
/** Solid, solid, faded: the opacity across the ribbon from one edge to the other. */
const ACROSS: readonly [side: number, alpha: number][] = [[-GLOW, 0], [-CORE, 1], [CORE, 1], [GLOW, 0]]
const LIFT = 0.07
/** On-screen size of a pin while planning, as a fraction of the view height. */
const PIN_SIZE = 0.062
/** Beside the road while driving, so nothing hangs in front of the windshield. */
const POST_SIDE = 2.7
const POST_HEIGHT = 1.25
const POST_SIZE = 0.85

const COLORS: Record<PinKind, string> = {
  signalLeft: '#ffb02e', signalRight: '#ffb02e', fullStop: '#e5342b', yield: '#f4f6f8', mirrors: '#2f7de0', bikeLane: '#35c46a',
}
const TIERS: Record<string, string> = { gold: '#ffcf4a', green: '#5fd38a', yellow: '#ff9f45', red: '#ff7468' }

interface Marker {
  icon: THREE.Sprite
  label: THREE.Sprite
  /** What the label's picture shows now. */
  text: string
}

/** Draws the plan on the road: the pen stroke, the glowing ribbon, and a marker for every pin. */
export class PlanOverlay {
  readonly group = new THREE.Group()
  private heightAt: HeightAt
  private paint = new THREE.MeshBasicMaterial({ toneMapped: false,
    vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  })
  private ribbon = new THREE.Mesh(new THREE.BufferGeometry(), this.paint)
  private pen = new THREE.Mesh(new THREE.BufferGeometry(), this.paint)
  private path: RibbonPath | null = null
  private penLength = 0
  private markers = new Map<number, Marker>()
  private missing: THREE.Sprite[] = []
  private icons = new Map<string, THREE.SpriteMaterial>()
  private view: PlannerView | null = null

  constructor(heightAt: HeightAt) {
    this.heightAt = heightAt
    this.ribbon.renderOrder = 2
    this.pen.renderOrder = 3
    this.ribbon.frustumCulled = this.pen.frustumCulled = false
    this.group.add(this.ribbon, this.pen)
    this.group.visible = false
  }

  show(view: PlannerView, path: RibbonPath | null, stroke: readonly { x: number; z: number }[]): void {
    this.view = view
    this.group.visible = view.phase !== 'off'
    if (path !== this.path) {
      this.path = path
      this.ribbon.geometry.dispose()
      this.ribbon.geometry = path ? this.ribbonGeometry(path) : new THREE.BufferGeometry()
    }
    if (stroke.length !== this.penLength) {
      this.penLength = stroke.length
      this.pen.geometry.dispose()
      this.pen.geometry = stroke.length > 1 ? this.strip(stroke.map((p) => ({ ...p, y: this.heightAt(p.x, p.z, 0), color: PEN })))
        : new THREE.BufferGeometry()
    }
    this.pen.visible = stroke.length > 1

    const driving = view.phase === 'driving'
    // Quieter on the road, so it guides without distracting, and dimmer in a preview, so the ghost stands out.
    this.paint.opacity = driving ? 0.38 : view.phase === 'preview' || view.phase === 'running' ? 0.45 : 0.95
    const live = new Set(view.pins.map((p) => p.id))
    for (const [id, marker] of this.markers) if (!live.has(id)) this.drop(id, marker)
    for (const pin of view.pins) this.pin(pin, view, driving)

    while (this.missing.length < view.missing.length) {
      const sprite = new THREE.Sprite()
      sprite.renderOrder = 9
      this.missing.push(sprite)
      this.group.add(sprite)
    }
    this.missing.forEach((sprite, i) => {
      const spot = view.missing[i]
      sprite.visible = !!spot
      if (!spot) return
      sprite.material = this.icon('missing', spot.kind, false)
      sprite.position.set(spot.x, this.heightAt(spot.x, spot.z, spot.y) + 0.6, spot.z)
    })
  }

  /** Keeps markers one size on screen while planning. Call every frame. */
  update(camera: THREE.PerspectiveCamera): void {
    const { view } = this
    if (!view || view.phase === 'off') return
    if (view.phase === 'driving') {
      for (const { icon } of this.markers.values()) icon.scale.setScalar(POST_SIZE)
      return
    }
    const perMeter = 2 * Math.tan((camera.fov * Math.PI) / 360)
    for (const [id, { icon, label }] of this.markers) {
      const size = camera.position.distanceTo(icon.position) * perMeter * PIN_SIZE * (id === view.selected ? 1.25 : 1)
      icon.scale.setScalar(size)
      label.scale.set(size * 2.4, size * 0.6, 1)
    }
    for (const sprite of this.missing) {
      if (sprite.visible) sprite.scale.setScalar(camera.position.distanceTo(sprite.position) * perMeter * PIN_SIZE * 0.8)
    }
  }

  private pin(pin: PlanPin, view: PlannerView, driving: boolean): void {
    let marker = this.markers.get(pin.id)
    if (!marker) {
      marker = { icon: new THREE.Sprite(), label: new THREE.Sprite(new THREE.SpriteMaterial({ toneMapped: false, depthTest: false, fog: false })), text: '' }
      marker.icon.renderOrder = 10
      marker.label.renderOrder = 11
      // The label hangs just below its pin.
      marker.label.center.set(0.5, 1.95)
      this.group.add(marker.icon, marker.label)
      this.markers.set(pin.id, marker)
    }
    const { icon, label } = marker
    // While planning the ring shows the grade; in the preview it glows once the ghost gets there.
    const ring = view.phase === 'preview' || view.phase === 'running' ? (pin.lit ? 'lit' : 'waiting') : pin.tier ?? 'none'
    icon.material = this.icon(ring, pin.kind, driving)
    const side = driving ? POST_SIDE : 0
    const x = pin.x - Math.cos(pin.heading) * side
    const z = pin.z + Math.sin(pin.heading) * side
    icon.position.set(x, this.heightAt(x, z, pin.y) + (driving ? POST_HEIGHT : 0.6), z)
    label.position.copy(icon.position)
    label.visible = view.phase === 'planning'
    const text = `${pin.label}|${pin.tier}`
    if (label.visible && text !== marker.text) {
      marker.text = text
      label.material.map?.dispose()
      label.material.map = labelPicture(pin.label, TIERS[pin.tier ?? ''] ?? '#f2f4f6')
      label.material.needsUpdate = true
    }
  }

  private drop(id: number, { icon, label }: Marker): void {
    this.group.remove(icon, label)
    label.material.map?.dispose()
    label.material.dispose()
    this.markers.delete(id)
  }

  /** Icon materials are shared and kept: there are only a few dozen. */
  private icon(ring: string, kind: PinKind, solid: boolean): THREE.SpriteMaterial {
    const key = `${ring}:${kind}:${solid}`
    let material = this.icons.get(key)
    if (!material) {
      // Solid ones can be hidden by cars and buildings, as real signs are.
      material = new THREE.SpriteMaterial({ toneMapped: false, map: iconPicture(ring, kind), depthTest: solid, depthWrite: false, fog: false })
      this.icons.set(key, material)
    }
    return material
  }

  private ribbonGeometry(path: RibbonPath): THREE.BufferGeometry {
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    const points: { x: number; y: number; z: number; color: THREE.Color }[] = []
    const count = Math.ceil(path.end)
    for (let i = 0; i <= count; i++) {
      const s = (path.end * i) / count
      path.sample(s, spot)
      const gold = path.goldZones.some(([from, to]) => s >= from && s <= to)
      points.push({ x: spot.x, y: this.heightAt(spot.x, spot.z, spot.y), z: spot.z, color: gold ? GOLD : CYAN })
    }
    return this.strip(points)
  }

  /** A flat strip along points, bright in the middle and fading out at its edges. */
  private strip(points: readonly { x: number; y: number; z: number; color: THREE.Color }[]): THREE.BufferGeometry {
    const wide = ACROSS.length
    const position = new Float32Array(points.length * wide * 3)
    const color = new Float32Array(points.length * wide * 4)
    const index: number[] = []
    points.forEach((p, i) => {
      const a = points[Math.max(0, i - 1)]
      const b = points[Math.min(points.length - 1, i + 1)]
      const length = Math.hypot(b.x - a.x, b.z - a.z) || 1
      const [nx, nz] = [-(b.z - a.z) / length, (b.x - a.x) / length]
      ACROSS.forEach(([side, alpha], k) => {
        const n = i * wide + k
        position.set([p.x + nx * side, p.y + LIFT, p.z + nz * side], n * 3)
        color.set([p.color.r, p.color.g, p.color.b, alpha], n * 4)
        if (i && k) index.push(n - wide - 1, n - 1, n - wide, n - wide, n - 1, n)
      })
    })
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(color, 4))
    geometry.setIndex(index)
    return geometry
  }
}

function picture(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  draw(canvas.getContext('2d')!)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function labelPicture(text: string, color: string): THREE.CanvasTexture {
  return picture(256, 64, (g) => {
    g.font = '700 38px system-ui, sans-serif'
    const width = Math.min(250, g.measureText(text).width + 32)
    g.fillStyle = 'rgb(16 20 24 / 85%)'
    g.beginPath()
    g.roundRect(128 - width / 2, 4, width, 56, 16)
    g.fill()
    g.fillStyle = color
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(text, 128, 34, 220)
  })
}

/** A round badge with the action's own symbol, drawn rather than typed so it looks the same everywhere. */
function iconPicture(ring: string, kind: PinKind): THREE.CanvasTexture {
  return picture(128, 128, (g) => {
    const missing = ring === 'missing'
    const lit = ring === 'lit'
    if (lit) {
      const glow = g.createRadialGradient(64, 64, 40, 64, 64, 64)
      glow.addColorStop(0, 'rgb(255 214 92 / 95%)')
      glow.addColorStop(1, 'rgb(255 214 92 / 0%)')
      g.fillStyle = glow
      g.fillRect(0, 0, 128, 128)
    }
    g.globalAlpha = ring === 'waiting' ? 0.6 : 1
    g.beginPath()
    g.arc(64, 64, 46, 0, 2 * Math.PI)
    g.fillStyle = missing ? 'rgb(16 20 24 / 70%)' : '#14181c'
    g.fill()
    g.lineWidth = 9
    g.strokeStyle = missing ? '#ffa62b' : lit ? '#fff3c4' : TIERS[ring] ?? '#c3ccd4'
    if (missing) g.setLineDash([14, 10])
    g.stroke()
    g.setLineDash([])

    if (missing) {
      g.fillStyle = '#ffa62b'
      g.font = '800 60px system-ui, sans-serif'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillText('?', 64, 68)
      return
    }
    g.fillStyle = g.strokeStyle = COLORS[kind]
    g.beginPath()
    if (kind === 'signalLeft' || kind === 'signalRight') {
      const flip = kind === 'signalLeft' ? 1 : -1
      const arrow = [[-28, 0], [0, -26], [0, -11], [27, -11], [27, 11], [0, 11], [0, 26]]
      for (const [x, y] of arrow) g.lineTo(64 + x * flip, 64 + y)
      g.fill()
    } else if (kind === 'fullStop') {
      for (let i = 0; i < 8; i++) {
        const a = ((i + 0.5) * Math.PI) / 4
        g.lineTo(64 + Math.cos(a) * 32, 64 + Math.sin(a) * 32)
      }
      g.fill()
      g.fillStyle = '#ffffff'
      g.font = '800 20px system-ui, sans-serif'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      g.fillText('STOP', 64, 65)
    } else if (kind === 'yield') {
      for (const [x, y] of [[-29, -20], [29, -20], [0, 31]]) g.lineTo(64 + x, 64 + y)
      g.closePath()
      g.fill()
      g.lineWidth = 8
      g.lineJoin = 'round'
      g.strokeStyle = '#e5342b'
      g.stroke()
    } else if (kind === 'bikeLane') {
      g.lineWidth = 6
      g.strokeStyle = COLORS[kind]
      for (const x of [44, 84]) {
        g.beginPath()
        g.arc(x, 74, 14, 0, 2 * Math.PI)
        g.stroke()
      }
      g.beginPath()
      for (const [x, y] of [[44, 74], [56, 52], [76, 52], [62, 74], [44, 74]]) g.lineTo(x, y)
      g.moveTo(62, 74)
      g.lineTo(54, 46)
      g.moveTo(84, 74)
      g.lineTo(73, 44)
      g.lineTo(82, 42)
      g.stroke()
    } else {
      // A door mirror.
      g.roundRect(34, 46, 52, 34, 13)
      g.fill()
      g.fillRect(84, 66, 14, 9)
      g.strokeStyle = '#cfe4ff'
      g.lineWidth = 5
      g.beginPath()
      g.moveTo(46, 71)
      g.lineTo(60, 55)
      g.moveTo(60, 71)
      g.lineTo(70, 59)
      g.stroke()
    }
  })
}
