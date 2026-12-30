/**
 * Smart Bubble traffic: cars and cyclists that exist only near the player, follow Oregon signals and
 * signs, and brake for the player and pedestrians. Simulation and instanced drawing.
 */
import * as THREE from 'three'
import type { TrafficDensity } from '../events.ts'
import { follow, projectOn, RoadNetwork, Route, routeAlong, lanesOf, lengthOf, upstream, wrap, type Choice, type Go, type ControlRef, type Leg, type Mark } from './laneGraph.ts'
import type { NavApproach, NavControl, TileNav } from './navTypes.ts'
import { leftLight, throughLight } from './signalPhases.ts'
import { bikeWheelGeometry, bodyGeometry, KINDS, wheelGeometry, type Lamp, type TrafficKind, type VehicleShape } from './trafficModels.ts'

export type Movement = 'cross' | 'enterRoundabout' | 'turnLeft' | 'turnOnRed'

/** Anything on the road that others must not run into. */
export interface Obstacle {
  x: number
  z: number
  heading: number
  /** Signed m/s. */
  speed: number
  length: number
  width: number
}

export interface Vehicle extends Obstacle {
  id: number
  kind: TrafficKind
  color: number
  route: Route
  y: number
  /** Meters along the route to the middle of the vehicle. */
  s: number
  /** Marks up to here have been dealt with. */
  cleared: number
  stopped: number
  /** Seconds standing still for no posted reason, and seconds left of pushing past. */
  stuck: number
  pushing: number
  signal: 'off' | 'left' | 'right'
  braking: boolean
  spin: number
  /** The all-way stop this vehicle is waiting at, or ''. */
  waitingAt: string
  /** Names a vehicle placed for a lesson. */
  tag: string
}

/** A vehicle placed on purpose, so a lesson looks the same every time. */
export interface StagedVehicle {
  tag: string
  kind: TrafficKind
  /** The approach it comes in on, by id. */
  approach: string
  /** Meters from its front bumper to that stop line, along the road. */
  back: number
  /** From the left. Cyclists ride beside the right lane. */
  lane?: number
  go: readonly Go[]
  /** Seconds after traffic starts that it appears. */
  at?: number
  /** m/s; the usual speed for the road if left out. */
  speed?: number
}

const COUNTS: Record<TrafficDensity, { cars: number; bikes: number }> = {
  off: { cars: 0, bikes: 0 }, light: { cars: 9, bikes: 3 }, rush: { cars: 24, bikes: 6 },
}
const KIND_NAMES = Object.keys(KINDS) as TrafficKind[]
const MAX_VEHICLES = 32
export const BUBBLE = 350
const DESPAWN = 385
/** How close to the player a vehicle may appear once driving has begun, and at first. */
const SPAWN_GAP = 110
const FIRST_GAP = 35
const SPAWN_EVERY = 0.4
const ACCEL = 2.0
const BRAKE = 3.0
const HARD_BRAKE = 9
const STOP_HOLD = 1.2
/** Stop this far short of a line. */
const LINE_MARGIN = 0.5
const SNAPSHOT_EVERY = 0.1
const SNAPSHOTS = 55
/** Numbers saved per vehicle for rewinding. */
const SAVED = 7
/** Seconds ahead that a driver counts as arriving. */
const ARRIVAL: Record<Movement, number> = { cross: 3.5, enterRoundabout: 2.6, turnLeft: 4.2, turnOnRed: 3.5 }

/** Drivers at an all-way stop wave past someone who sits there this long. */
const PATIENCE = 9
const LESSON_PATIENCE = 25
/** Seconds away at which someone with the right of way is worth pointing out. */
const WATCH_SECONDS = 8
/** Seconds ahead that a cyclist coming up beside a right turn counts. */
const RIDER_AHEAD = 3.2

interface Snapshot {
  time: number
  count: number
  list: Vehicle[]
  data: Float64Array
}

interface Meshes {
  paint: THREE.InstancedMesh
  detail: THREE.InstancedMesh
}

const sample = { x: 0, y: 0, z: 0, heading: 0 }

export class TrafficManager {
  readonly group = new THREE.Group()
  readonly network = new RoadNetwork()
  vehicles: Vehicle[] = []
  /** Set by the wiring: is anyone crossing this crosswalk? */
  crossingBusy: (walkId: string) => boolean = () => false
  private density: TrafficDensity = 'light'
  private player: Obstacle = { x: 0, z: 0, heading: 0, speed: 0, length: 4.8, width: 1.9 }
  private spawnable: Leg[] = []
  private bikeways: Leg[] = []
  private time = 0
  private spawnClock = 0
  private filled = false
  private nextId = 1
  /** All-way stops let one vehicle through at a time. */
  private holding = new Map<string, number>()
  private controls = new Map<string, NavControl>()
  private allWay: { approach: NavApproach; control: NavControl }[] = []
  /** Where the player stopped at an all-way stop, and for how long ago. */
  private playerAt: { approach: string; control: NavControl; since: number } | null = null
  /** The script for a lesson. While there is one, nobody else appears. */
  private script: { list: StagedVehicle[]; start: number; until: number; out: boolean[] } | null = null
  /** Obstacle points as x, z, half width, owner, heading. */
  private points: number[] = []
  private near: number[] = []
  private snapshots: Snapshot[] = []
  private snapshotAt = 0
  private snapshotClock = 0
  private random: () => number
  private meshes: Partial<Record<TrafficKind, Meshes>> = {}
  private wheels: THREE.InstancedMesh
  private bikeWheels: THREE.InstancedMesh
  private lamps: THREE.InstancedMesh
  private dummy = new THREE.Object3D()
  private color = new THREE.Color()
  /** Instances written so far while drawing. */
  private used: Record<TrafficKind, number> = { wagon: 0, pickup: 0, sedan: 0, van: 0, bus: 0, cyclist: 0 }
  private wheelCount = 0
  private bikeWheelCount = 0
  private lampCount = 0

  constructor(random: () => number = Math.random) {
    this.random = random
    const paint = new THREE.MeshStandardMaterial({ roughness: 0.34, metalness: 0.2 })
    const detail = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38 })
    for (const kind of Object.keys(KINDS) as TrafficKind[]) {
      const geometry = bodyGeometry(kind)
      const meshes = {
        paint: new THREE.InstancedMesh(geometry.paint, paint, MAX_VEHICLES),
        detail: new THREE.InstancedMesh(geometry.detail, detail, MAX_VEHICLES),
      }
      this.meshes[kind] = meshes
      this.group.add(meshes.paint, meshes.detail)
    }
    this.wheels = new THREE.InstancedMesh(wheelGeometry(), detail, MAX_VEHICLES * 4)
    this.lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 0.05), new THREE.MeshBasicMaterial({ toneMapped: false }), MAX_VEHICLES * 6)
    this.bikeWheels = new THREE.InstancedMesh(bikeWheelGeometry(), detail, MAX_VEHICLES * 2)
    this.group.add(this.wheels, this.bikeWheels, this.lamps)
    for (const mesh of this.group.children as THREE.InstancedMesh[]) {
      mesh.count = 0
      mesh.castShadow = mesh !== this.lamps
    }
  }

  /** Swaps the stand-in boxes for a proper model. */
  useShape(kind: TrafficKind, shape: VehicleShape): void {
    const meshes = this.meshes[kind]!
    for (const part of ['paint', 'detail'] as const) {
      meshes[part].geometry.dispose()
      meshes[part].geometry = shape[part]
    }
  }

  setDensity(density: TrafficDensity): void {
    if (density === this.density) return
    this.density = density
    this.filled = false
    const { cars, bikes } = COUNTS[density]
    let car = 0
    let bike = 0
    this.vehicles = this.vehicles.filter((v) => (v.kind === 'cyclist' ? bike++ < bikes : car++ < cars))
  }

  loadRoads(tiles: Iterable<TileNav>): void {
    this.network.load(tiles)
    const legs = [...this.network.legs()]
    this.spawnable = legs.filter((leg) => !leg.link.roundabout && lengthOf(lanesOf(leg)[0].points) > 25)
    this.bikeways = this.spawnable.filter(hasBikeLane)
    this.controls.clear()
    for (const leg of legs) {
      const ref = this.network.control(leg)
      if (ref) this.controls.set(ref.approach.id, ref.control)
    }
    this.allWay = [...new Set(this.controls.values())].filter((c) => c.allWay)
      .flatMap((control) => control.approaches.map((approach) => ({ approach, control })))
  }

  /** Clears the streets and puts exactly these vehicles on them. `time` is when traffic starts, and ordinary traffic joins in after `until`. */
  stage(list: StagedVehicle[], time: number, until = Infinity): void {
    this.reset()
    this.time = time
    this.script = { list, start: time, until, out: list.map(() => false) }
    this.releaseStaged()
  }

  /** Back to ordinary traffic. */
  unstage(): void {
    if (!this.script) return
    this.script = null
    this.reset()
  }

  private releaseStaged(): void {
    const { script } = this
    if (!script) return
    script.list.forEach((entry, i) => {
      if (script.out[i] || this.time < script.start + (entry.at ?? 0)) return
      script.out[i] = true
      this.send(entry, i)
    })
  }

  /** Puts one more vehicle on the road, among whoever is there. */
  send(entry: StagedVehicle, i = 0): void {
    const leg = [...this.network.legs()].find((l) => this.network.control(l)?.approach.id === entry.approach)
    if (!leg) return
    const spec = KINDS[entry.kind]
    const center = this.network.control(leg)!.approach.stopLine.center
    const line = projectOn(lanesOf(leg)[0].points, center[0], center[2]).s
    const total = lengthOf(lanesOf(leg)[0].points)
    const back = entry.back + spec.length / 2
    const legs = upstream(this.network, leg, back + total - line + 5)
    const run = legs.reduce((sum, l) => sum + lengthOf(lanesOf(l)[0].points), 0)
    const from = Math.max(0, run - (total - line) - back)
    const lane = Math.min(entry.lane ?? 9, lanesOf(legs[0]).length - 1)
    const route = routeAlong(this.network, legs, lane, from, follow(this.network, entry.go), entry.kind === 'cyclist')
    route.extend(60)
    this.add(entry.kind, route, entry.speed ?? (entry.kind === 'cyclist' ? 5 : leg.link.speedMph * 0.4), spec.colors[i % spec.colors.length], entry.tag)
  }

  /** Forgets everyone, for when the player is put somewhere new. */
  reset(): void {
    this.vehicles.length = 0
    this.holding.clear()
    this.playerAt = null
    this.snapshots.length = 0
    this.snapshotAt = 0
    this.filled = false
  }

  /** `time` is the signal clock. */
  step(dt: number, time: number, player: Obstacle): void {
    this.time = time
    this.player = player
    this.spawnClock += dt
    if (!this.filled || this.spawnClock >= SPAWN_EVERY) {
      this.spawnClock = 0
      if (this.script && time > this.script.until) {
        this.script = null
        this.filled = true
      }
      if (!this.script) this.populate()
    }
    this.releaseStaged()
    this.watchPlayer(dt)
    this.gatherPoints()
    for (const v of this.vehicles) this.drive(v, dt)
    this.despawn()
    this.snapshotClock += dt
    if (this.snapshotClock >= SNAPSHOT_EVERY) {
      this.snapshotClock = 0
      this.save()
    }
  }

  /** Would a driver on this approach cut someone off by going now? The player asking is never counted. */
  conflict(approach: NavApproach, movement: Movement): boolean {
    if (movement === 'cross' && this.outOfTurn(approach)) return true
    const control = this.controls.get(approach.id)
    // At an all-way stop, a car still coming up to its own sign has to stop.
    const willStop = (v: Vehicle) => !!control?.allWay && v.route.marks.some((m) => m.kind === 'control' && m.ref.control.id === control.id && m.s > v.cleared)
    return this.vehicles.some((v) => !willStop(v)
      // One just setting off on its turn counts, however slowly it is moving.
      && this.cuts(v, v.route.onRing(v.s), approach, movement, !!control?.allWay && this.holding.get(control.id) === v.id))
  }

  /** Everyone on the way with the right of way over this approach, near or far. `now` means going would cut them off. */
  priority(approach: NavApproach, movement: Movement): { body: Vehicle; now: boolean }[] {
    const control = this.controls.get(approach.id)
    const out: { body: Vehicle; now: boolean }[] = []
    for (const body of this.vehicles) {
      const stopping = !!control?.allWay && body.route.marks.some((m) => m.kind === 'control' && m.ref.control.id === control.id && m.s > body.cleared)
      const now = !stopping && this.cuts(body, body.route.onRing(body.s), approach, movement, !!control?.allWay && this.holding.get(control.id) === body.id)
      const first = movement === 'cross' && this.outOfTurn(approach) && body.waitingAt === control?.id
      if (now || first || (!stopping && this.arrival(body, approach, movement) < WATCH_SECONDS)) out.push({ body, now: now || first })
    }
    return out
  }

  /** Seconds until the next vehicle with the right of way arrives, or Infinity. For explaining gaps. */
  gap(approach: NavApproach, movement: Movement): number {
    return this.vehicles.reduce((soonest, v) => Math.min(soonest, this.arrival(v, approach, movement)), Infinity)
  }

  /** Seconds until one vehicle crosses the way of this approach, or Infinity if it will not. */
  private arrival(v: Vehicle, approach: NavApproach, movement: Movement): number {
    if (v.speed < 1) return Infinity
    const [sx, , sz] = approach.stopLine.center
    const past = movement === 'enterRoundabout' ? 5 : 9
    const dx = sx + Math.sin(approach.heading) * past - v.x
    const dz = sz + Math.cos(approach.heading) * past - v.z
    const turn = Math.abs(wrap(v.heading - approach.heading))
    const toward = dx * Math.sin(v.heading) + dz * Math.cos(v.heading)
    const lateral = Math.abs(dx * Math.cos(v.heading) - dz * Math.sin(v.heading))
    if (movement === 'enterRoundabout' ? !v.route.onRing(v.s) || Math.hypot(dx, dz) > 45
      : movement === 'turnLeft' ? turn < Math.PI * 0.75 : turn < Math.PI / 4 || turn > Math.PI * 0.75) return Infinity
    return toward > -2 && (movement === 'enterRoundabout' || lateral < 12) ? Math.max(0, toward) / v.speed : Infinity
  }

  /** Is a cyclist beside or coming up on the right of a car, so that turning right would cut them off? */
  riderBeside(car: { x: number; z: number; heading: number }): boolean {
    return this.ridersBeside(car).length > 0
  }

  ridersBeside(car: { x: number; z: number; heading: number }): Vehicle[] {
    const sin = Math.sin(car.heading)
    const cos = Math.cos(car.heading)
    return this.vehicles.filter((v) => {
      if (v.kind !== 'cyclist' || v.speed < 0.5 || Math.cos(v.heading - car.heading) < 0.8) return false
      const dx = v.x - car.x
      const dz = v.z - car.z
      const ahead = dx * sin + dz * cos
      const right = -dx * cos + dz * sin
      return right > 0.6 && right < 6.5 && ahead < 7 && ahead > -(4 + v.speed * RIDER_AHEAD)
    })
  }

  /** At an all-way stop, going before someone who stopped first. */
  private outOfTurn(approach: NavApproach): boolean {
    const control = this.controls.get(approach.id)
    if (!control?.allWay) return false
    const mine = this.playerAt?.approach === approach.id ? this.playerAt.since : 0
    return this.vehicles.some((v) => v.waitingAt === control.id && v.stopped > mine + 0.5)
  }

  private watchPlayer(dt: number): void {
    const { player } = this
    if (this.playerAt) {
      this.playerAt.since += dt
      const [x, , z] = this.playerAt.control.position
      if (Math.hypot(player.x - x, player.z - z) > 30) this.playerAt = null
      return
    }
    if (Math.abs(player.speed) > 0.15) return
    for (const { approach, control } of this.allWay) {
      const [x, , z] = approach.stopLine.center
      const front = player.length / 2
      const gap = (x - player.x) * Math.sin(approach.heading) + (z - player.z) * Math.cos(approach.heading) - front
      if (gap < -2 || gap > 6 || Math.hypot(x - player.x, z - player.z) > 11 || Math.cos(player.heading - approach.heading) < 0.8) continue
      this.playerAt = { approach: approach.id, control, since: 0 }
      return
    }
  }

  /** The newest saved moment at or before `time`, so traffic can go back with the player. */
  rewindTo(time: number): void {
    let found: Snapshot | null = null
    for (const snapshot of this.snapshots) {
      if (snapshot.time <= time + 1e-6 && (!found || snapshot.time > found.time)) found = snapshot
    }
    if (!found) return
    this.vehicles = found.list.slice(0, found.count)
    this.playerAt = null
    if (this.script) {
      const { list, start } = this.script
      this.script.out = list.map((entry) => start + (entry.at ?? 0) <= found.time)
    }
    this.vehicles.forEach((v, i) => {
      const at = i * SAVED
      const data = found.data
      v.s = data[at]
      v.speed = data[at + 1]
      v.cleared = data[at + 2]
      v.stopped = data[at + 3]
      v.stuck = data[at + 4]
      v.pushing = data[at + 5]
      v.spin = data[at + 6]
      this.place(v)
    })
    this.holding.clear()
    this.snapshots.length = 0
    this.snapshotAt = 0
  }

  private save(): void {
    const slot = (this.snapshots[this.snapshotAt] ??= { time: 0, count: 0, list: [], data: new Float64Array(MAX_VEHICLES * SAVED) })
    this.snapshotAt = (this.snapshotAt + 1) % SNAPSHOTS
    slot.time = this.time
    slot.count = this.vehicles.length
    this.vehicles.forEach((v, i) => {
      slot.list[i] = v
      const at = i * SAVED
      slot.data[at] = v.s
      slot.data[at + 1] = v.speed
      slot.data[at + 2] = v.cleared
      slot.data[at + 3] = v.stopped
      slot.data[at + 4] = v.stuck
      slot.data[at + 5] = v.pushing
      slot.data[at + 6] = v.spin
    })
  }

  // -- coming and going

  private populate(): void {
    const { cars, bikes } = COUNTS[this.density]
    let car = 0
    let bike = 0
    for (const v of this.vehicles) {
      if (v.kind === 'cyclist') bike++
      else car++
    }
    const gap = this.filled ? SPAWN_GAP : FIRST_GAP
    const tries = this.filled ? 24 : 300
    for (let i = 0; i < tries && (car < cars || bike < bikes); i++) {
      const cyclist = bike < bikes && (car >= cars || this.random() < 0.2)
      if (!this.spawn(cyclist, gap)) continue
      if (cyclist) bike++
      else car++
    }
    if (this.spawnable.length) this.filled = true
  }

  private spawn(cyclist: boolean, gap: number): boolean {
    const legs = cyclist ? this.bikeways : this.spawnable
    if (!legs.length || this.vehicles.length >= MAX_VEHICLES) return false
    const leg = legs[Math.floor(this.random() * legs.length)]
    const lanes = lanesOf(leg)
    const lane = Math.floor(this.random() * lanes.length)
    const length = lengthOf(lanes[lane].points)
    const from = this.random() * Math.max(0, length - 20)
    const kind = cyclist ? 'cyclist' : this.pickKind()
    const spec = KINDS[kind]
    // Too long for side streets.
    if (kind === 'bus' && leg.link.highway === 'residential') return false
    const route = new Route(this.network, leg, lane, from, this.chooser(cyclist), cyclist)
    route.extend(60)
    route.sample(0, sample)
    const far = Math.hypot(sample.x - this.player.x, sample.z - this.player.z)
    if (far < gap || far > BUBBLE) return false
    if (this.vehicles.some((v) => Math.hypot(v.x - sample.x, v.z - sample.z) < 16)) return false
    this.add(kind, route, cyclist ? 4 : leg.link.speedMph * 0.3, spec.colors[Math.floor(this.random() * spec.colors.length)])
    return true
  }

  private add(kind: TrafficKind, route: Route, speed: number, color: number, tag = ''): void {
    const { length, width } = KINDS[kind]
    route.sample(0, sample)
    this.vehicles.push({
      id: this.nextId++, kind, color, route, length, width, x: sample.x, y: sample.y, z: sample.z, heading: sample.heading,
      s: 0, speed, cleared: 0, stopped: 0, stuck: 0, pushing: 0, signal: 'off', braking: false, spin: 0, waitingAt: '', tag,
    })
  }

  private pickKind(): TrafficKind {
    let roll = this.random()
    for (const kind of Object.keys(KINDS) as TrafficKind[]) {
      roll -= KINDS[kind].share
      if (roll <= 0) return kind
    }
    return 'wagon'
  }

  private chooser(cyclist: boolean) {
    return (_from: Leg, exits: Choice[]): Choice | null => {
      let options = exits
      if (cyclist) {
        const bikeable = exits.filter((e) => e.side !== 'left' && (hasBikeLane(e) || e.link.roundabout))
        options = bikeable.length ? bikeable : exits.filter((e) => e.side !== 'left')
      }
      if (!options.length) return null
      // Mostly carry straight on.
      const weight = (e: Choice) => (e.side === 'straight' ? 4 : 1) * (e.link.highway === 'residential' ? 0.5 : 1)
      let roll = this.random() * options.reduce((sum, e) => sum + weight(e), 0)
      for (const option of options) {
        roll -= weight(option)
        if (roll <= 0) return option
      }
      return options[0]
    }
  }

  private despawn(): void {
    const { x, z } = this.player
    const list = this.vehicles
    let kept = 0
    for (const v of list) {
      const far = Math.hypot(v.x - x, v.z - z)
      const arrived = v.route.complete && v.s > v.route.end - 2
      // A jam out of the way is cleared rather than left forever.
      if (far <= DESPAWN && !arrived && !(v.stuck > 40 && far > 60)) list[kept++] = v
    }
    list.length = kept
  }

  // -- driving

  private gatherPoints(): void {
    const points = this.points
    points.length = 0
    const add = (o: Obstacle, id: number) => {
      const reach = o.length / 2 - 0.4
      const count = o.length > 8 ? 2 : 1
      for (let i = -count; i <= count; i++) {
        const d = (reach * i) / count
        points.push(o.x + Math.sin(o.heading) * d, o.z + Math.cos(o.heading) * d, o.width / 2, id, o.heading)
      }
    }
    for (const v of this.vehicles) add(v, v.id)
    add(this.player, 0)
  }

  /** Clear meters between this vehicle's front and whatever is in its path. */
  private clearance(v: Vehicle, look: number): number {
    const points = this.points
    const near = this.near
    near.length = 0
    for (let i = 0; i < points.length; i += 5) {
      const id = points[i + 3]
      if (id === v.id) continue
      // Pushing past a standoff never means driving into a queue or into the player.
      if (v.pushing > 0 && id !== 0 && Math.cos(points[i + 4] - v.heading) < 0.5) continue
      if (Math.abs(points[i] - v.x) < look + 8 && Math.abs(points[i + 1] - v.z) < look + 8) near.push(i)
    }
    if (!near.length) return Infinity
    const half = v.length / 2
    for (let d = half; d <= half + look; d += 1.5) {
      v.route.sample(v.s + d, sample)
      for (const i of near) {
        if (Math.hypot(points[i] - sample.x, points[i + 1] - sample.z) < v.width / 2 + points[i + 2] + 0.2) {
          return Math.max(0, d - half - 1.2)
        }
      }
    }
    return Infinity
  }

  private drive(v: Vehicle, dt: number): void {
    const route = v.route
    const look = Math.max(18, (v.speed * v.speed) / (2 * 2) + 18)
    route.extend(v.s + look + 80)
    const cruise = v.kind === 'cyclist' ? 5.5 : v.kind === 'bus' || v.kind === 'van' ? 0.9 : 0.96
    let target = route.speedAt(v.s, look)
    target = v.kind === 'cyclist' ? Math.min(target, cruise) : target * cruise

    let gap = this.clearance(v, look)
    const blocked = gap < 2
    let posted = false
    let signal: Vehicle['signal'] = 'off'
    for (const mark of route.marks) {
      if (mark.kind === 'turn') {
        if (v.s + v.length / 2 >= mark.s - mark.lead && v.s <= mark.end) signal = mark.side
        continue
      }
      if (mark.s <= v.cleared) continue
      const ahead = mark.s - (v.s + v.length / 2)
      if (ahead > look) break
      const stop = this.hold(v, mark, ahead, dt)
      if (stop === null) continue
      posted = true
      gap = Math.min(gap, Math.max(0, stop))
    }
    v.signal = signal

    // Intelligent Driver Model: ease toward the target speed and keep room to what is ahead.
    const wanted = 1.4 + v.speed * 0.6 + (v.speed * v.speed) / (2 * Math.sqrt(ACCEL * BRAKE))
    const room = gap === Infinity ? 0 : (wanted / (gap + 1.4)) ** 2
    let accel = ACCEL * (1 - (v.speed / Math.max(target, 0.5)) ** 4 - room)
    if (gap !== Infinity) {
      // Never fail to stop in the room there is.
      const needed = (v.speed * v.speed) / (2 * Math.max(gap, 0.2))
      if (needed > BRAKE) accel = Math.min(accel, -needed)
    }
    accel = Math.max(-HARD_BRAKE, accel)
    v.speed = Math.max(0, v.speed + accel * dt)
    if (gap < 0.15 && v.speed < 1) v.speed = 0
    v.braking = accel < -0.7 || v.speed < 0.1
    const move = Math.min(v.speed * dt, gap)
    v.s += move
    v.spin = (v.spin + move / KINDS[v.kind].wheelRadius) % (2 * Math.PI)

    if (v.pushing > 0) v.pushing -= dt
    v.stuck = v.speed < 0.2 ? v.stuck + dt : 0
    // Two drivers each waiting for the other: after a while, edge through. Never through the player.
    if (v.stuck > 12 && blocked && !posted) v.pushing = 3
    route.trim(v.s - 220)
    this.place(v)
  }

  private place(v: Vehicle): void {
    v.route.sample(v.s, sample)
    v.x = sample.x
    v.y = sample.y
    v.z = sample.z
    // Point from the rear axle to the front one, so long vehicles swing through corners.
    const reach = KINDS[v.kind].wheelbase / 2
    v.route.sample(v.s + reach, sample)
    const fx = sample.x
    const fz = sample.z
    v.route.sample(Math.max(0, v.s - reach), sample)
    v.heading = Math.atan2(fx - sample.x, fz - sample.z)
  }

  /** Meters this mark lets the front of the vehicle travel, or null to carry on. */
  private hold(v: Vehicle, mark: Exclude<Mark, { kind: 'turn' }>, ahead: number, dt: number): number | null {
    if (mark.kind === 'walk') {
      const stop = ahead - 3
      // Too late to stop for someone who just stepped out is handled by the pedestrian holding back.
      if (ahead < -0.5) v.cleared = mark.s
      return stop > -2 && this.crossingBusy(mark.walk.id) ? stop : null
    }
    const { ref, side } = mark
    const stop = ahead - LINE_MARGIN
    const pass = () => {
      v.cleared = mark.s
      v.stopped = 0
      v.waitingAt = ''
      return null
    }
    if (ahead < -1) return pass()
    const { control, approach, index, plan } = ref

    if (plan) {
      const movement = side === 'left' ? leftLight(plan, index, this.time) : throughLight(plan, index, this.time)
      // Committed once the line is here and the way was open.
      if (movement === 'red') return stop > -0.8 ? stop : null
      if (movement === 'yellow' && stop > (v.speed * v.speed) / (2 * 3.5)) return stop
      if (side === 'left' && movement !== 'yellow' && !isProtected(ref, this.time) && this.yields(v, approach, 'turnLeft')) return stop
      return ahead < 0.3 ? pass() : null
    }

    if (control.type === 'give_way') {
      if (ahead > 12) return null
      if (this.yields(v, approach, control.roundabout ? 'enterRoundabout' : 'cross')) return stop
      return ahead < 1.5 ? pass() : null
    }

    // Stop sign: a full stop, then wait for a turn.
    if (v.speed < 0.15 && ahead < 1.6) v.stopped += dt
    v.waitingAt = control.allWay && v.stopped ? control.id : ''
    if (v.stopped < STOP_HOLD) return stop
    if (control.allWay) {
      if (!this.isTurn(v, control)) return stop
      const holder = this.holding.get(control.id)
      if (holder !== undefined && holder !== v.id && this.stillIn(holder, control.position)) return stop
      this.holding.set(control.id, v.id)
    } else if (this.yields(v, approach, 'cross')) return stop
    return pass()
  }

  /** First to stop goes first, and nobody enters while the player is in the middle. */
  private isTurn(v: Vehicle, control: NavControl): boolean {
    if (this.vehicles.some((o) => o !== v && o.waitingAt === control.id && (o.stopped > v.stopped || (o.stopped === v.stopped && o.id < v.id)))) return false
    const [x, , z] = control.position
    const p = this.player
    const away = Math.hypot(p.x - x, p.z - z)
    if (Math.abs(p.speed) > 0.5 && away < 14 && (x - p.x) * Math.sin(p.heading) + (z - p.z) * Math.cos(p.heading) > -7) return false
    const at = this.playerAt
    if (at?.control.id !== control.id || at.since < v.stopped) return true
    // Setting off counts as taking the turn. A learner in a lesson gets longer to think.
    const crossing = (x - p.x) * Math.sin(p.heading) + (z - p.z) * Math.cos(p.heading) > -7
    return p.speed > 0.1 ? !crossing : at.since > (this.script ? LESSON_PATIENCE : PATIENCE)
  }

  private stillIn(id: number, [x, , z]: readonly number[]): boolean {
    const holder = this.vehicles.find((v) => v.id === id)
    return !!holder && Math.hypot(holder.x - x, holder.z - z) < 18
  }

  private yields(v: Vehicle, approach: NavApproach, movement: Movement): boolean {
    return this.vehicles.some((other) => other !== v && this.cuts(other, other.route.onRing(other.s), approach, movement))
      || this.cuts(this.player, false, approach, movement)
  }

  private cuts(o: Obstacle, onRing: boolean, approach: NavApproach, movement: Movement, going = false): boolean {
    const speed = going ? Math.max(3, o.speed) : Math.abs(o.speed)
    const [sx, , sz] = approach.stopLine.center
    const sin = Math.sin(approach.heading)
    const cos = Math.cos(approach.heading)
    if (movement === 'enterRoundabout') {
      // Someone on the circle about to pass the entry, which is a few meters past the yield line.
      const dx = sx + sin * 5 - o.x
      const dz = sz + cos * 5 - o.z
      const away = Math.hypot(dx, dz)
      if (away > 30 || speed < 1) return false
      const closing = dx * Math.sin(o.heading) + dz * Math.cos(o.heading)
      const circling = onRing || Math.abs(Math.sin(o.heading - approach.heading)) > 0.6
      return circling && closing > -2 && away < Math.max(7, speed * ARRIVAL.enterRoundabout)
    }
    // The middle of the junction, a little past the stop line.
    const cx = sx + sin * 9
    const cz = sz + cos * 9
    const dx = cx - o.x
    const dz = cz - o.z
    const away = Math.hypot(dx, dz)
    if (away > 70 || speed < 1) return false
    const turn = Math.abs(wrap(o.heading - approach.heading))
    if (movement === 'turnLeft' ? turn < Math.PI * 0.75 : turn < Math.PI / 4 || turn > Math.PI * 0.75) return false
    const toward = dx * Math.sin(o.heading) + dz * Math.cos(o.heading)
    const lateral = Math.abs(dx * Math.cos(o.heading) - dz * Math.sin(o.heading))
    if ((going || away < 9) && toward > -4) return true
    return toward > 0 && lateral < 12 && toward / speed < ARRIVAL[movement]
  }

  // -- drawing

  /** Writes every vehicle into the instanced meshes. */
  draw(time: number): void {
    const blink = time % 0.7 < 0.35
    for (const kind of KIND_NAMES) this.used[kind] = 0
    this.wheelCount = this.bikeWheelCount = this.lampCount = 0
    const dummy = this.dummy
    for (const v of this.vehicles) {
      const spec = KINDS[v.kind]
      const meshes = this.meshes[v.kind]!
      const slot = this.used[v.kind]++
      this.at(v, 0, 0, 0)
      dummy.rotation.set(0, v.heading, 0, 'YXZ')
      dummy.scale.set(1, 1, 1)
      dummy.updateMatrix()
      meshes.paint.setMatrixAt(slot, dummy.matrix)
      meshes.detail.setMatrixAt(slot, dummy.matrix)
      meshes.paint.setColorAt(slot, this.color.setHex(v.color))

      const bike = v.kind === 'cyclist'
      const r = spec.wheelRadius
      dummy.rotation.set(v.spin, v.heading, 0, 'YXZ')
      dummy.scale.set(bike ? r : r * 0.9, r, r)
      const axle = spec.wheelbase / 2
      // A bicycle has one wheel per axle, down the middle.
      const track = bike ? 0 : spec.width / 2 - r * 0.33
      this.wheel(v, axle, track, r)
      this.wheel(v, -axle, track, r)
      if (!bike) {
        this.wheel(v, axle, -track, r)
        this.wheel(v, -axle, -track, r)
      }

      dummy.rotation.set(0, v.heading, 0, 'YXZ')
      const { brake, rearTurn, frontTurn } = spec.lamps
      const red = v.braking ? 0xff2416 : 0x5a120e
      for (let sign = 1; sign >= -1; sign -= 2) {
        const amber = blink && v.signal === (sign > 0 ? 'left' : 'right') ? 0xffb21a : 0x6b480f
        this.lamp(v, brake, sign, red)
        this.lamp(v, rearTurn, sign, amber)
        this.lamp(v, frontTurn, sign, amber)
      }
    }
    for (const kind of KIND_NAMES) {
      finish(this.meshes[kind]!.paint, this.used[kind])
      finish(this.meshes[kind]!.detail, this.used[kind])
    }
    finish(this.wheels, this.wheelCount)
    finish(this.bikeWheels, this.bikeWheelCount)
    finish(this.lamps, this.lampCount)
  }

  /** Puts the drawing helper at a spot on a vehicle. */
  private at(v: Vehicle, forward: number, left: number, y: number): void {
    const sin = Math.sin(v.heading)
    const cos = Math.cos(v.heading)
    this.dummy.position.set(v.x + sin * forward + cos * left, v.y + y, v.z + cos * forward - sin * left)
  }

  private wheel(v: Vehicle, forward: number, left: number, y: number): void {
    this.at(v, forward, left, y)
    this.dummy.updateMatrix()
    if (v.kind === 'cyclist') this.bikeWheels.setMatrixAt(this.bikeWheelCount++, this.dummy.matrix)
    else this.wheels.setMatrixAt(this.wheelCount++, this.dummy.matrix)
  }

  private lamp(v: Vehicle, [x, y, z, w, h]: Lamp, sign: number, hex: number): void {
    this.at(v, z, sign * x, y)
    this.dummy.scale.set(w, h, 1)
    this.dummy.updateMatrix()
    this.lamps.setMatrixAt(this.lampCount, this.dummy.matrix)
    this.lamps.setColorAt(this.lampCount++, this.color.setHex(hex))
  }
}

function finish(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count
  mesh.visible = count > 0
  if (!count) return
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  // Keeps frustum culling honest as vehicles move.
  mesh.computeBoundingSphere()
}

const hasBikeLane = ({ link, direction }: Leg) => (direction === 'forward' ? link.bikeLanes.right : link.bikeLanes.left)

/** A green arrow, when oncoming traffic is held. */
function isProtected({ plan, index }: ControlRef, time: number): boolean {
  return !!plan && plan.approaches[index].left !== 'circular' && leftLight(plan, index, time) === 'green'
}
