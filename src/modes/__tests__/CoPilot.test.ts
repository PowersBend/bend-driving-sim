import { describe, expect, it } from 'vitest'
import { EventBus, type Cue, type TrainingSettings } from '../../events.ts'
import { RoadNetwork } from '../../world/laneGraph.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { leftLight, throughLight } from '../../world/signalPhases.ts'
import { advise, CoPilot, CUE_RANGE, type CoPilotCar, type CoPilotWorld } from '../CoPilot.ts'
import { planExam } from '../ExamRoute.ts'
import { MISSIONS } from '../missions.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))
const network = new RoadNetwork()
network.load(tiles)
const empty: CoPilotWorld = { network, priority: () => [], riders: () => [], walkers: () => [] }

function mission(id: number) {
  const { start, goals } = MISSIONS[id - 1]
  const found = network.locate(start.x, start.z, start.heading, 25)!
  const p = found.leg.link.lanes.find((l) => l.direction === found.leg.direction)!.points
  const { path } = planExam(network, { ...start, y: 0, x: p[0][0] === p[1][0] ? p[0][0] : start.x }, goals)!
  /** A cue with the front bumper this far before a mark. */
  const at = (s: number, before: number, extra: Partial<CoPilotCar> = {}, time = 0, world = empty) => {
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    path.sample(s - before - 2.4, spot)
    return advise({ path, s: s - before - 2.4, time, car: { x: spot.x, z: spot.z, heading: spot.heading, speed: 10, signal: 'off', ...extra } }, world)
  }
  const controls = path.marks.flatMap((m) => (m.kind === 'control' ? [m] : []))
  return { path, at, controls }
}
/** A time when a light shows what is wanted. */
const when = (test: (t: number) => boolean) => Array.from({ length: 200 }, (_, t) => t).find(test)!

describe('co-pilot cues', () => {
  it('speaks up 150 to 200 feet out, and not before', () => {
    const { at, controls } = mission(2)
    expect(at(controls[0].s, CUE_RANGE + 5).cue).toBeNull()
    expect(at(controls[0].s, 50).cue?.title).toMatch(/^Left turn/)
  })

  it('asks for the blinker in time for 100 feet, and drops it once it is on', () => {
    const { at, path } = mission(2)
    const turn = path.marks.find((m) => m.kind === 'turn')!
    const begin = turn.kind === 'turn' ? turn.begin : 0
    expect(at(begin, 58).cue?.text).toContain('Get ready to signal left')
    expect(at(begin, 40).cue?.text).toContain('Turn on your left blinker now')
    expect(at(begin, 40, { signal: 'left' }).cue?.text).not.toContain('blinker')
    expect(at(begin, 40).sight.zone).toMatchObject({ signaled: false })
    expect(at(begin, 40).sight.zone!.to - at(begin, 40).sight.zone!.from).toBeCloseTo(30.48, 1)
  })

  it('names the center bay and the oncoming traffic on a flashing yellow arrow', () => {
    const { at, controls: [{ s, ref }] } = mission(2)
    const time = when((t) => leftLight(ref.plan!, ref.index, t) === 'flashing_yellow')
    expect(at(s, 35, {}, time).cue?.text).toBe('Turn on your left blinker now, enter the center turn bay, yield to oncoming traffic on flashing yellow')
    const body = { x: 0, y: 0, z: 0 }
    const busy = { ...empty, priority: () => [{ body, now: true }] }
    const seen = at(s, 5, { signal: 'left', speed: 0 }, time, busy)
    expect(seen.cue).toMatchObject({ tone: 'yield' })
    expect(seen.sight.watch).toEqual([{ body, now: true }])
  })

  it('explains left on red onto a one-way street', () => {
    const { at, controls: [{ s, ref }] } = mission(1)
    const time = when((t) => throughLight(ref.plan!, ref.index, t) === 'red')
    expect(at(s, 20, { signal: 'left' }, time).cue?.text).toContain('left on red is legal onto this one-way')
  })

  it('puts someone in the crosswalk first', () => {
    const { at, path } = mission(1)
    const walk = path.marks.find((m) => m.kind === 'walk' && !m.walk.signalized && m.walk.style === 'zebra')!
    const world = { ...empty, walkers: (id: string) => (walk.kind === 'walk' && id === walk.walk.id ? [{ x: 0, y: 0, z: 0 }] : []) }
    const { cue } = at(walk.s, 25, {}, 0, world)
    expect(cue?.title).toMatch(/^Pedestrian/)
    expect(cue?.tone).toBe('yield')
  })

  it('covers roundabouts, the 4-way stop, bikes and the dual left', () => {
    const ring = mission(3)
    expect(ring.at(ring.controls[0].s, 40).cue?.text).toMatch(/yield to traffic from your left/)
    const hood = mission(4)
    const stop = hood.controls.find((c) => c.ref.control.type === 'stop')!
    expect(hood.at(stop.s, 30).cue).toMatchObject({ title: expect.stringMatching(/^4-way stop/), text: expect.stringContaining('white line') })
    const last = hood.controls[hood.controls.length - 1]
    expect(hood.at(last.s, 45, { signal: 'right' }).cue?.text).toMatch(/shoulder for bikes/)
    const rush = mission(2)
    const dual = rush.at(rush.controls[rush.controls.length - 1].s, 30)
    expect(dual.cue?.text).toContain('your side of the dashed line')
    expect(dual.sight.guide?.points.length).toBeGreaterThan(5)
  })

  it('goes quiet in the Road Test, whatever the switches say', () => {
    const bus = new EventBus()
    let cue: Cue | null = null
    let settings: TrainingSettings | null = null
    bus.on('cueChanged', (c) => { cue = c })
    bus.on('trainingChanged', (s) => { settings = s })
    const pilot = new CoPilot(bus, empty)
    pilot.start()
    expect(settings).toEqual({ cues: true, sightlines: true, locked: false })
    const { path, controls } = mission(2)
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    path.sample(controls[0].s - 40, spot)
    const trip = { path, s: controls[0].s - 40, time: 0, car: { ...spot, speed: 10, signal: 'off' as const } }
    pilot.update(trip, 1000)
    expect(cue).not.toBeNull()
    expect(pilot.sight.zone).not.toBeNull()
    const view = { step: null, text: '', distance: '', failed: false, mission: '' }
    bus.emit('examChanged', { ...view, phase: 'driving', kind: 'exam' })
    bus.emit('trainingToggled', 'cues')
    pilot.update(trip, 2000)
    expect(cue).toBeNull()
    expect(pilot.sight.zone).toBeNull()
    bus.emit('examChanged', { ...view, phase: 'report', kind: 'exam' })
    pilot.update(trip, 3000)
    expect(cue).not.toBeNull()
  })
})
