import * as THREE from 'three'
import './style.css'
import { autoDetectMode } from './controls/detectMode.ts'
import { describeGamepad } from './controls/GamepadInput.ts'
import { InputManager } from './controls/InputManager.ts'
import type { ControlMode } from './controls/types.ts'
import { PlannerPointer } from './controls/PlannerPointer.ts'
import { EventBus, type SpawnPoint, type TrafficDensity } from './events.ts'
import { nextJunction } from './modes/planPath.ts'
import { SketchPlanner } from './modes/SketchPlanner.ts'
import { TextbookDriverAI } from './modes/TextbookDriverAI.ts'
import { BuildingCollider } from './physics/buildingCollision.ts'
import { PHYSICS_DT, VehiclePhysics, type VehicleState } from './physics/VehiclePhysics.ts'
import { DEFAULT_VEHICLE } from './physics/vehicles.ts'
import { InstructorFeedback } from './rules/InstructorFeedback.ts'
import { OregonRulesEngine } from './rules/OregonRulesEngine.ts'
import { DebugHud } from './ui/DebugHud.ts'
import { GearBadge } from './ui/GearBadge.ts'
import { DemoButton } from './ui/DemoButton.ts'
import { ModeSelector } from './ui/ModeSelector.ts'
import { PlannerToolbar } from './ui/PlannerToolbar.ts'
import { RewindButton } from './ui/RewindButton.ts'
import { ScoreToast } from './ui/ScoreToast.ts'
import { CityMap } from './ui/CityMap.ts'
import { CameraRig } from './world/CameraRig.ts'
import { loadCityMap } from './world/cityMap.ts'
import { disposeModel, loadVehicleModel } from './world/loadVehicleModel.ts'
import { createPlaceholderModel } from './world/placeholderModel.ts'
import { ghostModel } from './world/ghostModel.ts'
import { PedestrianManager } from './world/PedestrianManager.ts'
import { TrafficManager, type Obstacle } from './world/TrafficManager.ts'
import { HorizonRing } from './world/HorizonRing.ts'
import { IntersectionProps } from './world/IntersectionProps.ts'
import { PlanOverlay } from './world/PlanOverlay.ts'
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
/** Traffic and pedestrians move every other physics step. */
const BUBBLE_DT = 2 * PHYSICS_DT
const DENSITY_KEY = 'bend-sim.traffic'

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
const collider = new BuildingCollider()
physics.collider = collider
const traffic = new TrafficManager()
const pedestrians = new PedestrianManager()
traffic.crossingBusy = (walk) => pedestrians.blocking(walk)
const rules = new OregonRulesEngine(bus, DEFAULT_VEHICLE.length, traffic, pedestrians)
const ghost = new TextbookDriverAI(bus, DEFAULT_VEHICLE, {
  conflict: (approach, movement) => traffic.conflict(approach, movement),
  get vehicles() {
    return traffic.vehicles
  },
  crossingBusy: (walk) => pedestrians.blocking(walk),
})
const planner = new SketchPlanner(bus, traffic.network, ghost, DEFAULT_VEHICLE.length)
const planOverlay = new PlanOverlay((x, z, from) => tiles.heightAt(x, z, from))
/** The player's car as the others see it. */
const playerCar: Obstacle = {
  x: 0, z: 0, heading: 0, speed: 0, length: DEFAULT_VEHICLE.length, width: DEFAULT_VEHICLE.width,
}
let bubbleSteps = 0
let navVersion = 0
let mascotUnlocked = false
// The simple box SUV stands in until the real model arrives, and stays if it cannot load.
let rig = new VehicleRig(createPlaceholderModel(DEFAULT_VEHICLE), DEFAULT_VEHICLE)
let ghostRig = new VehicleRig(ghostModel(createPlaceholderModel(DEFAULT_VEHICLE)), DEFAULT_VEHICLE)
ghostRig.root.visible = false
const cameras = new CameraRig(DEFAULT_VEHICLE)
scene.add(horizon.group, tiles.group, props.group, traffic.group, pedestrians.group, rig.root, ghostRig.root, planOverlay.group)
loadVehicleModel(DEFAULT_VEHICLE)
  .then((model) => {
    // Copied first, because the rig takes the model apart.
    const copy = new VehicleRig(ghostModel(model), DEFAULT_VEHICLE)
    scene.remove(ghostRig.root)
    ghostRig = copy
    ghostRig.root.visible = false
    scene.add(ghostRig.root)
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
  planner.forget()
  ghost.stop()
  traffic.reset()
  pedestrians.reset()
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
  if (planner.open) {
    if (action === 'togglePlanner') planner.close()
    return
  }
  if (action === 'toggleMap') setMapOpen(!mapOpen)
  // The map also pauses driving.
  else if (mapOpen) return
  else if (action === 'togglePlanner') openPlanner()
  else if (action === 'signalLeft') physics.toggleSignal('left')
  else if (action === 'signalRight') physics.toggleSignal('right')
  else if (action === 'toggleGear') physics.toggleGear()
  else if (action === 'ghostDemo') toggleDemo()
  else if (action === 'toggleCamera') cameras.toggle()
  else if (action === 'toggleLookLock') cameras.toggleLookLock()
  else if (action === 'rewind' && physics.rewind()) {
    rules.rewind()
    planner.rewind()
    // Everyone else goes back to the same moment on the signal clock.
    traffic.rewindTo(rules.time)
    pedestrians.rewindTo(rules.time)
    ghost.stop()
    Object.assign(previous, physics.state)
    cameras.snap(physics.state.heading)
  }
})
new DebugHud(ui, bus)
new GearBadge(ui, bus)
const toolbar = document.createElement('div')
toolbar.className = 'hud-toolbar'
ui.append(toolbar)
new ModeSelector(toolbar, bus)
new CityMap(toolbar, ui, bus, loadCityMap)
new RewindButton(toolbar, bus)
new DemoButton(toolbar, bus)
new PlannerToolbar(toolbar, ui, bus)
new ScoreToast(ui, bus)
bus.on('mascotUnlocked', () => {
  mascotUnlocked = true
  rig.showMascot()
})
new InstructorFeedback(bus).start()

function setDensity(density: TrafficDensity): void {
  traffic.setDensity(density)
  try {
    localStorage.setItem(DENSITY_KEY, density)
  } catch {
    // Storage can be blocked; the choice then lasts until the page closes.
  }
  bus.emit('densityChanged', density)
}
function savedDensity(): TrafficDensity {
  try {
    const saved = localStorage.getItem(DENSITY_KEY)
    if (saved === 'off' || saved === 'light' || saved === 'rush') return saved
  } catch {
    // Not available; see above.
  }
  return 'light'
}
bus.on('densitySelected', setDensity)
setDensity(savedDensity())

function updatePlayerCar(): void {
  const { x, z, heading, speed } = physics.state
  Object.assign(playerCar, { x, z, heading, speed })
}

function toggleDemo(): void {
  if (ghost.active) {
    ghost.stop()
    return
  }
  updatePlayerCar()
  if (!ghost.start(traffic.network, playerCar)) bus.emit('coach', 'Drive onto a street, facing the way traffic goes, then ask again.')
}

// -- the route planner

/** Mounted only while planning. */
let pointer: PlannerPointer | null = null
/** Runs the lights during a preview, while the real clock stands still. */
let previewTime = 0
let previewClock = 0
/** How close, in pixels, a press must be to pick up a pin. */
const PICK_PIXELS = 30
const ORBIT_SPEED = 0.005

function openPlanner(): void {
  // Wait for the last swoop to finish, and for a road to plan on.
  if (!cameras.grounded || !tiles.ready(physics.state.x, physics.state.z)) return
  ghost.stop()
  const { x, y, z, heading } = physics.state
  const ahead = nextJunction(traffic.network, physics.state)
  // Midway, so the car and the intersection are both in view.
  cameras.raise(x + (ahead.x - x) * 0.44, y, z + (ahead.z - z) * 0.44, heading, Math.hypot(ahead.x - x, ahead.z - z))
  planner.start(physics.state)
}

const ray = new THREE.Raycaster()
const pixel = new THREE.Vector2()

/** The spot on the road under a point on the screen. */
function groundAt(x: number, y: number): { x: number; z: number; reach: number } | null {
  pixel.set((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2)
  ray.setFromCamera(pixel, cameras.camera)
  const { origin, direction } = ray.ray
  if (direction.y > -0.05) return null
  const spot = { x: 0, z: 0, reach: 0 }
  let height = physics.state.y
  // A few rounds settle onto sloping ground.
  for (let i = 0; i < 4; i++) {
    const far = (height - origin.y) / direction.y
    spot.x = origin.x + direction.x * far
    spot.z = origin.z + direction.z * far
    spot.reach = (PICK_PIXELS * far * 2 * Math.tan(THREE.MathUtils.degToRad(cameras.camera.fov / 2))) / innerHeight
    height = tiles.heightAt(spot.x, spot.z, height)
  }
  return spot
}

const gestures = {
  press(x: number, y: number) {
    const spot = groundAt(x, y)
    if (spot) planner.press(spot, spot.reach)
  },
  drag(x: number, y: number) {
    const spot = groundAt(x, y)
    if (spot) planner.drag(spot)
  },
  release: () => planner.release(),
  cancel: () => planner.cancel(),
  pan: (dx: number, dy: number) => cameras.cranePan(dx, dy, innerHeight),
  orbit: (dx: number, dy: number) => cameras.craneOrbit(-dx * ORBIT_SPEED, dy * ORBIT_SPEED),
  twist: (angle: number) => cameras.craneOrbit(angle, 0),
  zoom: (factor: number) => cameras.craneZoom(factor),
  remove: () => planner.removeSelected(),
  close: () => planner.close(),
}

bus.on('plannerChanged', (view) => {
  const planning = planner.open
  if (planning !== !!pointer) {
    input.suspend(planning)
    pointer?.dispose()
    pointer = planning ? new PlannerPointer(canvas, gestures) : null
    if (!planning) cameras.lower()
  }
  // The preview street is empty, so nobody frozen in place blocks the ghost.
  traffic.group.visible = pedestrians.group.visible = view.phase !== 'preview'
  planOverlay.show(view, planner.path, planner.stroke)
})

/** The chip being dragged already has a pin on the ribbon. */
let chipPlaced = false
bus.on('plannerCommand', (command) => {
  if (command.type === 'arm') planner.arm(command.kind)
  else if (command.type === 'clear') planner.clear()
  else if (command.type === 'remove') planner.removeSelected()
  else if (command.type === 'preview') {
    previewTime = rules.time
    planner.togglePreview()
  } else if (command.type === 'drive') planner.drive()
  else if (command.type === 'dragChip' || command.type === 'dropChip') {
    const spot = groundAt(command.x, command.y)
    if (spot && chipPlaced) planner.drag(spot)
    else if (spot) chipPlaced = planner.place(command.kind, spot, Math.max(6, spot.reach))
    if (command.type === 'dropChip') {
      if (chipPlaced) planner.release()
      chipPlaced = false
    }
  }
})

/** One frame of planning: the world holds still, except for a ghost out on a preview. */
function stepPlanner(dt: number): void {
  pointer?.update(dt)
  if (planner.phase !== 'preview') return
  previewClock += dt
  while (previewClock >= PHYSICS_DT) {
    previewClock -= PHYSICS_DT
    previewTime += PHYSICS_DT
    if (ghost.active) ghost.step(previewTime, playerCar)
  }
}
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

const ghostPose: GroundPose = { y: 0, slope: 0, bank: 0 }

function drawGhost(): void {
  ghostRig.root.visible = ghost.active
  if (!ghost.active) return
  const state = ghost.physics.state
  state.y = tiles.heightAt(state.x, state.z, state.y)
  ghostPose.y = state.y
  ghostRig.update(state, ghostPose, ghost.physics.signalLit)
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

  // Driving waits until the planner is closed and the camera is back down.
  if (planner.open || !cameras.grounded) stepPlanner(dt)
  // Wait for the road under the car, both at startup and if loading falls behind.
  else if (tiles.ready(physics.state.x, physics.state.z)) {
    input.update(dt)
    accumulator += dt
    while (accumulator >= PHYSICS_DT) {
      Object.assign(previous, physics.state)
      physics.step(input.drive)
      if (collider.impact) bus.emit('bumped', collider.impact)
      rules.step(physics.state, PHYSICS_DT)
      planner.step(physics.state, cameras.glancing, rules.time)
      updatePlayerCar()
      if (++bubbleSteps % 2 === 0) {
        traffic.step(BUBBLE_DT, rules.time, playerCar)
        pedestrians.step(BUBBLE_DT, rules.time, playerCar, traffic.vehicles)
      }
      if (ghost.active) ghost.step(rules.time, playerCar)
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
    traffic.loadRoads(tiles.loadedNav())
    pedestrians.loadRoads(tiles.loadedNav())
    collider.load([...tiles.loadedNav()].flatMap((nav) => nav.buildings))
  }
  traffic.draw(rules.time)
  pedestrians.draw()
  drawGhost()
  props.update(planner.phase === 'preview' ? previewTime : rules.time)
  followGround(dt)
  rig.update(shown, pose, physics.signalLit)
  cameras.update(shown, pose, rig, input.look, dt)
  planOverlay.update(cameras.camera)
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
