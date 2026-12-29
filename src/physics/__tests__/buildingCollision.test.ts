import { describe, expect, it } from 'vitest'
import type { DriveInput } from '../../controls/types.ts'
import { BuildingCollider } from '../buildingCollision.ts'
import { PHYSICS_DT, VehiclePhysics } from '../VehiclePhysics.ts'
import { NORDIC_CX90 } from '../vehicles.ts'

const GAS: DriveInput = { steer: 0, throttle: 0.5, brake: 0, analogSteer: false }
/** A long wall across the road, from z = 20. */
const WALL = [[[-60, 20, 60, 20, 60, 30, -60, 30]]]
const { length, width } = NORDIC_CX90

function drive(heading: number, seconds: number, footprints = WALL, input = GAS) {
  const car = new VehiclePhysics(NORDIC_CX90)
  car.collider = new BuildingCollider()
  car.collider.load(footprints)
  car.state.heading = heading
  let bumps = 0
  let deepest = -Infinity
  for (let t = 0; t < seconds; t += PHYSICS_DT) {
    car.step(input)
    if (car.collider.impact) bumps++
    const { x, z, heading: h } = car.state
    for (const forward of [length / 2, -length / 2]) {
      for (const left of [width / 2, -width / 2]) {
        const cz = z + Math.cos(h) * forward - Math.sin(h) * left
        const cx = x + Math.sin(h) * forward + Math.cos(h) * left
        if (Math.abs(cx) < 60) deepest = Math.max(deepest, cz - 20)
      }
    }
  }
  return { car, bumps, deepest }
}

describe('building collision', () => {
  it('stops a head-on hit at the wall and reports one bump', () => {
    const { car, bumps, deepest } = drive(0, 8)
    expect(deepest).toBeLessThan(0.05)
    expect(Math.abs(car.state.speed)).toBeLessThan(0.3)
    expect(bumps).toBe(1)
  })

  it('slides along the wall after a glancing hit', () => {
    const { car, deepest } = drive(1.1, 8)
    expect(deepest).toBeLessThan(0.05)
    expect(car.state.x).toBeGreaterThan(30)
    expect(Math.abs(car.state.heading - Math.PI / 2)).toBeLessThan(0.15)
  })

  it('lets the driver back away', () => {
    const { car } = drive(0, 8)
    car.state.speed = 0
    car.toggleGear()
    // In reverse the brake pedal backs the car up.
    for (let t = 0; t < 4; t += PHYSICS_DT) car.step({ ...GAS, throttle: 0, brake: 1 })
    expect(car.state.z).toBeLessThan(20 - length / 2 - 2)
  })

  it('keeps a sharp building corner out of the side of the car', () => {
    const spike = [[[0.5, 12, 8, 11, 8, 13]]]
    const { car } = drive(0, 6, spike)
    expect(car.collider!.overlaps(car.state, length - 0.05, width - 0.05)).toBe(false)
  })

  it('works its way out when placed inside a building', () => {
    const { car } = drive(0, 1, [[[-3, -3, 3, -3, 3, 3, -3, 3]]], { ...GAS, throttle: 0 })
    expect(car.collider!.overlaps(car.state, length - 0.05, width - 0.05)).toBe(false)
  })
})
