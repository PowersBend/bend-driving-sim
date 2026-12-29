import * as THREE from 'three'
import './style.css'
import { describeGamepad } from './controls/GamepadInput.ts'
import { InputManager } from './controls/InputManager.ts'
import { EventBus } from './events.ts'
import { PHYSICS_DT, VehiclePhysics, type VehicleState } from './physics/VehiclePhysics.ts'
import { DEFAULT_VEHICLE } from './physics/vehicles.ts'
import { DebugHud } from './ui/DebugHud.ts'
import { ModeSelector } from './ui/ModeSelector.ts'
import { RewindButton } from './ui/RewindButton.ts'
import { CameraRig } from './world/CameraRig.ts'
import { disposeModel, loadVehicleModel } from './world/loadVehicleModel.ts'
import { createPlaceholderModel } from './world/placeholderModel.ts'
import { TestGrid } from './world/TestGrid.ts'
import { VehicleRig } from './world/VehicleRig.ts'

const MPH_PER_MPS = 2.23694
const MAX_FRAME_TIME = 0.1
const SKY = 0xa9c6de
const SUN_OFFSET = new THREE.Vector3(12, 22, -10)

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!
const ui = document.querySelector<HTMLElement>('#ui')!

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.shadowMap.enabled = true

const scene = new THREE.Scene()
scene.background = new THREE.Color(SKY)
scene.fog = new THREE.Fog(SKY, 120, 600)
scene.add(new THREE.HemisphereLight(0xdcecff, 0x5a5650, 2))
const sun = new THREE.DirectionalLight(0xfff1dc, 2.6)
sun.castShadow = true
sun.shadow.mapSize.set(1024, 1024)
sun.shadow.normalBias = 0.03
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 50 })
scene.add(sun, sun.target)

const bus = new EventBus()
const physics = new VehiclePhysics(DEFAULT_VEHICLE)
const input = new InputManager(ui, canvas, bus)
const grid = new TestGrid(renderer.capabilities.getMaxAnisotropy())
// The simple box SUV stands in until the real model arrives, and stays if it cannot load.
let rig = new VehicleRig(createPlaceholderModel(DEFAULT_VEHICLE), DEFAULT_VEHICLE)
const cameras = new CameraRig(DEFAULT_VEHICLE)
scene.add(grid.group, rig.root)
loadVehicleModel(DEFAULT_VEHICLE)
  .then((model) => {
    const loaded = new VehicleRig(model, DEFAULT_VEHICLE)
    scene.remove(rig.root)
    disposeModel(rig.root)
    rig = loaded
    scene.add(rig.root)
  })
  .catch((error: unknown) => console.warn('Keeping the placeholder SUV: the vehicle model did not load.', error))

const previous: VehicleState = { ...physics.state }
const shown: VehicleState = { ...physics.state }

bus.on('modeSelected', (mode) => input.setMode(mode))
bus.on('modeSelectorOpened', () => input.setMode(null))
bus.on('action', (action) => {
  // Driving is paused while the control selector is open.
  if (!input.mode) return
  if (action === 'signalLeft') physics.toggleSignal('left')
  else if (action === 'signalRight') physics.toggleSignal('right')
  else if (action === 'toggleGear') physics.toggleGear()
  else if (action === 'toggleCamera') cameras.toggle()
  else if (action === 'toggleLookLock') cameras.toggleLookLock()
  else if (action === 'rewind' && physics.rewind()) {
    Object.assign(previous, physics.state)
    cameras.snap(physics.state.heading)
  }
})
new DebugHud(ui, bus)
new RewindButton(ui, bus)
new ModeSelector(ui, bus)

function resize(): void {
  renderer.setSize(innerWidth, innerHeight, false)
  cameras.resize(innerWidth, innerHeight)
}
addEventListener('resize', resize)
resize()

const SMOOTHED = ['x', 'z', 'heading', 'steerAngle', 'pitch', 'roll'] as const

let lastTime = performance.now()
let accumulator = 0

function frame(now: number): void {
  // Clamping keeps a background tab from fast-forwarding the car when it returns.
  const dt = Math.min(MAX_FRAME_TIME, Math.max(0, (now - lastTime) / 1000))
  lastTime = now

  if (input.mode) {
    input.update(dt)
    accumulator += dt
    while (accumulator >= PHYSICS_DT) {
      Object.assign(previous, physics.state)
      physics.step(input.drive)
      accumulator -= PHYSICS_DT
    }
  }

  const s = physics.state
  Object.assign(shown, s)
  const alpha = accumulator / PHYSICS_DT
  for (const key of SMOOTHED) shown[key] = previous[key] + (s[key] - previous[key]) * alpha

  rig.update(shown, physics.signalLit)
  cameras.update(shown, rig, input.look, dt)
  grid.update(shown.x, shown.z)
  sun.target.position.set(shown.x, 0, shown.z)
  sun.position.copy(sun.target.position).add(SUN_OFFSET)

  const steerDeg = THREE.MathUtils.radToDeg(s.steerAngle)
  bus.emit('telemetry', {
    speedMph: s.speed * MPH_PER_MPS,
    steerDeg,
    steeringWheelDeg: steerDeg * DEFAULT_VEHICLE.steeringRatio,
    signal: s.signal,
    signalLit: physics.signalLit,
    gear: s.gear,
    gamepadStatus: describeGamepad(input.mode === 'wheel'),
  })
  renderer.render(scene, cameras.camera)
}
renderer.setAnimationLoop(frame)
