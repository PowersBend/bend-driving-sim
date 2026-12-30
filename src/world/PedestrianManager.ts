/**
 * Smart Bubble pedestrians: walkers who stay on the sidewalks, and people crossing at street
 * intersections, marked or not. They pause at the curb, wait for their turn and a safe gap, and hold or
 * step back rather than ever being run over.
 */
import * as THREE from 'three'
import type { NavApproach, NavCrosswalk, NavLink, TileNav } from './navTypes.ts'
import { HAIR, HIP, KNEE, LIMBS, personMeshes, SHOULDER, SKIN, ELBOW, TROUSERS, type PersonMeshes } from './personModel.ts'
import { CURB, isAtIntersection, sidewalkPoint, Sidewalks, type Stretch } from './sidewalks.ts'
import { leftLight, planSignals, throughLight, type SignalPlan } from './signalPhases.ts'
import type { Obstacle } from './TrafficManager.ts'

export interface Pedestrian {
  id: number
  /** The crosswalk being used, or null for someone on a sidewalk. */
  walk: NavCrosswalk | null
  link: NavLink | null
  /** Crossers: meters right of the middle of the road. Walkers: meters along the sidewalk. */
  u: number
  dir: 1 | -1
  /** Which sidewalk a walker is on. */
  side: 1 | -1
  /** The unbroken piece of sidewalk a walker stays on. */
  stretch: Stretch | null
  waiting: number
  held: number
  color: number
  x: number
  y: number
  z: number
  heading: number
  stride: number
  /** For drawing: the last stride and height shown, and how far the limbs are swinging, from 0 to 1. */
  drawn?: number
  shownY?: number
  gait?: number
  tag?: string
}

/** Someone placed on purpose for a lesson. */
export interface StagedWalker {
  tag: string
  walk: string
  from: 1 | -1
  /** Seconds after traffic starts that they look to step off. */
  after: number
}

const SPEED = 1.35
const HURRY = 2.2
/** Sidewalks run this far outside the pavement. */
const MAX_CROSSERS = 4
/** Seconds everyone stands at the curb and looks before stepping off, plus up to this much again. */
export const CURB_PAUSE = 1.5
/** Chance of someone at a crosswalk the player is coming up to, and elsewhere nearby, per half second. */
const CHANCE_AHEAD = 0.075
const CHANCE_NEARBY = 0.001
const WALKERS = 14
const NEAR = 130
const FORGET = 170
const COLORS = [0xd24b3e, 0x2f7fc1, 0xe8a13a, 0x4f9a5b, 0x7a5aa6, 0x2c3440, 0xd9d4c7, 0x2aa39a]
/** Signal stop lines this close to a crosswalk belong to its intersection. */
const SIGNAL_REACH = 35
const SNAPSHOTS = 55
const SNAPSHOT_EVERY = 0.1
const SAVED = 5
const MAX = MAX_CROSSERS + WALKERS

interface Signal {
  plan: SignalPlan
  index: number
  approach: NavApproach
}

export class PedestrianManager {
  readonly group = new THREE.Group()
  people: Pedestrian[] = []
  /** Those in a roadway, refreshed each step so the rules can ask often without allocating. */
  private roadway: Pedestrian[] = []
  /** Crosswalks at street intersections, the only places anyone crosses. */
  private walks: NavCrosswalk[] = []
  private allWalks = new Map<string, NavCrosswalk>()
  private links: NavLink[] = []
  private sidewalks = new Sidewalks([])
  private signals: Signal[] = []
  private nearSignals = new Map<string, Signal[]>()
  /** When each crosswalk may bring out someone new. */
  private quiet = new Map<string, number>()
  private vehicles: readonly Obstacle[] = []
  private player: Obstacle = { x: 0, z: 0, heading: 0, speed: 0, length: 4.8, width: 1.9 }
  private time = 0
  private clock = 0
  private nextId = 1
  private snapshots: { time: number; count: number; list: Pedestrian[]; data: Float64Array }[] = []
  private snapshotAt = 0
  private snapshotClock = 0
  private staged = false
  private stagedUntil = Infinity
  private random: () => number
  /** Set by the wiring: the height of the sidewalk or ramp under a point. */
  surface: (x: number, z: number, from: number) => number = (_x, _z, from) => from
  private body: PersonMeshes
  private dummy = new THREE.Object3D()
  private color = new THREE.Color()

  constructor(random: () => number = Math.random) {
    this.random = random
    this.body = personMeshes(MAX)
    this.group.add(...Object.values(this.body))
  }

  loadRoads(tiles: Iterable<TileNav>): void {
    const links = new Map<string, NavLink>()
    const walks: NavCrosswalk[] = []
    this.signals = []
    this.nearSignals.clear()
    for (const nav of tiles) {
      for (const link of nav.links) links.set(link.id, link)
      walks.push(...nav.crosswalks)
      for (const control of nav.controls) {
        if (control.type !== 'traffic_signals') continue
        const plan = planSignals(control)
        control.approaches.forEach((approach, index) => this.signals.push({ plan, index, approach }))
      }
    }
    const all = [...links.values()]
    this.allWalks = new Map(walks.map((walk) => [walk.id, walk]))
    this.walks = walks.filter((walk) => isAtIntersection(walk, links, all))
    this.sidewalks = new Sidewalks(all)
    this.links = all.filter((l) => l.highway !== 'service' && l.highway !== 'trunk' && !l.roundabout && !l.bridge)
  }

  reset(): void {
    this.people.length = 0
    this.roadway.length = 0
    this.quiet.clear()
    this.snapshots.length = 0
    this.snapshotAt = 0
  }

  /** Only these people cross until `unstage`, or until the clock reaches `until`. Others keep to the sidewalks. */
  stage(list: readonly StagedWalker[], until = Infinity): void {
    this.reset()
    this.staged = true
    this.stagedUntil = until
    for (const { tag, walk: id, from, after } of list) {
      const walk = this.walks.find((w) => w.id === id) ?? this.allWalks.get(id)
      if (!walk) continue
      const p = this.cross(walk, from)
      p.waiting = after
      p.tag = tag
    }
  }

  unstage(): void {
    if (!this.staged) return
    this.staged = false
    this.reset()
  }

  /** True while someone is in this crosswalk's roadway. */
  blocking(walkId: string): boolean {
    for (const p of this.roadway) if (p.walk!.id === walkId) return true
    return false
  }

  /** Everyone in a roadway right now. */
  crossing(): readonly Pedestrian[] {
    return this.roadway
  }

  /** Sends someone across a crosswalk. `from` is the side they start on. */
  cross(walk: NavCrosswalk, from: 1 | -1 = this.random() < 0.5 ? 1 : -1, waiting = 0): Pedestrian {
    const p: Pedestrian = {
      id: this.nextId++, walk, link: null, u: from * (walk.width / 2 + CURB), dir: from === 1 ? -1 : 1, side: from,
      // Nobody walks straight off the curb.
      waiting: CURB_PAUSE * (1 + this.random()) + waiting, held: 0, stretch: null, color: COLORS[Math.floor(this.random() * COLORS.length)], x: 0, y: 0, z: 0, heading: 0, stride: 0,
    }
    this.locate(p)
    this.people.push(p)
    return p
  }

  step(dt: number, time: number, player: Obstacle, traffic: readonly Obstacle[]): void {
    this.time = time
    this.player = player
    this.vehicles = traffic
    this.clock += dt
    if (this.clock >= 0.5) {
      this.clock = 0
      if (time > this.stagedUntil) this.staged = false
      this.populate()
    }
    for (const p of this.people) {
      if (p.walk) this.stepCrosser(p, p.walk, dt)
      else this.stepWalker(p, dt)
    }
    keep(this.people, (p) => {
      if (Math.hypot(p.x - player.x, p.z - player.z) > FORGET) return false
      if (p.walk) return p.u * p.dir < p.walk.width / 2 + CURB
      return true
    })
    this.findRoadway()
    this.snapshotClock += dt
    if (this.snapshotClock >= SNAPSHOT_EVERY) {
      this.snapshotClock = 0
      this.save()
    }
  }

  rewindTo(time: number): void {
    let found: (typeof this.snapshots)[number] | null = null
    for (const snapshot of this.snapshots) {
      if (snapshot.time <= time + 1e-6 && (!found || snapshot.time > found.time)) found = snapshot
    }
    if (!found) return
    this.people = found.list.slice(0, found.count)
    this.people.forEach((p, i) => {
      const data = found.data
      p.u = data[i * SAVED]
      p.waiting = data[i * SAVED + 1]
      p.held = data[i * SAVED + 2]
      p.stride = data[i * SAVED + 3]
      p.dir = data[i * SAVED + 4] as 1 | -1
      this.locate(p)
    })
    this.findRoadway()
    this.quiet.clear()
    this.snapshots.length = 0
    this.snapshotAt = 0
  }

  private findRoadway(): void {
    this.roadway.length = 0
    for (const p of this.people) if (onRoad(p)) this.roadway.push(p)
  }

  private save(): void {
    const slot = (this.snapshots[this.snapshotAt] ??= { time: 0, count: 0, list: [], data: new Float64Array(MAX * SAVED) })
    this.snapshotAt = (this.snapshotAt + 1) % SNAPSHOTS
    slot.time = this.time
    slot.count = Math.min(MAX, this.people.length)
    for (let i = 0; i < slot.count; i++) {
      const p = this.people[i]
      slot.list[i] = p
      slot.data.set([p.u, p.waiting, p.held, p.stride, p.dir], i * SAVED)
    }
  }

  private populate(): void {
    const { x, z, heading, speed } = this.player
    let crossers = this.people.filter((p) => p.walk).length
    const walkers = this.people.length - crossers
    for (const walk of this.walks) {
      if (this.staged || crossers >= MAX_CROSSERS) break
      const dx = walk.position[0] - x
      const dz = walk.position[2] - z
      const away = Math.hypot(dx, dz)
      if (away > NEAR || (this.quiet.get(walk.id) ?? 0) > this.time) continue
      // Mostly where the player is heading, so there is someone to stop for.
      const ahead = dx * Math.sin(heading) + dz * Math.cos(heading)
      const coming = speed > 2 && ahead > 30 && away < 75 && Math.abs(Math.cos(walk.heading - heading)) > 0.8 &&
        ahead > away * 0.93
      if (this.random() > (coming ? CHANCE_AHEAD : CHANCE_NEARBY)) {
        if (coming) this.quiet.set(walk.id, this.time + 30)
        continue
      }
      this.cross(walk, undefined, coming ? 0 : this.random() * 4)
      this.quiet.set(walk.id, this.time + 90)
      crossers++
    }
    for (let i = walkers, tries = 0; i < WALKERS && tries < 40 && this.links.length; tries++) {
      const link = this.links[Math.floor(this.random() * this.links.length)]
      // Working out a sidewalk takes a while the first time, so leave out streets that are too far away.
      const line = link.centerline
      const mid = line[line.length >> 1]
      if (Math.hypot(mid[0] - x, mid[2] - z) > NEAR + Math.hypot(line[0][0] - line[line.length - 1][0], line[0][2] - line[line.length - 1][2])) continue
      const side = this.random() < 0.5 ? 1 : -1
      const stretches = this.sidewalks.stretches(link, side)
      if (!stretches.length) continue
      const stretch = stretches[Math.floor(this.random() * stretches.length)]
      const p: Pedestrian = {
        id: this.nextId++, walk: null, link, u: stretch.from + this.random() * (stretch.to - stretch.from),
        dir: this.random() < 0.5 ? 1 : -1, side, stretch, waiting: 0, held: 0,
        color: COLORS[Math.floor(this.random() * COLORS.length)], x: 0, y: 0, z: 0, heading: 0, stride: this.random() * 6,
      }
      this.locate(p)
      const away = Math.hypot(p.x - x, p.z - z)
      if (away > NEAR || away < 25) continue
      this.people.push(p)
      i++
    }
  }

  private stepWalker(p: Pedestrian, dt: number): void {
    p.u += p.dir * SPEED * dt
    // At a corner or the end of the block they turn back, never stepping into the street.
    const { from, to } = p.stretch!
    if (p.u > to || p.u < from) {
      p.u = Math.max(from, Math.min(to, p.u))
      p.dir = p.dir === 1 ? -1 : 1
    }
    p.stride += dt * 6
    this.locate(p)
  }

  private stepCrosser(p: Pedestrian, walk: NavCrosswalk, dt: number): void {
    const edge = walk.width / 2
    const atCurb = p.u * p.dir < -edge - 0.25
    if (p.waiting > 0) {
      p.waiting -= dt
      return
    }
    // Step off only when it is this person's turn and nobody is too close to stop.
    const stepping = p.u * p.dir + SPEED * dt >= -edge - 0.25
    if (atCurb && stepping && !(this.walkSignal(walk) && this.roomToStop(walk))) return

    // Crossing what is left of the road: a car too close to stop means waiting or stepping back.
    const next = p.u + p.dir * SPEED * dt
    const [rx, rz] = [-Math.cos(walk.heading), Math.sin(walk.heading)]
    const at = (u: number): [number, number] => [walk.position[0] + rx * u, walk.position[2] + rz * u]
    const inTheWay = this.threat(...at(p.u), p.held > 6)
    if (inTheWay) {
      // Out of its path, sideways to the way it is going.
      const left = (p.x - inTheWay.x) * Math.cos(inTheWay.heading) - (p.z - inTheWay.z) * Math.sin(inTheWay.heading)
      const across = rx * Math.cos(inTheWay.heading) - rz * Math.sin(inTheWay.heading)
      p.u += (Math.sign(left * across) || -p.dir) * HURRY * dt
      p.held += dt
    } else if (!atCurb && this.threat(...at(next), p.held > 6)) {
      p.held += dt
      this.locate(p)
      return
    } else {
      p.u = next
      p.held = 0
    }
    p.stride += dt * 6
    this.locate(p)
  }

  /** The vehicle about to drive over a point, if any. */
  private threat(x: number, z: number, ignoreStopped: boolean): Obstacle | null {
    const near = (o: Obstacle) => {
      const speed = Math.abs(o.speed)
      if (ignoreStopped && speed < 0.3) return false
      const dx = x - o.x
      const dz = z - o.z
      const forward = (dx * Math.sin(o.heading) + dz * Math.cos(o.heading)) * (o.speed < -0.3 ? -1 : 1)
      const side = Math.abs(dx * Math.cos(o.heading) - dz * Math.sin(o.heading))
      const reach = o.length / 2 + (speed > 0.3 ? speed * 1.1 : 0) + 0.4
      return side < o.width / 2 + 0.6 && forward > -o.length / 2 - 0.4 && forward < reach
    }
    if (near(this.player)) return this.player
    return this.vehicles.find(near) ?? null
  }

  /**
   * At a signal, people go on the Walk phase: while the traffic alongside them has a green, and only if
   * the road they are crossing stays held long enough to get across.
   */
  private walkSignal(walk: NavCrosswalk): boolean {
    if (!walk.signalized) return true
    let signals = this.nearSignals.get(walk.id)
    if (!signals) {
      signals = this.signals.filter(({ approach }) => {
        const [x, , z] = approach.stopLine.center
        return Math.hypot(x - walk.position[0], z - walk.position[2]) < SIGNAL_REACH
      })
      this.nearSignals.set(walk.id, signals)
    }
    const needed = walk.width / SPEED
    let alongside = false
    let green = false
    for (const { plan, index, approach } of signals) {
      // Traffic going the way the walker goes runs across the crosswalk's road.
      if (Math.abs(Math.cos(approach.heading - walk.heading)) < 0.5) {
        alongside = true
        green ||= throughLight(plan, index, this.time) === 'green'
        continue
      }
      for (let later = 0; later <= needed + 1; later += 1) {
        if (throughLight(plan, index, this.time + later) !== 'red' || leftLight(plan, index, this.time + later) !== 'red') return false
      }
    }
    // With no street alongside, such as a signal on one leg only, the held road is the Walk phase.
    return green || !alongside
  }

  /** Could every driver heading for this crosswalk still stop comfortably? */
  private roomToStop(walk: NavCrosswalk): boolean {
    const clear = (o: Obstacle) => {
      if (o.speed < 0.5) return true
      const dx = walk.position[0] - o.x
      const dz = walk.position[2] - o.z
      const ahead = dx * Math.sin(o.heading) + dz * Math.cos(o.heading)
      const side = Math.abs(dx * Math.cos(o.heading) - dz * Math.sin(o.heading))
      if (side > walk.width / 2 + 2 || ahead < -o.length / 2) return true
      return ahead - o.length / 2 - 2 > (o.speed * o.speed) / (2 * 3) + o.speed * 0.6
    }
    return clear(this.player) && this.vehicles.every(clear)
  }

  private locate(p: Pedestrian): void {
    if (p.walk) {
      const h = p.walk.heading
      p.x = p.walk.position[0] - Math.cos(h) * p.u
      p.y = p.walk.position[1]
      p.z = p.walk.position[2] + Math.sin(h) * p.u
      p.heading = Math.atan2(-Math.cos(h) * p.dir, Math.sin(h) * p.dir)
      return
    }
    sidewalkPoint(p.link!, p.side, p.u, p)
    if (p.dir < 0) p.heading += Math.PI
  }

  draw(): void {
    const { body, color } = this
    let count = 0
    for (const p of this.people) {
      if (count >= MAX) break
      const walking = p.stride !== p.drawn
      p.drawn = p.stride
      p.gait = (p.gait ?? 0) + ((walking ? 1 : 0) - (p.gait ?? 0)) * 0.15
      const ground = this.surface(p.x, p.z, p.y)
      p.shownY = p.shownY === undefined ? ground : p.shownY + (ground - p.shownY) * 0.25
      const size = 0.93 + ((p.id * 7) % 10) * 0.013
      const beat = Math.sin(p.stride)
      // The hips rise as the legs pass each other.
      const y = p.shownY + Math.abs(Math.cos(p.stride)) * 0.025 * p.gait
      this.pose(body.torso, count, p, y, size, 0, 0, 0, 0)
      this.pose(body.head, count, p, y, size, 0, 0, 0, 0)
      this.pose(body.hair, count, p, y, size, 0, 0, 0, 0)
      body.torso.setColorAt(count, color.setHex(p.color))
      body.head.setColorAt(count, color.setHex(SKIN[p.id % SKIN.length]))
      body.hair.setColorAt(count, color.setHex(HAIR[(p.id * 5) % HAIR.length]))
      for (let i = 0; i < 2; i++) {
        const side = i ? -1 : 1
        const slot = count * 2 + i
        // Positive angles swing a limb back. Each arm goes with the opposite leg.
        const thigh = -beat * side * 0.5 * p.gait
        const bend = (0.1 + 0.75 * Math.max(0, Math.cos(p.stride) * side)) * p.gait
        const arm = beat * side * 0.42 * p.gait
        this.pose(body.thigh, slot, p, y, size, side * LIMBS.hipX, HIP, 0, thigh)
        this.pose(body.shin, slot, p, y, size, side * LIMBS.hipX, HIP - Math.cos(thigh) * (HIP - KNEE), -Math.sin(thigh) * (HIP - KNEE), thigh + bend)
        const upper = SHOULDER - ELBOW
        this.pose(body.sleeve, slot, p, y, size, side * LIMBS.shoulderX, SHOULDER, 0, arm)
        this.pose(body.forearm, slot, p, y, size, side * LIMBS.shoulderX, SHOULDER - Math.cos(arm) * upper, -Math.sin(arm) * upper, arm - 0.12 - 0.3 * p.gait)
        color.setHex(TROUSERS[(p.id * 3) % TROUSERS.length])
        body.thigh.setColorAt(slot, color)
        body.shin.setColorAt(slot, color)
        body.sleeve.setColorAt(slot, color.setHex(p.color))
        body.forearm.setColorAt(slot, color.setHex(SKIN[p.id % SKIN.length]))
      }
      count++
    }
    for (const mesh of [body.torso, body.head, body.hair]) show(mesh, count)
    for (const mesh of [body.thigh, body.shin, body.sleeve, body.forearm]) show(mesh, count * 2)
  }

  /** Places one part: `left`, `up` and `forward` of the person's feet, tipped by `angle` about its own top. */
  private pose(mesh: THREE.InstancedMesh, slot: number, p: Pedestrian, y: number, size: number, left: number, up: number, forward: number, angle: number): void {
    const sin = Math.sin(p.heading)
    const cos = Math.cos(p.heading)
    const { dummy } = this
    dummy.position.set(p.x + (cos * left + sin * forward) * size, y + up * size, p.z + (cos * forward - sin * left) * size)
    dummy.rotation.set(angle, p.heading, 0, 'YXZ')
    dummy.scale.setScalar(size)
    dummy.updateMatrix()
    mesh.setMatrixAt(slot, dummy.matrix)
  }
}

function show(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count
  mesh.visible = count > 0
  if (!count) return
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.computeBoundingSphere()
}

/** Any part of the person on the roadway counts (ORS 811.028(4)). */
const onRoad = (p: Pedestrian) => !!p.walk && Math.abs(p.u) <= p.walk.width / 2 + 0.25

/** Removes in place whatever fails the test. */
function keep<T>(list: T[], test: (item: T) => boolean): void {
  let kept = 0
  for (const item of list) if (test(item)) list[kept++] = item
  list.length = kept
}
