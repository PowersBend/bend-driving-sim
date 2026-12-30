import * as THREE from 'three'
import type { NavApproach, NavControl, NavLink, Point3, SignalHeadKind, TileNav } from './navTypes.ts'
import { leftLight, planSignals, throughLight, type LeftLight, type SignalPlan } from './signalPhases.ts'
import { signName, StreetSigns, type Blade } from './streetSigns.ts'

const SIGN_HEIGHT = 2.35
/** Street-name blades: how tall they are on a corner post and on a signal's arm. */
const BLADE = 0.27
const ARM_BLADE = 0.46
const NAMED_STREETS = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'])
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
  private signs = new StreetSigns()

  constructor() {
    const metal = new THREE.MeshLambertMaterial({ color: 0x8c949a })
    const back = new THREE.MeshLambertMaterial({ color: 0x9aa1a6 })
    const face = (map: THREE.Texture) => [back, new THREE.MeshLambertMaterial({ map }), back]
    this.parts = {
      pole: { geometry: new THREE.CylinderGeometry(1, 1, 1, 8), material: metal },
      stop: { geometry: plate(8, 0.41, Math.PI / 8), material: face(stopFace()) },
      yield: { geometry: plate(3, 0.55, 0), material: face(yieldFace()) },
      housing: { geometry: new THREE.BoxGeometry(1, 1, 1), material: new THREE.MeshLambertMaterial({ color: 0x1c1e20 }) },
      round: { geometry: new THREE.CircleGeometry(LENS_RADIUS, 14), material: new THREE.MeshBasicMaterial({ toneMapped: false }) },
      arrow: { geometry: leftArrow(), material: new THREE.MeshBasicMaterial({ toneMapped: false }) },
    }
  }

  /** Replaces everything with what the loaded tiles need. */
  rebuild(tiles: Iterable<TileNav>): void {
    const matrices: Record<keyof typeof this.parts, THREE.Matrix4[]> = { pole: [], stop: [], yield: [], housing: [], round: [], arrow: [] }
    const navs = [...tiles]
    const links = new Map<string, NavLink>()
    for (const nav of navs) for (const link of nav.links) links.set(link.id, link)
    this.lamps = []
    const streets = streetEnds(links.values())
    const blades: Blade[] = []

    for (const control of navs.flatMap((nav) => nav.controls)) {
      const plan = control.type === 'traffic_signals' ? planSignals(control) : null
      control.approaches.forEach((approach, index) => {
        const own = links.get(approach.link)?.name
        const cross = crossStreet(control, approach, own ?? '', streets)
        if (plan) this.addSignal(approach, index, plan, links, matrices, cross, blades)
        else {
          const [x, y, z] = approach.post
          const top = y + SIGN_HEIGHT + (cross && own ? 1.05 : 0.3)
          matrices.pole.push(rod(x, y, z, x, top, z, 0.035))
          if (cross && own) nameCorner(blades, x, top, z, cross, approach.facing, signName(own), approach.facing + Math.PI / 2)
          matrices[control.type === 'stop' ? 'stop' : 'yield'].push(facing(x, y + SIGN_HEIGHT, z, approach.facing, 0.06))
        }
      })
    }

    // Quiet corners have no other sign to share a post with.
    const controlled = new Set(navs.flatMap((nav) => nav.controls.flatMap((control) => control.nodes)))
    for (const [node, ends] of streets) {
      if (controlled.has(node)) continue
      const a = ends[0]
      const b = ends.find((e) => e.name !== a.name && Math.abs(Math.sin(e.heading - a.heading)) > 0.6)
      if (!b) continue
      // The corner between the two streets, just outside both pavements.
      const x = a.x + Math.sin(a.heading) * (b.reach + 1) + Math.sin(b.heading) * (a.reach + 1)
      const z = a.z + Math.cos(a.heading) * (b.reach + 1) + Math.cos(b.heading) * (a.reach + 1)
      const top = a.y + 3.2
      matrices.pole.push(rod(x, a.y, z, x, top, z, 0.035))
      nameCorner(blades, x, top, z, a.name, a.heading + Math.PI / 2, b.name, b.heading + Math.PI / 2)
    }
    this.signs.show(blades)

    for (const child of [...this.group.children]) if (child instanceof THREE.InstancedMesh) child.dispose()
    this.group.clear()
    this.group.add(this.signs.mesh)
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
    out: Record<'pole' | 'housing' | 'round' | 'arrow', THREE.Matrix4[]>, cross: string | null, blades: Blade[],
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
    if (cross) {
      // Hung under the arm between the pole and the last light, or as near as it fits.
      const half = this.signs.width(cross, ARM_BLADE) / 2
      const [x, z] = at(last, Math.max(reach / 2, 0.4 + half))
      blades.push({ name: cross, x: x + frontX * 0.12, y: armY - ARM_BLADE - 0.1, z: z + frontZ * 0.12, facing: front, height: ARM_BLADE })
    }
  }
}

interface StreetEnd {
  name: string
  /** The junction, and the way the street leaves it. */
  x: number
  y: number
  z: number
  heading: number
  reach: number
}

/** The named streets at every junction, by node. */
function streetEnds(links: Iterable<NavLink>): Map<string, StreetEnd[]> {
  const out = new Map<string, StreetEnd[]>()
  for (const { name, highway, roundabout, from, to, centerline, edges } of links) {
    if (!name || roundabout || !NAMED_STREETS.has(highway)) continue
    const reach = Math.max(-edges[0], edges[1])
    for (const [node, line] of [[from, centerline], [to, [...centerline].reverse()]] as const) {
      const [x, y, z] = line[0]
      const far = line.find((p) => Math.hypot(p[0] - x, p[2] - z) > 6) ?? line[line.length - 1]
      const end = { name: signName(name), x, y, z, heading: Math.atan2(far[0] - x, far[2] - z), reach }
      const list = out.get(node)
      if (list) list.push(end)
      else out.set(node, [end])
    }
  }
  return out
}

/** The street a driver on this approach is about to cross or turn onto. */
function crossStreet(control: NavControl, approach: NavApproach, own: string, streets: Map<string, StreetEnd[]>): string | null {
  const ends = control.nodes.flatMap((node) => streets.get(node) ?? [])
    .filter((end) => end.name !== signName(own) && Math.abs(Math.sin(end.heading - approach.heading)) > 0.5)
  return ends[0]?.name ?? null
}

/** Two blades crossed on top of a post, each lying along the street it names. */
function nameCorner(blades: Blade[], x: number, top: number, z: number, high: string, highFacing: number, low: string, lowFacing: number): void {
  blades.push({ name: high, x, y: top - BLADE, z, facing: highFacing, height: BLADE })
  blades.push({ name: low, x, y: top - 2 * BLADE - 0.03, z, facing: lowFacing, height: BLADE })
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
