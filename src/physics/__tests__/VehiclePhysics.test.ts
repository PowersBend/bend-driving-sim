import { BRAKE_RATE, rampPedal } from '../../controls/types.ts'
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

describe('shifting with the pedals', () => {
  const pedals = (throttle: number, brake: number): DriveInput => ({ steer: 0, throttle, brake, analogSteer: false })
  const OFF = pedals(0, 0)
  const GAS = pedals(1, 0)
  const BRAKE = pedals(0, 1)

  function run(car: VehiclePhysics, input: DriveInput, seconds: number): void {
    for (let t = 0; t < seconds; t += PHYSICS_DT) car.step(input)
  }

  /** A car that has stopped and lifted off the pedals. */
  function resting(): VehiclePhysics {
    const car = new VehiclePhysics(NORDIC_CX90)
    run(car, OFF, 0.2)
    return car
  }

  it('stays in Drive while the brake is held through a stop', () => {
    const car = resting()
    run(car, GAS, 3)
    run(car, BRAKE, 8)
    expect(car.state.gear).toBe('D')
    expect(car.state.speed).toBe(0)
  })

  it('ignores a short press', () => {
    const car = resting()
    run(car, BRAKE, 0.25)
    run(car, OFF, 0.5)
    expect(car.state.gear).toBe('D')
  })

  it('backs up after a fresh press, to about 12 mph', () => {
    const car = resting()
    run(car, BRAKE, 8)
    expect(car.state.gear).toBe('R')
    expect(-car.state.speed / MPH).toBeGreaterThan(10)
    expect(-car.state.speed / MPH).toBeLessThan(12.1)
  })

  it('stops on the gas pedal, then drives forward', () => {
    const car = resting()
    run(car, BRAKE, 3)
    run(car, GAS, 0.1)
    expect(car.state.gear).toBe('R')
    run(car, GAS, 4)
    expect(car.state.gear).toBe('D')
    expect(car.state.speed).toBeGreaterThan(1)
  })

  it('rewinds the gear with everything else', () => {
    const car = resting()
    run(car, OFF, 6)
    run(car, BRAKE, 2)
    car.rewind()
    expect(car.state.gear).toBe('D')
  })

  it('never shifts for a driver with automatic shifting off', () => {
    const car = resting()
    car.autoShift = false
    run(car, BRAKE, 2)
    expect(car.state.gear).toBe('D')
  })
})

describe('braking', () => {
  /** From this many mph, with a brake key held down. Returns meters to stop and the hardest braking. */
  function stop(mph: number) {
    const car = new VehiclePhysics(NORDIC_CX90)
    car.state.speed = mph * MPH
    let brake = 0
    let hardest = 0
    let early = 0
    for (let t = 0; car.state.speed > 0 && t < 10; t += PHYSICS_DT) {
      const before = car.state.speed
      brake = rampPedal(brake, true, PHYSICS_DT, BRAKE_RATE)
      car.step({ steer: 0, throttle: 0, brake, analogSteer: false })
      hardest = Math.max(hardest, (before - car.state.speed) / PHYSICS_DT)
      if (t < 0.25) early = before - car.state.speed > 0 ? (before - car.state.speed) / PHYSICS_DT : early
    }
    return { meters: Math.hypot(car.state.x, car.state.z), hardest, early }
  }

  it('reaches about 7.8 m/s², and bites within a quarter second', () => {
    const { hardest, early } = stop(30)
    expect(hardest).toBeGreaterThan(7.6)
    expect(hardest).toBeLessThan(8.6)
    expect(early).toBeGreaterThan(5)
  })

  it('stops from 30 mph in under 15 m', () => {
    expect(stop(30).meters).toBeLessThan(15)
  })
})
