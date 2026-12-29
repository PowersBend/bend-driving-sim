import * as THREE from 'three'
import type { LookInput } from '../controls/types.ts'
import type { VehicleState } from '../physics/VehiclePhysics.ts'
import type { VehicleConfig } from '../physics/vehicles.ts'
import type { GroundPose, VehicleRig } from './VehicleRig.ts'

const CHASE_DISTANCE = 7.5
const CHASE_HEIGHT = 3
const CHASE_PIVOT_HEIGHT = 1
const CHASE_LOOK_AHEAD = 2.5
const CHASE_RESPONSE = 4
const COCKPIT_TILT = 0.06
const FOV = { chase: 55, cockpit: 62 }
const MIN_HORIZONTAL_FOV = 60
const MAX_VERTICAL_FOV = 85

const deg = THREE.MathUtils.DEG2RAD
// The chase camera circles a point above the car at a fixed distance.
const CHASE_RADIUS = Math.hypot(CHASE_DISTANCE, CHASE_HEIGHT - CHASE_PIVOT_HEIGHT)
const CHASE_ELEVATION = Math.atan2(CHASE_HEIGHT - CHASE_PIVOT_HEIGHT, CHASE_DISTANCE)
const MIN_ELEVATION = 2 * deg
const MAX_ELEVATION = 70 * deg

/** Look angles. Yaw is positive to the left; pitch is positive upward. */
const DRAG_SPEED = 0.3 * deg // per pixel
const SIDE_LOOK = 90 * deg
const SHOULDER_CHECK = 130 * deg
const HEAD_LIMIT = 170 * deg
const HEAD_DOWN = -45 * deg
const HEAD_UP = 30 * deg
/** Spring rate and top speed of a head turn: about 0.3 s to a side window, 0.5 s to look back. */
const TURN_RATE = 15
const TURN_MAX_SPEED = 480 * deg
const DRAG_RESPONSE = 22
/** How far the head moves toward the middle of the car to see past the seat when looking back. */
const HEAD_LEAN = 0.2
/** Seconds after letting go, and forward speed in m/s, before the chase camera returns. */
const RETURN_DELAY = 1
const RETURN_SPEED = 1
const RETURN_RESPONSE = 3

/** Wraps an angle to -PI..PI, so turns always take the short way round. */
function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle))
}

/** Fraction of the remaining distance to cover this frame, independent of frame rate. */
function ease(response: number, dt: number): number {
  return 1 - Math.exp(-response * dt)
}

/** An angle that speeds up and slows down smoothly toward its target, even if the target changes midway. */
class SmoothTurn {
  value = 0
  private speed = 0

  /** Exact critically damped spring, so the motion is the same at any frame rate. */
  toward(target: number, dt: number): void {
    const reach = (2 * TURN_MAX_SPEED) / TURN_RATE
    const gap = THREE.MathUtils.clamp(this.value - target, -reach, reach)
    const goal = this.value - gap
    const decay = Math.exp(-TURN_RATE * dt)
    const step = (this.speed + TURN_RATE * gap) * dt
    this.speed = (this.speed - TURN_RATE * step) * decay
    this.value = goal + (gap + step) * decay
  }

  /** Follows a finger or mouse closely, without the wind-up of a head turn. */
  follow(target: number, dt: number): void {
    this.value += (target - this.value) * ease(DRAG_RESPONSE, dt)
    this.speed = 0
  }

  set(value: number): void {
    this.value = value
    this.speed = 0
  }
}

export type CameraView = 'chase' | 'cockpit'

export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(FOV.chase, 1, 0.08, 1200)
  private view: CameraView = 'chase'
  private heading = 0
  private eye: THREE.Vector3
  // Cameras look down -Z but the car faces +Z, so turn around and tip slightly down.
  private eyeTurn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-COCKPIT_TILT, Math.PI, 0, 'YXZ'))
  private headYaw = new SmoothTurn()
  private headPitch = new SmoothTurn()
  private dragYaw = 0
  private dragPitch = 0
  private orbitYaw = 0
  private orbitPitch = 0
  private viewYaw = new SmoothTurn()
  private viewPitch = new SmoothTurn()
  private idle = 0
  private locked = false
  private euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private headTurn = new THREE.Quaternion()

  constructor(config: VehicleConfig) {
    this.eye = new THREE.Vector3(...config.driverEye)
  }

  toggle(): void {
    this.view = this.view === 'chase' ? 'cockpit' : 'chase'
    this.centerHead()
    this.updateFov()
  }

  /** Keeps the chase camera at the chosen angle instead of returning behind the car. */
  toggleLookLock(): void {
    this.locked = !this.locked
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / height
    this.updateFov()
  }

  /** Recenters both views and jumps the chase camera behind the car, used after a rewind. */
  snap(heading: number): void {
    this.heading = heading
    this.centerHead()
    this.orbitYaw = this.orbitPitch = 0
    this.viewYaw.set(0)
    this.viewPitch.set(0)
  }

  private centerHead(): void {
    this.dragYaw = this.dragPitch = 0
    this.headYaw.set(0)
    this.headPitch.set(0)
  }

  update(state: VehicleState, pose: GroundPose, rig: VehicleRig, look: LookInput, dt: number): void {
    this.heading += (state.heading - this.heading) * ease(CHASE_RESPONSE, dt)
    if (this.view === 'cockpit') this.updateCockpit(rig, look, dt)
    else this.updateChase(state, pose, look, dt)
  }

  private updateCockpit(rig: VehicleRig, look: LookInput, dt: number): void {
    let yaw = 0
    let pitch = 0
    let dragged = false
    if (look.dragging) {
      this.dragYaw = THREE.MathUtils.clamp(this.dragYaw - look.dragX * DRAG_SPEED, -HEAD_LIMIT, HEAD_LIMIT)
      this.dragPitch = THREE.MathUtils.clamp(this.dragPitch - look.dragY * DRAG_SPEED, HEAD_DOWN, HEAD_UP)
    } else {
      this.dragYaw = this.dragPitch = 0
    }

    if (look.left || look.right || look.back) {
      yaw = this.keyYaw(look, false)
    } else if (look.dragging) {
      yaw = this.dragYaw
      pitch = this.dragPitch
      dragged = true
    } else {
      yaw = -look.stickX * HEAD_LIMIT
      pitch = THREE.MathUtils.clamp(-look.stickY * -HEAD_DOWN, HEAD_DOWN, HEAD_UP)
    }
    if (dragged) {
      this.headYaw.follow(yaw, dt)
      this.headPitch.follow(pitch, dt)
    } else {
      this.headYaw.toward(yaw, dt)
      this.headPitch.toward(pitch, dt)
    }

    rig.root.updateMatrixWorld(true)
    const behind = THREE.MathUtils.smoothstep(Math.abs(this.headYaw.value), SIDE_LOOK, HEAD_LIMIT)
    this.camera.position.copy(this.eye)
    this.camera.position.x -= Math.sign(this.eye.x) * HEAD_LEAN * behind
    this.camera.position.applyMatrix4(rig.sprung.matrixWorld)
    // Turn the head about the car's up axis first, then tip it.
    this.headTurn.setFromEuler(this.euler.set(-this.headPitch.value, this.headYaw.value, 0))
    rig.sprung.getWorldQuaternion(this.camera.quaternion).multiply(this.headTurn).multiply(this.eyeTurn)
  }

  private updateChase(state: VehicleState, pose: GroundPose, look: LookInput, dt: number): void {
    const stick = look.stickX !== 0 || look.stickY !== 0
    if (look.dragging || stick) {
      this.idle = 0
      // A full stick turns the camera at the same rate as dragging 500 pixels a second.
      const dx = look.dragX + look.stickX * 500 * dt
      const dy = look.dragY + look.stickY * 500 * dt
      this.orbitYaw = wrap(this.orbitYaw - dx * DRAG_SPEED)
      this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch - dy * DRAG_SPEED,
        CHASE_ELEVATION - MAX_ELEVATION, CHASE_ELEVATION - MIN_ELEVATION)
    } else {
      this.idle += dt
      if (!this.locked && this.idle > RETURN_DELAY && state.speed > RETURN_SPEED) {
        this.orbitYaw -= this.orbitYaw * ease(RETURN_RESPONSE, dt)
        this.orbitPitch -= this.orbitPitch * ease(RETURN_RESPONSE, dt)
      }
    }

    // Look keys borrow the view; releasing them goes back to the chosen orbit.
    const glancing = look.left || look.right || look.back
    const move = !glancing && (look.dragging || stick) ? 'follow' : 'toward'
    const yaw = glancing ? this.keyYaw(look, true) : this.orbitYaw
    this.viewYaw[move](this.viewYaw.value + wrap(yaw - this.viewYaw.value), dt)
    this.viewYaw.value = wrap(this.viewYaw.value)
    this.viewPitch[move](glancing ? 0 : this.orbitPitch, dt)

    const angle = this.heading + this.viewYaw.value
    const elevation = CHASE_ELEVATION - this.viewPitch.value
    const flat = CHASE_RADIUS * Math.cos(elevation)
    // Follow the slope of the road so hills do not swallow the camera.
    const rise = Math.tan(pose.slope)
    const pivot = pose.y + CHASE_PIVOT_HEIGHT
    this.camera.position.set(state.x - Math.sin(angle) * flat,
      pivot - Math.cos(angle - state.heading) * flat * rise + CHASE_RADIUS * Math.sin(elevation), state.z - Math.cos(angle) * flat)
    // Aim ahead of the car from behind, and at the car itself from the sides and front.
    const ahead = CHASE_LOOK_AHEAD * Math.max(0, Math.cos(this.viewYaw.value))
    this.camera.lookAt(state.x + Math.sin(this.heading) * ahead, pivot + ahead * rise,
      state.z + Math.cos(this.heading) * ahead)
  }

  /** Yaw for the look keys. Back plus a side is a shoulder check on that side. */
  private keyYaw(look: LookInput, outside: boolean): number {
    const side = Number(look.left) - Number(look.right)
    if (!look.back) return side * SIDE_LOOK
    if (side !== 0) return side * SHOULDER_CHECK
    // Looking straight back, a driver turns over the shoulder nearest the middle of the car.
    return outside ? Math.PI : -HEAD_LIMIT
  }

  /** Widens the view on narrow (portrait) screens so the road edges stay visible. */
  private updateFov(): void {
    const half = Math.tan(THREE.MathUtils.degToRad(MIN_HORIZONTAL_FOV / 2)) / this.camera.aspect
    const needed = THREE.MathUtils.radToDeg(2 * Math.atan(half))
    this.camera.fov = Math.min(MAX_VERTICAL_FOV, Math.max(FOV[this.view], needed))
    this.camera.updateProjectionMatrix()
  }
}
