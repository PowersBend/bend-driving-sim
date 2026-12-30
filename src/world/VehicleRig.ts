import * as THREE from 'three'
import type { VehicleState } from '../physics/VehiclePhysics.ts'
import type { VehicleConfig } from '../physics/vehicles.ts'

const WHEELS = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'] as const
const LEFT_SIGNALS = ['Signal_Left_F', 'Signal_Left_R']
const RIGHT_SIGNALS = ['Signal_Right_F', 'Signal_Right_R']

const X_AXIS = new THREE.Vector3(1, 0, 0)
const Y_AXIS = new THREE.Vector3(0, 1, 0)
const Z_AXIS = new THREE.Vector3(0, 0, 1)

/** How the road tilts the car. Angles in radians. */
export interface GroundPose {
  y: number
  /** Positive is uphill. */
  slope: number
  /** Positive leans right. */
  bank: number
}

interface Part {
  object: THREE.Object3D
  /** Orientation as authored in the model; animation is applied on top. */
  rest: THREE.Quaternion
}

/** Animates any model that uses the standard mesh names. */
export class VehicleRig {
  readonly root = new THREE.Group()
  /** Everything that leans with the suspension; the cockpit camera rides on it. */
  readonly sprung = new THREE.Group()
  private wheels: Part[]
  private steeringWheel: Part
  private leftSignals: THREE.MeshStandardMaterial[]
  private rightSignals: THREE.MeshStandardMaterial[]
  private mascot: THREE.Object3D | undefined
  private gps: THREE.Mesh | undefined
  private fittings: THREE.Object3D | undefined
  private steeringRatio: number
  private spin = new THREE.Quaternion()
  private steer = new THREE.Quaternion()

  constructor(model: THREE.Object3D, config: VehicleConfig) {
    this.steeringRatio = config.steeringRatio
    const find = (name: string) => {
      const object = model.getObjectByName(name)
      if (!object) throw new Error(`Vehicle model "${config.id}" is missing mesh "${name}"`)
      return object
    }
    const part = (name: string): Part => {
      const object = find(name)
      return { object, rest: object.quaternion.clone() }
    }
    const signal = (name: string) => {
      const mesh = find(name) as THREE.Mesh
      // Models may share one amber material; each lamp needs its own to blink separately.
      const material = (mesh.material as THREE.MeshStandardMaterial).clone()
      mesh.material = material
      return material
    }

    this.mascot = model.getObjectByName('Dash_Mascot')
    this.showMascot(false)
    this.gps = model.getObjectByName('Dash_GPS_Screen') as THREE.Mesh | undefined
    this.fittings = model.getObjectByName('Cabin_Fittings')
    this.wheels = WHEELS.map(part)
    this.steeringWheel = part('Steering_Wheel')
    this.leftSignals = LEFT_SIGNALS.map(signal)
    this.rightSignals = RIGHT_SIGNALS.map(signal)
    this.sprung.add(find('Car_Body'), find('Cockpit_Interior'), this.steeringWheel.object,
      ...[...LEFT_SIGNALS, ...RIGHT_SIGNALS].map(find))
    this.root.add(this.sprung, ...this.wheels.map((w) => w.object))
  }

  /** Not every car has a mascot. */
  showMascot(visible: boolean): void {
    if (this.mascot) this.mascot.visible = visible
  }

  /** Seats and visors, which would block the view from inside. */
  showFittings(visible: boolean): void {
    if (this.fittings) this.fittings.visible = visible
  }

  /** Puts a picture on the dashboard GPS, if this car has one. */
  showGps(picture: THREE.Texture): void {
    if (this.gps) this.gps.material = new THREE.MeshBasicMaterial({ map: picture, toneMapped: false })
  }

  update(state: VehicleState, pose: GroundPose, signalLit: boolean): void {
    this.root.position.set(state.x, pose.y, state.z)
    this.root.rotation.set(-pose.slope, state.heading, pose.bank, 'YXZ')
    this.sprung.rotation.set(state.pitch, 0, state.roll)

    this.spin.setFromAxisAngle(X_AXIS, state.wheelSpin)
    this.steer.setFromAxisAngle(Y_AXIS, -state.steerAngle)
    this.wheels.forEach(({ object, rest }, i) => {
      if (i < 2) object.quaternion.copy(this.steer).multiply(this.spin).multiply(rest)
      else object.quaternion.copy(this.spin).multiply(rest)
    })

    this.spin.setFromAxisAngle(Z_AXIS, state.steerAngle * this.steeringRatio)
    this.steeringWheel.object.quaternion.copy(this.steeringWheel.rest).multiply(this.spin)

    const left = signalLit && state.signal === 'left' ? 3 : 0
    const right = signalLit && state.signal === 'right' ? 3 : 0
    for (const material of this.leftSignals) material.emissiveIntensity = left
    for (const material of this.rightSignals) material.emissiveIntensity = right
  }
}
