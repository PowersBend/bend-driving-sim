import type { PlanPin, PlanStep, ScoreTier } from '../events.ts'
import { RewindBuffer } from '../physics/RewindBuffer.ts'
import { PHYSICS_DT, REWIND_SECONDS } from '../physics/VehiclePhysics.ts'
import { FEET, STOPPED, TIER_PERCENT } from '../rules/rules.ts'
import type { DriverSample } from '../rules/OregonRulesEngine.ts'
import { throughLight, leftLight } from '../world/signalPhases.ts'
import { controlNear, targetFor, type PlannedPath } from './planPath.ts'

/** Meters from a pin within which a signal matches the plan. */
const SIGNAL_CLOSE = 5
const SIGNAL_NEAR = 12
const SIGNAL_WINDOW = 15
const STOP_HOLD = 0.5
const STOP_WINDOW = 8
const LOOK_BEFORE = 14
const LOOK_AFTER = 12
const MPH = 0.44704
export const OFF_PLAN = 9
const LOST = 35
const NEVER = -1e6
/** The ghost stops 4 m short of the end, so the plan is done a little before that. */
const FINISH = 5

const freshState = () => ({
  tick: 0,
  s: 0,
  offPlan: false,
  signal: 'off' as DriverSample['signal'],
  signalOn: NEVER,
  hold: 0,
  /** Where the front bumper last came to a proper stop. */
  stopAt: NEVER,
  glancing: false,
  glanceAt: NEVER,
})

interface Entry { tick: number; pin: PlanPin; tier: ScoreTier | null }

/**
 * Compares driving with the learner's own pins. It answers "did I do what I planned?", so it stays out
 * of the Oregon average. Call `step` once per physics step, so rewinding stays in lockstep.
 */
export class PlanGrader {
  /** Drove away from the plan for good. */
  lost = false
  finished = false
  private path: PlannedPath
  private pins: PlanPin[]
  private front: number
  private state = freshState()
  private history = new RewindBuffer<ReturnType<typeof freshState>>(Math.round(REWIND_SECONDS / PHYSICS_DT))
  private log: Entry[] = []
  private done = new Set<PlanPin>()
  /** Slowest speed near each pin, and when it was measured, so a rewind can start it over. */
  private slowest = new Map<number, number>()
  private report: (step: PlanStep) => void

  constructor(path: PlannedPath, pins: readonly PlanPin[], carLength: number, report: (step: PlanStep) => void) {
    this.path = path
    this.pins = [...pins].sort((a, b) => a.s - b.s)
    this.front = carLength / 2
    this.report = report
  }

  get offPlan(): boolean {
    return this.state.offPlan
  }

  /** Percent over the pins graded so far, or null if there are none. */
  get average(): number | null {
    const graded = this.log.filter((e) => e.tier)
    return graded.length ? graded.reduce((sum, e) => sum + TIER_PERCENT[e.tier!], 0) / graded.length : null
  }

  /** `glancing` is true while the driver looks to either side. `time` is the signal clock. */
  step(car: DriverSample, glancing: boolean, time: number): void {
    const s = this.state
    this.history.push(s)
    s.tick++
    const near = this.path.nearest(car.x, car.z, s.s - 6, s.s + 15)
    // Before the start there is nothing to stray from.
    s.offPlan = near.distance > OFF_PLAN && near.s > 1
    if (near.distance > LOST && near.s > 1) this.lost = true
    if (!s.offPlan) s.s = near.s
    const front = s.s + this.front
    const speed = Math.abs(car.speed)

    if (car.signal !== s.signal) {
      s.signal = car.signal
      if (car.signal !== 'off') s.signalOn = front
    }
    if (glancing && !s.glancing) s.glanceAt = front
    s.glancing = glancing
    s.hold = speed < STOPPED ? s.hold + PHYSICS_DT : 0
    if (s.hold >= STOP_HOLD) s.stopAt = front

    // Pins are close together at an intersection, so more than one may be open.
    for (const pin of this.pins) {
      if (pin.s > front + STOP_WINDOW) break
      if (this.done.has(pin)) continue
      this.slowest.set(pin.id, Math.min(this.slowest.get(pin.id) ?? Infinity, speed))
      if (this.due(pin, front, car, time)) this.grade(pin, time)
    }
    if (s.s >= this.path.end - FINISH) {
      for (const pin of this.pins) if (!this.done.has(pin)) this.grade(pin, time)
      this.finished = true
    }
  }

  /** Call when physics rewinds. */
  rewind(): void {
    if (!this.history.restoreOldest(this.state)) return
    this.lost = this.finished = false
    this.slowest.clear()
    while (this.log.length && this.log[this.log.length - 1].tick > this.state.tick) {
      const { pin } = this.log.pop()!
      pin.tier = null
      this.done.delete(pin)
    }
  }

  private due(pin: PlanPin, front: number, car: DriverSample, time: number): boolean {
    const past = front - pin.s
    if (pin.kind === 'mirrors' || pin.kind === 'bikeLane') return past > LOOK_AFTER || (past > 0 && Math.abs(this.state.glanceAt - pin.s) < LOOK_BEFORE)
    if (pin.kind === 'fullStop' || pin.kind === 'yield') {
      // Judged on the light that shows as the car leaves the line.
      if (past > 1.5 && past < 4 && Math.abs(car.speed) > STOPPED && this.lightIsGreen(pin, time)) return true
      return past > 4
    }
    const target = targetFor(this.path, pin.kind === 'signalLeft' ? 'left' : 'right', pin.s)
    return past > SIGNAL_WINDOW || (past > SIGNAL_CLOSE && this.signaling(pin)) || (!!target && front >= target.at + 1)
  }

  private signaling(pin: PlanPin): boolean {
    return this.state.signal === (pin.kind === 'signalLeft' ? 'left' : 'right')
  }

  private lightIsGreen(pin: PlanPin, time: number): boolean {
    const ref = controlNear(this.path, pin.s, 8)?.ref
    if (!ref?.plan) return false
    const left = this.path.targets.find((t) => t.kind === 'turn' && Math.abs(t.at - pin.s) < 25)?.side === 'left'
    return (left ? leftLight(ref.plan, ref.index, time) : throughLight(ref.plan, ref.index, time)) !== 'red'
  }

  private grade(pin: PlanPin, time: number): void {
    const s = this.state
    this.done.add(pin)
    if (pin.kind === 'mirrors' || pin.kind === 'bikeLane') {
      const what = pin.kind === 'mirrors' ? 'mirror' : 'bike lane'
      if (Math.abs(s.glanceAt - pin.s) < LOOK_BEFORE) this.score(pin, 'gold', `Made your ${what} check`, 'Right where you planned')
      else this.score(pin, 'red', `Missed a ${what} check`, 'Look left or right with Z and X, or drag the view')
    } else if (pin.kind === 'fullStop') {
      const off = Math.abs(s.stopAt - pin.s)
      if (off <= 3) this.score(pin, 'gold', 'Full stop, as planned', 'Right where you planned')
      else if (off <= 7) this.score(pin, 'green', 'Full stop, a little off your mark', `${Math.round(off / FEET)} ft from your pin`)
      // A green light needs no stop.
      else if (this.lightIsGreen(pin, time)) this.log.push({ tick: s.tick, pin, tier: null })
      else if ((this.slowest.get(pin.id) ?? Infinity) < 5 * MPH) this.score(pin, 'yellow', 'Rolled through your planned stop', 'Let the car settle fully')
      else this.score(pin, 'red', 'Missed your planned stop', 'Start braking earlier')
    } else if (pin.kind === 'yield') {
      const mph = (this.slowest.get(pin.id) ?? Infinity) / MPH
      if (mph <= 15) this.score(pin, 'gold', 'Slowed to yield, as planned', `Down to ${Math.round(mph)} mph`)
      else if (mph <= 20) this.score(pin, 'green', 'Slowed to yield', 'A little slower gives you more time to look')
      else this.score(pin, 'yellow', 'Fast past your yield pin', 'Slow below 15 mph so you can stop if you need to')
    } else {
      const side = pin.kind === 'signalLeft' ? 'left' : 'right'
      const off = s.signalOn - pin.s
      const feet = Math.round(Math.abs(off) / FEET)
      const when = `${feet} ft ${off > 0 ? 'after' : 'before'} your pin`
      if (!this.signaling(pin)) this.score(pin, 'red', `Missed your ${side} signal`, 'Press it as your bumper reaches the pin')
      else if (Math.abs(off) <= SIGNAL_CLOSE) this.score(pin, 'gold', `Signaled ${side} on your mark`, feet < 2 ? 'Right on your pin' : when)
      else this.score(pin, Math.abs(off) <= SIGNAL_NEAR ? 'green' : 'yellow', `Signaled ${side}`, when)
    }
  }

  private score(pin: PlanPin, tier: ScoreTier, title: string, detail: string): void {
    pin.tier = tier
    this.log.push({ tick: this.state.tick, pin, tier })
    this.report({ tier, percent: TIER_PERCENT[tier], title, detail })
  }
}
