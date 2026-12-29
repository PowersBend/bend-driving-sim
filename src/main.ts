import * as THREE from 'three'
import './style.css'
import { autoDetectMode } from './controls/detectMode.ts'
import { describeGamepad } from './controls/GamepadInput.ts'
import { InputManager } from './controls/InputManager.ts'
import type { ControlMode } from './controls/types.ts'
import { EventBus, type SpawnPoint } from './events.ts'
import { PHYSICS_DT, VehiclePhysics, type VehicleState } from './physics/VehiclePhysics.ts'
import { DEFAULT_VEHICLE } from './physics/vehicles.ts'
import { InstructorFeedback } from './rules/InstructorFeedback.ts'
import { OregonRulesEngine } from './rules/OregonRulesEngine.ts'
import { DebugHud } from './ui/DebugHud.ts'
import { ModeSelector } from './ui/ModeSelector.ts'
import { RewindButton } from './ui/RewindButton.ts'
import { ScoreToast } from './ui/ScoreToast.ts'
import { CityMap } from './ui/CityMap.ts'
import { CameraRig } from './world/CameraRig.ts'
import { loadCityMap } from './world/cityMap.ts'
import { disposeModel, loadVehicleModel } from './world/loadVehicleModel.ts'
import { createPlaceholderModel } from './world/placeholderModel.ts'
import { HorizonRing } from './world/HorizonRing.ts'
import { IntersectionProps } from './world/IntersectionProps.ts'
import { TileStreamer } from './world/TileStreamer.ts'
import { VehicleRig, type GroundPose } from './world/VehicleRig.ts'

const MPH_PER_MPS = 2.23694
const MAX_FRAME_TIME = 0.1
/** Matches HAZE in scripts/bake_bend_tiles.py, so distant ground melts into the horizon. */
const HAZE = 0xc3d5e2
/** Early-afternoon sun in the south-southwest, high over the desert. */
const SUN_OFFSET = new THREE.Vector3(-55, 105, 80)
const SHADOW_RANGE = 70
const SHADOW_MAP = 2048

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!
const ui = document.querySelector<HTMLElement>('#ui')!

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap

const scene = new THREE.Scene()
scene.background = new THREE.Color(HAZE)
scene.fog = new THREE.Fog(HAZE, 180, 560)
scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x8a7a5c, 1.7))
const sun = new THREE.DirectionalLight(0xfff0d6, 2.9)
sun.castShadow = true
sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP)
sun.shadow.bias = -0.0006
sun.shadow.normalBias = 0.03
sun.shadow.radius = 2
Object.assign(sun.shadow.camera,
  { left: -SHADOW_RANGE, right: SHADOW_RANGE, top: SHADOW_RANGE, bottom: -SHADOW_RANGE, near: 1, far: 320 })
scene.add(sun, sun.target)

const bus = new EventBus()
const physics = new VehiclePhysics(DEFAULT_VEHICLE)
const input = new InputManager(ui, canvas, bus)
const tiles = new TileStreamer()
const horizon = new HorizonRing()
const props = new IntersectionProps()
const rules = new OregonRulesEngine(bus, DEFAULT_VEHICLE.length)
let navVersion = 0
let mascotUnlocked = false
// The simple box SUV stands in until the real model arrives, and stays if it cannot load.
let rig = new VehicleRig(createPlaceholderModel(DEFAULT_VEHICLE), DEFAULT_VEHICLE)
const cameras = new CameraRig(DEFAULT_VEHICLE)
scene.add(horizon.group, tiles.group, props.group, rig.root)
loadVehicleModel(DEFAULT_VEHICLE)
  .then((model) => {
    const loaded = new VehicleRig(model, DEFAULT_VEHICLE)
    scene.remove(rig.root)
    disposeModel(rig.root)
    rig = loaded
    if (mascotUnlocked) rig.showMascot()
    scene.add(rig.root)
  })
  .catch((error: unknown) => console.warn('Keeping the placeholder SUV: the vehicle model did not load.', error))

horizon.load().catch((error: unknown) => console.warn('The mountain horizon did not load.', error))

const previous: VehicleState = { ...physics.state }
const shown: VehicleState = { ...physics.state }
const pose: GroundPose = { y: 0, slope: 0, bank: 0 }

tiles.start()
  .then(({ spawn }) => {
    const [x, y, z] = spawn.position
    spawnAt({ x, y, z, heading: spawn.heading })
  })
  .catch((error: unknown) => console.error('The Bend map did not load. Run scripts/bake_bend_tiles.py.', error))

let mapOpen = false

function setMapOpen(open: boolean): void {
  mapOpen = open
  const { x, z, heading } = physics.state
  bus.emit('mapChanged', { open, x, z, heading })
}

/** Puts the car at rest somewhere new, with the camera and ground pose already there. */
function spawnAt({ x, y, z, heading }: SpawnPoint): void {
  physics.placeAt(x, y, z, heading)
  rules.reset()
  Object.assign(previous, physics.state)
  Object.assign(pose, { y, slope: 0, bank: 0 })
  accumulator = 0
  cameras.snap(heading)
}

bus.on('spawnRequested', (spawn) => {
  spawnAt(spawn)
  setMapOpen(false)
})

function applyMode(mode: ControlMode): void {
  // Remounting the same source would drop whatever is being held.
  if (mode === input.mode) return
  input.setMode(mode)
  bus.emit('modeChanged', mode)
}
bus.on('action', (action) => {
  if (action === 'toggleMap') setMapOpen(!mapOpen)
  // The map also pauses driving.
  else if (mapOpen) return
  else if (action === 'signalLeft') physics.toggleSignal('left')
  else if (action === 'signalRight') physics.toggleSignal('right')
  else if (action === 'toggleGear') physics.toggleGear()
  else if (action === 'toggleCamera') cameras.toggle()
  else if (action === 'toggleLookLock') cameras.toggleLookLock()
  else if (action === 'rewind' && physics.rewind()) {
    rules.rewind()
    Object.assign(previous, physics.state)
    cameras.snap(physics.state.heading)
  }
})
new DebugHud(ui, bus)
const toolbar = document.createElement('div')
toolbar.className = 'hud-toolbar'
ui.append(toolbar)
new ModeSelector(toolbar, bus)
new CityMap(toolbar, ui, bus, loadCityMap)
new RewindButton(toolbar, bus)
new ScoreToast(ui, bus)
bus.on('mascotUnlocked', () => {
  mascotUnlocked = true
  rig.showMascot()
})
new InstructorFeedback(bus).start()
// Choosing a mode by hand ends auto-detection until the page is reloaded.
const stopAutoDetect = autoDetectMode(applyMode)
bus.on('modeSelected', (mode) => {
  stopAutoDetect()
  applyMode(mode)
})

function resize(): void {
  renderer.setSize(innerWidth, innerHeight, false)
  cameras.resize(innerWidth, innerHeight)
}
addEventListener('resize', resize)
resize()

const SMOOTHED = ['x', 'z', 'heading', 'steerAngle', 'pitch', 'roll'] as const

/** Rests the car on the road under its axles and sides. */
function followGround(dt: number): void {
  const sin = Math.sin(shown.heading)
  const cos = Math.cos(shown.heading)
  const reach = DEFAULT_VEHICLE.wheelbase / 2
  const half = DEFAULT_VEHICLE.track / 2
  const height = (forward: number, left: number) => tiles.heightAt(
    shown.x + sin * forward + cos * left, shown.z + cos * forward - sin * left, physics.state.y)
  const front = height(reach, 0)
  const rear = height(-reach, 0)
  const y = (front + rear) / 2
  physics.state.y = y
  // Ease over curbs and seams, but keep up with real hills.
  const blend = 1 - Math.exp(-18 * dt)
  pose.y += (y - pose.y) * blend
  pose.slope += (Math.atan2(front - rear, 2 * reach) - pose.slope) * blend
  pose.bank += (Math.atan2(height(0, half) - height(0, -half), 2 * half) - pose.bank) * blend
}

const sunTurn = new THREE.Matrix4().lookAt(SUN_OFFSET, new THREE.Vector3(), THREE.Object3D.DEFAULT_UP)
const sunTurnBack = sunTurn.clone().invert()
const SHADOW_TEXEL = (2 * SHADOW_RANGE) / SHADOW_MAP

/** Moves the shadow area with the car in whole texels, so shadow edges do not shimmer. */
function aimSun(): void {
  const target = sun.target.position.set(shown.x, pose.y, shown.z).applyMatrix4(sunTurnBack)
  target.x = Math.round(target.x / SHADOW_TEXEL) * SHADOW_TEXEL
  target.y = Math.round(target.y / SHADOW_TEXEL) * SHADOW_TEXEL
  target.applyMatrix4(sunTurn)
  sun.position.copy(target).add(SUN_OFFSET)
}

let lastTime = performance.now()
let accumulator = 0

function frame(now: number): void {
  // Clamping keeps a background tab from fast-forwarding the car when it returns.
  const dt = Math.min(MAX_FRAME_TIME, Math.max(0, (now - lastTime) / 1000))
  lastTime = now
  // The map covers the view, so leave the last frame up and draw nothing.
  if (mapOpen) return

  // Wait for the road under the car, both at startup and if loading falls behind.
  if (tiles.ready(physics.state.x, physics.state.z)) {
    input.update(dt)
    accumulator += dt
    while (accumulator >= PHYSICS_DT) {
      Object.assign(previous, physics.state)
      physics.step(input.drive)
      rules.step(physics.state, PHYSICS_DT)
      accumulator -= PHYSICS_DT
    }
  }

  const s = physics.state
  Object.assign(shown, s)
  const alpha = accumulator / PHYSICS_DT
  for (const key of SMOOTHED) shown[key] = previous[key] + (s[key] - previous[key]) * alpha

  tiles.update(shown.x, shown.z)
  if (navVersion !== tiles.navVersion) {
    navVersion = tiles.navVersion
    rules.loadRoads(tiles.loadedNav())
    props.rebuild(tiles.loadedNav())
  }
  props.update(rules.time)
  followGround(dt)
  rig.update(shown, pose, physics.signalLit)
  cameras.update(shown, pose, rig, input.look, dt)
  horizon.update(cameras.camera)
  aimSun()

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
