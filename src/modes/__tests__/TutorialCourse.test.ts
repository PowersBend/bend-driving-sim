import { describe, expect, it } from 'vitest'
import { EventBus, type PinKind } from '../../events.ts'
import { PHYSICS_DT } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { PedestrianManager } from '../../world/PedestrianManager.ts'
import { TrafficManager } from '../../world/TrafficManager.ts'
import { LESSONS, sceneFor } from '../lessons.ts'
import { BEHIND_WALK, type PlannedPath, type Spot } from '../planPath.ts'
import { SketchPlanner } from '../SketchPlanner.ts'
import { TextbookDriverAI } from '../TextbookDriverAI.ts'
import { TutorialCourse, type CourseView } from '../TutorialCourse.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

function setup() {
  const traffic = new TrafficManager()
  const pedestrians = new PedestrianManager()
  traffic.crossingBusy = (walk) => pedestrians.blocking(walk)
  traffic.loadRoads(tiles)
  pedestrians.loadRoads(tiles)
  const bus = new EventBus()
  const ghost = new TextbookDriverAI(bus, NORDIC_CX90, { conflict: () => false, vehicles: [], crossingBusy: () => false })
  const planner = new SketchPlanner(bus, traffic.network, ghost, NORDIC_CX90.length)
  const seen: { view: CourseView | null; closest: number } = { view: null, closest: Infinity }
  let mainScore = 0
  bus.on('score', () => mainScore++)
  const course = new TutorialCourse(NORDIC_CX90, traffic, pedestrians, planner, {
    ready: () => true, move: () => {}, frame: () => {}, seat: () => {}, now: () => 100, show: () => {},
  }, (view) => { seen.view = view })
  course.loadRoads(tiles)
  return { traffic, pedestrians, planner, course, seen, mainScores: () => mainScore }
}
type Kit = ReturnType<typeof setup>

/** Draws along the lesson's route. */
function draw({ planner, traffic }: Kit, id: number): PlannedPath {
  const lesson = LESSONS[id - 1]
  const { route } = sceneFor(traffic.network, lesson)!
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  const stroke: Spot[] = []
  for (let s = 0; s <= lesson.length; s += 3) {
    route.sample(s, spot)
    stroke.push({ x: spot.x, z: spot.z })
  }
  planner.press(stroke[0], 1)
  for (const p of stroke) planner.drag(p)
  planner.release()
  expect(planner.path, `lesson ${id} route`).not.toBeNull()
  return planner.path!
}

/** The pins a good student would drop. */
function pins(path: PlannedPath, skip: PinKind[] = []): [PinKind, number][] {
  const list: [PinKind, number][] = []
  for (const t of path.targets) {
    if (t.optional) continue
    const kind = t.side === 'left' ? 'signalLeft' : 'signalRight'
    list.push([kind, t.kind === 'exit' ? t.at - 9 : t.at - Math.min(34, t.room * 0.95)])
    if (t.kind === 'turn' && t.side === 'right') list.push(['bikeLane', t.at - 3])
  }
  for (const m of path.marks) {
    if (m.kind === 'control') {
      if (m.ref.control.type === 'stop') list.push(['fullStop', m.s - 1])
      else if (m.ref.control.type === 'give_way' || m.side === 'left') list.push(['yield', m.s - 1])
    } else if (m.kind === 'walk' && !path.marks.some((c) => c.kind === 'control' && Math.abs(c.s - m.s) < 25)) list.push(['yield', m.s - BEHIND_WALK])
  }
  return list.filter(([kind]) => !skip.includes(kind)).sort((a, b) => a[1] - b[1])
}

function drop({ planner }: Kit, path: PlannedPath, list: [PinKind, number][]): void {
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  for (const [kind, s] of list) {
    path.sample(s, spot)
    expect(planner.place(kind, spot, 6)).toBe(true)
    planner.release()
  }
}

/** Plays the live part. A student looks, then goes `patience` seconds after it is clear; with none, goes at once. */
function play(kit: Kit, path: PlannedPath, patience: number): void {
  const { course, seen, traffic, pedestrians } = kit
  course.startTraffic()
  expect(course.phase).toBe('running')
  let clear = 0
  while (course.phase === 'running') {
    course.step()
    if (!seen.view!.canGo) {
      clear = 0
      continue
    }
    const { along, x, z, heading } = course.at
    const front = along + NORDIC_CX90.length / 2
    const busy = path.marks.some((m) => {
      if (m.s < front - 1 || m.s > front + 26) return false
      if (m.kind === 'walk') return pedestrians.blocking(m.walk.id)
      if (m.kind !== 'control') return false
      if (m.ref.plan) return m.side === 'left' && (traffic.conflict(m.ref.approach, 'turnLeft') || traffic.gap(m.ref.approach, 'turnLeft') < 6)
      const movement = m.ref.control.roundabout ? 'enterRoundabout' : 'cross'
      return traffic.conflict(m.ref.approach, movement) || (movement === 'enterRoundabout' && traffic.gap(m.ref.approach, movement) < 5)
    }) || traffic.riderBeside({ x, z, heading })
    clear = busy ? 0 : clear + PHYSICS_DT
    if (!patience || (seen.view!.waiting && clear > patience)) course.go()
  }
}

function lessonWith(id: number, patience: number, skip: PinKind[] = []) {
  const kit = setup()
  if (id === 6) for (let i = 1; i <= 5; i++) kit.course.markPassed(i)
  kit.course.start(id)
  expect(kit.course.phase, `lesson ${id} loads`).toBe('planning')
  const path = draw(kit, id)
  drop(kit, path, pins(path, skip))
  play(kit, path, patience)
  return kit
}

describe('the lessons', () => {
  for (const { id, title } of LESSONS) {
    // Quick to react, and slow to.
    it.each([0.3, 1.5])(`${id} (${title}) is passed by going %f s after it is clear`, (patience) => {
      const { seen, mainScores } = lessonWith(id, patience)
      expect(seen.view!.card!.lines.filter((l) => l.tier !== 'gold' && l.tier !== 'green')).toEqual([])
      expect(seen.view!.card!.passed).toBe(true)
      // Practice never touches the learner's own average.
      expect(mainScores()).toBe(0)
    }, 30_000)
  }
  for (const id of [1, 2, 3, 4, 5]) {
    it(`${id} is failed by going too soon`, () => {
      expect(lessonWith(id, 0).seen.view!.card!.passed).toBe(false)
    })
  }
})

describe('the course', () => {
  it('explains a plan with something left out, and does not pass it', () => {
    const card = lessonWith(3, 0.3, ['signalLeft']).seen.view!.card!
    expect(card.passed).toBe(false)
    expect(card.lines.some((l) => /Left out: Signal Left/.test(l.title))).toBe(true)
    const bikes = lessonWith(2, 0.3, ['bikeLane']).seen.view!.card!
    expect(bikes.passed).toBe(false)
    expect(bikes.lines.some((l) => /Left out: Check Bike Lane/.test(l.title))).toBe(true)
  })

  it('keeps Tier 2 locked until all of Tier 1 is passed', () => {
    const { course } = setup()
    for (const id of [1, 2, 3, 4]) course.markPassed(id)
    course.start(6)
    expect(course.phase).toBe('off')
    course.markPassed(5)
    course.start(6)
    expect(course.phase).toBe('planning')
  })

  it('sets the same scene again on retry, keeping the plan', () => {
    const kit = lessonWith(4, 0)
    const { course, traffic, planner } = kit
    const { path } = planner
    course.retry()
    const first = traffic.vehicles.map((v) => [v.tag, v.x, v.z])
    expect(planner.path).toBe(path)
    course.startTraffic()
    for (let i = 0; i < 600; i++) course.step()
    course.retry()
    expect(traffic.vehicles.map((v) => [v.tag, v.x, v.z])).toEqual(first)
  })

  it('credits a hazard only where there is one', () => {
    const { course } = setup()
    course.start(1)
    const [hazard] = course.hazards
    expect(course.spot({ x: hazard.x + 40, z: hazard.z + 40 }, 3)).toBe(false)
    expect(course.spot(hazard, 3)).toBe(true)
    expect(course.spot(hazard, 3)).toBe(false)
  })
})
