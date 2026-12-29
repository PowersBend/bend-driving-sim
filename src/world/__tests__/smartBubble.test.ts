import { describe, expect, it } from 'vitest'
import { PHYSICS_DT } from '../../physics/VehiclePhysics.ts'
import type { NavApproach, NavControl, NavCrosswalk, TileNav } from '../navTypes.ts'
import { CURB_PAUSE, PedestrianManager } from '../PedestrianManager.ts'
import { onPavement } from '../sidewalks.ts'
import { planSignals, throughLight } from '../signalPhases.ts'
import { TrafficManager, type Obstacle, type Vehicle } from '../TrafficManager.ts'

const tiles = Object.values(import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

/** A repeatable stand-in for Math.random. */
function seeded(seed: number): () => number {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647
}

const car = (x: number, z: number, heading: number, speed: number): Obstacle =>
  ({ x, z, heading, speed, length: 4.8, width: 1.9 })

/** Driving toward +Z with the stop line at z = -8, so the junction is around the origin. */
const approach = { heading: 0, stopLine: { center: [-1.75, 0, -8] } } as unknown as NavApproach

describe('right of way', () => {
  const ask = (other: Obstacle, movement: Parameters<TrafficManager['conflict']>[1]) => {
    const traffic = new TrafficManager()
    traffic.vehicles = [{ ...other, id: 1, s: 0, route: { onRing: () => false } } as unknown as Vehicle]
    return traffic.conflict(approach, movement)
  }

  it('sees cross traffic that is about to arrive, and ignores it when far off', () => {
    expect(ask(car(-20, 1, Math.PI / 2, 10), 'cross')).toBe(true)
    expect(ask(car(-60, 1, Math.PI / 2, 10), 'cross')).toBe(false)
    expect(ask(car(20, 1, Math.PI / 2, 10), 'cross')).toBe(false)
    expect(ask(car(-20, 1, Math.PI / 2, 0), 'cross')).toBe(false)
  })

  it('makes a left turn wait for oncoming traffic only', () => {
    expect(ask(car(1.75, 30, Math.PI, 11), 'turnLeft')).toBe(true)
    expect(ask(car(-20, 1, Math.PI / 2, 10), 'turnLeft')).toBe(false)
  })
})

describe('Smart Bubble traffic on the baked map', () => {
  const player = car(-93, -1091, 2.46, 0)

  it('fills the streets near the player, moves, and stays apart', () => {
    const traffic = new TrafficManager(seeded(7))
    traffic.loadRoads(tiles)
    traffic.setDensity('rush')
    const dt = 1 / 60
    let time = 0
    let travelled = 0
    for (let i = 0; i < 60 * 60; i++) {
      traffic.step(dt, (time += dt), player)
      for (const v of traffic.vehicles) travelled += v.speed * dt
    }
    expect(traffic.vehicles.length).toBeGreaterThan(20)
    expect(travelled / traffic.vehicles.length).toBeGreaterThan(100)
    for (const v of traffic.vehicles) {
      expect(Math.hypot(v.x - player.x, v.z - player.z)).toBeLessThan(390)
      // Nobody drives into the parked player.
      expect(Math.hypot(v.x - player.x, v.z - player.z)).toBeGreaterThan(2)
    }
    traffic.draw(time)

    traffic.setDensity('off')
    expect(traffic.vehicles).toEqual([])
  }, 30_000)

  it('rewinds with the player', () => {
    const traffic = new TrafficManager(seeded(3))
    traffic.loadRoads(tiles)
    let time = 0
    const run = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) traffic.step(1 / 60, (time += 1 / 60), player)
    }
    run(5)
    const then = time
    const before = new Map(traffic.vehicles.map((v) => [v.id, v.s]))
    run(4)
    traffic.rewindTo(then + 0.05)
    for (const v of traffic.vehicles) if (before.has(v.id)) expect(Math.abs(v.s - before.get(v.id)!)).toBeLessThan(2.5)
  })
})

describe('pedestrians', () => {
  const walk: NavCrosswalk = {
    id: 'w', link: 'l', s: 0, position: [0, 0, 0], heading: 0, width: 10, style: 'none', signalized: false, island: false, source: 'inferred',
  }
  function run(peds: PedestrianManager, player: Obstacle, seconds: number, move = false) {
    let time = 0
    let closest = Infinity
    for (let t = 0; t < seconds; t += PHYSICS_DT) {
      if (move) player.z += player.speed * PHYSICS_DT
      peds.step(PHYSICS_DT, (time += PHYSICS_DT), player, [])
      for (const p of peds.people) {
        if (Math.abs(p.x - player.x) < player.width / 2 && Math.abs(p.z - player.z) < player.length / 2) closest = 0
      }
    }
    return closest
  }

  it('cross the whole road when it is clear', () => {
    const peds = new PedestrianManager(seeded(5))
    const p = peds.cross(walk, 1)
    run(peds, car(0, -100, 0, 0), 6)
    expect(peds.blocking('w')).toBe(true)
    run(peds, car(0, -100, 0, 0), 10)
    expect(peds.people).not.toContain(p)
  })

  it('pause at the curb before stepping off', () => {
    const peds = new PedestrianManager(seeded(5))
    peds.cross(walk, 1)
    run(peds, car(0, -100, 0, 0), CURB_PAUSE - 0.1)
    expect(peds.blocking('w')).toBe(false)
  })

  it('step off at a signal only while the traffic alongside has a green', () => {
    // The crosswalk's road runs along z; the street alongside the walker runs along x.
    const at = (heading: number, x: number, z: number) => ({ heading, stopLine: { center: [x, 0, z] } }) as unknown as NavApproach
    const control = {
      id: 'c', type: 'traffic_signals', approaches: [at(0, -2, -8), at(Math.PI / 2, -8, 2)],
    } as unknown as NavControl
    const plan = planSignals(control)
    const peds = new PedestrianManager(seeded(5))
    peds.loadRoads([{ links: [], crosswalks: [], controls: [control] } as unknown as TileNav])
    const signalized = { ...walk, signalized: true }
    let time = 0
    let steppedOff = 0
    for (let n = 0; n < 6; n++) {
      peds.reset()
      const p = peds.cross(signalized, 1)
      for (let i = 0; i < 60 * 70; i++) {
        const before = peds.blocking('w')
        peds.step(1 / 60, (time += 1 / 60), car(0, -100, 0, 0), [])
        if (!before && peds.blocking('w') && peds.people.includes(p)) {
          expect(throughLight(plan, 1, time)).toBe('green')
          expect(throughLight(plan, 0, time)).toBe('red')
          steppedOff++
          break
        }
      }
      time += 7
    }
    expect(steppedOff).toBe(6)
  })

  it('keep walkers off the streets and cross only at street intersections', () => {
    const links = tiles.flatMap((t) => t.links).filter((l) => l.highway !== 'service')
    const peds = new PedestrianManager(seeded(11))
    peds.loadRoads(tiles)
    const player = car(-93, -1091, 2.46, 0)
    let time = 0
    let walkers = 0
    for (let i = 0; i < 60 * 90; i++) {
      peds.step(1 / 60, (time += 1 / 60), player, [])
      if (i % 120) continue
      for (const p of peds.people) {
        if (p.walk) continue
        walkers++
        expect(links.filter((l) => onPavement(l, p.x, p.z)).map((l) => l.name)).toEqual([])
      }
    }
    expect(walkers).toBeGreaterThan(200)
  }, 60_000)

  it('wait at the curb for a car too close to stop', () => {
    const peds = new PedestrianManager(seeded(5))
    peds.cross(walk, 1)
    const player = car(-2, -14, 0, 12)
    run(peds, player, CURB_PAUSE * 2 + 0.3)
    expect(peds.blocking('w')).toBe(false)
  })

  it('are never run over, even by a car that does not stop', () => {
    const peds = new PedestrianManager(seeded(5))
    peds.cross(walk, 1)
    const player = car(-2, -100, 0, 0)
    run(peds, player, 6)
    player.z = -20
    player.speed = 9
    expect(run(peds, player, 4, true)).toBe(Infinity)
  })
})
