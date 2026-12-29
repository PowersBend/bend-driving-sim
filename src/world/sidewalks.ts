/**
 * Where people may be: the stretches of sidewalk clear of every street, and which crosswalks sit at a
 * real street intersection. No Three.js here.
 */
import type { NavCrosswalk, NavLink, Point3 } from './navTypes.ts'

/** Sidewalks run this far outside the pavement. */
export const CURB = 0.8
/** Kept between a walker and any other street's pavement. */
const CLEARANCE = 0.5
const STEP = 1
const SHORTEST = 8
/** A crosswalk this close to the end of its link is at that junction. */
const AT_END = 30
const STREETS = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'])

export interface Stretch {
  from: number
  to: number
}

/** The point `s` meters along a link's sidewalk, on the right (1) or left (-1) of its direction. */
export function sidewalkPoint(
  link: NavLink, side: 1 | -1, s: number, out: { x: number; y: number; z: number; heading: number },
): void {
  const line = link.centerline
  let left = s
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]
    const b = line[i]
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const length = Math.hypot(dx, dz)
    if (left > length && i < line.length - 1) {
      left -= length
      continue
    }
    const t = length ? left / length : 0
    const away = side > 0 ? link.edges[1] + CURB : link.edges[0] - CURB
    out.x = a[0] + dx * t - (dz / (length || 1)) * away
    out.y = a[1] + (b[1] - a[1]) * t
    out.z = a[2] + dz * t + (dx / (length || 1)) * away
    out.heading = Math.atan2(dx, dz)
    return
  }
}

interface Paved {
  link: NavLink
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export class Sidewalks {
  private paved: Paved[]
  private cache = new Map<string, Stretch[]>()

  /** Driveways and alleys are crossed by sidewalks, so only streets count as pavement. */
  constructor(links: NavLink[]) {
    this.paved = links.filter((l) => l.highway !== 'service').map((link) => {
      const reach = Math.max(-link.edges[0], link.edges[1]) + CLEARANCE
      const xs = link.centerline.map((p) => p[0])
      const zs = link.centerline.map((p) => p[2])
      return {
        link, minX: Math.min(...xs) - reach, maxX: Math.max(...xs) + reach,
        minZ: Math.min(...zs) - reach, maxZ: Math.max(...zs) + reach,
      }
    })
  }

  /** The unbroken pieces of one sidewalk that touch no pavement. Worked out on first use. */
  stretches(link: NavLink, side: 1 | -1): Stretch[] {
    const key = `${link.id}:${side}`
    let found = this.cache.get(key)
    if (found) return found
    found = []
    let total = 0
    const line = link.centerline
    for (let i = 1; i < line.length; i++) total += Math.hypot(line[i][0] - line[i - 1][0], line[i][2] - line[i - 1][2])
    const near = this.paved.filter((p) => this.overlaps(p, link))
    const point = { x: 0, y: 0, z: 0, heading: 0 }
    let from = NaN
    let last = 0
    const close = () => {
      if (last - from >= SHORTEST) found!.push({ from, to: last })
      from = NaN
    }
    for (let s = 0; s <= total; s += STEP) {
      sidewalkPoint(link, side, s, point)
      if (near.some((p) => onPavement(p.link, point.x, point.z, CLEARANCE))) close()
      else {
        if (from !== from) from = s
        last = s
      }
    }
    close()
    this.cache.set(key, found)
    return found
  }

  private overlaps(p: Paved, link: NavLink): boolean {
    const reach = Math.max(-link.edges[0], link.edges[1]) + CURB
    const xs = link.centerline.map((point) => point[0])
    const zs = link.centerline.map((point) => point[2])
    return Math.max(...xs) + reach >= p.minX && Math.min(...xs) - reach <= p.maxX
      && Math.max(...zs) + reach >= p.minZ && Math.min(...zs) - reach <= p.maxZ
  }
}

/** True if a point is within `margin` of a link's pavement. */
export function onPavement(link: NavLink, x: number, z: number, margin = 0): boolean {
  const line = link.centerline
  for (let i = 1; i < line.length; i++) {
    const [ax, , az] = line[i - 1]
    const dx = line[i][0] - ax
    const dz = line[i][2] - az
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
    const gap = Math.hypot(x - ax - t * dx, z - az - t * dz)
    const side = (z - az) * dx - (x - ax) * dz > 0 ? gap : -gap
    if (side > link.edges[0] - margin && side < link.edges[1] + margin) return true
  }
  return false
}

/** Direction of a link where it meets one of its ends. */
function headingAt(link: NavLink, node: string): number {
  const line: Point3[] = link.from === node ? link.centerline : [...link.centerline].reverse()
  let i = 1
  while (i < line.length - 1 && Math.hypot(line[i][0] - line[0][0], line[i][2] - line[0][2]) < 8) i++
  return Math.atan2(line[i][0] - line[0][0], line[i][2] - line[0][2])
}

/**
 * True where a crosswalk is at a junction with a differently named street that runs across its road.
 * Driveways, alleys, ramps and a road splitting in two do not make an intersection.
 */
export function isAtIntersection(walk: NavCrosswalk, links: Map<string, NavLink>, all: NavLink[]): boolean {
  const road = links.get(walk.link)
  if (!road) return false
  for (const [node, end] of [[road.from, road.centerline[0]], [road.to, road.centerline[road.centerline.length - 1]]] as const) {
    if (Math.hypot(end[0] - walk.position[0], end[2] - walk.position[2]) > AT_END) continue
    const crossed = all.some((other) => other !== road && (other.from === node || other.to === node)
      && STREETS.has(other.highway) && !!other.name && other.name !== road.name
      && Math.abs(Math.sin(headingAt(other, node) - headingAt(road, node))) > Math.SQRT1_2)
    if (crossed) return true
  }
  return false
}
