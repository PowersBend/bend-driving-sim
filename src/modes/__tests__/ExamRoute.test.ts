import { describe, expect, it } from 'vitest'
import { EventBus, type ScoreEvent } from '../../events.ts'
import { PHYSICS_DT } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import { OregonRulesEngine } from '../../rules/OregonRulesEngine.ts'
import { RoadNetwork } from '../../world/laneGraph.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { PedestrianManager } from '../../world/PedestrianManager.ts'
import { TrafficManager } from '../../world/TrafficManager.ts'
import manifest from '../../../public/tiles/manifest.json'
import { ExamRoute, planExam, type ReportCard } from '../ExamRoute.ts'
import { TextbookDriverAI } from '../TextbookDriverAI.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))
const network = new RoadNetwork()
network.load(tiles)
const [x, y, z] = manifest.spawn.position
const start = { x, y, z, heading: manifest.spawn.heading }

function seeded(seed: number) {
  let n = seed
  return () => (n = (n * 16807) % 2147483647) / 2147483647
}

describe('the exam route', () => {
  it('passes every required maneuver', () => {
    const { path, steps } = planExam(network, start)!
    const controls = path.marks.flatMap((m) => (m.kind === 'control' ? [m] : []))
    expect(controls.some((m) => m.ref.control.type === 'stop')).toBe(true)
    expect(controls.filter((m) => m.ref.plan).length).toBeGreaterThan(2)
    expect(controls.some((m) => m.side === 'left' && m.ref.approach.leftTurn?.signal === 'flashing_yellow_arrow')).toBe(true)
    expect(steps.some((s) => s.kind === 'roundabout' && s.exit >= 2)).toBe(true)
    expect(steps[steps.length - 1].kind).toBe('arrive')
    expect(path.end).toBeGreaterThan(2000)
    expect(path.end).toBeLessThan(7000)
  })

  it('finds its way back after a wrong turn, without repeating what is done', () => {
    const { path } = planExam(network, start)!
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    path.sample(path.end - 900, spot)
    const again = planExam(network, spot, 2)!
    expect(again.path.end).toBeLessThan(1600)
  })

  it('is passed by the textbook driver in traffic, and a mistake can be replayed', async () => {
    const bus = new EventBus()
    const traffic = new TrafficManager(seeded(11))
    const walkers = new PedestrianManager(seeded(5))
    traffic.crossingBusy = (walk) => walkers.blocking(walk)
    traffic.loadRoads(tiles)
    walkers.loadRoads(tiles)
    const rules = new OregonRulesEngine(bus, NORDIC_CX90.length, traffic, walkers)
    rules.loadRoads(tiles)
    const driver = new TextbookDriverAI(new EventBus(), NORDIC_CX90, {
      conflict: (a, m) => traffic.conflict(a, m), crossingBusy: (walk) => walkers.blocking(walk),
      riderBeside: (car) => traffic.riderBeside(car), get vehicles() { return traffic.vehicles },
    })
    const scores: ScoreEvent[] = []
    bus.on('score', (score) => scores.push(score))
    let report: ReportCard | null = null
    bus.on('reportReady', (card) => { report = card })
    const exam = new ExamRoute(bus, async () => tiles)
    expect(await exam.start('exam', start)).toBe(true)
    const { path } = exam.exam!
    driver.startOn(path, path.end)
    const { state } = driver.physics
    const car = { x: 0, z: 0, heading: 0, speed: 0, length: NORDIC_CX90.length, width: NORDIC_CX90.width }
    let missed = false
    for (let i = 0; exam.phase === 'driving' && rules.time < 1500; i++) {
      driver.step(rules.time, car)
      rules.step(state, PHYSICS_DT)
      Object.assign(car, { x: state.x, z: state.z, heading: state.heading, speed: state.speed })
      exam.step(state, rules.time)
      if (i % 2) {
        traffic.step(2 * PHYSICS_DT, rules.time, car)
        walkers.step(2 * PHYSICS_DT, rules.time, car, traffic.vehicles)
      }
      if (!missed && exam.s > 1000) {
        missed = true
        // One slip, made up here, to have something to replay.
        bus.emit('score', { ...scores[0], rule: 'stopSign', tier: 'red', percent: 0, title: 'Missed the stop' })
      }
    }
    expect(report).not.toBeNull()
    const card = report! as ReportCard
    expect(card.complete).toBe(true)
    expect(card.misses.map((m) => m.title)).toEqual(['Missed the stop'])
    expect(card.categories.every((c) => c.count > 0)).toBe(true)
    expect(card.passed).toBe(false)

    const again = exam.replay(0)!
    expect(card.misses[0].replay).toBe(true)
    driver.startOn(again.path, again.finish)
    for (let i = 0; driver.active && i < 120 * 120; i++) driver.step(i * PHYSICS_DT, car)
    expect(driver.active).toBe(false)
    exam.endReplay()
    expect(exam.phase).toBe('report')
  }, 60_000)
})
