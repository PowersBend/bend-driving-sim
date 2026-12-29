import { describe, expect, it } from 'vitest'
import type { DriveInput } from '../../controls/types.ts'
import { PHYSICS_DT, VehiclePhysics } from '../VehiclePhysics.ts'
import { NORDIC_CX90 } from '../vehicles.ts'

const MPH = 0.44704
const DEG = Math.PI / 180
const RIGHT: DriveInput = { steer: 1, throttle: 0, brake: 0, analogSteer: false }

/** Holds a speed and steers for some seconds. */
function hold(mph: number, seconds: number, input = RIGHT): VehiclePhysics {
  const car = new VehiclePhysics(NORDIC_CX90)
  for (let t = 0; t < seconds; t += PHYSICS_DT) {
    car.state.speed = mph * MPH
    car.step(input)
  }
  return car
}

describe('steering', () => {
  it.each([[30, 15], [55, 7.5]])('at %i mph buttons turn the wheels %f degrees', (mph, degrees) => {
    expect(hold(mph, 1).state.steerAngle / DEG).toBeCloseTo(degrees, 0)
  })

  it.each([2, 5, 10])('at %i mph the car turns exactly as its wheels point', (mph) => {
    const { state, config } = hold(mph, 0.15)
    const geometric = (-state.speed * Math.tan(state.steerAngle)) / (config.wheelbase + config.understeer * state.speed ** 2)
    expect(state.yawRate).toBeCloseTo(geometric, 3)
  })

  it('reaches full lock in about a fifth of a second at a crawl', () => {
    const car = hold(3, 0.22)
    expect(car.state.steerAngle).toBeCloseTo(car.maxSteerAngle, 2)
  })

  it.each([20, 30, 45, 55, 70])('at %i mph cornering reaches the tire grip limit and stays within it', (mph) => {
    const { state } = hold(mph, 2)
    expect(Math.abs(state.speed * state.yawRate)).toBeLessThanOrEqual(NORDIC_CX90.maxLateralAccel + 0.05)
    expect(Math.abs(state.speed * state.yawRate)).toBeGreaterThan(NORDIC_CX90.maxLateralAccel - 0.1)
  })

  it('does not turn while stopped', () => {
    expect(hold(0, 1).state.yawRate).toBeCloseTo(0, 6)
  })
})
