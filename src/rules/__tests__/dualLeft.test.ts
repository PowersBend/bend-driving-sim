import { describe, expect, it } from 'vitest'
import { EventBus, type ScoreEvent } from '../../events.ts'
import type { TileNav } from '../../world/navTypes.ts'
import { OregonRulesEngine } from '../OregonRulesEngine.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))
const { heading, leftTurn } = tiles.flatMap((t) => t.controls).flatMap((c) => c.approaches).find((a) => a.leftTurn?.guides?.length)!
const guides = leftTurn!.guides!

/** Drives a lane's path through the turn, moving `drift` of the way toward the other lane by the end. */
function turn(lane: number, drift: number): ScoreEvent[] {
  const bus = new EventBus()
  const scores: ScoreEvent[] = []
  bus.on('score', (s) => { if (s.rule === 'turnLane') scores.push(s) })
  const engine = new OregonRulesEngine(bus, 4.8)
  engine.loadRoads(tiles)
  const [own, other] = [guides[lane], guides[1 - lane]]
  const points = own.map(([x, , z], i) => {
    const share = (drift * i) / (own.length - 1)
    return [x + (other[i][0] - x) * share, z + (other[i][2] - z) * share]
  })
  const [sin, cos] = [Math.sin(heading), Math.cos(heading)]
  points.unshift([points[0][0] - sin * 30, points[0][1] - cos * 30])
  const [a, b] = points.slice(-2)
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  points.push([b[0] + ((b[0] - a[0]) / length) * 15, b[1] + ((b[1] - a[1]) / length) * 15])
  for (let i = 1; i < points.length; i++) {
    const [[x0, z0], [x1, z1]] = [points[i - 1], points[i]]
    const far = Math.hypot(x1 - x0, z1 - z0)
    const steps = Math.max(1, Math.round(far / (6 / 120)))
    for (let k = 0; k < steps; k++) {
      engine.step({ x: x0 + ((x1 - x0) * k) / steps, z: z0 + ((z1 - z0) * k) / steps, heading: Math.atan2(x1 - x0, z1 - z0), speed: 6, signal: 'left' }, 1 / 120)
    }
  }
  return scores
}

describe('dual left-turn lanes', () => {
  it.each([[0, 0, 'gold'], [1, 0, 'gold'], [0, 0.35, 'yellow'], [1, 0.35, 'yellow'], [0, 1, 'red'], [1, 1, 'red']])(
    'lane %i drifting %d of the way over is %s', (lane, drift, tier) => {
      const scores = turn(lane, drift)
      expect(scores.map((s) => s.tier)).toEqual([tier])
      expect(scores[0].citation).toContain('811.340')
    })
})
