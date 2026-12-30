import * as THREE from 'three'
import './style.css'
import { autoDetectMode } from './controls/detectMode.ts'
import { describeGamepad } from './controls/GamepadInput.ts'
import { InputManager } from './controls/InputManager.ts'
import type { ControlMode } from './controls/types.ts'
import { PlannerPointer } from './controls/PlannerPointer.ts'
import { EventBus, type GameMode, type SpawnPoint, type TrafficDensity } from './events.ts'
import { CoPilot, type Trip } from './modes/CoPilot.ts'
import { ExamRoute } from './modes/ExamRoute.ts'
import { nextJunction } from './modes/planPath.ts'
import { SketchPlanner } from './modes/SketchPlanner.ts'
import { TextbookDriverAI } from './modes/TextbookDriverAI.ts'
import { TutorialCourse } from './modes/TutorialCourse.ts'
import { BuildingCollider } from './physics/buildingCollision.ts'
import { PHYSICS_DT, VehiclePhysics, type VehicleState } from './physics/VehiclePhysics.ts'
import { DEFAULT_VEHICLE } from './physics/vehicles.ts'
import { InstructorFeedback } from './rules/InstructorFeedback.ts'
import { OregonRulesEngine } from './rules/OregonRulesEngine.ts'
import { CoPilotBanner } from './ui/CoPilotBanner.ts'
import { DashGps } from './ui/DashGps.ts'
import { DebugHud } from './ui/DebugHud.ts'
import { ExamBar } from './ui/ExamBar.ts'
import { GearBadge } from './ui/GearBadge.ts'
import { DemoButton } from './ui/DemoButton.ts'
import { LessonPanel } from './ui/LessonPanel.ts'
import { ModeHub } from './ui/ModeHub.ts'
import { ModeSelector } from './ui/ModeSelector.ts'
import { PlannerToolbar } from './ui/PlannerToolbar.ts'
import { ReportCardModal } from './ui/ReportCardModal.ts'
import { RewindButton } from './ui/RewindButton.ts'
import { ScoreToast } from './ui/ScoreToast.ts'
import { CityMap } from './ui/CityMap.ts'
import { Breadcrumbs } from './world/Breadcrumbs.ts'
import { CameraRig } from './world/CameraRig.ts'
import { loadAllNav, loadCityMap } from './world/cityMap.ts'
import { disposeModel, loadVehicleModel } from './world/loadVehicleModel.ts'
import { createPlaceholderModel } from './world/placeholderModel.ts'
import { ghostModel } from './world/ghostModel.ts'
import { PedestrianManager } from './world/PedestrianManager.ts'
import { TrafficManager, type Obstacle } from './world/TrafficManager.ts'
import { skyReflections } from './world/environment.ts'
import { loadTrafficModel } from './world/loadTrafficModels.ts'
import { KINDS, type TrafficKind } from './world/trafficModels.ts'
import { FoliageManager } from './world/FoliageManager.ts'
import { HorizonRing } from './world/HorizonRing.ts'
import { IntersectionProps } from './world/IntersectionProps.ts'
import { LessonMarkers } from './world/LessonMarkers.ts'
import { SightlineOverlay } from './world/SightlineOverlay.ts'
import { PlanOverlay } from './world/PlanOverlay.ts'
import { TileStreamer } from './world/TileStreamer.ts'
import { VehicleRig, type GroundPose } from './world/VehicleRig.ts'

const MPH_PER_MPS = 2.23694
const MAX_FRAME_TIME = 0.1
/** Matches HAZE in scripts/bake_bend_tiles.py, so distant ground melts into the horizon. */
const HAZE = 0xc3d5e2
/** Early-afternoon sun in the south-southwest, high over the desert. */
const SUN_OFFSET = new THREE.Vector3(-55, 105, 80)
/** Filmic tone mapping darkens the middle tones, so this makes up for it. */
const EXPOSURE = 1.1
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
// Soft-edged in this version of Three.js.
renderer.shadowMap.type = THREE.PCFShadowMap
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = EXPOSURE

const scene = new THREE.Scene()
scene.background = new THREE.Color(HAZE)
scene.fog = new THREE.Fog(HAZE, 180, 560)
scene.environment = skyReflections(renderer, SUN_OFFSET)
scene.environmentIntensity = 0.65
scene.add(new THREE.HemisphereLight(0xd6e4f7, 0x8f7f62, 0.95))
const sun = new THREE.DirectionalLight(0xfff0d6, 3.3)
sun.castShadow = true
sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP)
sun.shadow.bias = -0.0006
sun.shadow.normalBias = 0.03
sun.shadow.radius = 2.5
Object.assign(sun.shadow.camera,
  { left: -SHADOW_RANGE, right: SHADOW_RANGE, top: SHADOW_RANGE, bottom: -SHADOW_RANGE, near: 1, far: 320 })
scene.add(sun, sun.target)

const bus = new EventBus()
const physics = new VehiclePhysics(DEFAULT_VEHICLE)
const input = new InputManager(ui, canvas, bus)
const tiles = new TileStreamer()
const horizon = new HorizonRing()
const props = new IntersectionProps()
const foliage = new FoliageManager()
const collider = new BuildingCollider()
physics.collider = collider
const traffic = new TrafficManager()
const pedestrians = new PedestrianManager()
traffic.crossingBusy = (walk) => pedestrians.blocking(walk)
pedestrians.surface = (x, z, from) => tiles.heightAt(x, z, from)
for (const kind of Object.keys(KINDS) as TrafficKind[]) {
  loadTrafficModel(kind)
    .then((shape) => traffic.useShape(kind, shape))
    .catch((error: unknown) => console.warn(`Keeping the simple ${kind}: its model did not load.`, error))
}
const rules = new OregonRulesEngine(bus, DEFAULT_VEHICLE.length, traffic, pedestrians)
const ghost = new TextbookDriverAI(bus, DEFAULT_VEHICLE, {
  conflict: (approach, movement) => traffic.conflict(approach, movement),
  get vehicles() {
    return traffic.vehicles
  },
  crossingBusy: (walk) => pedestrians.blocking(walk),
  riderBeside: (car) => traffic.riderBeside(car),
})
const planner = new SketchPlanner(bus, traffic.network, ghost, DEFAULT_VEHICLE.length)
const heightAt = (x: number, z: number, from: number) => tiles.heightAt(x, z, from)
const planOverlay = new PlanOverlay(heightAt)
const markers = new LessonMarkers(heightAt)
const breadcrumbs = new Breadcrumbs(heightAt)
const exam = new ExamRoute(bus, loadAllNav, {
  now: () => rules.time,
  place: (spot, clock) => {
    spawnAt(spot)
    rules.skipTo(clock)
  },
  cross: (walk) => pedestrians.cross(walk),
  send: (vehicle) => traffic.send(vehicle),
})
const copilot = new CoPilot(bus, {
  network: traffic.network,
  priority: (approach, movement) => traffic.priority(approach, movement),
  riders: (car) => traffic.ridersBeside(car).map((body) => ({ body, now: true })),
  walkers: (walk) => pedestrians.crossing().filter((p) => p.walk?.id === walk),
})
const sightlines = new SightlineOverlay(heightAt)
/** The car was just put somewhere, and the map has not caught up yet. */
let arriving = false
const course = new TutorialCourse(DEFAULT_VEHICLE, traffic, pedestrians, planner, {
  ready: (x, z) => !arriving && tiles.settled && navVersion === tiles.navVersion && tiles.ready(x, z),
  move: (x, y, z, heading) => {
    away = true
    placeCar({ x, y, z, heading })
  },
  frame: (spots, y, yaw, hazards) => cameras.raiseOver(spots, tiles.heightAt(spots[0].x, spots[0].z, y), yaw, hazards),
  seat: (time) => {
    rules.skipTo(time)
    home = null
    cameras.setView('cockpit')
    setGameMode('free')
    bus.emit('coach', 'Same scene, and now you are driving. Take your time.')
  },
  now: () => rules.time,
  show: (state) => {
    const { y } = physics.state
    Object.assign(physics.state, state, { y })
  },
}, (view) => {
  bus.emit('courseChanged', view)
  holdDriving()
})
/** The player's car as the others see it. */
const playerCar: Obstacle = {
  x: 0, z: 0, heading: 0, speed: 0, length: DEFAULT_VEHICLE.length, width: DEFAULT_VEHICLE.width,
}
let bubbleSteps = 0
let navVersion = 0
/** Earned again each session. */
let mascotUnlocked = false
// The simple box SUV stands in until the real model arrives, and stays if it cannot load.
let rig = new VehicleRig(createPlaceholderModel(DEFAULT_VEHICLE), DEFAULT_VEHICLE)
let ghostRig = new VehicleRig(ghostModel(createPlaceholderModel(DEFAULT_VEHICLE)), DEFAULT_VEHICLE)
ghostRig.root.visible = false
const cameras = new CameraRig(DEFAULT_VEHICLE)
scene.add(horizon.group, tiles.group, foliage.group, props.group, traffic.group, pedestrians.group, rig.root, ghostRig.root, planOverlay.group,
  markers.group, breadcrumbs.mesh, sightlines.group)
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
    rig.showMascot(mascotUnlocked)
    rig.showGps(gpsPicture)
    scene.add(rig.root)
  })
  .catch((error: unknown) => console.warn('Keeping the placeholder SUV: the vehicle model did not load.', error))

horizon.load().catch((error: unknown) => console.warn('The mountain horizon did not load.', error))

const previous: VehicleState = { ...physics.state }
const shown: VehicleState = { ...physics.state }
const pose: GroundPose = { y: 0, slope: 0, bank: 0 }

/** Where driving begins. */
let downtown: SpawnPoint | null = null
tiles.start()
  .then(({ spawn }) => {
    const [x, y, z] = spawn.position
    downtown = { x, y, z, heading: spawn.heading }
    spawnAt(downtown)
  })
  .catch((error: unknown) => console.error('The Bend map did not load. Run scripts/bake_bend_tiles.py.', error))

let mapOpen = false

function setMapOpen(open: boolean): void {
  mapOpen = open
  const { x, z, heading } = physics.state
  bus.emit('mapChanged', { open, x, z, heading })
}

/** Puts the car at rest somewhere new, with the camera and ground pose already there. */
function spawnAt(spot: SpawnPoint): void {
  planner.forget()
  placeCar(spot)
}

function placeCar({ x, y, z, heading }: SpawnPoint): void {
  arriving = true
  physics.placeAt(x, y, z, heading)
  rules.reset()
  ghost.stop()
  traffic.reset()
  pedestrians.reset()
  Object.assign(previous, physics.state)
  Object.assign(pose, { y, slope: 0, bank: 0 })
  accumulator = 0
  cameras.snap(heading)
}

bus.on('spawnRequested', (spawn) => {
  if (mode !== 'free') setGameMode('free')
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
  if (course.active) {
    if (action === 'togglePlanner') runCourse(course.phase === 'menu' ? 'exit' : 'menu')
    return
  }
  if (examPaused()) return
  if (planner.open) {
    if (action === 'togglePlanner') planner.close()
    return
  }
  if (action === 'toggleMap') setMapOpen(!mapOpen)
  // The map also pauses driving.
  else if (mapOpen) return
  else if (action === 'togglePlanner') {
    if (exam.active) bus.emit('coach', 'Press Finish & Grade first, then open the tutorials.')
    else setGameMode('tutorials')
  } else if (exam.active && exam.kind === 'exam' && action === 'ghostDemo') bus.emit('coach', 'No demonstrations during the Road Test. You can do this!')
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
    exam.rewind(rules.time)
    ghost.stop()
    Object.assign(previous, physics.state)
    cameras.snap(physics.state.heading)
  }
})
const corner = document.createElement('div')
corner.className = 'hud-left'
ui.append(corner)
new DebugHud(corner, bus)
new GearBadge(ui, bus)
const toolbar = document.createElement('div')
toolbar.className = 'hud-toolbar'
ui.append(toolbar)
new ModeHub(toolbar, corner, bus)
new ModeSelector(toolbar, bus)
new CityMap(toolbar, ui, bus, loadCityMap)
new RewindButton(toolbar, bus)
new DemoButton(toolbar, bus)
new PlannerToolbar(toolbar, ui, bus)
new LessonPanel(ui, bus)
new ExamBar(corner, ui, bus)
new ScoreToast(ui, bus)
new CoPilotBanner(ui, bus)
new ReportCardModal(ui, bus)
bus.on('mascotUnlocked', () => {
  mascotUnlocked = true
  rig.showMascot(true)
})
new InstructorFeedback(bus).start()
copilot.start()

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

// -- game modes

let mode: GameMode = 'free'
/** Where the learner was parked before a lesson took the car away. */
let home: SpawnPoint | null = null
let away = false
/** The sketch tool opens once the map around the car is back. */
let sketchSoon = false
/** The signal clock while the ghost shows a missed maneuver; NaN otherwise. */
let replayTime = NaN

const examPaused = () => exam.active && exam.phase !== 'driving'

/** Takes the driving controls away whenever something else has the screen. */
function holdDriving(): void {
  input.suspend(planner.open || course.active || examPaused())
}

function setGameMode(next: GameMode): void {
  sketchSoon = false
  if (next !== 'tutorials') {
    course.exit()
    if (home && away) spawnAt(home)
    home = null
    away = false
  }
  if (next !== 'exam') {
    stopReplay()
    exam.exit()
  }
  mode = next
  if (next === 'tutorials' && !course.active) {
    if (planner.open) planner.close()
    ghost.stop()
    const { x, y, z, heading } = physics.state
    home = { x, y, z, heading }
    away = false
    course.openMenu()
  } else if (next === 'exam' && (!exam.active || exam.phase === 'report')) {
    if (planner.phase !== 'off') planner.close()
    ghost.stop()
    exam.choose()
  }
  bus.emit('gameModeChanged', next)
}
bus.on('gameModeSelected', (next) => {
  if (!mapOpen) setGameMode(next)
})
bus.on('examChanged', holdDriving)

function runCourse(type: 'menu' | 'exit'): void {
  if (type === 'menu') course.openMenu()
  else setGameMode('free')
}
bus.on('courseCommand', (command) => {
  const { type } = command
  if (type === 'start') course.start(command.id)
  else if (type === 'menu' || type === 'exit') runCourse(type)
  else if (type === 'sketch') {
    if (mode !== 'free') setGameMode('free')
    sketchSoon = true
  } else course[type]()
})

bus.on('examCommand', (command) => {
  const { type } = command
  if (type === 'finish') exam.finish()
  else if (type === 'close') setGameMode('free')
  else if (type === 'again') exam.choose()
  else if (type === 'endReplay') stopReplay()
  else if (type === 'replay') startReplay(command.index)
  else if (type === 'start') void exam.start(command.id)
})

function startReplay(index: number): void {
  const show = exam.replay(index)
  if (!show) return
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  show.path.sample(0, spot)
  spawnAt(spot)
  replayTime = rules.time
  cameras.setView('chase')
  ghost.startOn(show.path, show.finish)
}

/** What the co-pilot should look at, or null while nobody is driving. */
function currentTrip(): Trip | null {
  const car = physics.state
  if (course.phase === 'running') return { path: course.route, s: course.at.along, car, time: course.time }
  if (planner.open || course.active || examPaused() || arriving || replayTime === replayTime || !cameras.grounded || car.gear === 'R') return null
  const set = exam.phase === 'driving' && !exam.strayed ? exam.exam : null
  return { path: set?.path ?? null, s: exam.s, car, time: rules.time }
}

function stopReplay(): void {
  if (replayTime !== replayTime) return
  rules.skipTo(replayTime)
  replayTime = NaN
  ghost.stop()
  rig.root.visible = true
  exam.endReplay()
}

/** The ghost takes the place of the learner's car, so the camera and traffic follow it. */
function stepReplay(): void {
  Object.assign(previous, physics.state)
  replayTime += PHYSICS_DT
  updatePlayerCar()
  ghost.step(replayTime, playerCar)
  Object.assign(physics.state, ghost.physics.state, { y: physics.state.y })
  if (++bubbleSteps % 2 === 0) {
    traffic.step(BUBBLE_DT, replayTime, playerCar)
    pedestrians.step(BUBBLE_DT, replayTime, playerCar, traffic.vehicles)
  }
  if (!ghost.active) stopReplay()
}

const gps = new DashGps(bus)
const gpsPicture = new THREE.CanvasTexture(gps.canvas)
gpsPicture.flipY = false
gpsPicture.colorSpace = THREE.SRGBColorSpace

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
  sketchSoon = false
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
    if (!spot) return false
    // The car itself always starts a route, even with a hazard close beside it.
    if (planner.fromCar(spot) > 0.3 && course.spot(spot, spot.reach)) return false
    return planner.press(spot, spot.reach)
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
  close: () => bus.emit('action', 'togglePlanner'),
}

bus.on('plannerChanged', (view) => {
  const planning = planner.open
  if (planning !== !!pointer) {
    holdDriving()
    pointer?.dispose()
    pointer = planning ? new PlannerPointer(canvas, gestures) : null
    if (!planning) cameras.lower()
  }
  // The preview street is empty, so nobody frozen in place blocks the ghost.
  traffic.group.visible = pedestrians.group.visible = view.phase !== 'preview'
  planOverlay.show(view, planner.path, planner.stroke)
})

/** The chip being dragged already has a pin on the route. */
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

  // The sketch tool waits for the last swoop to finish, and for a road to plan on.
  if (sketchSoon && cameras.grounded && !arriving && tiles.ready(physics.state.x, physics.state.z)) openPlanner()
  const roadReady = !arriving && tiles.ready(physics.state.x, physics.state.z)
  if (course.phase === 'running') {
    pointer?.update(dt)
    accumulator += dt
    while (accumulator >= PHYSICS_DT) {
      Object.assign(previous, physics.state)
      course.step()
      accumulator -= PHYSICS_DT
    }
    // Close while driving; back a little while waiting, so there is time to see who is coming.
    if (course.waiting) cameras.craneBack(physics.state)
    else cameras.craneFollow(physics.state)
  } else if (replayTime === replayTime) {
    if (roadReady) accumulator += dt
    while (accumulator >= PHYSICS_DT && replayTime === replayTime) {
      stepReplay()
      accumulator -= PHYSICS_DT
    }
  }
  // Driving waits until the planner is closed and the camera is back down.
  else if (planner.open || course.active || examPaused() || !cameras.grounded) stepPlanner(dt)
  // Wait for the road under the car, both at startup and if loading falls behind.
  else if (roadReady) {
    input.update(dt)
    accumulator += dt
    while (accumulator >= PHYSICS_DT) {
      Object.assign(previous, physics.state)
      physics.step(input.drive)
      if (collider.impact) bus.emit('bumped', collider.impact)
      rules.step(physics.state, PHYSICS_DT)
      planner.step(physics.state, cameras.glancing, rules.time)
      exam.step(physics.state, rules.time)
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

  tiles.update(shown.x, shown.z, now / 1000)
  arriving = false
  if (navVersion !== tiles.navVersion) {
    navVersion = tiles.navVersion
    rules.loadRoads(tiles.loadedNav())
    course.loadRoads(tiles.loadedNav())
    props.rebuild(tiles.loadedNav())
    foliage.load(tiles.loadedNav())
    traffic.loadRoads(tiles.loadedNav())
    pedestrians.loadRoads(tiles.loadedNav())
    collider.load([...tiles.loadedNav()].flatMap((nav) => [...nav.buildings, ...nav.water]))
  }
  course.update()
  // Lessons, previews and replays each run the lights on a clock of their own.
  const clock = course.live ? course.time : planner.phase === 'preview' ? previewTime : replayTime === replayTime ? replayTime : rules.time
  traffic.draw(clock)
  pedestrians.draw()
  drawGhost()
  props.update(clock)
  followGround(dt)
  rig.update(shown, pose, physics.signalLit)
  cameras.update(shown, pose, rig, input.look, dt)
  rig.showFittings(!cameras.inside)
  rig.root.visible = replayTime !== replayTime
  planOverlay.update(cameras.camera)
  markers.update(course.goal, course.hazards, course.phase === 'planning' && !planner.path ? physics.state : null, cameras.camera, now)
  const route = exam.phase === 'driving' && !planner.open && exam.exam ? exam.exam.path : null
  breadcrumbs.update(route, exam.s, pose.y)
  copilot.update(currentTrip(), now)
  sightlines.update(copilot.sight, { x: shown.x, y: pose.y, z: shown.z, heading: shown.heading }, now)
  if (gps.update(now, route, exam.s, shown)) gpsPicture.needsUpdate = true
  horizon.update(cameras.camera)
  foliage.update(cameras.camera)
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
