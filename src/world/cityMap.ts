import type { SpawnPoint } from '../events.ts'
import type { NavLane, NavLink, TileManifest, TileNav } from './navTypes.ts'

export type RoadClass = 'service' | 'local' | 'collector' | 'arterial' | 'highway'

export interface MapRoad {
  name: string | null
  roadClass: RoadClass
  centerline: NavLink['centerline']
  /** Travel lanes only; points run in the direction of travel. */
  lanes: NavLane['points'][]
}

export interface Landmark {
  name: string
  x: number
  z: number
}

export interface CityMapData {
  roads: MapRoad[]
  landmarks: Landmark[]
  /** The nearest spot in a lane within `reach` meters of a point, on a road of one of the classes. */
  spawnNear(x: number, z: number, reach: number, classes: ReadonlySet<RoadClass>): SpawnPoint | null
}

/** World meters, which stay put because the tile origin never changes. */
const LANDMARKS: Landmark[] = [
  { name: 'Downtown', x: 9, z: -1408 },
  { name: 'Reed Market Roundabout', x: -252, z: 731 },
  { name: 'Pilot Butte', x: 2416, z: -1500 },
  { name: 'Hwy 97 Ramp', x: 568, z: 734 },
]

/** Meters to keep a spawn away from the ends of a lane, which are usually in intersections. */
const END_MARGIN = 6

const CLASSES: Record<string, RoadClass> = {
  service: 'service',
  tertiary: 'collector',
  tertiary_link: 'collector',
  secondary: 'arterial',
  secondary_link: 'arterial',
  primary: 'arterial',
  primary_link: 'arterial',
  trunk: 'highway',
  trunk_link: 'highway',
}

let cached: Promise<CityMapData> | null = null
let cachedNav: Promise<TileNav[]> | null = null

/** Loads the whole baked road network once. A failed load can be retried. */
export function loadCityMap(): Promise<CityMapData> {
  cached ??= build().catch((error: unknown) => {
    cached = null
    throw error
  })
  return cached
}

/** Loads every tile's road data once. A failed load can be retried. */
export function loadAllNav(): Promise<TileNav[]> {
  cachedNav ??= fetchJson<TileManifest>('manifest.json')
    .then(({ tiles }) => Promise.all(tiles.map(([tx, tz]) => fetchJson<TileNav>(`tile_${tx}_${tz}_nav.json`))))
    .catch((error: unknown) => {
      cachedNav = null
      throw error
    })
  return cachedNav
}

async function build(): Promise<CityMapData> {
  const tiles = await loadAllNav()
  // A link appears in every tile it touches.
  const links = new Map<string, NavLink>()
  for (const tile of tiles) for (const link of tile.links) links.set(link.id, link)

  const roads: MapRoad[] = Array.from(links.values(), (link) => ({
    name: link.name,
    roadClass: CLASSES[link.highway] ?? 'local',
    centerline: link.centerline,
    lanes: link.lanes.filter((lane) => lane.direction !== 'both').map((lane) => lane.points),
  }))
  return { roads, landmarks: LANDMARKS, spawnNear: (...args) => spawnNear(roads, ...args) }
}

async function fetchJson<T>(name: string): Promise<T> {
  const response = await fetch(`${import.meta.env.BASE_URL}tiles/${name}`)
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  return (await response.json()) as T
}

function spawnNear(
  roads: MapRoad[], x: number, z: number, reach: number, classes: ReadonlySet<RoadClass>,
): SpawnPoint | null {
  let best = reach
  let lane: NavLane['points'] | null = null
  let along = 0
  for (const road of roads) {
    if (!classes.has(road.roadClass)) continue
    for (const points of road.lanes) {
      let s = 0
      for (let i = 1; i < points.length; i++) {
        const [ax, , az] = points[i - 1]
        const dx = points[i][0] - ax
        const dz = points[i][2] - az
        const length = Math.hypot(dx, dz)
        if (length === 0) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (length * length)))
        const gap = Math.hypot(x - ax - t * dx, z - az - t * dz)
        if (gap < best) {
          best = gap
          lane = points
          along = s + t * length
        }
        s += length
      }
    }
  }
  return lane && pointAlong(lane, along)
}

/** The position and travel heading `distance` meters along a lane, kept clear of its ends. */
function pointAlong(points: NavLane['points'], distance: number): SpawnPoint {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2])
  }
  const margin = Math.min(END_MARGIN, total / 2)
  let left = Math.max(margin, Math.min(total - margin, distance))
  for (let i = 1; ; i++) {
    const a = points[i - 1]
    const b = points[i]
    const dx = b[0] - a[0]
    const dz = b[2] - a[2]
    const length = Math.hypot(dx, dz)
    if (length > 0 && (left <= length || i === points.length - 1)) {
      const t = Math.min(1, left / length)
      return { x: a[0] + t * dx, y: a[1] + t * (b[1] - a[1]), z: a[2] + t * dz, heading: Math.atan2(dx, dz) }
    }
    left -= length
  }
}
