import type { NavApproach, NavControl, NavLane, NavLink, NavSignalZone, Point3, TileNav } from '../world/navTypes.ts'
import { planSignals, type SignalPlan } from '../world/signalPhases.ts'

/** Meters around the car that rules look at. */
const NEAR = 90
const WRONG_HEADING = Math.PI / 4

/** A line across the road that drivers stop at or turn from. */
export interface Line {
  x: number
  z: number
  /** Direction drivers cross it. */
  heading: number
  sin: number
  cos: number
  /** Sideways reach from the middle, in meters. */
  toLeft: number
  toRight: number
}

export interface ApproachLine extends Line {
  control: NavControl
  approach: NavApproach
  /** Index in the control, for signal timing. */
  index: number
  plan: SignalPlan | null
}

export interface ZoneLine extends Line {
  zone: NavSignalZone
}

export interface Ring {
  links: NavLink[]
}

interface Bounded { link: NavLink; x: number; z: number; radius: number }

/** Wraps to -π..π. */
export const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/** The nav data around the car, merged from tiles and indexed for the rules. */
export class RoadContext {
  /** Refreshed by `focus`. */
  readonly nearApproaches: ApproachLine[] = []
  readonly nearZones: ZoneLine[] = []
  private nearLinks: Bounded[] = []
  private approaches: ApproachLine[] = []
  private zones: ZoneLine[] = []
  private links: Bounded[] = []
  private ringAt = new Map<string, Ring>()

  load(tiles: Iterable<TileNav>): void {
    const links = new Map<string, NavLink>()
    const controls: NavControl[] = []
    const zones: NavSignalZone[] = []
    for (const nav of tiles) {
      for (const link of nav.links) links.set(link.id, link)
      controls.push(...nav.controls)
      zones.push(...nav.signalZones)
    }
    this.ringAt = findRings([...links.values()])
    this.links = [...links.values()].map((link) => bound(link))
    this.approaches = controls.flatMap((control) => {
      const plan = control.type === 'traffic_signals' ? planSignals(control) : null
      return control.approaches.map((approach, index) => {
        const { center, left } = approach.stopLine
        const half = Math.hypot(left[0] - center[0], left[2] - center[2])
        // A center turn lane lies left of the painted line.
        const extra = approach.leftTurn?.dedicatedLane ? 4 : 0.8
        return { ...line(center[0], center[2], approach.heading, half + extra, half + 2), control, approach, index, plan }
      })
    })
    this.zones = zones.flatMap((zone) => {
      // Entering a roundabout is not a turn; the exit is what needs a signal.
      if (this.ringAt.has(zone.junction) || zone.points.length < 2) return []
      const end = zone.points[zone.points.length - 1]
      let i = zone.points.length - 2
      while (i > 0 && Math.hypot(end[0] - zone.points[i][0], end[2] - zone.points[i][2]) < 1) i--
      const heading = Math.atan2(end[0] - zone.points[i][0], end[2] - zone.points[i][2])
      const link = links.get(zone.link)
      const [lo, hi] = link?.edges ?? [-4, 4]
      const [toLeft, toRight] = zone.direction === 'forward' ? [-lo, hi] : [hi, -lo]
      return [{ ...line(end[0], end[2], heading, toLeft, toRight), zone }]
    })
  }

  focus(x: number, z: number): void {
    keepNear(this.approaches, this.nearApproaches, x, z)
    keepNear(this.zones, this.nearZones, x, z)
    this.nearLinks.length = 0
    for (const b of this.links) if (Math.hypot(b.x - x, b.z - z) < b.radius + 20) this.nearLinks.push(b)
  }

  /** The roundabout an approach leads into, if any. */
  ringFor(approach: NavApproach): Ring | null {
    return this.ringAt.get(approach.junction) ?? null
  }

  /** Meters outside the pavement of a roundabout's circle; negative while on it. */
  outsideRing(ring: Ring, x: number, z: number): number {
    let best = Infinity
    for (const link of ring.links) {
      const side = project(link.centerline, x, z)
      best = Math.min(best, side > 0 ? side - link.edges[1] : link.edges[0] - side)
    }
    return best
  }

  /** The road under the car, going its way. */
  linkUnder(x: number, z: number, heading: number): NavLink | null {
    let best: NavLink | null = null
    let distance = Infinity
    for (const { link } of this.nearLinks) {
      const side = project(link.centerline, x, z)
      if (side < link.edges[0] || side > link.edges[1] || Math.abs(side) >= distance) continue
      const turn = Math.abs(angle(heading - hit.heading))
      if (turn > WRONG_HEADING && (link.oneway || turn < Math.PI - WRONG_HEADING)) continue
      best = link
      distance = Math.abs(side)
    }
    return best
  }

  /** The lane under the car, going its way or the center turn lane. Sets `laneOffset` and `laneAngle`. */
  laneUnder(link: NavLink, x: number, z: number, heading: number): NavLane | null {
    let best: NavLane | null = null
    this.laneOffset = Infinity
    for (const lane of link.lanes) {
      const side = project(lane.points, x, z)
      const turn = Math.abs(angle(heading - hit.heading))
      if (turn > WRONG_HEADING && (lane.direction !== 'both' || turn < Math.PI - WRONG_HEADING)) continue
      if (Math.abs(side) >= this.laneOffset) continue
      best = lane
      this.laneOffset = Math.abs(side)
      this.laneAngle = Math.min(turn, Math.PI - turn)
    }
    return best
  }

  /** Meters from the center of the lane last returned by `laneUnder`. */
  laneOffset = Infinity
  /** Radians between the car and that lane. */
  laneAngle = 0

  /** Meters from a point to a path, and how far past the end of it the point is; negative before the end. */
  offPath(points: readonly Point3[], x: number, z: number): { gap: number; past: number } {
    const gap = Math.abs(project(points, x, z))
    const [a, b] = [points[points.length - 2], points[points.length - 1]]
    const length = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1
    return { gap, past: ((x - b[0]) * (b[0] - a[0]) + (z - b[2]) * (b[2] - a[2])) / length }
  }

  /** How far right of a lane's center a point is, for a driver with this heading. */
  rightOf(lane: NavLane, x: number, z: number, heading: number): number {
    const side = project(lane.points, x, z)
    return Math.abs(angle(heading - hit.heading)) > Math.PI / 2 ? -side : side
  }
}

/** Meters from a point to a line, measured along the driving direction; positive is ahead. */
export const ahead = (l: Line, x: number, z: number) => (l.x - x) * l.sin + (l.z - z) * l.cos

/** True when a car at a point is lined up with this side of the road. */
export function linedUp(l: Line, x: number, z: number, heading: number): boolean {
  // The car's offset to the right of the line's middle.
  const right = (l.x - x) * l.cos - (l.z - z) * l.sin
  return right > -l.toLeft && right < l.toRight && Math.abs(angle(heading - l.heading)) < WRONG_HEADING
}

function line(x: number, z: number, heading: number, toLeft: number, toRight: number): Line {
  return { x, z, heading, sin: Math.sin(heading), cos: Math.cos(heading), toLeft, toRight }
}

function keepNear<T extends Line>(from: T[], to: T[], x: number, z: number): void {
  to.length = 0
  for (const l of from) if (Math.abs(l.x - x) < NEAR && Math.abs(l.z - z) < NEAR) to.push(l)
}

/** Direction of the segment that `project` last matched. */
const hit = { heading: 0 }

/** Signed distance from a point to a path; positive is right of its direction. */
function project(points: readonly (readonly [number, number, number])[], x: number, z: number): number {
  let best = Infinity
  let sign = 1
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const dx = points[i][0] - a[0]
    const dz = points[i][2] - a[2]
    const length2 = dx * dx + dz * dz
    if (length2 === 0) continue
    const px = x - a[0]
    const pz = z - a[2]
    const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / length2))
    const gap = Math.hypot(px - t * dx, pz - t * dz)
    if (gap >= best) continue
    best = gap
    sign = pz * dx - px * dz > 0 ? 1 : -1
    hit.heading = Math.atan2(dx, dz)
  }
  return best * sign
}

function bound(link: NavLink): Bounded {
  let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, , z] of link.centerline) {
    x0 = Math.min(x0, x)
    z0 = Math.min(z0, z)
    x1 = Math.max(x1, x)
    z1 = Math.max(z1, z)
  }
  return { link, x: (x0 + x1) / 2, z: (z0 + z1) / 2, radius: Math.hypot(x1 - x0, z1 - z0) / 2 }
}

/** Groups connected roundabout links, keyed by every node on them. */
function findRings(links: NavLink[]): Map<string, Ring> {
  const at = new Map<string, Ring>()
  for (const link of links) {
    if (!link.roundabout) continue
    const a = at.get(link.from)
    const b = at.get(link.to)
    const ring = a ?? b ?? { links: [] }
    ring.links.push(link)
    if (a && b && a !== b) {
      a.links.push(...b.links)
      for (const [node, other] of at) if (other === b) at.set(node, a)
    }
    at.set(link.from, ring)
    at.set(link.to, ring)
  }
  return at
}
