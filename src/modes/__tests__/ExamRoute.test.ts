import { describe, expect, it } from 'vitest'
import { EventBus, type ScoreEvent } from '../../events.ts'
import { PHYSICS_DT } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import { OregonRulesEngine } from '../../rules/OregonRulesEngine.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { PedestrianManager } from '../../world/PedestrianManager.ts'
import { leftLight, throughLight } from '../../world/signalPhases.ts'
import { TrafficManager } from '../../world/TrafficManager.ts'
import { ExamRoute, planExam, type ReportCard } from '../ExamRoute.ts'
import { MISSIONS } from '../missions.ts'
import { TextbookDriverAI } from '../TextbookDriverAI.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

function seeded(seed: number) {
  let n = seed
  return () => (n = (n * 16807) % 2147483647) / 2147483647
}

/** A mission in live traffic, with the textbook driver at the wheel. */
async function setUp(id: number) {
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
  const cards: ReportCard[] = []
  bus.on('reportReady', (card) => cards.push(card))
  const extras: string[] = []
  const exam = new ExamRoute(bus, async () => tiles, {
    now: () => rules.time,
    place: (_spot, clock) => rules.skipTo(clock),
    cross: (walk) => {
      extras.push('walker')
      walkers.cross(walk)
    },
    send: (vehicle) => {
      extras.push('rider')
      traffic.send(vehicle)
    },
  })
  expect(await exam.start(id)).toBe(true)
  const path = exam.exam!.path
  driver.startOn(path, path.end)
  const car = { x: 0, z: 0, heading: 0, speed: 0, length: NORDIC_CX90.length, width: NORDIC_CX90.width }
  const began = rules.time
  const drive = (each: () => void = () => {}) => {
    const { state } = driver.physics
    for (let i = 0; exam.phase === 'driving' && rules.time < began + 900; i++) {
      driver.step(rules.time, car)
      rules.step(state, PHYSICS_DT)
      Object.assign(car, { x: state.x, z: state.z, heading: state.heading, speed: state.speed })
      exam.step(state, rules.time)
      if (i % 2) {
        traffic.step(2 * PHYSICS_DT, rules.time, car)
        walkers.step(2 * PHYSICS_DT, rules.time, car, traffic.vehicles)
      }
      each()
    }
    return rules.time - began
  }
  return { bus, exam, path, driver, car, scores, cards, extras, rules, drive }
}

describe('the five missions', () => {
  it.each(MISSIONS.map((m) => [m.title, m] as const))('%s is short, and the textbook driver passes it in traffic', async (_title, mission) => {
    const { drive, cards, scores, extras, exam, path, rules } = await setUp(mission.id)
    const first = path.marks.find((m) => m.kind === 'control')!
    if (mission.firstLight && first.kind === 'control') {
      const look = mission.firstLight === 'red' ? throughLight : leftLight
      expect(look(first.ref.plan!, first.ref.index, rules.time + 3 + first.s / 8)).toBe(mission.firstLight)
    }
    const seconds = drive()
    expect(cards).toHaveLength(1)
    expect(cards[0].complete).toBe(true)
    expect(cards[0].misses.map((m) => `${m.title}: ${m.note}`)).toEqual([])
    expect(cards[0].passed).toBe(true)
    expect(exam.kind).toBe(mission.test ? 'exam' : 'guided')
    expect(extras).toEqual((mission.extras ?? []).map((e) => e.kind))
    expect(seconds).toBeGreaterThan(150)
    expect(seconds).toBeLessThan(400)
    const rulesMet = new Set(scores.map((s) => s.rule))
    if (mission.id === 1) expect(scores[0].rule).toBe('redLight')
    if (mission.id === 2) expect([...rulesMet]).toEqual(expect.arrayContaining(['flashingYellow', 'turnLane']))
    if (mission.id === 3) expect(scores.filter((s) => s.rule === 'roundabout').length).toBe(4)
    if (mission.id === 4) expect([...rulesMet]).toEqual(expect.arrayContaining(['stopSign', 'turnSignal']))
    if (mission.id === 5) expect([...rulesMet]).toEqual(expect.arrayContaining(['stopSign', 'redLight', 'roundabout', 'turnSignal']))
  }, 60_000)

  it('finds its way back after a wrong turn, without repeating what is done', async () => {
    const { exam, path } = await setUp(5)
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    path.sample(path.end - 500, spot)
    expect(planExam(exam.network, spot, MISSIONS[4].goals, 2)!.path.end).toBeLessThan(900)
  })

  it('shows a mistake done right', async () => {
    const { bus, exam, driver, car, cards, scores, drive } = await setUp(5)
    let missed = false
    drive(() => {
      if (missed || !scores.length) return
      missed = true
      bus.emit('score', { ...scores[0], rule: 'stopSign', tier: 'red', percent: 0, title: 'Missed the stop' })
    })
    expect(cards[0].misses.map((m) => m.title)).toEqual(['Missed the stop'])
    expect(cards[0].passed).toBe(false)
    const again = exam.replay(0)!
    driver.startOn(again.path, again.finish)
    for (let i = 0; driver.active && i < 120 * 120; i++) driver.step(i * PHYSICS_DT, car)
    expect(driver.active).toBe(false)
    exam.endReplay()
    expect(exam.phase).toBe('report')
  }, 60_000)
})
