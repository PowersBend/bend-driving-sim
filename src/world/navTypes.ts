/**
 * Shapes of the files written by scripts/bake_bend_tiles.py.
 * Points are [x, y, z] in world meters: +X east, +Y up, +Z south. Headings match VehicleState.
 * "override" marks a hand-confirmed correction. "inferred" marks a guess, not a mapped fact, so scoring should not penalize a driver on it alone.
 */
export type Point3 = [x: number, y: number, z: number]
export type Source = 'osm' | 'inferred' | 'override'
/** Relative to the order of a link's centerline. */
export type TravelDirection = 'forward' | 'backward'

export interface TileManifest {
  version: number
  tileSize: number
  origin: { lat: number; lon: number }
  bounds: { south: number; north: number; west: number; east: number }
  tiles: [tx: number, tz: number][]
  spawn: { position: Point3; heading: number; street: string; lane: string }
  attribution: string
}

export interface NavLane {
  id: string
  /** 'both' is a center left-turn lane. */
  direction: TravelDirection | 'both'
  width: number
  /** In the direction of travel. */
  points: Point3[]
}

/** A stretch of road. Appears whole in every tile it touches, so merge tiles by `id`. */
export interface NavLink {
  id: string
  way: number
  name: string | null
  highway: string
  /** Node ids; links that share a node are connected. */
  from: string
  to: string
  oneway: boolean
  roundabout: boolean
  bridge: boolean
  speedMph: number
  speedSource: Source
  lanesSource: Source
  /** Pavement edges as offsets from the centerline; positive is right of forward travel. */
  edges: [left: number, right: number]
  bikeLanes: { left: boolean; right: boolean }
  /** Driveways and side roads that join partway along, `s` meters from the start. */
  via: { node: string; s: number }[]
  centerline: Point3[]
  /** Left to right, facing forward. */
  lanes: NavLane[]
}

export type SignalHeadKind = 'circular' | 'flashing_yellow_arrow' | 'green_arrow'

export interface NavApproach {
  id: string
  link: string
  direction: TravelDirection
  junction: string
  /** Direction drivers travel. */
  heading: number
  compass: number
  /** Direction the sign or signal faces, toward those drivers. */
  facing: number
  /** `s` is meters along travel, from where the link is entered. */
  stopLine: { s: number; center: Point3; left: Point3; right: Point3 }
  lanes: string[]
  /** Ground position for a sign post, just past the right edge of the road. */
  post: Point3
  /** Signals only. `signal` is 'none' when there is no left turn. */
  leftTurn?: {
    dedicatedLane: boolean; laneSource: Source; signal: SignalHeadKind | 'none'; signalSource: Source
    /** Only for a turn mapped with two or more lanes: the path of each through the junction, inside lane first. */
    guides?: Point3[][]
  }
  /** Signals only: suggested overhead positions on the far side, one per lane. */
  heads?: { kind: SignalHeadKind; position: Point3 }[]
}

export interface NavControl {
  id: string
  type: 'traffic_signals' | 'stop' | 'give_way'
  /** Divided roads have several nodes at one intersection. */
  nodes: string[]
  position: Point3
  source: Source
  allWay: boolean
  roundabout: boolean
  approaches: NavApproach[]
}

export interface NavCrosswalk {
  id: string
  link: string
  s: number
  position: Point3
  heading: number
  width: number
  /** 'none' is an unmarked crossing. */
  style: 'zebra' | 'lines' | 'none'
  signalized: boolean
  island: boolean
  source: Source
}

export type NavBuilding = number[][]

/** The last 100 feet before a possible turn, where ORS 811.335 requires a signal. */
export interface NavSignalZone {
  id: string
  junction: string
  link: string
  direction: TravelDirection
  turns: ('left' | 'right')[]
  length: number
  /** False when the road leading in is shorter than 100 feet. */
  complete: boolean
  links: string[]
  points: Point3[]
}

export interface TileNav {
  version: number
  tile: [tx: number, tz: number]
  links: NavLink[]
  controls: NavControl[]
  crosswalks: NavCrosswalk[]
  signalZones: NavSignalZone[]
  /** Solid building outlines: each is [outer ring, holes...], and a ring is a flat [x0, z0, x1, z1, ...]. */
  buildings: NavBuilding[]
  /** Open water, in the same form, leaving out where roads cross it. */
  water: NavBuilding[]
  /** Trees and shrubs, 5 numbers each: kind (0 ponderosa, 1 leafy tree, 2 shrub), x, y, z, height. */
  plants: number[]
  /** Ground heights in rows from north to south, (cells + 1) per side. Null means flat at 0. */
  terrain: { cells: number; heights: number[] } | null
}
