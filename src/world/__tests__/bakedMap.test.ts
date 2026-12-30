import { describe, expect, it } from 'vitest'
import { BuildingCollider } from '../../physics/buildingCollision.ts'
import { VehiclePhysics } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import type { TileNav } from '../navTypes.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

function inside(ring: number[], x: number, z: number): boolean {
  let odd = false
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) odd = !odd
  }
  return odd
}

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
