import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { VehicleConfig } from '../physics/vehicles.ts'

type Vec3 = [number, number, number]

function box(size: Vec3, center: Vec3): THREE.BufferGeometry {
  return new THREE.BoxGeometry(...size).translate(...center)
}

/** A square bar between two points, used for roof pillars. */
function bar(from: Vec3, to: Vec3, thickness: number): THREE.BufferGeometry {
  const a = new THREE.Vector3(...from)
  const b = new THREE.Vector3(...to)
  const direction = b.clone().sub(a)
  const rotation = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction.clone().normalize(),
  )
  const middle = a.add(b).multiplyScalar(0.5)
  return new THREE.BoxGeometry(thickness, direction.length(), thickness)
    .applyQuaternion(rotation)
    .translate(middle.x, middle.y, middle.z)
}

function mesh(name: string, geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const result = new THREE.Mesh(geometry, material)
  result.name = name
  result.castShadow = true
  return result
}

/** Box SUV used until the real .glb exists. Mesh names follow the contract in CLAUDE.md. */
export function createPlaceholderModel(c: VehicleConfig): THREE.Group {
  const paint = new THREE.MeshStandardMaterial({ color: 0x5b7185, metalness: 0.4, roughness: 0.4 })
  const matteBlack = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 1 })
  const rubber = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.9 })
  const alloy = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.6, roughness: 0.35 })
  const glass = new THREE.MeshStandardMaterial({
    color: 0x10161c, roughness: 0.1, transparent: true, opacity: 0.6,
  })

  const front = c.length / 2
  const side = c.width / 2
  const sill = 0.32
  const belt = 1.06
  const roof = c.height - 0.03
  const cowl = 1.05
  const cabinRear = -1.0
  const lower = (z0: number, z1: number, top: number) =>
    box([c.width, top - sill, z1 - z0], [0, (top + sill) / 2, (z0 + z1) / 2])

  // The cabin is hollow so the cockpit camera sees the interior, not the inside of a box.
  const doorX = side - 0.04
  const pillarX = side - 0.1
  const body = mesh('Car_Body', mergeGeometries([
    lower(cowl, front, 1.0),
    lower(-front, cabinRear, belt),
    box([c.width, 0.08, cowl - cabinRear], [0, sill + 0.04, (cowl + cabinRear) / 2]),
    ...[doorX, -doorX].map((x) =>
      box([0.08, belt - sill, cowl - cabinRear], [x, (belt + sill) / 2, (cowl + cabinRear) / 2])),
    box([c.width - 0.14, 0.06, 2.65], [0, roof, -0.93]),
  ]), paint)

  const windowHeight = roof - belt
  const windows = new THREE.Mesh(mergeGeometries([
    box([c.width - 0.2, windowHeight, 2.6], [0, belt + windowHeight / 2, -0.95]),
  ]), glass)
  body.add(windows)

  const [driverX] = c.driverEye
  const cockpit = mesh('Cockpit_Interior', mergeGeometries([
    box([c.width - 0.18, 0.3, 0.42], [0, 0.93, 0.86]),
    box([0.42, 0.1, 0.24], [driverX, 1.1, 0.82]),
    box([0.26, 0.5, 0.9], [0, 0.63, 0.25]),
    ...[driverX, -driverX].flatMap((x) => [
      box([0.5, 0.14, 0.5], [x, 0.58, -0.15]),
      box([0.5, 0.62, 0.12], [x, 0.9, -0.42]),
    ]),
    // Pillars and door trim are matte black too, so no body paint shows from the driver's seat.
    ...[pillarX, -pillarX].flatMap((x) => [
      bar([x, belt - 0.05, cowl], [x, roof, 0.4], 0.07),
      bar([x, belt, -0.35], [x, roof, -0.35], 0.09),
      bar([x, belt, -1.3], [x, roof, -1.3], 0.09),
      bar([x, belt, -front + 0.08], [x, roof, -2.2], 0.1),
    ]),
    ...[doorX, -doorX].map((x) =>
      box([0.1, 0.4, cowl - cabinRear], [x * 0.985, belt - 0.19, (cowl + cabinRear) / 2])),
  ]), matteBlack)

  const steeringWheel = mesh('Steering_Wheel', new THREE.TorusGeometry(0.19, 0.017, 10, 36), matteBlack)
  const spokes = new THREE.MeshStandardMaterial({ color: 0x34363a, roughness: 0.8 })
  steeringWheel.add(new THREE.Mesh(mergeGeometries([
    box([0.36, 0.035, 0.02], [0, 0, 0]),
    box([0.035, 0.18, 0.02], [0, -0.09, 0]),
    box([0.13, 0.1, 0.04], [0, 0, 0]),
  ]), spokes))
  steeringWheel.position.set(driverX, 1.06, 0.6)
  steeringWheel.rotation.x = 0.42

  const root = new THREE.Group()
  root.name = c.id
  root.add(body, cockpit, steeringWheel)

  const wheelWidth = 0.235
  const tire = new THREE.CylinderGeometry(c.wheelRadius, c.wheelRadius, wheelWidth, 28).rotateZ(Math.PI / 2)
  const hub = mergeGeometries([0, 1, 2].map((i) =>
    box([wheelWidth + 0.02, c.wheelRadius * 1.35, 0.07], [0, 0, 0]).rotateX((i * Math.PI) / 3)))
  for (const [name, x, z] of [
    ['Wheel_FL', 1, 1], ['Wheel_FR', -1, 1], ['Wheel_RL', 1, -1], ['Wheel_RR', -1, -1],
  ] as const) {
    const wheel = mesh(name, tire, rubber)
    wheel.add(new THREE.Mesh(hub, alloy))
    wheel.position.set((x * c.track) / 2 + x * 0.04, c.wheelRadius, (z * c.wheelbase) / 2)
    root.add(wheel)
  }

  const amber = new THREE.MeshStandardMaterial({ color: 0x8a4a08, emissive: 0xff8a00, emissiveIntensity: 0 })
  const lamp = new THREE.BoxGeometry(0.26, 0.13, 0.16)
  for (const [name, x, z] of [
    ['Signal_Left_F', 1, 1], ['Signal_Left_R', 1, -1],
    ['Signal_Right_F', -1, 1], ['Signal_Right_R', -1, -1],
  ] as const) {
    const signal = mesh(name, lamp, amber)
    signal.position.set(x * (side - 0.11), 0.84, z * (front - 0.06))
    root.add(signal)
  }
  return root
}
