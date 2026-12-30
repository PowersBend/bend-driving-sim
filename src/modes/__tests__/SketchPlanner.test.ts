import { describe, expect, it } from 'vitest'
import { EventBus, type PlannerView, type PlanStep, type ScoreEvent } from '../../events.ts'
import { PHYSICS_DT } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import { OregonRulesEngine } from '../../rules/OregonRulesEngine.ts'
import { FEET } from '../../rules/rules.ts'
import { lanesOf, projectOn, RoadNetwork, Route, type Choice, type Leg } from '../../world/laneGraph.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { judgePin, type PlannedPath, type Placed, type Spot } from '../planPath.ts'
import { SketchPlanner } from '../SketchPlanner.ts'
import { TextbookDriverAI } from '../TextbookDriverAI.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))
const network = new RoadNetwork()
network.load(tiles)
const approaches = [...network.legs()].flatMap((leg) => {
  const ref = leg.link.roundabout ? undefined : network.control(leg)
  return ref ? [{ leg, ref }] : []
})

/** Repeatable "random" numbers from -1 to 1. */
function wobble(seed: number) {
  let n = seed + 1
  return () => {
    n = (n * 16807) % 2147483647
    return (n / 2147483647) * 2 - 1
  }
}

function setup() {
  const bus = new EventBus()
  const ghost = new TextbookDriverAI(bus, NORDIC_CX90, { conflict: () => false, vehicles: [], crossingBusy: () => false })
  const planner = new SketchPlanner(bus, network, ghost, NORDIC_CX90.length)
  const seen: { view: PlannerView | null; steps: PlanStep[] } = { view: null, steps: [] }
  bus.on('plannerChanged', (view) => { seen.view = view })
  bus.on('planStep', (step) => seen.steps.push(step))
  return { bus, ghost, planner, seen }
}

function draw(planner: SketchPlanner, stroke: readonly Spot[]): void {
  planner.press(stroke[0], 1)
  for (const p of stroke) planner.drag(p)
  planner.release()
}

/** A shaky line along a legal route from up to 60 m before a line, wanting a turn. */
function sketch(n: number, wanted: 'left' | 'right' | 'straight', shake = 2) {
  const { leg, ref } = approaches[(n * 37) % approaches.length]
  const [lx, , lz] = ref.approach.stopLine.center
  const lanes = lanesOf(leg)
  const pick = wanted === 'left' ? 0 : lanes.length - 1
  const from = Math.max(0, projectOn(lanes[pick].points, lx, lz).s - 60)
  let turned = false
  let circled = 0
  const picks = new Map<string, Choice | null>()
  const route = new Route(network, leg, pick, from, (at: Leg, exits) => {
    const key = `${at.link.id}${at.direction}`
    if (picks.has(key)) return picks.get(key)!
    const ring = exits.find((e) => e.link.roundabout)
    const off = exits.find((e) => !e.link.roundabout)
    let choice: Choice | null
    if (at.link.roundabout) choice = off && (++circled > 1 || !ring) ? off : ring ?? null
    else {
      choice = ring ?? (turned ? undefined : exits.find((e) => e.side === wanted)) ?? exits.find((e) => e.side === 'straight') ?? null
      if (choice?.side === wanted) turned = true
    }
    picks.set(key, choice)
    return choice
  })
  route.extend(150)
  const spot = { x: 0, y: 0, z: 0, heading: 0 }
  route.sample(0, spot)
  const car: Placed = { ...spot }
  const noise = wobble(n)
  const stroke: Spot[] = []
  for (let s = 0; s <= Math.min(130, route.end); s += 3) {
    route.sample(s, spot)
    stroke.push({ x: spot.x + noise() * shake, z: spot.z + noise() * shake })
  }
  return { car, stroke, route }
}

/** Pins a path as the law asks, at the best places. */
function pinWell(planner: SketchPlanner, path: PlannedPath): void {
  const at = (s: number) => {
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    path.sample(s, spot)
    return spot
  }
  for (const t of path.targets) {
    if (t.optional) continue
    planner.place(t.side === 'left' ? 'signalLeft' : 'signalRight', at(t.kind === 'exit' ? t.at - 12 : t.at - Math.min(33, t.room - 1)), 5)
    planner.release()
  }
  for (const m of path.marks) {
    if (m.kind !== 'control' || m.ref.plan) continue
    planner.place(m.ref.control.type === 'stop' ? 'fullStop' : 'yield', at(m.s - 1.5), 5)
    planner.release()
  }
}

describe('sketch to spline', () => {
  it('snaps shaky sketches to the lanes they mean, all over town', () => {
    let made = 0
    let tried = 0
    for (let n = 0; n < 150; n++) {
      const { car, stroke, route } = sketch(n, (['left', 'right', 'straight'] as const)[n % 3])
      if (route.end < 80) continue
      const { planner } = setup()
      planner.start(car)
      draw(planner, stroke)
      tried++
      const { path } = planner
      if (!path) continue
      made++
      const a = { x: 0, y: 0, z: 0, heading: 0 }
      const b = { ...a }
      // Clear of the first stretch, where the car may still be easing over.
      for (let s = 40; s < Math.min(path.end, 110); s += 5) {
        path.sample(s, a)
        let nearest = Infinity
        for (let r = s - 8; r < s + 8; r += 0.25) {
          route.sample(r, b)
          nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.z - b.z))
        }
        // The next lane over is a fair reading of a shaky line.
        expect(nearest).toBeLessThan(7)
      }
    }
    expect(tried).toBeGreaterThan(80)
    expect(made / tried).toBeGreaterThan(0.95)
  }, 60_000)

  it('refuses a line off the road and the wrong way around a roundabout', () => {
    const { planner, seen } = setup()
    const { car } = sketch(3, 'straight')
    planner.start(car)
    const side = { x: Math.cos(car.heading), z: -Math.sin(car.heading) }
    draw(planner, Array.from({ length: 40 }, (_, i) => ({ x: car.x + side.x * i * 3 + 1, z: car.z + side.z * i * 3 })))
    expect(!!planner.path).toBe(false)
    expect(seen.view!.tip).not.toMatch(/add pins/)

    const n = approaches.findIndex(({ ref }) => ref.control.roundabout)
    const { leg, ref } = approaches[n]
    const [x, , z] = ref.approach.stopLine.center
    const h = ref.approach.heading
    const lane = lanesOf(leg)[0].points
    const near = projectOn(lane, x, z)
    const spot = lane[Math.max(0, lane.findIndex((p) => projectOn(lane, p[0], p[2]).s > near.s) - 1)] ?? lane[0]
    planner.start({ x: spot[0], y: 0, z: spot[2], heading: h })
    // Left along the near side of the circle, against the flow.
    const circle = [...network.links.values()].filter((l) => l.roundabout).flatMap((l) => l.centerline)
      .filter((p) => Math.hypot(p[0] - x, p[2] - z) < 50)
    const mx = (Math.min(...circle.map((p) => p[0])) + Math.max(...circle.map((p) => p[0]))) / 2
    const mz = (Math.min(...circle.map((p) => p[2])) + Math.max(...circle.map((p) => p[2]))) / 2
    const radius = Math.hypot(mx - x, mz - z)
    const begin = Math.atan2(x - mx, z - mz)
    draw(planner, Array.from({ length: 40 }, (_, i) => {
      const a = begin - (i / 40) * Math.PI
      return { x: mx + Math.sin(a) * radius, z: mz + Math.cos(a) * radius }
    }))
    expect(!!planner.path).toBe(false)
    expect(seen.view!.tip).toMatch(/counterclockwise/)
  })
})

describe('action pins', () => {
  it('names the Oregon gold zone', () => {
    let checked = 0
    for (let n = 0; n < 60 && checked < 5; n++) {
      const { car, stroke } = sketch(n, 'right')
      const { planner } = setup()
      planner.start(car)
      draw(planner, stroke)
      const turn = planner.path?.targets.find((t) => t.kind === 'turn' && t.side === 'right' && t.room > 45 && t.at > 45)
      if (!turn) continue
      checked++
      const judge = (feet: number, kind: 'signalLeft' | 'signalRight' = 'signalRight') => judgePin(planner.path!, kind, turn.at - feet * FEET, [])
      expect(judge(110)).toMatchObject({ tier: 'gold', label: '110 ft' })
      expect(judge(95).note).toMatch(/at least 100/)
      expect(judge(60).tier).toBe('green')
      expect(judge(20).tier).toBe('yellow')
      expect(judge(110, 'signalLeft').tier).toBe('red')
    }
    expect(checked).toBe(5)
  })

  it('comes off when pulled away from the ribbon', () => {
    const { planner, seen } = setup()
    const { car, stroke } = sketch(0, 'straight')
    planner.start(car)
    draw(planner, stroke)
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    planner.path!.sample(30, spot)
    planner.arm('mirrors')
    planner.press(spot, 2)
    planner.release()
    expect(seen.view!.pins).toHaveLength(1)
    planner.press(spot, 2)
    planner.drag({ x: spot.x + Math.cos(spot.heading) * 60, z: spot.z - Math.sin(spot.heading) * 60 })
    planner.release()
    expect(seen.view!.pins).toHaveLength(0)
  })
})

describe('driving the plan', () => {
  /** Previews a plan with the ghost, which stands in for the learner in both graders. */
  function run(n: number, shift = 0) {
    const kit = setup()
    const { car, stroke } = sketch(n, (['left', 'right', 'straight'] as const)[n % 3])
    kit.planner.start(car)
    draw(kit.planner, stroke)
    if (!kit.planner.path) return null
    pinWell(kit.planner, kit.planner.path)
    const pins = kit.seen.view!.pins
    const judged = pins.map((p) => p.tier)
    const missing = kit.seen.view!.missing.length
    const scores: ScoreEvent[] = []
    kit.bus.on('score', (score) => scores.push(score))
    const rules = new OregonRulesEngine(kit.bus, NORDIC_CX90.length, { conflict: () => false })
    rules.loadRoads(tiles)

    const driver = new TextbookDriverAI(new EventBus(), NORDIC_CX90, { conflict: () => false, vehicles: [], crossingBusy: () => false })
    const lit = new Set<number>()
    // Drive her pins with the same inputs the preview would use, optionally late.
    kit.planner.togglePreview()
    const actions = (kit.ghost as unknown as { plan: { id: number; s: number }[] }).plan.map((a) => ({ ...a, s: a.s + shift }))
    kit.planner.drive()
    driver.startPlan(kit.planner.path, actions, (id) => lit.add(id))
    while (driver.active) {
      driver.step(rules.time, { x: 0, z: 0, heading: 0, speed: 0, length: 5, width: 2 })
      rules.step(driver.physics.state, PHYSICS_DT)
      kit.planner.step(driver.physics.state, false, rules.time)
    }
    const { path } = kit.planner
    // No room for a 90 ft signal, or a road that ends at its stop line, before the car has settled.
    const tight = path.targets.some((t) => !t.optional && (t.at < 31 || t.room < 10))
      || path.marks.some((m) => m.kind === 'control' && m.s > path.end - 5)
    return { ...kit, tight, scores, judged, missing, lit, pins }
  }

  it('previews reach every pin, and gold pins earn gold from both graders', () => {
    const misses: string[] = []
    let signals = 0
    let stops = 0
    for (let n = 0; n < 150; n++) {
      const r = run(n)
      if (!r) continue
      // A path that begins at its turn has nowhere to put the pins.
      if (r.planner.path!.targets.every((t) => t.optional || t.at > 6)) expect(r.missing).toBe(0)
      expect(r.lit.size).toBe(r.pins.length)
      if (r.planner.phase !== 'off') misses.push(`${n} unfinished`)
      if (r.tight) continue
      if (r.judged.some((t) => t !== 'gold')) misses.push(`${n} judged ${r.judged}`)
      // With no traffic, a clear flashing-yellow turn is as good as it gets, and a light may change as the car stops.
      const best = (s: ScoreEvent) => s.tier === 'gold' || (s.tier === 'green' && (s.rule === 'flashingYellow' || s.rule === 'redLight'))
      for (const s of r.scores) if (!best(s)) misses.push(`${n} law ${s.rule} ${s.tier} ${s.title} ${s.measured}`)
      for (const s of r.seen.steps) if (s.tier !== 'gold') misses.push(`${n} plan ${s.tier} ${s.title} ${s.detail}`)
      signals += r.scores.filter((s) => s.rule === 'turnSignal').length
      stops += r.scores.filter((s) => s.rule === 'stopSign').length
    }
    expect(misses).toEqual([])
    expect(signals).toBeGreaterThan(20)
    expect(stops).toBeGreaterThan(10)
  }, 90_000)

  it('marks down a signal that comes later than planned', () => {
    let late = 0
    for (let n = 0; n < 60; n++) {
      const r = run(n, 9)
      late += r?.seen.steps.filter((s) => s.title.startsWith('Signaled') && s.tier !== 'gold').length ?? 0
    }
    expect(late).toBeGreaterThan(5)
  }, 60_000)

  it('takes back plan grades on rewind', () => {
    const { planner, seen } = setup()
    const { car, stroke } = sketch(1, 'right')
    planner.start(car)
    draw(planner, stroke)
    const path = planner.path!
    const spot = { x: 0, y: 0, z: 0, heading: 0 }
    path.sample(20, spot)
    planner.place('mirrors', spot, 5)
    planner.release()
    planner.drive()
    const go = (from: number, to: number) => {
      for (let s = from; s < to; s += 0.1) {
        path.sample(s, spot)
        planner.step({ ...spot, speed: 12, signal: 'off' }, false, 0)
      }
    }
    go(0, 35)
    expect(seen.view!.pins[0].tier).toBe('red')
    planner.rewind()
    expect(seen.view!.pins[0].tier).toBeNull()
    go(0, 35)
    expect(seen.steps).toHaveLength(2)
  })
})
