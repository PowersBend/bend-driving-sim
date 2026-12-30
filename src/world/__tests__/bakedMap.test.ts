import { describe, expect, it } from 'vitest'
import { BuildingCollider } from '../../physics/buildingCollision.ts'
import { VehiclePhysics } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import { SURFACES } from '../BuildingMaterials.ts'
import type { TileNav } from '../navTypes.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

function inside(ring: number[], x: number, z: number): boolean {
  let odd = false
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) odd = !odd
  }
  return odd
}

/** Squared distance from a point to a segment, and which side: positive is right of a to b. */
function toSegment(x: number, z: number, a: readonly number[], b: readonly number[]): { gap: number; right: number } {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]]
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)))
  const gap = Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz)
  return { gap, right: (z - a[1]) * dx - (x - a[0]) * dz > 0 ? gap : -gap }
}

/** Files items under every 50 m square they reach, to keep the searches short. */
class Squares<T> {
  private squares = new Map<string, T[]>()

  add(item: T, x0: number, z0: number, x1: number, z1: number): void {
    for (let i = Math.floor(x0 / 50); i <= Math.floor(x1 / 50); i++) {
      for (let j = Math.floor(z0 / 50); j <= Math.floor(z1 / 50); j++) {
        const id = `${i}_${j}`
        const list = this.squares.get(id)
        if (list) list.push(item)
        else this.squares.set(id, [item])
      }
    }
  }

  at(x: number, z: number): readonly T[] {
    return this.squares.get(`${Math.floor(x / 50)}_${Math.floor(z / 50)}`) ?? []
  }
}

describe('trees and shrubs', () => {
  /** How far branches reach, as a share of height. */
  const REACH = [0.19, 0.36, 0.75]
  const plants = tiles.flatMap(({ plants }) => Array.from({ length: plants.length / 5 }, (_, i) => {
    const [kind, x, , z, height] = plants.slice(i * 5, i * 5 + 5)
    return { kind, x, z, reach: height * REACH[kind] }
  }))
  const describeAll = (bad: typeof plants) => bad.slice(0, 5).map(({ kind, x, z }) => `kind ${kind} at ${x}, ${z}`)

  it('has plenty of each kind', () => {
    for (const kind of [0, 1, 2]) expect(plants.filter((p) => p.kind === kind).length).toBeGreaterThan(5000)
  })

  it('keeps every branch off the roads and driveways', () => {
    const roads = new Squares<{ a: number[]; b: number[]; edges: readonly number[] }>()
    for (const link of new Map(tiles.flatMap((t) => t.links).map((l) => [l.id, l])).values()) {
      const wide = Math.max(-link.edges[0], link.edges[1]) + 8
      for (let i = 1; i < link.centerline.length; i++) {
        const [a, b] = [link.centerline[i - 1], link.centerline[i]].map(([x, , z]) => [x, z])
        roads.add({ a, b, edges: link.edges }, Math.min(a[0], b[0]) - wide, Math.min(a[1], b[1]) - wide, Math.max(a[0], b[0]) + wide, Math.max(a[1], b[1]) + wide)
      }
    }
    expect(describeAll(plants.filter(({ x, z, reach }) => roads.at(x, z).some(({ a, b, edges }) => {
      const { gap, right } = toSegment(x, z, a, b)
      return gap < (right > 0 ? edges[1] : -edges[0]) + reach
    })))).toEqual([])
  })

  it('keeps them out of buildings and water', () => {
    const solid = new Squares<number[][]>()
    for (const rings of tiles.flatMap((t) => [...t.buildings, ...t.water])) {
      const xs = rings[0].filter((_, i) => i % 2 === 0)
      const zs = rings[0].filter((_, i) => i % 2 === 1)
      solid.add(rings, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs))
    }
    expect(describeAll(plants.filter(({ x, z }) => solid.at(x, z).some(([outer, ...holes]) =>
      inside(outer, x, z) && !holes.some((hole) => inside(hole, x, z)))))).toEqual([])
  })

  it('leaves signs, signals and corners in plain view', () => {
    const open = new Squares<{ x: number; z: number; clear: number }>()
    for (const control of tiles.flatMap((t) => t.controls)) {
      const spots = [{ at: control.position, clear: 17 }, ...control.approaches.map((a) => ({ at: a.post, clear: 1.5 }))]
      for (const { at: [x, , z], clear } of spots) open.add({ x, z, clear }, x - clear, z - clear, x + clear, z + clear)
    }
    expect(describeAll(plants.filter((p) => open.at(p.x, p.z).some(({ x, z, clear }) => Math.hypot(p.x - x, p.z - z) < clear)))).toEqual([])
  })
})

describe('the baked map', () => {
  const water = tiles.flatMap((t) => t.water)
  const wet = (x: number, z: number) => water.some(([outer, ...holes]) => inside(outer, x, z) && !holes.some((h) => inside(h, x, z)))

  it('keeps every street lane out of the river, bridges included', () => {
    const drowned = tiles.flatMap((t) => t.links).filter((l) => l.lanes.some((lane) => lane.points.some(([x, , z]) => wet(x, z))))
    expect(drowned.map((l) => l.name ?? l.id)).toEqual([])
  })

  it('stops a car at the riverbank', () => {
    expect(water.length).toBeGreaterThan(5)
    const car = new VehiclePhysics(NORDIC_CX90)
    const collider = new BuildingCollider()
    collider.load([...tiles.flatMap((t) => t.buildings), ...water])
    car.collider = collider
    // Off the side of the Newport Avenue bridge, over and over from different angles.
    for (const heading of [-0.6, 0, 0.6, Math.PI - 0.6, Math.PI, Math.PI + 0.6]) {
      car.placeAt(-89.8, 0, -1587.4, heading)
      for (let i = 0; i < 120 * 6; i++) {
        car.step({ steer: 0, throttle: 0.6, brake: 0, analogSteer: true })
        expect(wet(car.state.x, car.state.z)).toBe(false)
      }
    }
  })

  it('has one all-way stop at NE 4th and Olney, with no sign in the middle of it', () => {
    const near = tiles.flatMap((t) => t.controls).filter((c) => Math.hypot(c.position[0] - 1023, c.position[2] + 1997) < 25)
    expect(near).toHaveLength(1)
    expect(near[0].allWay).toBe(true)
    expect(near[0].approaches).toHaveLength(4)
  })
})

describe('downtown buildings', () => {
  const files = import.meta.glob<string>('../../../public/tiles/tile_{-1,0}_{-2,-3}.glb', { eager: true, query: '?inline', import: 'default' })

  /** Every wall corner in a tile, as its height and its material code. */
  function walls(url: string): { y: number; code: number }[] {
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    const size = view.getUint32(12, true)
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + size)))
    const { POSITION, COLOR_0 } = head.meshes.find((m: { name: string }) => m.name === 'Buildings').primitives[0].attributes
    const start = (accessor: number) => 28 + size + head.bufferViews[head.accessors[accessor].bufferView].byteOffset
    return Array.from({ length: head.accessors[POSITION].count }, (_, i) => ({
      y: view.getFloat32(start(POSITION) + i * 12 + 4, true), code: bytes[start(COLOR_0) + i * 4 + 3] / 255,
    }))
  }
  const corners = Object.values(files).flatMap(walls)

  it('come in brick, stucco, basalt and cedar', () => {
    expect(Object.keys(files)).toHaveLength(4)
    for (const code of [SURFACES.brick, SURFACES.stucco, SURFACES.basalt, SURFACES.cedar]) {
      expect(corners.filter((c) => Math.abs(c.code - code) < 0.01).length).toBeGreaterThan(500)
    }
  })

  it('stand one, two and three floors tall', () => {
    // The tops of the parapets, on level ground.
    for (const top of [5.1, 8.5, 11.9]) expect(corners.filter((c) => Math.abs(c.y - top) < 0.03).length).toBeGreaterThan(50)
  })
})
