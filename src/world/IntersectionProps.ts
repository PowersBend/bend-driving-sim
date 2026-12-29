import * as THREE from 'three'
import type { NavApproach, NavLink, Point3, SignalHeadKind, TileNav } from './navTypes.ts'
import { leftLight, planSignals, throughLight, type LeftLight, type SignalPlan } from './signalPhases.ts'

const SIGN_HEIGHT = 2.35
const HEAD_DEPTH = 0.22
const LENS_RADIUS = 0.13
const LENS_GAP = 0.33
const BLINK_SECONDS = 1

const OFF = { red: 0x3a0d0b, yellow: 0x38290a, green: 0x0b2c1a }
const ON = { red: 0xff2a1c, yellow: 0xffb300, green: 0x19e07a }
type Hue = keyof typeof ON

/** Lenses from top to bottom. Four-section heads put the flashing yellow arrow above the green one. */
const SECTIONS: Record<SignalHeadKind, { hue: Hue; lit: LeftLight }[]> = {
  circular: [{ hue: 'red', lit: 'red' }, { hue: 'yellow', lit: 'yellow' }, { hue: 'green', lit: 'green' }],
  green_arrow: [{ hue: 'red', lit: 'red' }, { hue: 'yellow', lit: 'yellow' }, { hue: 'green', lit: 'green' }],
  flashing_yellow_arrow: [
    { hue: 'red', lit: 'red' }, { hue: 'yellow', lit: 'yellow' },
    { hue: 'yellow', lit: 'flashing_yellow' }, { hue: 'green', lit: 'green' },
  ],
}

interface Lens {
  mesh: 'round' | 'arrow'
  slot: number
  hue: Hue
  lit: LeftLight
}

/** One approach's lenses, recolored only when its lights change. */
interface Lamp {
  plan: SignalPlan
  index: number
  left: boolean
  lenses: Lens[]
  shown: string
}

/**
 * Stop signs, yield signs and traffic signals for the loaded tiles.
 * Every part is instanced, so the whole neighborhood takes a handful of draw calls.
 */
export class IntersectionProps {
  readonly group = new THREE.Group()
  private parts: Record<'pole' | 'stop' | 'yield' | 'housing' | 'round' | 'arrow', { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }>
  private lamps: Lamp[] = []
  private lenses: { round?: THREE.InstancedMesh; arrow?: THREE.InstancedMesh } = {}
  private color = new THREE.Color()

  constructor() {
    const metal = new THREE.MeshLambertMaterial({ color: 0x8c949a })
    const back = new THREE.MeshLambertMaterial({ color: 0x9aa1a6 })
    const face = (map: THREE.Texture) => [back, new THREE.MeshLambertMaterial({ map }), back]
    this.parts = {
      pole: { geometry: new THREE.CylinderGeometry(1, 1, 1, 8), material: metal },
      stop: { geometry: plate(8, 0.41, Math.PI / 8), material: face(stopFace()) },
      yield: { geometry: plate(3, 0.55, 0), material: face(yieldFace()) },
      housing: { geometry: new THREE.BoxGeometry(1, 1, 1), material: new THREE.MeshLambertMaterial({ color: 0x1c1e20 }) },
      round: { geometry: new THREE.CircleGeometry(LENS_RADIUS, 14), material: new THREE.MeshBasicMaterial() },
      arrow: { geometry: leftArrow(), material: new THREE.MeshBasicMaterial() },
    }
  }

  /** Replaces everything with what the loaded tiles need. */
  rebuild(tiles: Iterable<TileNav>): void {
    const matrices: Record<keyof typeof this.parts, THREE.Matrix4[]> = { pole: [], stop: [], yield: [], housing: [], round: [], arrow: [] }
    const navs = [...tiles]
    const links = new Map<string, NavLink>()
    for (const nav of navs) for (const link of nav.links) links.set(link.id, link)
    this.lamps = []

    for (const control of navs.flatMap((nav) => nav.controls)) {
      const plan = control.type === 'traffic_signals' ? planSignals(control) : null
      control.approaches.forEach((approach, index) => {
        if (plan) this.addSignal(approach, index, plan, links, matrices)
        else {
          const [x, y, z] = approach.post
          matrices.pole.push(rod(x, y, z, x, y + SIGN_HEIGHT + 0.3, z, 0.035))
          matrices[control.type === 'stop' ? 'stop' : 'yield'].push(facing(x, y + SIGN_HEIGHT, z, approach.facing, 0.06))
        }
      })
    }

    for (const child of [...this.group.children]) (child as THREE.InstancedMesh).dispose()
    this.group.clear()
    this.lenses = {}
    for (const name of Object.keys(matrices) as (keyof typeof matrices)[]) {
      if (!matrices[name].length) continue
      const mesh = new THREE.InstancedMesh(this.parts[name].geometry, this.parts[name].material, matrices[name].length)
      matrices[name].forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
      mesh.castShadow = name !== 'round' && name !== 'arrow'
      mesh.computeBoundingSphere()
      if (name === 'round' || name === 'arrow') this.lenses[name] = mesh
      this.group.add(mesh)
    }
  }

  /** Lights the lamps for a moment on the signal clock. */
  update(time: number): void {
    const blinkOn = time % BLINK_SECONDS < BLINK_SECONDS / 2
    for (const lamp of this.lamps) {
      const light = lamp.left ? leftLight(lamp.plan, lamp.index, time) : throughLight(lamp.plan, lamp.index, time)
      const shown = light === 'flashing_yellow' && !blinkOn ? 'dark' : light
      if (shown === lamp.shown) continue
      lamp.shown = shown
      for (const { mesh, slot, hue, lit } of lamp.lenses) {
        const target = this.lenses[mesh]!
        target.setColorAt(slot, this.color.setHex((shown === lit ? ON : OFF)[hue]))
        target.instanceColor!.needsUpdate = true
      }
    }
  }

  private addSignal(
    approach: NavApproach, index: number, plan: SignalPlan, links: Map<string, NavLink>,
    out: Record<'pole' | 'housing' | 'round' | 'arrow', THREE.Matrix4[]>,
  ): void {
    const heads = approach.heads ?? []
    if (!heads.length) return
    const { heading, facing: front } = approach
    const [rightX, rightZ] = [-Math.cos(heading), Math.sin(heading)]
    const [frontX, frontZ] = [Math.sin(front), Math.cos(front)]

    for (const { kind, position: [x, y, z] } of heads) {
      const sections = SECTIONS[kind]
      const height = sections.length * LENS_GAP + 0.1
      out.housing.push(facing(x, y, z, front, 0).scale(new THREE.Vector3(0.36, height, HEAD_DEPTH)))
      const mesh = kind === 'circular' ? 'round' : 'arrow'
      const lenses = sections.map(({ hue, lit }, i): Lens => {
        const matrix = facing(x, y + ((sections.length - 1) / 2 - i) * LENS_GAP, z, front, HEAD_DEPTH / 2 + 0.01)
        return { mesh, slot: out[mesh].push(matrix) - 1, hue, lit }
      })
      this.lamps.push({ plan, index, left: kind !== 'circular', lenses, shown: '' })
    }

    // The mast arm runs behind the heads to a pole at the far right corner, clear of the pavement.
    const armY = heads[0].position[1] + 0.35
    const behind = HEAD_DEPTH / 2 + 0.08
    const at = ([x, , z]: Point3, right: number): [number, number] =>
      [x + rightX * right - frontX * behind, z + rightZ * right - frontZ * behind]
    const last = heads[heads.length - 1].position
    let reach = 3
    while (reach < 16 && onPavement(links, ...at(last, reach))) reach += 0.75
    const [poleX, poleZ] = at(last, reach)
    const [endX, endZ] = at(heads[0].position, -0.4)
    const ground = last[1] - 5.5
    out.pole.push(rod(poleX, ground, poleZ, poleX, armY + 0.25, poleZ, 0.13))
    out.pole.push(rod(poleX, armY, poleZ, endX, armY, endZ, 0.07))
  }
}

/** A thin upright plate whose printed face points along +Z. `turn` spins the polygon within its plane. */
function plate(sides: number, radius: number, turn: number): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(radius, radius, 0.02, sides, 1, false, turn).rotateX(Math.PI / 2)
  // Lay the picture flat on the face, upright whatever the polygon's turn.
  const { position, uv } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, position.getX(i) / (2 * radius) + 0.5, position.getY(i) / (2 * radius) + 0.5)
  }
  return geometry
}

/** Turns +Z toward a heading, moved forward that way by `forward`. */
function facing(x: number, y: number, z: number, heading: number, forward: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(heading)
    .setPosition(x + Math.sin(heading) * forward, y, z + Math.cos(heading) * forward)
}

/** A unit cylinder stretched between two points. */
function rod(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number): THREE.Matrix4 {
  const span = new THREE.Vector3(x1 - x0, y1 - y0, z1 - z0)
  const length = span.length()
  const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), span.divideScalar(length))
  return new THREE.Matrix4().compose(
    new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), turn, new THREE.Vector3(radius, length, radius))
}

function onPavement(links: Map<string, NavLink>, x: number, z: number): boolean {
  const margin = 0.6
  for (const { centerline, edges } of links.values()) {
    const reach = Math.max(-edges[0], edges[1]) + margin
    for (let i = 1; i < centerline.length; i++) {
      const [ax, , az] = centerline[i - 1]
      const [bx, , bz] = centerline[i]
      if (x < Math.min(ax, bx) - reach || x > Math.max(ax, bx) + reach) continue
      if (z < Math.min(az, bz) - reach || z > Math.max(az, bz) + reach) continue
      const dx = bx - ax
      const dz = bz - az
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
      const gap = Math.hypot(x - ax - t * dx, z - az - t * dz)
      const side = (z - az) * dx - (x - ax) * dz > 0 ? gap : -gap
      if (side > edges[0] - margin && side < edges[1] + margin) return true
    }
  }
  return false
}

/** An arrow pointing to the left of a driver looking at it, which is -X on a +Z face. */
function leftArrow(): THREE.BufferGeometry {
  const r = LENS_RADIUS
  const shape = new THREE.Shape()
  const points = [[-1, 0], [-0.15, 0.85], [-0.15, 0.3], [1, 0.3], [1, -0.3], [-0.15, -0.3], [-0.15, -0.85]]
  points.forEach(([x, y], i) => (i ? shape.lineTo(x * r, y * r) : shape.moveTo(x * r, y * r)))
  return new THREE.ShapeGeometry(shape)
}

function stopFace(): THREE.Texture {
  return paint((g) => {
    g.fillStyle = '#fff'
    g.fillRect(0, 0, 256, 256)
    g.fillStyle = '#b3141d'
    g.beginPath()
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + (i * Math.PI) / 4
      g.lineTo(128 + Math.cos(a) * 118, 128 + Math.sin(a) * 118)
    }
    g.fill()
    g.fillStyle = '#fff'
    g.font = 'bold 82px Arial, sans-serif'
    g.fillText('STOP', 128, 132, 196)
  })
}

function yieldFace(): THREE.Texture {
  return paint((g) => {
    g.fillStyle = '#c0141f'
    g.fillRect(0, 0, 256, 256)
    g.fillStyle = '#fff'
    g.beginPath()
    for (let i = 0; i < 3; i++) {
      const a = Math.PI / 2 + (i * 2 * Math.PI) / 3
      g.lineTo(128 + Math.cos(a) * 80, 128 + Math.sin(a) * 80)
    }
    g.fill()
    g.fillStyle = '#c0141f'
    g.font = 'bold 27px Arial, sans-serif'
    g.fillText('YIELD', 128, 112)
  })
}

function paint(draw: (g: CanvasRenderingContext2D) => void): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const g = canvas.getContext('2d')!
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  draw(g)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}
