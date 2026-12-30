import { describe, expect, it } from 'vitest'
import { EventBus, type ScoreEvent } from '../../events.ts'
import { PHYSICS_DT } from '../../physics/VehiclePhysics.ts'
import { NORDIC_CX90 } from '../../physics/vehicles.ts'
import { OregonRulesEngine } from '../../rules/OregonRulesEngine.ts'
import { RoadNetwork } from '../../world/laneGraph.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { TextbookDriverAI } from '../TextbookDriverAI.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

describe('ghost instructor on the baked map', () => {
  const network = new RoadNetwork()
  network.load(tiles)
  const approaches = [...network.legs()]
    .flatMap((leg) => (leg.link.roundabout ? [] : [network.control(leg)].filter((ref) => !!ref)))

  /** Olney at Wall: 35 m back is already at the mouth of a slip lane, too late to show a 100-foot signal. */
  const SLIP_LANE = 'traffic_signals:38526929:0'

  /** Asks for a demonstration from 35 m before a line, and grades the ghost as if it were the driver. */
  function demonstrate(n: number): ScoreEvent[] {
    const { approach } = approaches[(n * 37) % approaches.length]
    if (approach.id === SLIP_LANE) return []
    const bus = new EventBus()
    const scores: ScoreEvent[] = []
    bus.on('score', (score) => scores.push(score))
    const ghost = new TextbookDriverAI(bus, NORDIC_CX90, { conflict: () => false, vehicles: [], crossingBusy: () => false })
    const rules = new OregonRulesEngine(bus, NORDIC_CX90.length, { conflict: () => false })
    rules.loadRoads(tiles)
    const [x, , z] = approach.stopLine.center
    const player = {
      x: x - Math.sin(approach.heading) * 35, z: z - Math.cos(approach.heading) * 35,
      heading: approach.heading, speed: 0, length: 4.8, width: 1.9,
    }
    if (!ghost.start(network, player)) return []
    while (ghost.active) {
      ghost.step(rules.time, player)
      rules.step(ghost.physics.state, PHYSICS_DT)
    }
    return scores
  }

  it('earns Gold at stop signs, signals and roundabouts all over town', () => {
    const scores = Array.from({ length: 160 }, (_, n) => demonstrate(n)).flat()
    expect(scores.filter((s) => s.tier !== 'gold').map((s) => `${s.rule}:${s.tier} ${s.title}`)).toEqual([])
    for (const rule of ['stopSign', 'redLight', 'turnSignal', 'roundabout']) {
      expect(scores.filter((s) => s.rule === rule).length).toBeGreaterThan(5)
    }
  }, 60_000)
})
