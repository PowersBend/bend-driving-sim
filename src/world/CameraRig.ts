import * as THREE from 'three'
import type { VehicleState } from '../physics/VehiclePhysics.ts'
import type { VehicleConfig } from '../physics/vehicles.ts'
import type { VehicleRig } from './VehicleRig.ts'

const CHASE_DISTANCE = 7.5
const CHASE_HEIGHT = 3
const CHASE_LOOK_AHEAD = 2.5
const CHASE_RESPONSE = 4
const COCKPIT_TILT = 0.06
const FOV = { chase: 55, cockpit: 62 }
const MIN_HORIZONTAL_FOV = 60
const MAX_VERTICAL_FOV = 85

export type CameraView = 'chase' | 'cockpit'

export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(FOV.chase, 1, 0.08, 1200)
  private view: CameraView = 'chase'
  private heading = 0
  private eye: THREE.Vector3
  // Cameras look down -Z but the car faces +Z, so turn around and tip slightly down.
  private eyeTurn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-COCKPIT_TILT, Math.PI, 0, 'YXZ'))

  constructor(config: VehicleConfig) {
    this.eye = new THREE.Vector3(...config.driverEye)
  }

  toggle(): void {
    this.view = this.view === 'chase' ? 'cockpit' : 'chase'
    this.updateFov()
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / height
    this.updateFov()
  }

  /** Jumps the chase camera straight behind the car, used after a rewind. */
  snap(heading: number): void {
    this.heading = heading
  }

  update(state: VehicleState, rig: VehicleRig, dt: number): void {
    this.heading += (state.heading - this.heading) * (1 - Math.exp(-CHASE_RESPONSE * dt))
    if (this.view === 'cockpit') {
      rig.root.updateMatrixWorld(true)
      this.camera.position.copy(this.eye).applyMatrix4(rig.sprung.matrixWorld)
      rig.sprung.getWorldQuaternion(this.camera.quaternion).multiply(this.eyeTurn)
      return
    }
    const sin = Math.sin(this.heading)
    const cos = Math.cos(this.heading)
    this.camera.position.set(state.x - sin * CHASE_DISTANCE, CHASE_HEIGHT, state.z - cos * CHASE_DISTANCE)
    this.camera.lookAt(state.x + sin * CHASE_LOOK_AHEAD, 1, state.z + cos * CHASE_LOOK_AHEAD)
  }

  /** Widens the view on narrow (portrait) screens so the road edges stay visible. */
  private updateFov(): void {
    const half = Math.tan(THREE.MathUtils.degToRad(MIN_HORIZONTAL_FOV / 2)) / this.camera.aspect
    const needed = THREE.MathUtils.radToDeg(2 * Math.atan(half))
    this.camera.fov = Math.min(MAX_VERTICAL_FOV, Math.max(FOV[this.view], needed))
    this.camera.updateProjectionMatrix()
  }
}
