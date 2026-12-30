/**
 * The ghost instructor: drives the next intersection, roundabout or crosswalk ahead of the player the
 * textbook way. It only chooses inputs; the car moves by the same VehiclePhysics as the player's.
 */
import type { DriveInput } from '../controls/types.ts'
import type { EventBus } from '../events.ts'
import { PHYSICS_DT, VehiclePhysics } from '../physics/VehiclePhysics.ts'
import type { VehicleConfig } from '../physics/vehicles.ts'
import {
  lanesOf, legKey, projectOn, RoadNetwork, Route, wrap, type Choice, type DrivePath, type Leg, type Mark,
} from '../world/laneGraph.ts'
import type { NavApproach } from '../world/navTypes.ts'
import { leftLight, throughLight } from '../world/signalPhases.ts'
import type { Movement, Obstacle } from '../world/TrafficManager.ts'

/** What the ghost has to look out for. */
export interface Surroundings {
  conflict(approach: NavApproach, movement: Movement): boolean
  vehicles: readonly Obstacle[]
  crossingBusy(walkId: string): boolean
  riderBeside?(car: { x: number; z: number; heading: number }): boolean
}

/** Something to do at a point along a planned path. */
export interface PlannedAction {
  id: number
  /** Where the front bumper should be. */
  s: number
  /** Turns this signal on, until `until`. */
  signal?: { side: 'left' | 'right'; until: number }
  /** Comes to a full stop here, where there is no stop line to do it for. */
  stop?: boolean
  /** In a lesson, waits here for the learner's GO, after a full stop or just slowing. */
  gate?: 'stop' | 'yield'
}

const NOBODY: Surroundings = { conflict: () => false, vehicles: [], crossingBusy: () => false }

/** How far the front bumper stops before a line. */
const BEFORE_LINE = 0.9
const STOP_HOLD = 1.8
/** The demonstration starts at least this far before the line, to leave room to signal at 100 feet. */
const RUN_UP = 55
const AFTER = 40
/** About 8 mph. */
const TURN_SPEED = 3.5
const LOOK = 45
const BRAKING = 1.6
const MAX_SECONDS = 90
const MAX_PLAN_SECONDS = 400
/** A stop in a lesson is a full one even if GO comes at once. */
const GATE_HOLD = 0.8
/** GO may be given this close to a gate. */
const GATE_REACH = 22
const ROLL_THROUGH = 4.5
const GIVE_UP = 260

export class TextbookDriverAI {
  readonly physics: VehiclePhysics
  active = false
  private bus: EventBus
  private streets: Surroundings
  private around: Surroundings
  private route: DrivePath | null = null
  /** The learner's own actions, when previewing her plan. Signals then come only from these. */
  private plan: PlannedAction[] | null = null
  private onAction: (id: number) => void = () => {}
  private planned = 0
  private planSignal: PlannedAction['signal'] | null = null
  private planStopped = 0
  /** In a lesson: does exactly what the plan says and no more, apart from obeying lights. */
  private literal = false
  private told = false
  /** A yield being rolled through, with GO already given. */
  private rolling = 0
  paused = false
  /** Standing at a gate, waiting for GO. */
  waiting = false
  /** Close enough to a gate for GO to mean something, and not facing a red light. */
  canGo = false
  private input: DriveInput = { steer: 0, throttle: 0, brake: 0, analogSteer: true }
  private s = 0
  private finish = 0
  private cleared = 0
  private stopped = 0
  /** The light it has decided to stop at, so it does not change its mind as it slows down. */
  private stoppingAt = NaN
  private elapsed = 0
  /** Seconds it may take. Without a limit, it also never minds how far off the player is. */
  private limit = MAX_SECONDS
  private said = new Set<string>()
  private demos = 0
  private point = { x: 0, y: 0, z: 0, heading: 0 }

  constructor(bus: EventBus, config: VehicleConfig, around: Surroundings) {
    this.bus = bus
    this.streets = this.around = around
    this.physics = new VehiclePhysics(config)
    // Its pedals are only ever for going forward.
    this.physics.autoShift = false
  }

  /** Begins a demonstration from the lane the player is in. False if the player is not on a road. */
  start(network: RoadNetwork, player: Obstacle): boolean {
    this.stop()
    const found = network.locate(player.x, player.z, player.heading, 9)
    if (!found) return false

    // Turn right on one demonstration and left on the next, then carry on straight.
    const wanted = this.demos++ % 2 ? 'left' : 'right'
    const picks = new Map<string, Choice | null>()
    let turned = false
    let circled = 0
    const choose = (from: Leg, exits: Choice[]): Choice | null => {
      const known = picks.get(legKey(from))
      if (known !== undefined && !from.link.roundabout) return known
      let pick: Choice | null = null
      const ring = exits.find((e) => e.link.roundabout)
      const off = exits.find((e) => !e.link.roundabout)
      if (from.link.roundabout) {
        // Around to the second way out.
        pick = off && (++circled >= 2 || !ring) ? off : ring ?? off ?? null
        if (pick === off) turned = true
      } else {
        const turn = turned ? undefined : exits.find((e) => e.side === wanted) ?? exits.find((e) => e.side !== 'straight')
        // After the demonstrated turn, a second one could double back across a divided road, so end there instead.
        pick = turn ?? exits.find((e) => e.side === 'straight') ?? (turned ? null : exits[0] ?? null)
        if (turn && !ring) turned = true
        if (ring) pick = ring
      }
      picks.set(legKey(from), pick)
      return pick
    }

    const { leg } = found
    const next = choose(leg, network.exits(leg))
    const lanes = lanesOf(leg)
    const lane = next?.side === 'left' ? 0 : next?.side === 'right' ? lanes.length - 1 : found.lane
    let from = found.s + 9
    const ref = network.control(leg)
    if (ref) {
      const line = projectOn(lanes[lane].points, ref.approach.stopLine.center[0], ref.approach.stopLine.center[2]).s
      if (line > found.s - 2) from = Math.max(0, Math.min(from, line - RUN_UP))
    }

    const route = new Route(network, leg, lane, from, choose)
    route.extend(380)
    // Only what lies ahead; a line already crossed is no demonstration.
    const turn = route.marks.find((m): m is Extract<Mark, { kind: 'turn' }> => m.kind === 'turn' && m.end > 12)
    const control = route.marks.find((m) => m.kind === 'control' && m.s > 12)
    this.finish = Math.min(360, turn ? turn.end + AFTER : control ? control.s + 60 : 180)

    this.begin(route)
    this.physics.state.speed = Math.min(4, leg.link.speedMph * 0.3)
    this.say('start', 'Watch the gold car. This is the textbook way through.')
    return true
  }

  /**
   * Drives a planned path on an empty street, signaling only where the plan says to, so a late signal
   * looks late. It still obeys every sign and light. `onAction` is told as each action is carried out.
   */
  startPlan(path: DrivePath, actions: readonly PlannedAction[], onAction: (id: number) => void): void {
    this.stop()
    this.around = NOBODY
    this.plan = [...actions].sort((a, b) => a.s - b.s)
    this.onAction = onAction
    this.planned = this.planStopped = 0
    this.planSignal = null
    this.finish = path.end - 1
    this.begin(path)
    this.say('start', 'Watch the gold car drive your plan.')
  }

  /**
   * Drives a learner's plan in live traffic, literally: with no stop or yield planned, it does neither.
   * It waits at each gate until `go`.
   */
  startLesson(path: DrivePath, actions: readonly PlannedAction[], onAction: (id: number) => void): void {
    this.startPlan(path, actions, onAction)
    this.literal = true
    const { streets } = this
    // It still keeps its distance from a car ahead in its own lane.
    this.around = { ...NOBODY, get vehicles() { return streets.vehicles } }
    this.told = this.paused = this.waiting = this.canGo = false
    this.rolling = 0
  }

  /** Follows a set path the textbook way, in live traffic. */
  startOn(path: DrivePath, finish: number): void {
    this.stop()
    this.finish = finish
    this.begin(path)
    this.limit = Infinity
  }

  /** Meters along the path to the middle of the car. */
  get along(): number {
    return this.s
  }

  /** The learner says it is clear. */
  go(): void {
    if (this.canGo) this.told = true
    this.paused = false
  }

  private begin(path: DrivePath): void {
    this.route = path
    path.sample(0, this.point)
    this.physics.placeAt(this.point.x, this.point.y, this.point.z, this.point.heading)
    this.s = this.cleared = this.stopped = this.elapsed = 0
    this.stoppingAt = NaN
    this.limit = this.plan ? MAX_PLAN_SECONDS : MAX_SECONDS
    this.said.clear()
    this.active = true
    this.bus.emit('demoChanged', true)
  }

  stop(): void {
    if (!this.active) return
    this.active = false
    this.route = null
    this.plan = null
    this.literal = this.waiting = this.canGo = false
    this.around = this.streets
    this.bus.emit('demoChanged', false)
  }

  /** Advances one physics step. `time` is the signal clock. */
  step(time: number, player: Obstacle): void {
    const route = this.route
    if (!route) return
    const car = this.physics.state
    const { config } = this.physics
    this.elapsed += PHYSICS_DT
    this.follow(route)

    const half = config.length / 2
    const front = this.s + half
    const speed = Math.abs(car.speed)
    let target = route.speedAt(this.s, 35, BRAKING) * 0.9
    let gap = this.traffic(route)
    let signal: 'off' | 'left' | 'right' = 'off'
    let red = false
    for (const mark of route.marks) {
      if (mark.kind === 'turn') {
        // Wide roundabout exits take longer to leave, and the signal has to last until then.
        if (front >= mark.s - mark.lead && this.s <= mark.end + (mark.lead < 20 ? 6 : 0)) {
          if (!this.plan) signal = mark.side
          // Slow from before the corner until the car is straight again.
          if (this.s >= mark.end - 24) target = Math.min(target, TURN_SPEED)
          else if (mark.lead >= 20 && front > mark.s - 18) target = Math.min(target, TURN_SPEED + 2)
          if (this.plan) continue
          if (mark.side === 'right' && mark.lead >= 20 && front > mark.begin - 14 && front < mark.begin + 1.5 && this.around.riderBeside?.(car)) {
            gap = Math.min(gap, Math.max(0, mark.begin - front))
            this.say('rider', 'Someone is in the bike lane. They go first.')
          }
          if (mark.lead < 20) this.say('exit', 'Signaling right to leave the roundabout.')
          else this.say(`signal:${mark.side}`, `Signaling ${mark.side}, a hundred feet before the turn.`)
        }
        continue
      }
      if (mark.s <= this.cleared) continue
      if (this.literal && !(mark.kind === 'control' && mark.ref.plan)) continue
      if (mark.s - front > LOOK) break
      const stop = this.hold(mark, mark.s - front, time, speed)
      if (stop === null) continue
      gap = Math.min(gap, Math.max(0, stop))
      red ||= mark.s - front < GATE_REACH
    }
    if (this.plan) {
      gap = Math.min(gap, this.followPlan(this.plan, front, speed))
      signal = this.planSignal?.side ?? 'off'
    }
    if (red) this.canGo = false
    if (this.literal && this.rolling && front > this.rolling - 12) target = Math.min(target, ROLL_THROUGH)
    if (this.paused) gap = 0
    // Aims a little short, so the lag in the pedals does not carry it past.
    if (gap !== Infinity) target = Math.min(target, gap < 0.6 ? 0 : Math.sqrt(2 * BRAKING * (gap - 0.4)))
    this.drive(route, target, speed)
    this.physics.step(this.input)
    if (car.signal !== signal) {
      if (signal === 'off') this.physics.toggleSignal(car.signal as 'left' | 'right')
      else this.physics.toggleSignal(signal)
    }

    const far = !this.plan && this.limit !== Infinity && Math.hypot(car.x - player.x, car.z - player.z) > GIVE_UP
    if (far || this.elapsed > this.limit || this.s >= this.finish || (route.complete && this.s >= route.end - 4)) this.stop()
  }

  /** Carries out the learner's actions in order. Returns the room left before a stop she asked for. */
  private followPlan(plan: PlannedAction[], front: number, speed: number): number {
    if (this.planSignal && this.s > this.planSignal.until) this.planSignal = null
    let action = plan[this.planned]
    this.waiting = this.canGo = false
    if (this.rolling && front > this.rolling + 6) this.rolling = 0
    // Cars stop a little short, so an action counts as reached just before its point.
    while (action && !action.stop && !action.gate && front >= action.s - (action.signal ? 0 : 1)) {
      if (action.signal) {
        this.planSignal = action.signal
        this.say(`signal:${action.id}`, `Signaling ${action.signal.side}, where your plan says to.`)
      }
      this.onAction(action.id)
      action = plan[++this.planned]
    }
    if (action?.gate) return this.gate(action, front, speed)
    if (!action?.stop || action.s - front > LOOK) return Infinity
    if (speed < 0.1 && action.s - front < 2.5) {
      if (!this.planStopped) this.onAction(action.id)
      this.planStopped += PHYSICS_DT
      if (this.planStopped >= STOP_HOLD) {
        this.planStopped = 0
        this.planned++
        return Infinity
      }
    }
    return Math.max(0, action.s - front)
  }

  /** Room left before a place where the car waits for the learner. */
  private gate(action: PlannedAction, front: number, speed: number): number {
    const ahead = action.s - front
    if (ahead > LOOK) return Infinity
    this.canGo = ahead < GATE_REACH
    const still = speed < 0.1 && ahead < 2.5
    if (still) {
      if (!this.planStopped) this.onAction(action.id)
      this.planStopped += PHYSICS_DT
    }
    this.waiting = still && !this.told
    const ready = action.gate === 'yield' || this.planStopped >= GATE_HOLD
    if (!this.told || !ready) return Math.max(0, ahead)
    if (!this.planStopped) {
      this.onAction(action.id)
      this.rolling = action.s
    }
    this.planStopped = 0
    this.told = this.canGo = false
    this.planned++
    return Infinity
  }

  /** Keeps `s` at the point on the path beside the car. */
  private follow(route: DrivePath): void {
    const { x, z } = this.physics.state
    let best = Infinity
    let at = this.s
    for (let d = 0; d <= 2; d += 0.1) {
      route.sample(this.s + d, this.point)
      const distance = Math.hypot(this.point.x - x, this.point.z - z)
      if (distance < best) {
        best = distance
        at = this.s + d
      }
    }
    this.s = at
  }

  /** Steers at a point ahead on the path and works the pedals toward a speed. */
  private drive(route: DrivePath, target: number, speed: number): void {
    const car = this.physics.state
    const { wheelbase } = this.physics.config
    const reach = 2.6 + speed * 0.35
    route.sample(this.s + reach, this.point)
    // Aimed from the rear axle, which is what the car pivots about.
    const dx = this.point.x - (car.x - (Math.sin(car.heading) * wheelbase) / 2)
    const dz = this.point.z - (car.z - (Math.cos(car.heading) * wheelbase) / 2)
    const off = wrap(Math.atan2(dx, dz) - car.heading)
    const wheels = -Math.atan((2 * wheelbase * Math.sin(off)) / Math.hypot(dx, dz))
    this.input.steer = Math.max(-1, Math.min(1, wheels / this.physics.maxSteerAngle))

    // No speeding up until the car is pointed down the road again.
    if (Math.abs(off) > 0.12) target = Math.min(target, TURN_SPEED)
    const error = target - speed
    if (target === 0) {
      this.input.throttle = 0
      this.input.brake = speed > 0.5 ? 0.8 : 0.45
    } else if (error > -0.3) {
      this.input.throttle = Math.max(0, Math.min(0.7, 0.14 + error * 0.3))
      this.input.brake = 0
    } else {
      this.input.throttle = 0
      this.input.brake = Math.min(1, -error * 0.3)
    }
  }

  /** Room left behind whatever is in the lane ahead. */
  private traffic(route: DrivePath): number {
    const half = this.physics.config.length / 2
    const car = this.physics.state
    const near = this.around.vehicles.filter((v) => Math.hypot(v.x - car.x, v.z - car.z) < 40)
    for (let d = half; near.length && d <= half + 25; d += 1.5) {
      route.sample(this.s + d, this.point)
      for (const v of near) {
        // Only those going the same way; oncoming cars are the yield rules' business.
        if (Math.cos(v.heading - this.point.heading) < 0.3) continue
        if (Math.hypot(v.x - this.point.x, v.z - this.point.z) < v.length / 2 + 0.5) return Math.max(0, d - half - 1.5)
      }
    }
    return Infinity
  }

  /** Meters this mark lets the front bumper travel, or null to carry on. */
  private hold(mark: Exclude<Mark, { kind: 'turn' }>, ahead: number, time: number, speed: number): number | null {
    if (mark.kind === 'walk') {
      if (ahead < -0.5) {
        this.cleared = mark.s
        return null
      }
      const stop = ahead - 2.6
      if (stop < -1 || !this.around.crossingBusy(mark.walk.id)) return null
      this.say('walk', 'Someone is crossing. Stopping behind the crosswalk until they are clear.')
      return stop
    }
    const { ref, side } = mark
    const stop = ahead - BEFORE_LINE
    const pass = () => {
      this.cleared = mark.s
      this.stopped = 0
      return null
    }
    if (ahead < -1) return pass()
    const { control, approach, index, plan } = ref

    if (plan) {
      const arrow = side === 'left' && plan.approaches[index].left !== 'circular'
      const light = side === 'left' ? leftLight(plan, index, time) : throughLight(plan, index, time)
      if (light === 'red') {
        // Only a car already moving through has passed the point of stopping.
        if (stop < -0.6 && speed > 3) return null
        this.say('red', 'Red light. Stopping completely behind the white line.')
        return stop
      }
      if (light === 'yellow' && (this.stoppingAt === mark.s || stop > (speed * speed) / (2 * 3))) {
        this.stoppingAt = mark.s
        return stop
      }
      const unprotected = !this.literal && side === 'left' && light !== 'yellow' && (!arrow || light === 'flashing_yellow')
      if (unprotected && this.around.conflict(approach, 'turnLeft')) {
        this.say('oncoming', arrow ? 'Flashing yellow arrow. Oncoming traffic goes first.' : 'Turning left, so oncoming traffic goes first.')
        return stop
      }
      return ahead < 0.3 ? pass() : null
    }

    if (control.type === 'give_way') {
      if (ahead > 14) return null
      this.say('yield', control.roundabout ? 'Slowing to yield to everyone already in the roundabout.' : 'Yield sign. Slowing down to look.')
      if (this.around.conflict(approach, control.roundabout ? 'enterRoundabout' : 'cross')) return stop
      return ahead < 0.6 ? pass() : null
    }

    if (speed < 0.1 && ahead < 2.5) this.stopped += PHYSICS_DT
    if (ahead < 20) this.say('stop', 'Stop sign. Full stop behind the line, then look left, right and left.')
    if (this.stopped < STOP_HOLD || this.around.conflict(approach, 'cross')) return stop
    return pass()
  }

  private say(key: string, line: string): void {
    if (this.said.has(key)) return
    this.said.add(key)
    this.bus.emit('coach', line)
  }
}
