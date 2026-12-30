import { describe, expect, it } from 'vitest'
import { EventBus, type ScoreEvent } from '../../events.ts'
import type { SignalState } from '../../physics/VehiclePhysics.ts'
import type { NavApproach, NavControl, NavCrosswalk, NavLink, NavSignalZone, Point3, TileNav } from '../../world/navTypes.ts'
import { leftLight, planSignals, throughLight } from '../../world/signalPhases.ts'
import { OregonRulesEngine, type PedestrianQuery, type TrafficQuery } from '../OregonRulesEngine.ts'
import { gradeExit, gradeSignal, gradeStop } from '../rules.ts'

const DT = 1 / 120
const MPH = 0.44704
const FEET = 0.3048
const CAR_LENGTH = 4.8

const tiles = Object.values(
  import.meta.glob<TileNav>('../../../public/tiles/*_nav.json', { eager: true, import: 'default' }))

// -- a crossroads at the origin. The car drives toward +Z, with the stop line at z = -8.

function link(id: string, from: Point3, to: Point3, extra: Partial<NavLink> = {}): NavLink {
  return {
    id, way: 1, name: id, highway: 'residential', from: `${id}-a`, to: `${id}-b`, oneway: false, roundabout: false,
    bridge: false, speedMph: 25, speedSource: 'osm', lanesSource: 'inferred', edges: [-3.5, 3.5],
    bikeLanes: { left: false, right: false }, via: [], centerline: [from, to], lanes: [], ...extra,
  }
}

const approach = (heading: number, extra: Partial<NavApproach> = {}): NavApproach => ({
  id: 'control:0', link: 'south', direction: 'forward', junction: 'x', heading, compass: 0, facing: heading + Math.PI,
  stopLine: { s: 192, center: [-1.75, 0, -8], left: [0, 0, -8], right: [-3.5, 0, -8] }, lanes: [], post: [-4.4, 0, -8], ...extra,
})

function town(control: Partial<NavControl> | null, crossOneWay = false): TileNav {
  const zone: NavSignalZone = {
    id: 'zone', junction: 'x', link: 'south', direction: 'forward', turns: ['left', 'right'], length: 30.48, complete: true,
    links: ['south'], points: [[0, 0, -38.48], [0, 0, -8]],
  }
  return {
    version: 1, tile: [0, 0], crosswalks: [], buildings: [], water: [], plants: [], terrain: null, signalZones: [zone],
    links: [
      link('south', [0, 0, -200], [0, 0, 0], {
        lanesSource: 'osm', edges: [-3.5, 7],
        lanes: [
          { id: 'left', direction: 'forward', width: 3.5, points: [[-1.75, 0, -200], [-1.75, 0, 0]] },
          { id: 'right', direction: 'forward', width: 3.5, points: [[-5.25, 0, -200], [-5.25, 0, 0]] },
        ],
      }),
      link('north', [0, 0, 0], [0, 0, 200]),
      link('east', [0, 0, 0], [200, 0, 0], { oneway: crossOneWay }),
      link('west', [0, 0, 0], [-200, 0, 0]),
    ],
    controls: control ? [{
      id: 'control', type: 'stop', nodes: ['x'], position: [0, 0, 0], source: 'osm', allWay: false, roundabout: false,
      approaches: [approach(0)], ...control,
    }] : [],
  }
}

class Drive {
  readonly scores: ScoreEvent[] = []
  readonly rewound: number[] = []
  readonly engine: OregonRulesEngine
  car = { x: -1.75, z: -100, heading: 0, speed: 0, signal: 'off' as SignalState }

  constructor(nav: TileNav[], traffic: TrafficQuery | null = null, pedestrians: PedestrianQuery | null = null) {
    const bus = new EventBus()
    bus.on('score', (score) => this.scores.push(score))
    bus.on('scoresRewound', ({ removed }) => this.rewound.push(removed))
    this.engine = new OregonRulesEngine(bus, CAR_LENGTH, traffic, pedestrians)
    this.engine.loadRoads(nav)
  }

  get tiers(): string[] {
    return this.scores.map((s) => `${s.rule}:${s.tier}`)
  }

  /** Moves straight ahead, or along an arc when given a turn in radians (positive is left). */
  go(meters: number, mph: number, turn = 0): this {
    const steps = Math.max(1, Math.round(meters / (mph * MPH * DT)))
    this.car.speed = meters / (steps * DT)
    for (let i = 0; i < steps; i++) {
      this.car.heading += turn / steps
      this.car.x += Math.sin(this.car.heading) * this.car.speed * DT
      this.car.z += Math.cos(this.car.heading) * this.car.speed * DT
      this.engine.step(this.car, DT)
    }
    return this
  }

  /** Drives until the front bumper is this far before the stop line. */
  toLine(gap: number, mph: number): this {
    return this.go(-8 - gap - CAR_LENGTH / 2 - this.car.z, mph)
  }

  wait(seconds: number): this {
    this.car.speed = 0
    for (let i = 0; i < Math.round(seconds / DT); i++) this.engine.step(this.car, DT)
    return this
  }

  signal(signal: SignalState): this {
    this.car.signal = signal
    return this
  }

  /** From the line into the cross street. */
  turnRight = () => this.go(3, 8).go(8, 8, -Math.PI / 2).go(20, 15)
  turnLeft = () => this.go(6, 8).go(11, 8, Math.PI / 2).go(20, 15)
}

describe('100-foot signal rule', () => {
  it.each([
    [0, 'yellow'], [49, 'yellow'], [50, 'green'], [89, 'green'], [90, 'gold'], [100, 'gold'], [130, 'gold'],
    [131, 'green'], [200, 'green'], [201, 'yellow'],
  ])('%i ft is %s', (feet, tier) => expect(gradeSignal(feet)).toBe(tier))

  it('scales down when the last turn left less than 90 ft of road', () => {
    expect(gradeSignal(55, 60)).toBe('gold')
    expect(gradeSignal(10, 60)).toBe('yellow')
  })

  it.each([[105, 'gold'], [70, 'green'], [160, 'green'], [30, 'yellow'], [230, 'yellow']])(
    'a right turn signaled %i ft ahead is %s', (feet, tier) => {
      const drive = new Drive([town(null)]).toLine(feet * FEET, 25).signal('right').toLine(0, 20).turnRight()
      expect(drive.tiers).toEqual([`turnSignal:${tier}`])
      expect(Math.abs(parseInt(drive.scores[0].measured) - feet)).toBeLessThanOrEqual(1)
      expect(drive.scores[0].citation).toContain('811.335')
    })

  it('grades left turns too', () => {
    expect(new Drive([town(null)]).toLine(105 * FEET, 25).signal('left').toLine(0, 15).turnLeft().tiers).toEqual(['turnSignal:gold'])
  })

  it('is Red with no signal, the wrong signal, or one that starts mid-turn', () => {
    expect(new Drive([town(null)]).toLine(0, 20).turnRight().tiers).toEqual(['turnSignal:red'])
    expect(new Drive([town(null)]).toLine(32, 20).signal('left').toLine(0, 20).turnRight().tiers).toEqual(['turnSignal:red'])
    const late = new Drive([town(null)]).toLine(0, 20).go(3, 8).go(4, 8, -Math.PI / 4).signal('right').go(4, 8, -Math.PI / 4)
    expect(late.tiers).toEqual(['turnSignal:red'])
  })

  it('is Yellow when the signal starts after stopping at the line', () => {
    const drive = new Drive([town({})]).toLine(0.5, 15).wait(1).signal('right').wait(1).go(0.5, 3).turnRight()
    expect(drive.tiers).toEqual(['stopSign:gold', 'turnSignal:yellow'])
    expect(drive.scores[1].title).toBe('Signaled after stopping')
  })

  it('ignores driving straight through', () => {
    expect(new Drive([town(null)]).go(180, 30).tiers).toEqual([])
  })

  it('grades lane changes the same way', () => {
    const change = (feet: number | null) => {
      const drive = new Drive([town(null)])
      drive.car.z = -190
      drive.go(40, 25)
      if (feet !== null) drive.signal('right').go(feet * FEET, 25)
      return drive.go(16, 25, -0.22).go(16, 25, 0.22).go(10, 25)
    }
    expect(change(105).tiers).toEqual(['laneChange:gold'])
    expect(change(60).tiers).toEqual(['laneChange:green'])
    expect(change(null).tiers).toEqual(['laneChange:red'])
  })
})

describe('stop signs', () => {
  it.each([
    [0.5, true, 0, 'gold'], [0.49, true, 0, 'green'], [0.15, true, 0, 'green'], [2, false, 0, 'green'],
    [0.1, true, 0, 'yellow'], [0, true, 4.9 * MPH, 'yellow'], [0, true, 5 * MPH, 'red'],
  ])('%f s stop, behind line %s, slowest %f m/s is %s', (hold, behind, slowest, tier) => {
    expect(gradeStop(hold, behind, slowest)).toBe(tier)
  })

  it.each([
    ['full stop', (d: Drive) => d.toLine(1, 15).wait(0.6), 'gold'],
    ['brief stop', (d: Drive) => d.toLine(1, 15).wait(0.3), 'green'],
    ['stop just past the line', (d: Drive) => d.toLine(-1, 15).wait(1), 'green'],
    ['3 mph roll', (d: Drive) => d.toLine(3, 15).go(4, 3), 'yellow'],
    ['15 mph', (d: Drive) => d.toLine(3, 15), 'red'],
  ])('%s', (_name, act, tier) => {
    const drive = act(new Drive([town({})])).go(40, 15)
    expect(drive.tiers).toEqual([`stopSign:${tier}`])
  })

  it('does not count a stop far behind the line', () => {
    expect(new Drive([town({})]).toLine(15, 15).wait(2).go(40, 15).tiers).toEqual(['stopSign:red'])
  })

  it('is Red for pulling out in front of cross traffic', () => {
    expect(new Drive([town({})], { conflict: () => true }).toLine(1, 15).wait(1).go(40, 15).tiers).toEqual(['stopSign:red'])
  })
})

describe('approach memory', () => {
  const creep = (d: Drive) => d.go(2, 3).wait(3)

  it('keeps the stop and the signal through a second pause and a slow turn', () => {
    const drive = new Drive([town({})]).toLine(105 * FEET, 25).signal('right').toLine(1, 15).wait(1)
    creep(drive).go(2, 3).go(8, 4, -Math.PI / 2).go(20, 15)
    expect(drive.tiers).toEqual(['stopSign:gold', 'turnSignal:gold'])
  })

  it('keeps a signal that clicks off while waiting in the junction', () => {
    const drive = new Drive([town(null)]).toLine(105 * FEET, 25).signal('left').toLine(0, 15).go(3, 5).signal('off').wait(2)
    expect(drive.go(3, 5).go(11, 5, Math.PI / 2).go(20, 15).tiers).toEqual(['turnSignal:gold'])
    const again = new Drive([town(null)]).toLine(105 * FEET, 25).signal('left').toLine(1, 15).signal('off').wait(1).signal('left')
    expect(again.turnLeft().tiers).toEqual(['turnSignal:gold'])
  })

  it('keeps a stop made before angling away from the line and coming back', () => {
    const drive = new Drive([town({})]).toLine(2, 15).wait(1).go(1, 3, 0.9)
    drive.car.heading = 0
    drive.car.x = -1.75
    expect(drive.go(40, 10).tiers).toEqual(['stopSign:gold'])
  })

  it('does not credit a signal canceled well back, or one for the other way', () => {
    const early = new Drive([town(null)]).toLine(105 * FEET, 25).signal('right').toLine(20, 20).signal('off').toLine(0, 15)
    expect(early.turnRight().tiers).toEqual(['turnSignal:red'])
    const wrong = new Drive([town(null)]).toLine(105 * FEET, 25).signal('right').toLine(5, 20).signal('left').toLine(0, 15)
    expect(wrong.turnRight().tiers).toEqual(['turnSignal:red'])
  })

  it('still scores cutting someone off after a good stop', () => {
    const drive = new Drive([town({})], { conflict: () => true }).toLine(1, 15).wait(1)
    expect(creep(drive).go(40, 15).tiers).toEqual(['stopSign:red'])
  })

  it('starts fresh at the next junction', () => {
    const drive = new Drive([town({})]).toLine(1, 15).wait(1).go(40, 15)
    Object.assign(drive.car, { x: -1.75, z: -100, heading: 0 })
    drive.toLine(0, 25).go(40, 25)
    expect(drive.tiers).toEqual(['stopSign:gold', 'stopSign:red'])
  })
})

describe('traffic signals', () => {
  const signals = (signal: 'circular' | 'flashing_yellow_arrow' = 'circular', signalSource: 'override' | 'inferred' = 'override') => ({
    type: 'traffic_signals' as const,
    approaches: [
      approach(0, { leftTurn: { dedicatedLane: true, laneSource: 'override', signal, signalSource } }),
      approach(Math.PI, { id: 'control:1', stopLine: { s: 0, center: [1.75, 0, 8], left: [0, 0, 8], right: [3.5, 0, 8] } }),
      approach(Math.PI / 2, { id: 'control:2', stopLine: { s: 0, center: [-8, 0, 1.75], left: [-8, 0, 0], right: [-8, 0, 3.5] } }),
    ],
  })
  const planOf = (control: ReturnType<typeof signals>) => planSignals(town(control).controls[0])

  /** Stops at the line until the wanted light has just appeared. */
  function until(drive: Drive, control: ReturnType<typeof signals>, light: 'red' | 'green', movement = throughLight): Drive {
    const plan = planOf(control)
    while (movement(plan, 0, drive.engine.time) === light) drive.wait(0.05)
    while (movement(plan, 0, drive.engine.time) !== light) drive.wait(0.05)
    return drive
  }

  it('never gives crossing streets a green together', () => {
    const plan = planOf(signals('flashing_yellow_arrow'))
    for (let t = 0; t < plan.cycle * 2; t += 0.1) {
      const main = [throughLight(plan, 0, t), throughLight(plan, 1, t), leftLight(plan, 0, t)]
      if (throughLight(plan, 2, t) !== 'red') expect(main).toEqual(['red', 'red', 'red'])
    }
  })

  it('is Red for running a red light, and Gold for waiting it out', () => {
    const control = signals()
    expect(until(new Drive([town(control)]).toLine(1, 20), control, 'red').go(60, 20).tiers).toEqual(['redLight:red'])
    expect(until(until(new Drive([town(control)]).toLine(1, 20), control, 'red'), control, 'green').go(60, 20).tiers).toEqual(['redLight:gold'])
  })

  it('allows a right turn on red after a stop', () => {
    const control = signals()
    const drive = until(new Drive([town(control)]).toLine(32, 20).signal('right').toLine(1, 15), control, 'red')
    expect(drive.wait(1).go(1, 5).turnRight().tiers).toEqual(['redLight:gold', 'turnSignal:gold'])
  })

  it('allows a left turn on red only onto a one-way street', () => {
    const control = signals()
    const turn = (oneWay: boolean) =>
      until(new Drive([town(control, oneWay)]).toLine(32, 20).signal('left').toLine(1, 15), control, 'red').wait(1).go(1, 5).turnLeft().tiers
    expect(turn(true)).toEqual(['redLight:gold', 'turnSignal:gold'])
    expect(turn(false)).toEqual(['redLight:red', 'turnSignal:gold'])
  })

  it('never gives Red at a signal the map only guessed', () => {
    const control = { ...signals(), source: 'inferred' as const }
    expect(until(new Drive([town(control)]).toLine(1, 20), control, 'red').go(60, 20).tiers).toEqual([])
  })

  describe('flashing yellow arrow', () => {
    function turnOnArrow(traffic: TrafficQuery | null, source: 'override' | 'inferred' = 'override') {
      const control = signals('flashing_yellow_arrow', source)
      const drive = new Drive([town(control)], traffic).toLine(32, 20).signal('left').toLine(8, 15)
      const plan = planOf(control)
      while (leftLight(plan, 0, drive.engine.time) !== 'flashing_yellow') drive.wait(0.05)
      return drive.go(8, 10).turnLeft().scores.filter((s) => s.rule !== 'turnSignal').map((s) => `${s.rule}:${s.tier}`)
    }
    it('is Red into oncoming traffic, and Green when clear', () => {
      expect(turnOnArrow({ conflict: () => true })).toEqual(['flashingYellow:red'])
      expect(turnOnArrow({ conflict: () => false })).toEqual(['flashingYellow:green'])
    })
    it('is not graded without traffic, and never Red on a guessed arrow', () => {
      expect(turnOnArrow(null)).toEqual([])
      expect(turnOnArrow({ conflict: () => true }, 'inferred')).toEqual([])
    })
  })
})

describe('roundabouts', () => {
  it('grades the exit signal', () => {
    expect(gradeExit(12)).toBe('gold')
    expect(gradeExit(6)).toBe('green')
    expect(gradeExit(null)).toBe('yellow')
  })

  /** Drives the real Reed Market & Bond roundabout from the Bond Street entry to the exit half way around. */
  function reedMarket(signalBeforeExit: number | null, traffic: TrafficQuery | null = null): Drive {
    const near = (p: Point3) => Math.hypot(p[0] + 261, p[2] - 725) < 45
    const links = tiles.flatMap((t) => t.links)
    const entry = tiles.flatMap((t) => t.controls).filter((c) => c.roundabout && near(c.position)).flatMap((c) => c.approaches)
      .find((a) => links.find((l) => l.id === a.link)?.name === 'Southwest Bond Street')!
    const ring = links.filter((l) => l.roundabout && near(l.centerline[0]))
    const points = ring.flatMap((l) => l.centerline)
    const cx = (Math.min(...points.map((p) => p[0])) + Math.max(...points.map((p) => p[0]))) / 2
    const cz = (Math.min(...points.map((p) => p[2])) + Math.max(...points.map((p) => p[2]))) / 2
    const radius = Math.max(...points.map((p) => Math.hypot(p[0] - cx, p[2] - cz)))

    const drive = new Drive(tiles, traffic)
    const { center } = entry.stopLine
    const { car } = drive
    car.heading = entry.heading
    car.x = center[0] - Math.sin(car.heading) * 12
    car.z = center[2] - Math.cos(car.heading) * 12
    drive.go(12, 12)
    // Slide onto the circle, go counterclockwise half way around, then straight out.
    const start = Math.atan2(car.x - cx, car.z - cz)
    const gap = Math.hypot(car.x - cx, car.z - cz) - radius
    const steps = 1200
    car.speed = (Math.PI * radius) / (steps * DT)
    for (let i = 1; i <= steps; i++) {
      const a = start + (Math.PI * i) / steps
      const r = radius + gap * Math.max(0, 1 - i / 150)
      const x = cx + Math.sin(a) * r
      const z = cz + Math.cos(a) * r
      car.heading = Math.atan2(x - car.x, z - car.z)
      car.x = x
      car.z = z
      if (signalBeforeExit !== null && (steps - i) * car.speed * DT < signalBeforeExit) car.signal = 'right'
      drive.engine.step(car, DT)
    }
    car.heading = start + Math.PI
    return drive.go(25, 12)
  }

  it('is Gold with a right signal before the exit', () => expect(reedMarket(15).tiers).toEqual(['roundabout:gold']))
  it('is Green when the signal comes late', () => expect(reedMarket(0.5).tiers).toEqual(['roundabout:green']))
  it('is Yellow when the signal is forgotten', () => expect(reedMarket(null).tiers).toEqual(['roundabout:yellow']))
  it('is Red when entering in front of someone', () => {
    expect(reedMarket(15, { conflict: () => true }).tiers).toEqual(['roundabout:red'])
  })
})

describe('pedestrians in a crosswalk', () => {
  const walk: NavCrosswalk = {
    id: 'walk', link: 'south', s: 190, position: [0, 0, -5], heading: 0, width: 7, style: 'none', signalized: false,
    island: false, source: 'inferred',
  }
  /** Someone in the crosswalk until `clear` is called. The car is at x = -1.75. */
  function street(x = -1.75, extra: Partial<NavCrosswalk> = {}) {
    const people = [{ x, z: -5, walk: { ...walk, ...extra } }]
    const drive = new Drive([town(null)], null, { crossing: () => people })
    return { drive, clear: () => void (people.length = 0) }
  }
  /** Stops with the front bumper this far before the near edge of the crosswalk. */
  const upTo = (drive: Drive, gap: number, mph = 15) => drive.go(-6.5 - gap - CAR_LENGTH / 2 - drive.car.z, mph)

  it('is Gold for stopping behind it until they clear', () => {
    const { drive, clear } = street()
    upTo(drive, 1).wait(2)
    expect(drive.tiers).toEqual([])
    clear()
    drive.go(20, 10)
    expect(drive.tiers).toEqual(['crosswalk:gold'])
    expect(drive.scores[0].citation).toBe('ORS 811.028')
  })

  it('is Red for driving past them, and for setting off too soon', () => {
    const through = street()
    through.drive.go(120, 20)
    expect(through.drive.tiers).toEqual(['crosswalk:red'])

    const early = street()
    upTo(early.drive, 1).wait(2).go(20, 10)
    expect(early.drive.tiers).toEqual(['crosswalk:red'])
    expect(early.drive.scores[0].title).toBe('Did not stay stopped')
  })

  it('is Yellow for stopping on the crosswalk', () => {
    const { drive, clear } = street()
    upTo(drive, -1).wait(2)
    clear()
    drive.go(20, 10)
    expect(drive.tiers).toEqual(['crosswalk:yellow'])
  })

  it('covers the lane beside, but not two lanes away or past a safety island', () => {
    const beside = street(2)
    beside.drive.go(120, 20)
    expect(beside.drive.tiers).toEqual(['crosswalk:red'])

    const far = street(5)
    far.drive.go(120, 20)
    expect(far.drive.tiers).toEqual([])

    const island = street(2, { island: true })
    island.drive.go(120, 20)
    expect(island.drive.tiers).toEqual([])
  })

  it('does not grade someone who steps out too late to stop for', () => {
    const people: { x: number; z: number; walk: NavCrosswalk }[] = []
    const drive = new Drive([town(null)], null, { crossing: () => people })
    upTo(drive, 2, 30)
    people.push({ x: -1.75, z: -5, walk })
    drive.go(30, 30)
    expect(drive.tiers).toEqual([])
  })
})

describe('rewind', () => {
  it('takes back scores from the rewound seconds only', () => {
    const drive = new Drive([town({})]).toLine(1, 15).wait(1).go(30, 15)
    expect(drive.tiers).toEqual(['stopSign:gold'])
    drive.engine.rewind()
    expect(drive.rewound).toEqual([1])

    const later = new Drive([town({})]).toLine(1, 15).wait(1).go(30, 15).wait(6)
    later.engine.rewind()
    expect(later.rewound).toEqual([])
  })
})

describe('baked Bend signals', () => {
  it('has confirmed flashing yellow arrows on 3rd Street that never flash against cross traffic', () => {
    const controls = tiles.flatMap((t) => t.controls).filter((c) => c.type === 'traffic_signals')
    const confirmed = controls.flatMap((c) => c.approaches).filter((a) => a.leftTurn?.signalSource === 'override')
    // Two at each of the six signals on 3rd Street.
    expect(confirmed.length).toBe(12)
    for (const control of controls) {
      const plan = planSignals(control)
      for (let t = 0; t < plan.cycle; t += 0.5) {
        const open = control.approaches.filter((_, i) => throughLight(plan, i, t) !== 'red' || leftLight(plan, i, t) !== 'red')
        for (const a of open) for (const b of open) expect(Math.abs(Math.cos(a.heading - b.heading))).toBeGreaterThan(0.38)
      }
    }
  })
})
