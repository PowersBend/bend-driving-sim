import type { DriveInput } from '../controls/types.ts'
import type { BuildingCollider } from './buildingCollision.ts'
import { RewindBuffer } from './RewindBuffer.ts'
import type { VehicleConfig } from './vehicles.ts'

export type SignalState = 'off' | 'left' | 'right'
export type Gear = 'D' | 'R'

/** Flat so it can be copied cheaply into the rewind buffer. Yaw is positive to the left. */
export interface VehicleState {
  x: number
  z: number
  /** Ground height under the car. Set by the world; it does not affect handling yet. */
  y: number
  heading: number
  /** Signed m/s along the car's forward axis. */
  speed: number
  yawRate: number
  /** Road-wheel angle in radians; positive is right. */
  steerAngle: number
  throttle: number
  brake: number
  /** Positive is nose down. */
  pitch: number
  pitchRate: number
  /** Positive leans right. */
  roll: number
  rollRate: number
  wheelSpin: number
  gear: Gear
  /** Stopped in Drive with both pedals up, so the next brake press means reverse. */
  reverseReady: boolean
  /** Seconds that press has been held. */
  reverseHold: number
  signal: SignalState
  /** Set once the wheel has turned far enough for the signal to self-cancel. */
  signalArmed: boolean
  signalClock: number
}

export const PHYSICS_DT = 1 / 120
export const REWIND_SECONDS = 5

const GRAVITY = 9.81
const DEG = Math.PI / 180
const THROTTLE_LAG = 0.25
const BRAKE_LAG = 0.06
const YAW_LAG = 0.12
const BODY_FREQUENCY = 2 * Math.PI * 1.4
const BODY_DAMPING = 0.5
const MPH = 0.44704
/** Yaw follows the front wheels exactly up to the first speed; tire lag builds in by the second. */
const YAW_LAG_SPEEDS = [10 * MPH, 25 * MPH] as const
const CRAWL_SPEEDS = [5 * MPH, 15 * MPH] as const
/** Hands slow down between these speeds, for stability. */
const FAST_SPEEDS = [30 * MPH, 55 * MPH] as const
const ANALOG_STEER_RATE = 240 * DEG
const SHIFT_MAX_SPEED = 0.3
/** Below this the car is standing still. */
const AT_REST = 0.1
const PEDAL_UP = 0.05
const PEDAL_DOWN = 0.3
/** How long the brake is held, after a stop, to select reverse. */
const REVERSE_HOLD = 0.4
const SIGNAL_ARM_ANGLE = 6 * DEG
const SIGNAL_CANCEL_ANGLE = 2 * DEG
const SIGNAL_PERIOD = 0.7

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const approach = (v: number, target: number, step: number) => v + clamp(target - v, -step, step)
const smoothstep = (lo: number, hi: number, v: number) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1)
  return t * t * (3 - 2 * t)
}
const lag = (v: number, target: number, tau: number, dt: number) =>
  tau < 1e-4 ? target : v + (target - v) * (1 - Math.exp(-dt / tau))

export class VehiclePhysics {
  readonly config: VehicleConfig
  readonly maxSteerAngle: number
  readonly state: VehicleState = {
    x: 0, z: 0, y: 0, heading: 0, speed: 0, yawRate: 0, steerAngle: 0, throttle: 0, brake: 0,
    pitch: 0, pitchRate: 0, roll: 0, rollRate: 0, wheelSpin: 0,
    gear: 'D', reverseReady: false, reverseHold: 0, signal: 'off', signalArmed: false, signalClock: 0,
  }
  /** Set by the world wiring; without it the car drives through everything. */
  collider: BuildingCollider | null = null
  /** Lets the pedals shift between Drive and Reverse. Off for a driver that never backs up. */
  autoShift = true
  private before = { x: 0, z: 0, heading: 0, speed: 0 }
  private history = new RewindBuffer<VehicleState>(Math.round(REWIND_SECONDS / PHYSICS_DT))

  constructor(config: VehicleConfig) {
    this.config = config
    // The outer front tire traces the turning circle; solve for the center-line steering angle.
    const outerRadius = config.turningCircle / 2
    const rearRadius = Math.sqrt(outerRadius ** 2 - config.wheelbase ** 2) - config.track / 2
    this.maxSteerAngle = Math.atan(config.wheelbase / rearRadius)
  }

  /** Advances one PHYSICS_DT. */
  step(input: DriveInput): void {
    this.history.push(this.state)
    const dt = PHYSICS_DT
    this.stepSteering(input, dt)
    if (this.autoShift) this.stepShift(input, dt)
    // In reverse the pedals trade places: the brake pedal backs the car up, and the gas pedal stops it.
    const backing = this.state.gear === 'R'
    const accel = this.stepSpeed(backing ? input.brake : input.throttle, backing ? input.throttle : input.brake, dt)
    const { x, z, heading, speed } = this.state
    Object.assign(this.before, { x, z, heading, speed })
    this.stepMotion(dt)
    this.collider?.resolve(this.state, this.before, this.config.length, this.config.width, dt)
    this.stepBody(accel, dt)
    this.stepSignal(dt)
  }

  /** Puts the car somewhere new, at rest, with nothing to rewind to. */
  placeAt(x: number, y: number, z: number, heading: number): void {
    Object.assign(this.state, new VehiclePhysics(this.config).state, { x, y, z, heading })
    this.history.clear()
  }

  /** Goes back up to REWIND_SECONDS. Returns false when there is no history. */
  rewind(): boolean {
    return this.history.restoreOldest(this.state)
  }

  toggleGear(): void {
    const s = this.state
    if (Math.abs(s.speed) <= SHIFT_MAX_SPEED) this.shift(s.gear === 'D' ? 'R' : 'D')
  }

  private shift(gear: Gear): void {
    const s = this.state
    s.gear = gear
    s.reverseReady = false
    // Whatever was on the pedals meant something else in the old gear.
    s.reverseHold = s.throttle = s.brake = 0
  }

  /**
   * Stop, lift off the brake, then press and hold it to back up. Holding on through a stop never does,
   * so waiting at a stop sign is safe. The gas pedal returns to Drive once the car is at rest.
   */
  private stepShift(input: DriveInput, dt: number): void {
    const s = this.state
    const still = Math.abs(s.speed) < AT_REST
    if (s.gear === 'R') {
      if (still && input.throttle > PEDAL_UP && input.brake <= PEDAL_UP) this.shift('D')
      return
    }
    if (!still || input.throttle > PEDAL_UP) {
      s.reverseReady = false
      s.reverseHold = 0
    } else if (input.brake <= PEDAL_UP) {
      s.reverseReady = true
      s.reverseHold = 0
    } else if (s.reverseReady && input.brake >= PEDAL_DOWN) {
      s.reverseHold += dt
      if (s.reverseHold >= REVERSE_HOLD) this.shift('R')
    }
  }

  toggleSignal(side: 'left' | 'right'): void {
    const s = this.state
    s.signal = s.signal === side ? 'off' : side
    s.signalArmed = false
    s.signalClock = 0
  }

  get signalLit(): boolean {
    return this.state.signal !== 'off' && this.state.signalClock % SIGNAL_PERIOD < SIGNAL_PERIOD / 2
  }

  private stepSteering(input: DriveInput, dt: number): void {
    const s = this.state
    const c = this.config
    if (input.analogSteer) {
      s.steerAngle = approach(s.steerAngle, input.steer * this.maxSteerAngle, ANALOG_STEER_RATE * dt)
      return
    }
    const speed = Math.abs(s.speed)
    const limit = this.steerCap(speed)
    const target = input.steer * limit
    // The wheel centers itself when the button is released.
    const scale = 1 + (clamp(limit / this.maxSteerAngle, 0.25, 1) - 1) * smoothstep(...FAST_SPEEDS, speed)
    const crawl = 1 - smoothstep(...CRAWL_SPEEDS, speed)
    const returning = target === 0 || target * s.steerAngle < 0 || Math.abs(target) < Math.abs(s.steerAngle)
    const rate = returning ? c.steerReturnRate : c.steerRate
    s.steerAngle = approach(s.steerAngle, target, (rate + Math.max(0, c.crawlSteerRate - rate) * crawl) * scale * dt)
  }

  /**
   * Farthest the front wheels turn for button steering. Between the configured points the angle falls
   * by a power of speed, as the angle for a given cornering force does. The tires may let go sooner.
   */
  steerCap(speed: number): number {
    const caps = this.config.steerCaps
    if (speed <= caps[0][0]) return Math.min(this.maxSteerAngle, caps[0][1])
    let i = 1
    while (i < caps.length - 1 && speed > caps[i][0]) i++
    const [v0, a0] = caps[i - 1]
    const [v1, a1] = caps[i]
    return Math.min(this.maxSteerAngle, a0 * (speed / v0) ** (Math.log(a1 / a0) / Math.log(v1 / v0)))
  }

  private stepSpeed(throttle: number, brake: number, dt: number): number {
    const s = this.state
    const c = this.config
    s.throttle = lag(s.throttle, throttle, THROTTLE_LAG, dt)
    s.brake = lag(s.brake, brake, BRAKE_LAG, dt)

    const before = s.speed
    const speed = Math.abs(before)
    let force = s.throttle * Math.min(c.maxDriveForce, c.wheelPower / Math.max(speed, 1))
    // The brake overrides the engine, so pressing both pedals always stops the car.
    force *= 1 - Math.min(1, s.brake * 2)
    if (s.gear === 'R') force *= -0.6 * clamp((c.maxReverseSpeed + before) / 1.5, 0, 1)
    s.speed += (force / c.mass) * dt

    const resistance =
      c.maxBrakeDecel * s.brake ** c.brakeCurve +
      c.coastDecel * (1 - s.throttle) +
      (c.aeroDrag * speed * speed) / c.mass
    s.speed = approach(s.speed, 0, resistance * dt)
    return (s.speed - before) / dt
  }

  private stepMotion(dt: number): void {
    const s = this.state
    const c = this.config
    const v = s.speed
    const speed = Math.abs(v)
    let target = (-v * Math.tan(s.steerAngle)) / (c.wheelbase + c.understeer * v * v)
    const gripLimit = c.maxLateralAccel / Math.max(speed, 0.1)
    target = clamp(target, -gripLimit, gripLimit)
    s.yawRate = lag(s.yawRate, target, YAW_LAG * smoothstep(...YAW_LAG_SPEEDS, speed), dt)

    s.heading += s.yawRate * dt
    const sin = Math.sin(s.heading)
    const cos = Math.cos(s.heading)
    // The car pivots about its rear axle, so its center also swings sideways.
    const lateral = s.yawRate * (c.wheelbase / 2)
    s.x += (v * sin + lateral * cos) * dt
    s.z += (v * cos - lateral * sin) * dt
    s.wheelSpin = (s.wheelSpin + (v / c.wheelRadius) * dt) % (2 * Math.PI)
  }

  /** Damped springs that make the body dive, squat and lean. */
  private stepBody(accel: number, dt: number): void {
    const s = this.state
    const c = this.config
    const pitchTarget = (-accel / GRAVITY) * c.pitchPerG
    const rollTarget = ((s.speed * s.yawRate) / GRAVITY) * c.rollPerG
    const k = BODY_FREQUENCY ** 2
    const d = 2 * BODY_DAMPING * BODY_FREQUENCY
    s.pitchRate += (k * (pitchTarget - s.pitch) - d * s.pitchRate) * dt
    s.pitch += s.pitchRate * dt
    s.rollRate += (k * (rollTarget - s.roll) - d * s.rollRate) * dt
    s.roll += s.rollRate * dt
  }

  private stepSignal(dt: number): void {
    const s = this.state
    if (s.signal === 'off') return
    s.signalClock += dt
    const toward = s.signal === 'right' ? s.steerAngle : -s.steerAngle
    if (toward > SIGNAL_ARM_ANGLE) s.signalArmed = true
    else if (s.signalArmed && toward < SIGNAL_CANCEL_ANGLE) {
      s.signal = 'off'
      s.signalArmed = false
    }
  }
}
