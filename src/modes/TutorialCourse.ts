/**
 * The intersection course. Each lesson runs in three steps: plan it from above with traffic paused, start
 * traffic and choose the moment to go, then see how it went. Knows nothing of the screen or Three.js.
 */
import { EventBus, type ScoreEvent, type ScoreTier } from '../events.ts'
import { PHYSICS_DT, type VehicleState } from '../physics/VehiclePhysics.ts'
import type { VehicleConfig } from '../physics/vehicles.ts'
import { OregonRulesEngine } from '../rules/OregonRulesEngine.ts'
import type { PedestrianManager } from '../world/PedestrianManager.ts'
import type { Movement, Obstacle, TrafficManager } from '../world/TrafficManager.ts'
import { clockFor, LESSONS, sceneFor, type Lesson, type Scene } from './lessons.ts'
import type { PlannedPath, Spot } from './planPath.ts'
import { signalUntil } from './planPath.ts'
import type { LessonPlan, SketchPlanner } from './SketchPlanner.ts'
import { TextbookDriverAI, type PlannedAction } from './TextbookDriverAI.ts'

export type CoursePhase = 'off' | 'menu' | 'loading' | 'planning' | 'running' | 'card'

export interface LessonCard {
  passed: boolean
  /** Passed with nothing less than Gold. */
  gold: boolean
  title: string
  /** One sentence on the timing. */
  timing: string
  lines: { tier: ScoreTier; title: string; note: string; citation: string }[]
  lesson: string
  spotted: number
  hazards: number
  /** The next lesson, if there is one and it is unlocked. */
  next: number | null
  /** Said when this result opened Tier 2. */
  unlocked: boolean
}

export interface CourseView {
  phase: CoursePhase
  lessons: { id: number; tier: 1 | 2; title: string; place: string; passed: boolean; locked: boolean }[]
  current: { id: number; tier: 1 | 2; title: string; place: string; goal: string; law: string } | null
  canGo: boolean
  waiting: boolean
  paused: boolean
  card: LessonCard | null
}

/** Rings to draw on the road. */
export interface HazardMark {
  tag: string
  x: number
  y: number
  z: number
  found: boolean
}

/** What the course needs done to the world around it. */
export interface CourseHost {
  ready(x: number, z: number): boolean
  /** Puts the car somewhere at rest, and clears its scores in progress. */
  move(x: number, y: number, z: number, heading: number): void
  /**
   * Lifts the camera to the closest view that centers and shows every spot, with `yaw` up the screen if that
   * fits well. Hazards only decide which side to look from.
   */
  frame(spots: readonly Spot[], y: number, yaw: number, hazards: readonly Spot[]): void
  /** Seats the learner in the car, with the main clock at `time`. */
  seat(time: number): void
  /** The main signal clock. */
  now(): number
  /** Shows the car where the lesson's driver has it. */
  show(state: VehicleState): void
}

const SAVE_KEY = 'bend-sim.course'
const MAX_SECONDS = 150
/** In cockpit view, ordinary traffic comes back after this long. */
const SCENE_SECONDS = 45
/** The run ends this long after something goes wrong, before anyone could touch. */
const AFTER_MISTAKE = 1.2
/** Clear space, in meters, below which the run is stopped. */
const TOO_CLOSE = 0.7

export class TutorialCourse {
  phase: CoursePhase = 'off'
  readonly hazards: HazardMark[] = []
  goal: Scene['goal'] | null = null
  /** Seconds on the lesson's own signal clock. */
  time = 0
  private onChange: (view: CourseView) => void
  private traffic: TrafficManager
  private pedestrians: PedestrianManager
  private planner: SketchPlanner
  private host: CourseHost
  private driver: TextbookDriverAI
  private rules: OregonRulesEngine
  private bus = new EventBus()
  private lesson: Lesson | null = null
  private scene: Scene | null = null
  private plan: LessonPlan | null = null
  private passed: Set<number>
  private spotted = new Set<string>()
  private scores: ScoreEvent[] = []
  private path: PlannedPath | null = null
  private began = 0
  private endAt = Infinity
  private close = false
  private steps = 0
  private crossed = new Set<number>()
  private gap: { seconds: number; movement: Movement } | null = null
  private card: LessonCard | null = null
  private shownState = ''
  private car: Obstacle
  private config: VehicleConfig

  constructor(config: VehicleConfig, traffic: TrafficManager, pedestrians: PedestrianManager, planner: SketchPlanner,
    host: CourseHost, onChange: (view: CourseView) => void) {
    this.config = config
    this.traffic = traffic
    this.pedestrians = pedestrians
    this.planner = planner
    this.host = host
    this.onChange = onChange
    this.driver = new TextbookDriverAI(this.bus, config, {
      conflict: () => false, crossingBusy: () => false, get vehicles() { return traffic.vehicles },
    })
    this.rules = new OregonRulesEngine(this.bus, config.length, traffic, pedestrians)
    this.bus.on('score', (score) => this.scores.push(score))
    this.car = { x: 0, z: 0, heading: 0, speed: 0, length: config.length, width: config.width }
    this.passed = new Set(load())
  }

  get active(): boolean {
    return this.phase !== 'off'
  }

  /** The lesson's car, and how far along its plan it is. */
  get at(): { along: number; x: number; z: number; heading: number } {
    const { x, z, heading } = this.car
    return { along: this.driver.along, x, z, heading }
  }

  loadRoads(tiles: Parameters<OregonRulesEngine['loadRoads']>[0]): void {
    this.rules.loadRoads(tiles)
  }

  /** The plan being driven, or null if none is. */
  get route(): PlannedPath | null {
    return this.phase === 'running' ? this.path : null
  }

  /** A lesson has the streets, with its own signal clock. */
  get live(): boolean {
    return this.phase === 'planning' || this.phase === 'running' || this.phase === 'card'
  }

  /** The car is standing at a pin, waiting for the learner to say GO. */
  get waiting(): boolean {
    return this.phase === 'running' && this.driver.waiting
  }

  openMenu(): void {
    this.leaveScene()
    this.to('menu')
  }

  /** Leaves the course altogether. */
  exit(): void {
    if (!this.active) return
    this.leaveScene()
    this.to('off')
  }

  isLocked(id: number): boolean {
    const lesson = LESSONS.find((l) => l.id === id)
    return !lesson || (lesson.tier === 2 && LESSONS.some((l) => l.tier === 1 && !this.passed.has(l.id)))
  }

  markPassed(id: number): void {
    if (this.passed.has(id)) return
    this.passed.add(id)
    save([...this.passed])
  }

  start(id: number): void {
    const lesson = LESSONS.find((l) => l.id === id)
    if (!lesson || this.isLocked(id)) return
    this.leaveScene()
    this.lesson = lesson
    this.spotted.clear()
    this.to('loading')
    // The map loads around the car, so it is parked in its lane from the first frame.
    const { x, z, heading } = lesson.start
    this.host.move(x, 0, z, heading)
    this.arrive()
  }

  /** Waits for the map to load. Call every frame. */
  update(): void {
    if (this.phase === 'loading') this.arrive()
    if (this.phase === 'planning' || this.phase === 'running') this.followHazards()
  }

  /** Tries the same lesson again, keeping the plan so it can be improved. */
  retry(): void {
    if (this.phase === 'card' || this.phase === 'running') this.setUp()
  }

  next(): void {
    if (this.card?.next) this.start(this.card.next)
  }

  /** Traffic starts moving, and the car sets off on the plan. */
  startTraffic(): void {
    if (this.phase !== 'planning' || !this.lesson) return
    const plan = this.planner.run()
    if (!plan) {
      this.planner.say('Draw your route to the flag first.')
      return
    }
    this.path = plan.path
    this.stage(0)
    this.scores = []
    this.crossed.clear()
    this.gap = null
    this.close = false
    this.endAt = Infinity
    this.steps = 0
    this.driver.startLesson(plan.path, plan.pins.map((pin): PlannedAction => {
      const side = pin.kind === 'signalLeft' ? 'left' : pin.kind === 'signalRight' ? 'right' : null
      return {
        id: pin.id, s: pin.s, signal: side ? { side, until: signalUntil(plan.path, side, pin.s) } : undefined,
        gate: pin.kind === 'fullStop' ? 'stop' : pin.kind === 'yield' || pin.kind === 'bikeLane' ? 'yield' : undefined,
      }
    }), (pin) => this.planner.light(pin))
    this.planner.say(this.lesson.watch)
    this.to('running')
  }

  go(): void {
    if (this.phase !== 'running') return
    this.driver.go()
    this.refresh()
  }

  /** Tier 2 only: holds the car wherever it is. */
  pause(): void {
    if (this.phase !== 'running' || this.lesson?.tier !== 2) return
    this.driver.paused = !this.driver.paused
    this.refresh()
  }

  /** Marks a hazard as spotted. True if there was one there. */
  spot(p: Spot, reach: number): boolean {
    if (this.phase !== 'planning' && this.phase !== 'running') return false
    const mark = this.hazards.find((h) => !h.found && Math.hypot(h.x - p.x, h.z - p.z) < Math.max(reach, 3.5))
    if (!mark) return false
    mark.found = true
    this.spotted.add(mark.tag)
    this.planner.say(this.lesson!.hazards.find((h) => h.tag === mark.tag)!.why)
    return true
  }

  /** The same scene again, live, from the driver's seat. */
  driveIt(): void {
    const { lesson, scene } = this
    if (!lesson || !scene || this.phase !== 'card') return
    this.planner.forget()
    this.host.move(scene.start.x, scene.start.y, scene.start.z, scene.start.heading)
    const time = this.people(lesson, this.host.now(), scene.start, SCENE_SECONDS)
    this.clearScene()
    this.to('off')
    this.host.seat(time)
  }

  /** Advances the live part of a lesson by one physics step. */
  step(): void {
    const { path, lesson } = this
    if (this.phase !== 'running' || !path || !lesson) return
    this.time += PHYSICS_DT
    this.driver.step(this.time, this.car)
    const { state } = this.driver.physics
    Object.assign(this.car, { x: state.x, z: state.z, heading: state.heading, speed: state.speed })
    this.host.show(state)
    this.timeGap(path)
    this.rules.step(state, PHYSICS_DT)
    if (++this.steps % 2 === 0) {
      this.traffic.step(2 * PHYSICS_DT, this.time, this.car)
      this.pedestrians.step(2 * PHYSICS_DT, this.time, this.car, this.traffic.vehicles)
      this.watchSpace()
    }
    if (this.endAt === Infinity && this.scores.some((s) => s.tier === 'red' && s.rule !== 'turnSignal')) this.endAt = this.time + AFTER_MISTAKE
    if (this.close || !this.driver.active || this.time >= this.endAt || this.time - this.began > MAX_SECONDS) this.finish()
    else this.refresh()
  }

  // -- inside

  private arrive(): void {
    const { start } = this.lesson!
    if (!this.host.ready(start.x, start.z)) return
    const scene = sceneFor(this.traffic.network, this.lesson!)
    if (!scene) return
    this.scene = scene
    const { goal } = scene
    this.goal = goal
    this.plan = { goal, chips: this.lesson!.chips, hint: this.lesson!.hint }
    this.setUp()
  }

  /** Everyone back to the start, with traffic paused. */
  private setUp(): void {
    const { scene, lesson } = this
    if (!scene || !lesson) return
    const { start, goal, spots } = scene
    this.driver.stop()
    this.planner.close()
    this.host.move(start.x, start.y, start.z, start.heading)
    this.stage(0)
    this.card = null
    this.planner.start(start, this.plan)
    this.hazards.length = 0
    for (const { tag } of lesson.hazards) this.hazards.push({ tag, x: 0, y: 0, z: 0, found: this.spotted.has(tag) })
    this.followHazards()
    this.host.frame(spots, start.y, lesson.tier === 1 ? start.heading : Math.atan2(goal.x - start.x, goal.z - start.z), this.hazards.filter((h) => h.y > -50))
    this.to('planning')
  }

  private stage(from: number): void {
    const lesson = this.lesson!
    this.time = this.began = this.people(lesson, from, this.scene!.start)
    this.rules.restart(this.time)
  }

  /** Puts everyone in place, and returns the clock time that goes with it. */
  private people(lesson: Lesson, from: number, { x, z, heading }: Spot & { heading: number }, seconds = Infinity): number {
    let time = clockFor(this.traffic.network, lesson, from)
    Object.assign(this.car, { x, z, heading, speed: 0 })
    this.traffic.stage([...lesson.cars], time, time + seconds)
    this.pedestrians.stage(lesson.walkers, time + seconds)
    for (let i = 0; i < (lesson.roll ?? 0) / PHYSICS_DT / 2; i++) {
      time += 2 * PHYSICS_DT
      this.traffic.step(2 * PHYSICS_DT, time, this.car)
    }
    return time
  }

  private followHazards(): void {
    for (const mark of this.hazards) {
      const body = this.traffic.vehicles.find((v) => v.tag === mark.tag) ?? this.pedestrians.people.find((p) => p.tag === mark.tag)
      // Gone: out of sight below the road.
      mark.y = body ? body.y : -100
      if (!body) continue
      mark.x = body.x
      mark.z = body.z
    }
  }

  /** Notes the gap taken as the car goes over each line where it had to judge one. */
  private timeGap(path: PlannedPath): void {
    const { state } = this.driver.physics
    const front = this.driver.along + this.config.length / 2
    for (let i = 0; i < path.marks.length; i++) {
      const mark = path.marks[i]
      if (mark.kind !== 'control' || front < mark.s || front > mark.s + 3 || this.crossed.has(i) || state.speed < 0.3) continue
      this.crossed.add(i)
      const { control, approach, plan } = mark.ref
      const movement: Movement | null = control.type === 'give_way' && control.roundabout ? 'enterRoundabout'
        : plan ? (mark.side === 'left' ? 'turnLeft' : null) : control.allWay ? null : 'cross'
      if (movement) this.gap = { seconds: this.traffic.gap(approach, movement), movement }
    }
  }

  /** Stops the lesson before anyone could touch. */
  private watchSpace(): void {
    const { x, z, heading, speed } = this.car
    if (Math.abs(speed) < 0.3) return
    const sin = Math.sin(heading)
    const cos = Math.cos(heading)
    const near = (px: number, pz: number, margin: number) => {
      const dx = px - x
      const dz = pz - z
      return Math.abs(dx * sin + dz * cos) < this.config.length / 2 + margin && Math.abs(dx * cos - dz * sin) < this.config.width / 2 + margin
    }
    for (const v of this.traffic.vehicles) {
      const half = v.length / 2 - v.width / 2
      for (const d of [-half, 0, half]) {
        if (near(v.x + Math.sin(v.heading) * d, v.z + Math.cos(v.heading) * d, v.width / 2 + TOO_CLOSE * 0.6)) this.close = true
      }
    }
    for (const p of this.pedestrians.crossing()) if (near(p.x, p.z, TOO_CLOSE)) this.close = true
  }

  private finish(): void {
    const lesson = this.lesson!
    const arrived = !this.close && this.endAt === Infinity && !this.driver.active
    const left = [...new Set([...this.planner.missingNames, ...this.planner.lacking(lesson.key)])]
    this.driver.stop()
    const lines = this.scores.map((s) => ({ tier: s.tier, title: s.title, note: s.message.replace(/^Tip: /, ''), citation: s.citation }))
    const bad = lines.some((l) => l.tier === 'red' || l.tier === 'yellow')
    if (this.close && !lines.some((l) => l.tier === 'red')) {
      lines.push({ tier: 'red', title: 'Too close', note: 'You went while someone was in the way. Wait until the whole path is clear.', citation: lesson.law })
    }
    if (left.length) {
      lines.push({ tier: 'yellow', title: `Left out: ${left.join(', ')}`, note: 'The car does only what you plan. Press Retry and add it.', citation: lesson.law })
    }
    const passed = arrived && !bad && !left.length
    const gold = passed && !lines.some((l) => l.tier !== 'gold')
    const locked = this.isLocked(6)
    if (passed) this.markPassed(lesson.id)
    const next = LESSONS.find((l) => l.id > lesson.id && !this.isLocked(l.id))
    this.card = {
      passed, gold, lines, timing: this.timing(arrived), lesson: lesson.lesson,
      title: passed ? (gold ? 'Oregon Gold!' : 'Passed!') : 'Almost! Here is what to change.',
      spotted: this.spotted.size, hazards: lesson.hazards.length,
      next: next?.id ?? null, unlocked: locked && !this.isLocked(6),
    }
    this.to('card')
  }

  private timing(arrived: boolean): string {
    if (!arrived && !this.close && this.endAt === Infinity) return 'Time ran out. When the way is clear, press GO!'
    const { gap } = this
    const need = gap?.movement === 'turnLeft' ? 5 : gap?.movement === 'enterRoundabout' ? 3.5 : 4.5
    if (!arrived && !(gap && gap.seconds < need)) return 'The way was not clear yet when you went.'
    if (!gap) return 'You went when it was your turn.'
    if (gap.seconds === Infinity) return 'You waited until nobody was coming.'
    const seconds = gap.seconds.toFixed(1)
    return gap.seconds >= need ? `You went with a ${seconds}-second gap. That is plenty of room.`
      : `You went with ${arrived ? 'just' : 'only'} a ${seconds}-second gap. Look for at least ${need} seconds.`
  }

  /** Puts the world back to ordinary traffic. */
  private leaveScene(): void {
    this.driver.stop()
    this.planner.forget()
    this.traffic.unstage()
    this.pedestrians.unstage()
    this.clearScene()
  }

  private clearScene(): void {
    this.hazards.length = 0
    this.goal = null
    this.scene = this.plan = this.lesson = this.path = this.card = null
  }

  private to(phase: CoursePhase): void {
    this.phase = phase
    this.shownState = ''
    this.refresh()
  }

  /** Tells the screen, but only when something it shows has changed. */
  private refresh(): void {
    const { canGo, waiting, paused } = this.driver
    const state = `${this.phase}${canGo}${waiting}${paused}`
    if (state === this.shownState) return
    this.shownState = state
    const { lesson } = this
    this.onChange({
      phase: this.phase, canGo, waiting, paused, card: this.card,
      lessons: LESSONS.map(({ id, tier, title, place }) => ({ id, tier, title, place, passed: this.passed.has(id), locked: this.isLocked(id) })),
      current: lesson && { id: lesson.id, tier: lesson.tier, title: lesson.title, place: lesson.place, goal: lesson.goal, law: lesson.law },
    })
  }
}

function load(): number[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((n) => typeof n === 'number') : []
  } catch {
    return []
  }
}

function save(passed: number[]): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(passed))
  } catch {
    // Storage can be blocked; progress then lasts until the page closes.
  }
}
