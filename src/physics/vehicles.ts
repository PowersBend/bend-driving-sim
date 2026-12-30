/** Everything physics and visuals need to know about a car. SI units; angles in radians. */
export interface VehicleConfig {
  id: string
  name: string
  /** Path relative to the site base URL. */
  modelPath: string
  length: number
  width: number
  height: number
  wheelbase: number
  track: number
  wheelRadius: number
  /** Loaded mass, including driver. */
  mass: number
  /** Curb-to-curb turning circle diameter. */
  turningCircle: number
  /** Steering-wheel degrees per road-wheel degree. */
  steeringRatio: number
  /** Road-wheel speed (rad/s) for button steering, and for its return to center, at city speeds. */
  steerRate: number
  steerReturnRate: number
  /** Faster steering while creeping, so tight turns from a stop bite at once. */
  crawlSteerRate: number
  /** Most road-wheel angle that buttons can reach at each speed (m/s), slowest first. Below the first, full lock. */
  steerCaps: [speed: number, angle: number][]
  /** Extra steering needed as speed rises (s²/m); higher means more understeer. */
  understeer: number
  maxLateralAccel: number
  maxDriveForce: number
  /** Power reaching the wheels, in watts. */
  wheelPower: number
  maxBrakeDecel: number
  /** Exponent of the brake pedal curve; above 1 is gentler near the top of the travel. */
  brakeCurve: number
  coastDecel: number
  /** 0.5 x air density x drag area. */
  aeroDrag: number
  maxReverseSpeed: number
  /** Body lean per g of acceleration. */
  pitchPerG: number
  rollPerG: number
  /** Driver eye position relative to the vehicle origin; the driver's side is +X. */
  driverEye: [x: number, y: number, z: number]
}

const deg = Math.PI / 180
const mph = 0.44704

/** De-badged 2008 XC90 lookalike. Handling values are tuned approximations. */
export const NORDIC_CX90: VehicleConfig = {
  id: 'nordic_cx90',
  name: '2008 Nordic CX90',
  modelPath: 'models/nordic_cx90.glb',
  length: 4.8,
  width: 1.9,
  height: 1.82,
  wheelbase: 2.86,
  track: 1.63,
  wheelRadius: 0.365,
  mass: 2150,
  turningCircle: 12,
  steeringRatio: 16,
  steerRate: 80 * deg,
  steerReturnRate: 110 * deg,
  crawlSteerRate: 170 * deg,
  steerCaps: [[10 * mph, 32.7 * deg], [30 * mph, 15 * deg], [55 * mph, 7.5 * deg]],
  understeer: 0.0035,
  maxLateralAccel: 8.5,
  maxDriveForce: 8200,
  wheelPower: 135_000,
  maxBrakeDecel: 7.8,
  brakeCurve: 1.15,
  coastDecel: 0.45,
  aeroDrag: 0.62,
  maxReverseSpeed: 5.4,
  pitchPerG: 4 * deg,
  rollPerG: 5.5 * deg,
  driverEye: [0.38, 1.52, 0.12],
}

export const VEHICLES: Record<string, VehicleConfig> = {
  [NORDIC_CX90.id]: NORDIC_CX90,
}

export const DEFAULT_VEHICLE = NORDIC_CX90
