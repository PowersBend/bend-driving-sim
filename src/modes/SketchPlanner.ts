/**
 * The route planner: sketch a path, pin actions to it, watch the ghost drive it, then drive it.
 * Holds the plan and its rules of use. It works in world coordinates and knows nothing of the screen.
 */
import type { EventBus, MissingPin, PinKind, PlannerPhase, PlannerView, PlanPin } from '../events.ts'
import type { DriverSample } from '../rules/OregonRulesEngine.ts'
import type { RoadNetwork } from '../world/laneGraph.ts'
import { PlanGrader } from './PlanGrader.ts'
import {
  BEHIND_LINE, BEHIND_WALK, controlNear, judgePin, missingPins, planFromSketch, signalUntil, type PlannedPath, type Placed, type Spot,
} from './planPath.ts'
import type { PlannedAction, TextbookDriverAI } from './TextbookDriverAI.ts'

/** Shorter strokes are taps. */
const MIN_STROKE = 8
const STROKE_STEP = 1
/** Stop and yield pins settle onto a line this close. */
const LINE_SNAP = 4
/** Pulled this far off the ribbon, a pin comes off. */
const PULL_OFF = 14
/** Half the width of any car, near enough for picking it with a finger. */
const CAR_HALF_WIDTH = 0.95
/** A plan still fits if the car has moved less than this since it was drawn. */
const SAME_PLACE = 3

const NAMES: Record<PinKind, string> = {
  signalLeft: 'Signal Left', signalRight: 'Signal Right', fullStop: 'Full Stop', yield: 'Yield', mirrors: 'Check Mirrors', bikeLane: 'Check Bike Lane',
}
const ALL_PINS = Object.keys(NAMES) as PinKind[]

/** What a lesson asks for: a route to `goal`, planned with only some of the pins. */
export interface LessonPlan {
  goal: Spot
  chips: readonly PinKind[]
  /** What to do once the route is drawn. */
  hint: string
}
const DRAW = 'Draw your route: drag from your car through the intersection.'
const LESSON_DRAW = 'Drag map to look around · Click your car to draw your path'
const DRAG_NOW = 'Now drag from your car to the flag.'
const PINS = 'Now add pins: tap an action below, then tap your path. Or drag it there.'
const OFF_PLAN = 'You have left your planned route. Follow the line back, or press P to plan again.'

export class SketchPlanner {
  path: PlannedPath | null = null
  /** The pen stroke being drawn. */
  readonly stroke: Spot[] = []
  phase: PlannerPhase = 'off'
  private bus: EventBus
  private network: RoadNetwork
  private ghost: TextbookDriverAI
  private carLength: number
  private pins: PlanPin[] = []
  private armed: PinKind | null = null
  private selected: PlanPin | null = null
  private action: 'draw' | 'pin' | null = null
  private pulled = false
  /** In a lesson, the car was tapped, so the next stroke may start anywhere. */
  private penReady = false
  private car: Placed = { x: 0, y: 0, z: 0, heading: 0 }
  private origin: Placed | null = null
  private tip = DRAW
  private grader: PlanGrader | null = null
  private warned = false
  private nextId = 1
  private lesson: LessonPlan | null = null
  private spot = { x: 0, y: 0, z: 0, heading: 0 }

  constructor(bus: EventBus, network: RoadNetwork, ghost: TextbookDriverAI, carLength: number) {
    this.bus = bus
    this.network = network
    this.ghost = ghost
    this.carLength = carLength
    bus.on('demoChanged', (active) => {
      if (!active && this.phase === 'preview') this.previewEnded()
    })
  }

  /** True while planning has the screen and driving is paused. */
  get open(): boolean {
    return this.phase === 'planning' || this.phase === 'preview' || this.phase === 'running'
  }

  /** Opens the planner, keeping the last plan if the car has not left its start. */
  start(car: Placed, lesson: LessonPlan | null = null): void {
    this.car = { x: car.x, y: car.y, z: car.z, heading: car.heading }
    this.grader = null
    this.phase = 'planning'
    if (lesson !== this.lesson) this.erase()
    this.lesson = lesson
    if (!this.origin || Math.hypot(car.x - this.origin.x, car.z - this.origin.z) > SAME_PLACE) this.erase()
    for (const pin of this.pins) this.judge(pin)
    for (const pin of this.pins) pin.lit = false
    this.tip = this.path ? this.pinTip : this.drawTip
    this.changed()
  }

  /** Hands a lesson the plan to play out. Null if there is no route yet. */
  run(): { path: PlannedPath; pins: readonly PlanPin[] } | null {
    if (this.phase !== 'planning' || !this.path) return null
    this.cancel()
    this.armed = this.selected = null
    for (const pin of this.pins) pin.lit = false
    this.phase = 'running'
    this.changed()
    return { path: this.path, pins: this.pins }
  }

  /** Shows a pin as carried out. */
  light(id: number): void {
    const pin = this.pins.find((p) => p.id === id)
    if (!pin) return
    pin.lit = true
    this.changed()
  }

  say(tip: string): void {
    this.tip = tip
    this.changed()
  }

  private get pinTip(): string {
    return this.lesson?.hint ?? PINS
  }

  private get drawTip(): string {
    return this.lesson ? LESSON_DRAW : DRAW
  }

  /** Back to ordinary driving with nothing on the road. */
  close(): void {
    if (this.phase === 'off') return
    this.phase = 'off'
    this.cancel()
    this.armed = null
    this.grader = null
    this.ghost.stop()
    this.changed()
  }

  /** For when the car is moved somewhere else. */
  forget(): void {
    this.lesson = null
    this.erase()
    this.close()
  }

  clear(): void {
    if (this.phase !== 'planning') return
    this.erase()
    this.tip = this.drawTip
    this.changed()
  }

  arm(kind: PinKind): void {
    if (this.phase !== 'planning') return
    if (!this.path) {
      this.tip = 'Draw your route first, then add pins to it.'
    } else {
      this.armed = this.armed === kind ? null : kind
      this.penReady = false
      this.tip = this.armed ? 'Now tap your path where you want it.' : this.pinTip
    }
    this.changed()
  }

  removeSelected(): void {
    if (this.phase !== 'planning' || !this.selected) return
    this.pins = this.pins.filter((p) => p !== this.selected)
    this.selected = null
    this.rejudge()
    this.tip = this.pinTip
    this.changed()
  }

  // -- pointer, in world meters; `reach` is how close counts as touching

  /** Meters from the car's body to a point. Zero on the car. */
  fromCar(p: Spot): number {
    const { x, z, heading } = this.car
    const [sin, cos] = [Math.sin(heading), Math.cos(heading)]
    const along = Math.abs((p.x - x) * sin + (p.z - z) * cos) - this.carLength / 2
    const across = Math.abs((p.x - x) * cos - (p.z - z) * sin) - CAR_HALF_WIDTH
    return Math.hypot(Math.max(0, along), Math.max(0, across))
  }

  /** True if this took hold of a pin or the pen. In a lesson, only the car starts a route. */
  press(p: Spot, reach: number): boolean {
    if (this.phase !== 'planning') return false
    this.pulled = false
    if (this.path && this.armed) {
      if (!this.place(this.armed, p, Math.max(6, reach))) {
        this.tip = 'Tap right on your path to place the pin.'
        this.changed()
        return false
      }
      return true
    }
    const fromCar = this.lesson ? this.fromCar(p) : Infinity
    let nearest = Math.min(reach, fromCar)
    let grabbed: PlanPin | null = null
    for (const pin of this.pins) {
      const distance = Math.hypot(pin.x - p.x, pin.z - p.z)
      if (distance > nearest) continue
      nearest = distance
      grabbed = pin
    }
    this.selected = grabbed
    if (grabbed) {
      this.action = 'pin'
      this.tip = grabbed.note
    } else if (this.lesson && fromCar > reach && !this.penReady) {
      this.changed()
      return false
    } else {
      this.action = 'draw'
      this.stroke.length = 0
      // A stroke begun elsewhere still sets off from the car.
      if (this.lesson && fromCar > reach) this.stroke.push({ x: this.car.x, z: this.car.z })
      this.stroke.push({ x: p.x, z: p.z })
      if (this.lesson) this.tip = DRAG_NOW
    }
    this.changed()
    return true
  }

  drag(p: Spot): void {
    if (this.action === 'draw') {
      const last = this.stroke[this.stroke.length - 1]
      if (Math.hypot(p.x - last.x, p.z - last.z) < STROKE_STEP) return
      this.stroke.push({ x: p.x, z: p.z })
      this.changed()
    } else if (this.action === 'pin' && this.path && this.selected) {
      const near = this.path.nearest(p.x, p.z)
      this.pulled = near.distance > PULL_OFF
      if (this.pulled) this.tip = 'Let go to remove this pin.'
      else this.move(this.selected, near.s)
      this.changed()
    }
  }

  release(): void {
    const { action } = this
    this.action = null
    if (action === 'pin' && this.pulled) this.removeSelected()
    if (action !== 'draw') return
    const stroke = this.stroke.splice(0)
    const length = stroke.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - stroke[i - 1].x, p.z - stroke[i - 1].z) : 0), 0)
    this.penReady = false
    if (length >= MIN_STROKE) {
      const match = planFromSketch(this.network, stroke, this.car)
      if (match.ok && this.lesson && match.path.nearest(this.lesson.goal.x, this.lesson.goal.z).distance > 7) {
        this.tip = 'This lesson goes to the flag. Draw all the way there.'
      } else if (match.ok) {
        this.erase()
        this.path = match.path
        this.origin = this.car
        const lane = match.path.targets.find((t) => t.kind === 'lane')
        this.tip = lane ? `This route moves into the ${lane.side} lane first, so signal ${lane.side} early. ${this.pinTip}` : this.pinTip
      } else this.tip = match.reason
    } else if (this.lesson) {
      this.penReady = true
      this.tip = DRAG_NOW
    } else if (this.path) this.tip = this.pinTip
    this.changed()
  }

  /** Drops a stroke in progress, for example when a second finger starts to move the camera. */
  cancel(): void {
    this.action = null
    this.stroke.length = 0
    this.changed()
  }

  /** Puts a new pin on the ribbon and picks it up. False if the point is not near the ribbon. */
  place(kind: PinKind, p: Spot, reach: number): boolean {
    if (this.phase !== 'planning' || !this.path) return false
    const near = this.path.nearest(p.x, p.z)
    if (near.distance > reach) return false
    const pin: PlanPin = { id: this.nextId++, kind, s: 0, x: 0, y: 0, z: 0, heading: 0, tier: null, label: '', note: '', lit: false }
    this.pins.push(pin)
    this.armed = null
    this.selected = pin
    this.action = 'pin'
    this.move(pin, near.s)
    this.changed()
    return true
  }

  // -- the ghost

  togglePreview(): void {
    if (this.phase === 'preview') {
      this.ghost.stop()
      return
    }
    const { path } = this
    if (this.phase !== 'planning' || !path) return
    this.cancel()
    this.phase = 'preview'
    this.armed = this.selected = null
    for (const pin of this.pins) pin.lit = false
    this.tip = this.missingTip() || 'Each pin lights up as the ghost carries it out.'
    this.ghost.startPlan(path, this.pins.map((pin): PlannedAction => {
      const side = pin.kind === 'signalLeft' ? 'left' : pin.kind === 'signalRight' ? 'right' : null
      return {
        id: pin.id,
        s: pin.s,
        signal: side ? { side, until: signalUntil(path, side, pin.s) } : undefined,
        // At a line the ghost already knows what to do.
        stop: pin.kind === 'fullStop' && !controlNear(path, pin.s, 8),
      }
    }), (id) => {
      const pin = this.pins.find((p) => p.id === id)
      if (!pin) return
      pin.lit = true
      this.changed()
    })
    this.changed()
  }

  private previewEnded(): void {
    this.phase = 'planning'
    this.tip = this.missingTip() || 'Looks good? Press Drive Plan. Or move a pin and preview it again.'
    this.changed()
  }

  /** Names of the pins the plan still needs. */
  get missingNames(): string[] {
    return [...new Set(this.missing().map(({ kind }) => NAMES[kind]))]
  }

  /** Names of these pins, less those already on the ribbon. A full stop is as good as a yield. */
  lacking(kinds: readonly PinKind[]): string[] {
    return kinds.filter((kind) => !this.pins.some((p) => p.kind === kind || (kind === 'yield' && p.kind === 'fullStop'))).map((kind) => NAMES[kind])
  }

  private missingTip(): string {
    const names = this.missingNames
    return names.length ? `Your plan still needs: ${names.join(', ')}. Look for the amber “?” on your path.` : ''
  }

  // -- driving it

  /** Starts grading. False if there is no route yet. */
  drive(): boolean {
    if (!this.open || !this.path) return false
    if (this.phase === 'preview') this.ghost.stop()
    this.cancel()
    for (const pin of this.pins) {
      pin.lit = false
      pin.tier = null
    }
    this.armed = this.selected = null
    this.warned = false
    this.grader = new PlanGrader(this.path, this.pins, this.carLength, (step) => {
      this.bus.emit('planStep', step)
      this.changed()
    })
    this.phase = 'driving'
    this.changed()
    this.bus.emit('coach', 'Your plan is on the road. Drive it when you are ready.')
    return true
  }

  /** Call once per physics step while driving. */
  step(car: DriverSample, glancing: boolean, time: number): void {
    const { grader } = this
    if (!grader) return
    grader.step(car, glancing, time)
    if (grader.offPlan && !this.warned) this.bus.emit('coach', OFF_PLAN)
    this.warned = grader.offPlan
    if (grader.lost) this.close()
    else if (grader.finished) {
      const { average } = grader
      this.close()
      this.bus.emit('coach', average === null ? 'You finished your planned route. Next time, add some pins to be graded on.'
        : `You finished your plan with ${Math.round(average)} percent.${average >= 90 ? ' Beautifully done!' : ' Plan it again and beat that!'}`)
    }
  }

  rewind(): void {
    if (!this.grader) return
    this.grader.rewind()
    this.changed()
  }

  // -- inside

  private erase(): void {
    this.path = null
    this.origin = null
    this.pins = []
    this.armed = this.selected = null
    this.penReady = false
    this.stroke.length = 0
  }

  private move(pin: PlanPin, s: number): void {
    const path = this.path!
    if (pin.kind === 'fullStop' || pin.kind === 'yield') {
      const line = controlNear(path, s, LINE_SNAP + BEHIND_LINE)
      if (line && Math.abs(line.s - BEHIND_LINE - s) < LINE_SNAP) s = line.s - BEHIND_LINE
      const walk = line ? undefined : path.marks.find((m) => m.kind === 'walk' && Math.abs(m.s - BEHIND_WALK - s) < LINE_SNAP)
      if (walk) s = walk.s - BEHIND_WALK
    }
    // The bumper starts this far along already.
    pin.s = Math.max(this.carLength / 2 + 1, Math.min(path.end - 1, s))
    path.sample(pin.s, this.spot)
    Object.assign(pin, this.spot)
    this.rejudge()
    this.tip = pin.note
  }

  private judge(pin: PlanPin): void {
    Object.assign(pin, judgePin(this.path!, pin.kind, pin.s, this.pins))
  }

  /** Pins affect one another: a mirror check is judged by what follows it. */
  private rejudge(): void {
    for (const pin of this.pins) this.judge(pin)
  }

  private missing(): MissingPin[] {
    if (!this.path) return []
    return missingPins(this.path, this.pins).map(({ kind, s }) => {
      this.path!.sample(s, this.spot)
      return { kind, x: this.spot.x, y: this.spot.y, z: this.spot.z }
    })
  }

  private changed(): void {
    const view: PlannerView = {
      phase: this.phase,
      hasRoute: !!this.path,
      armed: this.armed,
      selected: this.selected?.id ?? null,
      pins: this.pins,
      // Before the first pin, a road full of question marks would only confuse.
      missing: this.phase === 'preview' || (this.phase === 'planning' && this.pins.length && !this.lesson) ? this.missing() : [],
      tip: this.tip,
      chips: this.lesson?.chips ?? ALL_PINS,
      lesson: !!this.lesson,
    }
    this.bus.emit('plannerChanged', view)
  }
}
