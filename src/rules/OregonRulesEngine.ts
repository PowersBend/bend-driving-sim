import type { EventBus, ScoreRule, ScoreTier } from '../events.ts'
import { RewindBuffer } from '../physics/RewindBuffer.ts'
import { PHYSICS_DT, REWIND_SECONDS, type SignalState } from '../physics/VehiclePhysics.ts'
import type { NavApproach, NavCrosswalk, TileNav } from '../world/navTypes.ts'
import { leftLight, throughLight, type LeftLight, type Light } from '../world/signalPhases.ts'
import { ahead, angle, linedUp, RoadContext, type ApproachLine, type Ring, type ZoneLine } from './RoadContext.ts'
import { FEET, GOLD_HOLD, gradeExit, gradeSignal, gradeStop, gradeTurnLane, GREEN_HOLD, RULES, STOPPED, TIER_PERCENT } from './rules.ts'

/** What the rules need to know about the car. VehicleState satisfies it. */
export interface DriverSample {
  x: number
  z: number
  heading: number
  /** Signed m/s. */
  speed: number
  signal: SignalState
}

/** Answers whether a driver had to yield. Smart Bubble traffic will provide it. */
export interface TrafficQuery {
  /** Would entering now cut off someone with the right of way? */
  conflict(approach: NavApproach, movement: 'cross' | 'enterRoundabout' | 'turnLeft' | 'turnOnRed'): boolean
  /** Is a cyclist in the bike lane where a right turn would cut them off? */
  riderBeside?(car: DriverSample): boolean
}

/** Who is in a roadway right now. Smart Bubble pedestrians provide it. */
export interface PedestrianQuery {
  crossing(): readonly { x: number; z: number; walk: NavCrosswalk | null }[]
}

type Side = 'left' | 'right'

const DEG = Math.PI / 180
const MPH_PER_MPS = 2.23694
/** Stops are judged from this far before a line to this far past it. */
const LINE_BEFORE = 6
const LINE_AFTER = 3
const TURN_BEGINS = 12 * DEG
const TURN_UNDONE = 5 * DEG
const TURN_DONE = 60 * DEG
const SLIGHT_TURN = 30 * DEG
/** Longest path through an intersection. */
const JUNCTION_LENGTH = 45
/** Divided roads have more lines inside the intersection; those are not new junctions. */
const SAME_JUNCTION = 25
/** Angled more than this to its lane, the car is moving across. */
const LANE_CROSSING = 2.5 * DEG
/** Longest lane change, in meters. */
const LANE_CHANGE_LENGTH = 60
const LANE_ARRIVED = 1
/** Lanes and roundabouts need checking less often than lines. */
const SLOW_STEPS = 6
const FOCUS_SECONDS = 0.25
/** Meters from the middle of a crosswalk to the edge a car should stop behind. */
const WALK_HALF = 1.5
/** A pedestrian counts within the car's lane and the one beside it (ORS 811.028(1)(b)). */
const ADJACENT_REACH = 4.95
/** Turning at a pedestrian signal, within six feet of the lane turned into (ORS 811.028(1)(b)(E)). */
const SIGNAL_TURN_REACH = 1.65 + 6 * FEET
const WALK_WATCH = 25
const LANE_SETTLES = 12
/** A signal still on this close to the junction, in meters, was on for the approach, even if it then clicked off. */
const SIGNAL_ARRIVES = 15
/** A stop is remembered until the car has gone this far from where it stopped. */
const STOP_REMEMBERED = 30
/** Letting a cyclist by this close to the turn counts as yielding for it. */
const RIDER_NEAR = 30
/** A car this far onto the crosswalk has gone through it rather than stopped at it. */
const WALK_DEPTH = 1.2
/** Braking harder than this is not asked of anyone, so someone stepping out that late is not graded. */
const WALK_DECEL = 7

/** Everything being tracked. Flat, so it rewinds through the same buffer type as physics. */
const freshState = () => ({
  time: 0,
  odometer: 0,
  frontX: NaN,
  frontZ: NaN,
  signal: 'off' as SignalState,
  signalOdo: 0,
  signalStopped: false,
  /** The signal was already used for a lane change, so a long one is still correct. */
  signalUsed: false,
  lastTurnOdo: 0,
  /** The last signal to go off, so one that clicks off while waiting or creeping still counts. */
  keptSide: 'off' as SignalState,
  keptFrom: 0,
  keptTo: 0,
  keptStopped: false,

  // The stop line being approached.
  line: null as ApproachLine | null,
  hold: 0,
  bestHold: 0,
  bestHoldBehind: 0,
  slowest: Infinity,
  entered: false,
  /** A full stop behind the line of `stopFor`. It holds until that junction is behind the car. */
  stopSatisfied: false,
  stopFor: '',
  stopOdo: 0,
  stopHold: 0,
  /** Waited behind the line for oncoming traffic before turning left. */
  waitedLeft: false,
  through: 'green' as Light,
  left: 'green' as LeftLight,

  // The junction being crossed.
  crossing: false,
  zone: null as ZoneLine | null,
  light: null as ApproachLine | null,
  junctionOdo: 0,
  junctionHeading: 0,
  turn: 'off' as SignalState,
  /** Feet signaled before the line, or NaN for no matching signal when the turn began. */
  turnFeet: NaN,
  /** The turn was signaled on the approach. It holds until that junction is behind the car. */
  signalSatisfied: false,
  turnSignalStopped: false,
  turnRoom: Infinity,
  turnConflict: false,
  yielded: false,
  /** Where the car last slowed to let a cyclist go by on the right. */
  riderOdo: -Infinity,

  /** A dual left turn under way: the lane it began in, and the least room to the line beside it. */
  dual: null as ApproachLine | null,
  dualLane: 0,
  dualClear: Infinity,

  ring: null as Ring | null,
  ringStage: 'entering' as 'entering' | 'inside' | 'leaving',
  ringOdo: 0,
  /** Already scored Red for not yielding, so the exit is not graded too. */
  ringFailed: false,
  /** Meters between signaling right and leaving; NaN for no signal. */
  exitLead: NaN,

  // The crosswalk with someone in it.
  walk: null as NavCrosswalk | null,
  walkHold: 0,
  walkInside: false,
  walkDone: '',

  linkId: '',
  linkOdo: 0,
  laneId: '',
  laneOdo: 0,
  laneSignal: 'off' as SignalState,
  laneFeet: 0,
})

/**
 * Grades driving against Oregon law and emits `score` events. Guessed map data never earns a Red.
 * Call `step` once per physics step, so rewinding stays in lockstep.
 */
export class OregonRulesEngine {
  private bus: EventBus
  private road = new RoadContext()
  private traffic: TrafficQuery | null
  private pedestrians: PedestrianQuery | null
  private toFront: number
  private state = freshState()
  private history = new RewindBuffer<ReturnType<typeof freshState>>(Math.round(REWIND_SECONDS / PHYSICS_DT))
  private log: { time: number; percent: number }[] = []
  private focusAt = -Infinity
  private steps = 0

  /** Without traffic, yielding is not graded: there is nobody to yield to. */
  constructor(bus: EventBus, vehicleLength: number, traffic: TrafficQuery | null = null,
    pedestrians: PedestrianQuery | null = null) {
    this.pedestrians = pedestrians
    this.bus = bus
    this.toFront = vehicleLength / 2
    this.traffic = traffic
  }

  /** Seconds driven. Signals run on this clock, so they rewind too. */
  get time(): number {
    return this.state.time
  }

  loadRoads(tiles: Iterable<TileNav>): void {
    this.road.load(tiles)
    this.focusAt = -Infinity
  }

  /** Moves the signal clock forward, for a scene that needs a certain light. */
  skipTo(time: number): void {
    this.state.time = Math.max(this.state.time, time)
    this.history.clear()
  }

  /** Starts over with no scores and the clock at `time`, for a lesson. */
  restart(time: number): void {
    this.log.length = 0
    this.state.time = time
    this.reset()
  }

  /** Call when the car is placed somewhere new. Scores are kept. */
  reset(): void {
    this.state = { ...freshState(), time: this.state.time }
    this.history.clear()
    this.focusAt = -Infinity
  }

  /** Call when physics rewinds. Takes back scores from the rewound seconds. */
  rewind(): void {
    if (!this.history.restoreOldest(this.state)) return
    this.focusAt = -Infinity
    const before = this.log.length
    while (this.log.length && this.log[this.log.length - 1].time > this.state.time) this.log.pop()
    const removed = before - this.log.length
    if (removed) this.bus.emit('scoresRewound', { removed, average: this.average(), count: this.log.length })
  }

  step(car: DriverSample, dt: number): void {
    const s = this.state
    this.history.push(s)
    s.time += dt
    s.odometer += car.speed * dt
    if (car.signal !== s.signal) this.changeSignal(car)
    if (Math.abs(s.time - this.focusAt) > FOCUS_SECONDS) {
      this.focusAt = s.time
      this.road.focus(car.x, car.z)
    }
    const x = car.x + Math.sin(car.heading) * this.toFront
    const z = car.z + Math.cos(car.heading) * this.toFront
    if (s.signal === 'right' && Math.abs(car.speed) < 1.5 && this.traffic?.riderBeside?.(car)) s.riderOdo = s.odometer
    this.trackLine(car, x, z, dt)
    this.trackWalk(car, x, z, dt)
    if (car.speed > 0 && s.frontX === s.frontX) this.trackEntries(car, x, z)
    if (s.crossing) this.trackTurn(car)
    if (++this.steps % SLOW_STEPS === 0) {
      if (s.ring) this.trackRing(s.ring, car)
      if (s.dual) this.trackDual(s.dual, car)
      this.trackLane(car)
    }
    s.frontX = x
    s.frontZ = z
  }

  private changeSignal(car: DriverSample): void {
    const s = this.state
    // One left over from the last turn says nothing about the next.
    if (s.signal !== 'off' && s.signalOdo >= s.lastTurnOdo) {
      // The same signal, back on after a pause, is one signal.
      const resumed = s.keptSide === s.signal && s.signalOdo - s.keptTo < SIGNAL_ARRIVES
      if (!resumed) {
        s.keptFrom = s.signalOdo
        s.keptStopped = s.signalStopped
      }
      s.keptSide = s.signal
      s.keptTo = s.odometer
    }
    s.signal = car.signal
    s.signalOdo = s.odometer
    s.signalStopped = Math.abs(car.speed) < STOPPED
    s.signalUsed = false
  }

  /** Works out the signal for a turn from the whole approach, not just what is blinking as the wheel turns. */
  private readSignal(side: Side): void {
    const s = this.state
    const on = s.signal === side
    // A signal for the other way misleads everyone, whatever came before it.
    const kept = s.keptSide === side && (on ? s.signalOdo : s.junctionOdo) - s.keptTo < SIGNAL_ARRIVES && (on || s.signal === 'off')
    s.signalSatisfied = on || kept
    s.turnFeet = s.signalSatisfied ? (s.junctionOdo - (kept ? s.keptFrom : s.signalOdo)) / FEET : NaN
    s.turnSignalStopped = kept ? s.keptStopped : s.signalStopped
  }

  // -- stop signs and red lights

  private trackLine(car: DriverSample, x: number, z: number, dt: number): void {
    const s = this.state
    if (!s.line) {
      let nearest = LINE_BEFORE
      for (const line of this.road.nearApproaches) {
        if (line.control.type === 'give_way') continue
        const gap = ahead(line, x, z)
        if (gap <= 0 || gap >= nearest || !linedUp(line, x, z, car.heading)) continue
        nearest = gap
        s.line = line
      }
      if (!s.line) return
      s.hold = s.bestHold = s.bestHoldBehind = 0
      s.slowest = Infinity
      s.entered = s.waitedLeft = false
      // Back at a line already stopped at, after angling away or backing up.
      if (s.stopSatisfied && s.stopFor === s.line.approach.id && Math.abs(s.odometer - s.stopOdo) < STOP_REMEMBERED) {
        s.bestHold = s.bestHoldBehind = s.stopHold
        s.slowest = 0
      } else s.stopSatisfied = false
    }

    const line = s.line
    const gap = ahead(line, x, z)
    if (gap > LINE_BEFORE + 1 || (gap > 0 && !linedUp(line, x, z, car.heading)) || Math.hypot(line.x - x, line.z - z) > 20) {
      s.line = null
      return
    }
    const speed = Math.abs(car.speed)
    const stopped = speed < STOPPED
    s.slowest = Math.min(s.slowest, speed)
    const { plan, index } = line
    const mustStop = !plan || throughLight(plan, index, s.time) === 'red' || leftLight(plan, index, s.time) === 'red'
    s.hold = stopped && mustStop ? s.hold + dt : 0
    s.bestHold = Math.max(s.bestHold, s.hold)
    if (gap >= 0) s.bestHoldBehind = Math.max(s.bestHoldBehind, s.hold)
    if (gap >= 0 && s.hold >= GREEN_HOLD) {
      s.stopSatisfied = true
      s.stopFor = line.approach.id
      s.stopOdo = s.odometer
      s.stopHold = s.bestHoldBehind
    }

    if (plan && speed < 2 && gap < 6 && s.signal === 'left' && leftLight(plan, index, s.time) === 'flashing_yellow'
      && this.traffic?.conflict(line.approach, 'turnLeft')) s.waitedLeft = true

    // The light that counts is the one showing when the car crosses, or sets off again from just past the line.
    if (stopped || gap >= 0) s.entered = false
    else if (!s.entered) {
      s.entered = true
      if (plan) {
        s.through = throughLight(plan, index, s.time)
        s.left = leftLight(plan, index, s.time)
      }
    }
    if (gap > -LINE_AFTER) return
    s.line = null
    s.stopSatisfied = false
    if (plan) this.enterOnLight(line)
    else this.scoreStopSign(line)
  }

  private scoreStopSign(line: ApproachLine): void {
    const s = this.state
    if (this.traffic?.conflict(line.approach, 'cross')) {
      this.score('stopSign', 'red', 'Cut off cross traffic', 'Tip: After stopping, wait until cross traffic is clear before you go.')
      return
    }
    const tier = gradeStop(s.bestHold, s.bestHoldBehind >= GOLD_HOLD, s.slowest)
    if (tier === 'gold') this.score('stopSign', tier, 'Complete stop', 'Full stop behind the line. Oregon Gold!', holdText(s.bestHold))
    else if (tier === 'green') this.scoreShortStop('stopSign')
    else if (tier === 'yellow') this.score('stopSign', tier, 'Rolling stop', 'Tip: Let the car settle to a full stop at the line before you go.', speedText(s.slowest))
    else this.score('stopSign', tier, 'Missed the stop', 'Tip: Start braking earlier, and come to a full stop at every stop sign.', speedText(s.slowest))
  }

  private scoreShortStop(rule: ScoreRule): void {
    const { bestHold } = this.state
    if (bestHold >= GOLD_HOLD) this.score(rule, 'green', 'Stopped past the line', 'Good stop. Next time, keep your bumper behind the white line.', holdText(bestHold))
    else this.score(rule, 'green', 'Brief stop', 'Good stop. Hold it a moment longer to look left, right and left again.', holdText(bestHold))
  }

  /** The grade waits until the turn is known, because turning on red after a stop is legal. */
  private enterOnLight(line: ApproachLine): void {
    const s = this.state
    if (!s.crossing || s.light || s.odometer - s.junctionOdo > LINE_BEFORE) {
      if (s.crossing) this.finishJunction('off', false, null)
      this.startJunction(null, line.heading)
    }
    s.light = line
    s.yielded ||= s.waitedLeft
    const guides = line.approach.leftTurn?.guides
    if (!guides || guides.length < 2) return
    s.dual = line
    s.dualLane = -1
    s.dualClear = Infinity
  }

  private scoreLight(line: ApproachLine, side: SignalState, exitOneWay: boolean | null): void {
    const s = this.state
    const isArrow = side === 'left' && line.plan!.approaches[line.index].left !== 'circular'
    const guessed = line.control.source === 'inferred' || (isArrow && line.approach.leftTurn!.signalSource === 'inferred')
    const light = side === 'left' ? s.left : s.through

    if (light === 'red') {
      // ORS 811.360: after stopping, right turns, and left turns onto a one-way street.
      if (side === 'left' && exitOneWay === null) return
      if (side === 'right' || (side === 'left' && exitOneWay)) {
        const cutOff = this.traffic?.conflict(line.approach, 'turnOnRed')
        const tier = cutOff ? 'red' : gradeStop(s.bestHold, s.bestHoldBehind >= GOLD_HOLD, s.slowest)
        if (tier === 'red' && guessed) return
        if (tier === 'gold') this.score('redLight', tier, 'Stopped, then turned on red', 'Full stop before turning on red. Oregon Gold!', holdText(s.bestHold))
        else if (tier === 'green') this.scoreShortStop('redLight')
        else if (cutOff) this.score('redLight', tier, 'Cut off traffic on red', 'Tip: When you turn on red, everyone else goes first.')
        else this.score('redLight', tier, tier === 'yellow' ? 'Rolled through a turn on red' : 'Turned on red without stopping',
          'Tip: You may turn right on red in Oregon, but only after a full stop.', speedText(s.slowest))
      } else if (!guessed) {
        this.score('redLight', 'red', 'Ran a red light', 'Tip: Ease off the gas early when a light has been green for a while, and be ready to stop.')
      }
      return
    }
    if (side === 'left' && light === 'flashing_yellow' && this.traffic) {
      if (s.turnConflict) {
        if (!guessed) this.score('flashingYellow', 'red', 'Turned into oncoming traffic', 'Tip: On a flashing yellow arrow, oncoming traffic goes first. Wait for a safe gap.')
      } else if (s.yielded) this.score('flashingYellow', 'gold', 'Yielded on flashing yellow', 'You waited for a safe gap on the flashing yellow arrow. Oregon Gold!')
      else this.score('flashingYellow', 'green', 'Clear turn on flashing yellow', 'Good turn. Always check for oncoming traffic on a flashing yellow arrow.')
      return
    }
    if (s.bestHold >= GOLD_HOLD && s.bestHoldBehind >= GOLD_HOLD) {
      this.score('redLight', 'gold', 'Waited for green', 'You stopped behind the line and waited for green. Oregon Gold!')
    } else if (s.bestHold >= GREEN_HOLD) this.scoreShortStop('redLight')
  }

  // -- crosswalks

  /** Is anyone in this crosswalk where the driver must wait for them? */
  private someoneIn(walk: NavCrosswalk, car: DriverSample): boolean {
    const s = this.state
    const sin = Math.sin(car.heading)
    const cos = Math.cos(car.heading)
    const turning = (s.crossing && s.turn !== 'off') || s.odometer - s.lastTurnOdo < 20
    const reach = turning && walk.signalized ? SIGNAL_TURN_REACH : ADJACENT_REACH
    // Right of the middle of the road, seen along the crosswalk's own heading.
    const across = (x: number, z: number) =>
      -(x - walk.position[0]) * Math.cos(walk.heading) + (z - walk.position[2]) * Math.sin(walk.heading)
    return this.pedestrians!.crossing().some((p) => {
      if (p.walk?.id !== walk.id) return false
      // Past a safety island, the far half of the road does not count (ORS 811.028(3)(a)).
      if (walk.island && across(p.x, p.z) * across(car.x, car.z) < 0 && Math.abs(across(p.x, p.z)) > 0.5) return false
      return Math.abs((p.x - car.x) * cos - (p.z - car.z) * sin) < reach
    })
  }

  /** Meters from the front bumper to the near edge of a crosswalk, or NaN if the car is not driving over it. */
  private walkGap(walk: NavCrosswalk, car: DriverSample, x: number, z: number): number {
    if (Math.abs(Math.cos(car.heading - walk.heading)) < 0.75) return NaN
    const sin = Math.sin(car.heading)
    const cos = Math.cos(car.heading)
    const dx = walk.position[0] - x
    const dz = walk.position[2] - z
    if (Math.abs(dx * cos - dz * sin) > walk.width / 2 + 1) return NaN
    return dx * sin + dz * cos - WALK_HALF
  }

  private trackWalk(car: DriverSample, x: number, z: number, dt: number): void {
    const s = this.state
    if (!this.pedestrians || car.speed < -STOPPED) return
    const speed = Math.abs(car.speed)
    if (!s.walk) {
      for (const p of this.pedestrians.crossing()) {
        const walk = p.walk
        if (!walk || walk.id === s.walkDone) continue
        const gap = this.walkGap(walk, car, x, z)
        if (!(gap > 0 && gap < WALK_WATCH && gap >= (speed * speed) / (2 * WALK_DECEL)) || !this.someoneIn(walk, car)) continue
        s.walk = walk
        s.walkHold = 0
        s.walkInside = false
        break
      }
      if (!s.walk) return
    }

    const walk = s.walk
    const gap = this.walkGap(walk, car, x, z)
    if (!(gap < WALK_WATCH + 2 && gap > -8)) {
      s.walk = null
      return
    }
    const waitFor = this.someoneIn(walk, car)
    if (speed < STOPPED) {
      if (!waitFor) return
      s.walkHold += dt
      if (gap < -0.3) s.walkInside = true
      return
    }
    if (waitFor) {
      // Creeping up to the line is fine; going onto the crosswalk is not.
      if (gap >= -WALK_DEPTH || speed < 0.3) return
      if (s.walkHold >= GREEN_HOLD) {
        this.score('crosswalk', 'red', 'Did not stay stopped', 'Tip: Stay stopped until the person has cleared your lane and the lane beside it.')
      } else {
        this.score('crosswalk', 'red', 'Did not stop for a pedestrian', 'Tip: Every Oregon intersection has a crosswalk. Stop and wait for anyone in it.', speedText(speed))
      }
    } else if (s.walkHold >= GREEN_HOLD) {
      if (s.walkInside) this.score('crosswalk', 'yellow', 'Stopped in the crosswalk', 'Tip: Stop with your front bumper behind the crosswalk, not on it.')
      else if (s.walkHold >= GOLD_HOLD) this.score('crosswalk', 'gold', 'Waited for the pedestrian', 'You stopped behind the crosswalk until they cleared. Oregon Gold!', holdText(s.walkHold))
      else this.score('crosswalk', 'green', 'Brief stop for a pedestrian', 'Good. Make it a full stop, and be sure they have cleared.', holdText(s.walkHold))
    } else {
      // They were gone before the car had to stop.
      s.walk = null
      return
    }
    s.walkDone = walk.id
    s.walk = null
  }

  // -- turns and roundabout entries

  private trackEntries(car: DriverSample, x: number, z: number): void {
    const s = this.state
    for (const zone of this.road.nearZones) {
      if (ahead(zone, s.frontX, s.frontZ) < 0 || ahead(zone, x, z) >= 0 || !linedUp(zone, x, z, car.heading)) continue
      if (s.crossing) {
        if (s.turn !== 'off') continue
        if (s.light && s.odometer - s.junctionOdo < SAME_JUNCTION) {
          s.zone ??= zone
          continue
        }
        this.finishJunction('off', false, null)
      }
      this.startJunction(zone, zone.heading)
    }
    if (s.ring) return
    for (const line of this.road.nearApproaches) {
      const ring = line.control.type === 'give_way' ? this.road.ringFor(line.approach) : null
      if (!ring || ahead(line, s.frontX, s.frontZ) < 0 || ahead(line, x, z) >= 0 || !linedUp(line, x, z, car.heading)) continue
      s.ringFailed = !!this.traffic?.conflict(line.approach, 'enterRoundabout')
      if (s.ringFailed) this.score('roundabout', 'red', 'Did not yield', 'Tip: Slow down and yield to everyone already in the roundabout.')
      s.ring = ring
      s.ringStage = 'entering'
      s.ringOdo = s.odometer
      return
    }
  }

  private startJunction(zone: ZoneLine | null, heading: number): void {
    const s = this.state
    s.crossing = true
    s.zone = zone
    s.light = null
    s.junctionOdo = s.odometer
    s.junctionHeading = heading
    s.turn = 'off'
    s.signalSatisfied = false
    s.turnConflict = false
    s.yielded = false
  }

  private trackTurn(car: DriverSample): void {
    const s = this.state
    const bend = angle(car.heading - s.junctionHeading)
    const amount = Math.abs(bend)
    const waiting = s.light && s.turn === 'off' && Math.abs(car.speed) < 2
    if (waiting && this.traffic?.conflict(s.light!.approach, 'turnLeft')) s.yielded = true
    if (s.turn === 'off' && amount > TURN_BEGINS) {
      s.turn = bend > 0 ? 'left' : 'right'
      // Once signaled, straightening up to wait and then turning again keeps the credit.
      if (!s.signalSatisfied || s.signal !== 'off') this.readSignal(s.turn)
      s.turnRoom = (s.junctionOdo - s.lastTurnOdo) / FEET
      if (s.zone && !s.zone.zone.complete) s.turnRoom = Math.min(s.turnRoom, s.zone.zone.length / FEET)
      // A bend in the road is not a turn across the bike lane.
      if (s.turn === 'right' && (s.light || s.signal === 'right')) this.scoreRider(car)
      s.turnConflict = s.turn === 'left' && !!s.light && !!this.traffic?.conflict(s.light.approach, 'turnLeft')
    } else if (amount < TURN_UNDONE) s.turn = 'off'

    const done = amount > TURN_DONE
    if (!done && s.odometer - s.junctionOdo < JUNCTION_LENGTH) return
    const side = amount > SLIGHT_TURN ? s.turn : 'off'
    const exit = done && s.light && side === 'left' ? this.road.linkUnder(car.x, car.z, car.heading) : null
    this.finishJunction(side, done, exit && exit.oneway)
  }

  private scoreRider(car: DriverSample): void {
    const s = this.state
    if (this.traffic?.riderBeside?.(car)) {
      this.score('bikeLane', 'red', 'Cut off a cyclist', 'Tip: Before a right turn, check your mirror and over your right shoulder, and let riders in the bike lane go first.')
    } else if (s.odometer - s.riderOdo < RIDER_NEAR) {
      this.score('bikeLane', 'gold', 'Let the cyclist go first', 'You waited for the rider in the bike lane before turning. Oregon Gold!')
    }
    s.riderOdo = -Infinity
  }

  private finishJunction(side: SignalState, turned: boolean, exitOneWay: boolean | null): void {
    const s = this.state
    s.crossing = false
    if (s.light) this.scoreLight(s.light, side, exitOneWay)
    if (!turned || side === 'off') return
    if (s.zone?.zone.turns.includes(side)) this.scoreSignal('turnSignal', side, s.turnFeet, s.turnRoom, s.turnSignalStopped)
    s.lastTurnOdo = s.odometer
    s.keptSide = 'off'
    s.linkId = ''
  }

  private scoreSignal(rule: 'turnSignal' | 'laneChange', side: Side, feet: number, room: number, stopped: boolean): void {
    const what = rule === 'turnSignal' ? 'turn' : 'lane change'
    if (feet !== feet) {
      this.score(rule, 'red', `No signal for the ${what}`, `Tip: Signal ${side} at least 100 feet before a ${what}, about six car lengths.`)
      return
    }
    const long = feet > 130 && this.state.signalUsed
    const tier = long ? 'gold' : gradeSignal(feet, room)
    const rounded = Math.max(0, Math.round(feet))
    const measured = `${rounded} ft`
    if (tier === 'gold') {
      const praise = feet >= 100 && !long ? `Nice ${rounded}-foot signal. Oregon Gold zone!`
        : long || room < 90 ? 'Nice early signal for the room you had. Oregon Gold!'
          : `Nice ${rounded}-foot signal. Oregon law asks for at least 100 feet, so go a touch earlier.`
      this.score(rule, tier, `Well-timed ${what} signal`, praise, measured)
    } else if (feet > 130) {
      this.score(rule, tier, 'Early signal', `Tip: Signaling very early can confuse drivers behind you. Aim for about 100 feet before the ${what}.`, measured)
    } else if (tier === 'yellow' && stopped) {
      this.score(rule, tier, 'Signaled after stopping', 'Tip: Signal before you brake for the intersection, about 100 feet back.', measured)
    } else {
      this.score(rule, tier, 'Late signal', `Good that you signaled. Next time, start about 100 feet before the ${what}.`, measured)
    }
  }

  // -- roundabouts

  private trackRing(ring: Ring, car: DriverSample): void {
    const s = this.state
    const outside = this.road.outsideRing(ring, car.x, car.z)
    if (s.ringStage === 'entering') {
      if (outside < -0.5) s.ringStage = 'inside'
      else if (s.odometer - s.ringOdo > 30) s.ring = null
    } else if (s.ringStage === 'inside') {
      if (outside <= 0) return
      s.ringStage = 'leaving'
      s.exitLead = s.signal === 'right' ? s.odometer - s.signalOdo : NaN
    } else if (outside < -0.5) s.ringStage = 'inside'
    else {
      if (s.exitLead !== s.exitLead && s.signal === 'right') s.exitLead = 0
      if (outside < 5) return
      s.ring = null
      s.lastTurnOdo = s.odometer
      s.linkId = ''
      if (s.ringFailed) return
      const tier = gradeExit(s.exitLead === s.exitLead ? s.exitLead : null)
      if (tier === 'gold') this.score('roundabout', tier, 'Signaled the exit', 'Smooth roundabout, with a right signal before your exit. Oregon Gold!')
      else if (tier === 'green') this.score('roundabout', tier, 'Late exit signal', 'Good exit. Signal right as you pass the exit before yours.')
      else this.score('roundabout', tier, 'No exit signal', 'Tip: Signal right just before exiting a Bend roundabout.')
    }
  }

  // -- dual left turns

  /** Follows the car through a left turn made from two or more lanes, each with its own path. */
  private trackDual(line: ApproachLine, car: DriverSample): void {
    const s = this.state
    const paths = line.approach.leftTurn!.guides!.map((g) => this.road.offPath(g, car.x, car.z))
    if (s.dualLane < 0) s.dualLane = paths.reduce((best, p, i) => (p.gap < paths[best].gap ? i : best), 0)
    const own = paths[s.dualLane]
    const other = paths.reduce((least, p, i) => (i === s.dualLane ? least : Math.min(least, p.gap)), Infinity)
    // Not taking this turn after all.
    if (Math.min(own.gap, other) > 5) {
      s.dual = null
      return
    }
    // The line runs midway between the two paths.
    s.dualClear = Math.min(s.dualClear, (other - own.gap) / 2)
    if (own.past < -1) return
    s.dual = null
    const tier = gradeTurnLane(s.dualClear)
    const lane = s.dualLane === 0 ? 'inside' : 'outside'
    if (tier === 'gold') this.score('turnLane', tier, 'Held your turning lane', `You stayed in the ${lane} lane all the way through the dual left. Oregon Gold!`)
    else if (tier === 'yellow') this.score('turnLane', tier, 'Drifted onto the dashed line', `Tip: In a dual left, look where your lane comes out and follow the dashed line. ${lane === 'inside' ? 'Inside' : 'Outside'} lane in, ${lane} lane out.`)
    else this.score('turnLane', tier, 'Cut across the dual left', 'Tip: The car beside you is turning too. Finish in the lane you started in, then change lanes with a signal.')
  }

  // -- lane changes

  private trackLane(car: DriverSample): void {
    const s = this.state
    const link = s.crossing || s.ring || car.speed < 2 ? null : this.road.linkUnder(car.x, car.z, car.heading)
    // Guessed lanes may not match what is really painted.
    if (!link || link.lanesSource === 'inferred') {
      s.linkId = ''
      return
    }
    const lane = this.road.laneUnder(link, car.x, car.z, car.heading)
    if (!lane) return
    const offset = this.road.laneOffset
    if (link.id !== s.linkId) s.linkOdo = s.odometer
    // Where a road widens, it takes a few meters to tell which lane the car is in.
    if (s.odometer - s.linkOdo < LANE_SETTLES || lane.id === s.laneId) {
      const drifting = link.id === s.linkId && this.road.laneAngle > LANE_CROSSING && s.odometer - s.laneOdo < LANE_CHANGE_LENGTH
      s.linkId = link.id
      s.laneId = lane.id
      if (drifting) return
      s.laneOdo = s.odometer
      s.laneSignal = s.signal
      s.laneFeet = (s.odometer - s.signalOdo) / FEET
      return
    }
    if (offset > LANE_ARRIVED) return
    const old = link.lanes.find((l) => l.id === s.laneId)
    const side = old && this.road.rightOf(old, car.x, car.z, car.heading) > 0 ? 'right' : 'left'
    const feet = s.laneSignal === side ? s.laneFeet : NaN
    this.scoreSignal('laneChange', side, feet, (s.laneOdo - s.lastTurnOdo) / FEET, false)
    s.signalUsed = s.signal === side
    s.laneId = lane.id
    s.laneOdo = s.odometer
    s.laneSignal = s.signal
    s.laneFeet = (s.odometer - s.signalOdo) / FEET
  }

  // -- results

  private score(rule: ScoreRule, tier: ScoreTier, title: string, message: string, measured = ''): void {
    const percent = TIER_PERCENT[tier]
    this.log.push({ time: this.state.time, percent })
    this.bus.emit('score', {
      rule, tier, percent, title, message, measured,
      citation: RULES[rule].citation,
      average: this.average(),
      count: this.log.length,
      x: this.state.frontX, z: this.state.frontZ,
    })
  }

  private average(): number {
    if (!this.log.length) return 0
    return this.log.reduce((sum, entry) => sum + entry.percent, 0) / this.log.length
  }
}

const holdText = (seconds: number) => `${seconds.toFixed(1)} s stop`
const speedText = (speed: number) => `${Math.max(1, Math.round(speed * MPH_PER_MPS))} mph`
