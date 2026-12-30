import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { addWallCoords, buildingMaterial, windowGeometry, windowMaterial } from './BuildingMaterials.ts'
import { waterMaterial } from './environment.ts'
import { grassMaterial, lotMaterial, sidewalkMaterial } from './groundMaterials.ts'
import type { TileManifest, TileNav } from './navTypes.ts'

const FOLDER = 'tiles/'
/** Tiles this far from the car, counted in tiles, are kept: 1 gives a 3x3 grid. */
const RANGE = 1
/** Meters past a tile edge before the grid shifts, so driving along an edge does not reload tiles. */
const EDGE_SLACK = 40
const MAX_LOADING = 2
const RETRY_MS = 5000
/** Tallest step the car can climb; surfaces higher than this are bridges overhead. */
const MAX_STEP = 1.2

/** Stacked layers sit centimeters apart, so depth offsets stop them flickering in the distance. */
const lifted = (offset: number) => ({ polygonOffset: offset !== 0, polygonOffsetFactor: offset, polygonOffsetUnits: offset })
const roadPaint = (offset: number) => new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, ...lifted(offset) })
/** Seconds, for the ripples on the river. */
const rippleTime = { value: 0 }
const LAYERS: Record<string, { material: THREE.Material; casts: boolean }> = {
  Ground: { material: grassMaterial({ vertexColors: true, ...lifted(6) }), casts: false },
  Surfaces: { material: lotMaterial({ vertexColors: true, ...lifted(3) }), casts: false },
  Water: { material: waterMaterial(rippleTime), casts: false },
  Sidewalks: { material: sidewalkMaterial({ vertexColors: true }), casts: false },
  Roads: { material: roadPaint(0), casts: true },
  Markings: { material: roadPaint(-3), casts: false },
  Buildings: { material: buildingMaterial({}), casts: true },
  Windows: { material: windowMaterial(lifted(-1)), casts: false },
}

interface Tile {
  tx: number
  tz: number
  scene: THREE.Object3D
  nav: TileNav
  /** Sloped or raised road pieces, 8 numbers each: x0 y0 z0 x1 y1 z1 left right. */
  ramps: Float32Array
  curbs: DrawnHeights | null
  /** Hills only: pavement there lies above the ground it was draped over. */
  roads: DrawnHeights | null
}

/** Keeps the 3x3 map tiles around the car loaded and answers questions about the ground. */
export class TileStreamer {
  readonly group = new THREE.Group()
  /** Goes up whenever `loadedNav` changes. */
  navVersion = 0
  private manifest: TileManifest | null = null
  private available = new Set<string>()
  private tiles = new Map<string, Tile>()
  private loading = new Set<string>()
  private retryAt = new Map<string, number>()
  private loader = new GLTFLoader()
  private backdrop: THREE.Mesh
  private tx = NaN
  private tz = NaN

  constructor() {
    // Bare ground past the edge of the baked map.
    this.backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2),
      grassMaterial({ color: 0x5a7044, ...lifted(8) }),
    )
    // Below the river, which is cut into the ground.
    this.backdrop.position.y = -1
    this.group.add(this.backdrop)
  }

  async start(): Promise<TileManifest> {
    const manifest = await fetchJson<TileManifest>('manifest.json')
    for (const [tx, tz] of manifest.tiles) this.available.add(key(tx, tz))
    this.manifest = manifest
    return manifest
  }

  /** Nav data for the tiles around the car. */
  *loadedNav(): Iterable<TileNav> {
    for (const tile of this.tiles.values()) yield tile.nav
  }

  /** True once the tile under a point is loaded, or if the map does not cover it. */
  ready(x: number, z: number): boolean {
    if (!this.manifest) return false
    const id = key(this.index(x), this.index(z))
    return this.tiles.has(id) || !this.available.has(id)
  }

  /** True once every tile around the car is loaded. */
  get settled(): boolean {
    if (!this.manifest || this.loading.size) return false
    for (const id of this.available) {
      const [tx, tz] = id.split('_').map(Number)
      if (this.wanted(tx, tz) && !this.tiles.has(id)) return false
    }
    return true
  }

  update(x: number, z: number, seconds: number): void {
    rippleTime.value = seconds
    if (!this.manifest) return
    this.backdrop.position.x = x
    this.backdrop.position.z = z
    const moved = this.moveTo(x, z)
    if (moved) {
      for (const [id, tile] of this.tiles) {
        if (!this.wanted(tile.tx, tile.tz)) this.unload(id, tile)
      }
    }
    if (this.loading.size < MAX_LOADING && this.tiles.size < (2 * RANGE + 1) ** 2) this.loadNearest(x, z)
  }

  /**
   * Height of the surface under a point. `from` is the current height, which decides
   * between driving on a bridge and driving beneath it.
   */
  heightAt(x: number, z: number, from: number): number {
    const tile = this.manifest && this.tiles.get(key(this.index(x), this.index(z)))
    if (!tile) return from
    let best = this.terrainAt(tile, x, z)
    const r = tile.ramps
    for (let i = 0; i < r.length; i += 8) {
      const dx = r[i + 3] - r[i]
      const dz = r[i + 5] - r[i + 2]
      const px = x - r[i]
      const pz = z - r[i + 2]
      const length2 = dx * dx + dz * dz
      const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / length2))
      const gapX = px - t * dx
      const gapZ = pz - t * dz
      const gap = Math.sqrt(gapX * gapX + gapZ * gapZ)
      const side = pz * dx - px * dz > 0 ? gap : -gap
      if (side < r[i + 6] || side > r[i + 7]) continue
      const y = r[i + 1] + t * (r[i + 4] - r[i + 1])
      if (y > best && y <= from + MAX_STEP) best = y
    }
    const reach = Math.max(from, best) + MAX_STEP
    if (tile.roads) best = Math.max(best, tile.roads.heightAt(x, z, reach))
    if (tile.curbs) best = Math.max(best, tile.curbs.heightAt(x, z, reach))
    return best
  }

  private index(meters: number): number {
    return Math.floor(meters / this.manifest!.tileSize)
  }

  private moveTo(x: number, z: number): boolean {
    const size = this.manifest!.tileSize
    const outside = (value: number, tile: number) =>
      !(value > tile * size - EDGE_SLACK && value < (tile + 1) * size + EDGE_SLACK)
    if (!outside(x, this.tx) && !outside(z, this.tz)) return false
    this.tx = this.index(x)
    this.tz = this.index(z)
    return true
  }

  private wanted(tx: number, tz: number): boolean {
    return Math.abs(tx - this.tx) <= RANGE && Math.abs(tz - this.tz) <= RANGE
  }

  private loadNearest(x: number, z: number): void {
    const size = this.manifest!.tileSize
    let nearest = Infinity
    let bestX = 0
    let bestZ = 0
    for (let tx = this.tx - RANGE; tx <= this.tx + RANGE; tx++) {
      for (let tz = this.tz - RANGE; tz <= this.tz + RANGE; tz++) {
        const id = key(tx, tz)
        if (!this.available.has(id) || this.tiles.has(id) || this.loading.has(id)) continue
        if ((this.retryAt.get(id) ?? 0) > performance.now()) continue
        const distance = Math.hypot((tx + 0.5) * size - x, (tz + 0.5) * size - z)
        if (distance < nearest) {
          nearest = distance
          bestX = tx
          bestZ = tz
        }
      }
    }
    if (nearest < Infinity) void this.load(bestX, bestZ)
  }

  private async load(tx: number, tz: number): Promise<void> {
    const id = key(tx, tz)
    this.loading.add(id)
    try {
      const [{ scene }, nav] = await Promise.all([
        this.loader.loadAsync(`${import.meta.env.BASE_URL}${FOLDER}tile_${id}.glb`),
        fetchJson<TileNav>(`tile_${id}_nav.json`),
      ])
      prepare(scene)
      if (this.wanted(tx, tz)) {
        const size = this.manifest!.tileSize
        this.tiles.set(id, { tx, tz, scene, nav, ramps: collectRamps(nav), curbs: DrawnHeights.from(scene, 'Sidewalks', tx * size, tz * size, size), roads: nav.terrain ? DrawnHeights.from(scene, 'Roads', tx * size, tz * size, size) : null })
        this.group.add(scene)
        this.navVersion++
      } else {
        disposeGeometry(scene)
      }
    } catch (error) {
      console.warn(`Map tile ${id} did not load; trying again soon.`, error)
      this.retryAt.set(id, performance.now() + RETRY_MS)
    } finally {
      this.loading.delete(id)
    }
  }

  private unload(id: string, tile: Tile): void {
    this.tiles.delete(id)
    this.navVersion++
    this.group.remove(tile.scene)
    disposeGeometry(tile.scene)
  }

  private terrainAt(tile: Tile, x: number, z: number): number {
    const terrain = tile.nav.terrain
    if (!terrain) return 0
    const { cells, heights } = terrain
    const size = this.manifest!.tileSize
    const i = Math.max(0, Math.min(cells - 1e-6, ((x - tile.tx * size) / size) * cells))
    const j = Math.max(0, Math.min(cells - 1e-6, ((z - tile.tz * size) / size) * cells))
    const i0 = Math.floor(i)
    const j0 = Math.floor(j)
    const at = j0 * (cells + 1) + i0
    const north = heights[at] + (heights[at + 1] - heights[at]) * (i - i0)
    const south = heights[at + cells + 1] + (heights[at + cells + 2] - heights[at + cells + 1]) * (i - i0)
    return north + (south - north) * (j - j0)
  }
}

const CURB_CELL = 10

/** Looks up the height of sidewalks or roads from their own triangles, so tires and feet meet what is drawn. */
class DrawnHeights {
  private x0: number
  private z0: number
  private across: number
  /** x, y, z of three corners each. */
  private corners: Float32Array
  /** The triangles over each square: those of square i are `list[starts[i]]` up to `list[starts[i + 1]]`. */
  private starts: Int32Array
  private list: Int32Array

  static from(scene: THREE.Object3D, name: string, x0: number, z0: number, size: number): DrawnHeights | null {
    const mesh = scene.getObjectByName(name)
    return mesh instanceof THREE.Mesh ? new DrawnHeights(mesh.geometry as THREE.BufferGeometry, x0, z0, size) : null
  }

  private constructor(geometry: THREE.BufferGeometry, x0: number, z0: number, size: number) {
    this.x0 = x0
    this.z0 = z0
    this.across = Math.ceil(size / CURB_CELL)
    const { position } = geometry.attributes
    const index = geometry.index!
    const corners: number[] = []
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)]
      const area = (position.getX(b) - position.getX(a)) * (position.getZ(c) - position.getZ(a))
        - (position.getX(c) - position.getX(a)) * (position.getZ(b) - position.getZ(a))
      // The upright faces have no area from above.
      if (Math.abs(area) < 1e-4) continue
      for (const v of [a, b, c]) corners.push(position.getX(v), position.getY(v), position.getZ(v))
    }
    this.corners = new Float32Array(corners)
    const cells: number[][] = Array.from({ length: this.across ** 2 }, () => [])
    const cell = (meters: number, from: number) => Math.max(0, Math.min(this.across - 1, Math.floor((meters - from) / CURB_CELL)))
    for (let t = 0; t < corners.length; t += 9) {
      const xs = [corners[t], corners[t + 3], corners[t + 6]]
      const zs = [corners[t + 2], corners[t + 5], corners[t + 8]]
      for (let j = cell(Math.min(...zs), z0); j <= cell(Math.max(...zs), z0); j++) {
        for (let i = cell(Math.min(...xs), x0); i <= cell(Math.max(...xs), x0); i++) cells[j * this.across + i].push(t)
      }
    }
    this.starts = new Int32Array(cells.length + 1)
    cells.forEach((list, i) => { this.starts[i + 1] = this.starts[i] + list.length })
    this.list = Int32Array.from(cells.flat())
  }

  /** The highest surface no higher than `ceiling`; -Infinity where there is none. */
  heightAt(x: number, z: number, ceiling: number): number {
    const i = Math.floor((x - this.x0) / CURB_CELL)
    const j = Math.floor((z - this.z0) / CURB_CELL)
    if (i < 0 || j < 0 || i >= this.across || j >= this.across) return -Infinity
    let best = -Infinity
    const c = this.corners
    const at = j * this.across + i
    for (let k = this.starts[at]; k < this.starts[at + 1]; k++) {
      const t = this.list[k]
      const ax = c[t]
      const az = c[t + 2]
      const abx = c[t + 3] - ax
      const abz = c[t + 5] - az
      const acx = c[t + 6] - ax
      const acz = c[t + 8] - az
      const area = abx * acz - acx * abz
      const u = ((x - ax) * acz - acx * (z - az)) / area
      const v = (abx * (z - az) - (x - ax) * abz) / area
      if (u < 0 || v < 0 || u + v > 1) continue
      const y = c[t + 1] + u * (c[t + 4] - c[t + 1]) + v * (c[t + 7] - c[t + 1])
      if (y > best && y <= ceiling) best = y
    }
    return best
  }
}

function key(tx: number, tz: number): string {
  return `${tx}_${tz}`
}

async function fetchJson<T>(name: string): Promise<T> {
  const response = await fetch(`${import.meta.env.BASE_URL}${FOLDER}${name}`)
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  return (await response.json()) as T
}

/** Swaps in the shared materials and sets up shadows. */
function prepare(scene: THREE.Object3D): void {
  const panes = scene.getObjectByName('Windows')
  if (panes instanceof THREE.Points) {
    const windows = new THREE.Mesh(windowGeometry(panes.geometry.attributes.position), panes.material)
    windows.name = 'Windows'
    panes.geometry.dispose()
    panes.removeFromParent()
    scene.add(windows)
  }
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    const layer = LAYERS[object.name] ?? LAYERS.Buildings
    ;(object.material as THREE.Material).dispose()
    object.material = layer.material
    if (object.name === 'Buildings') addWallCoords(object.geometry)
    object.castShadow = layer.casts
    object.receiveShadow = true
    object.matrixAutoUpdate = false
  })
}

/** Materials are shared between tiles, so only the geometry is freed. */
function disposeGeometry(scene: THREE.Object3D): void {
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh) object.geometry.dispose()
  })
}

function collectRamps(nav: TileNav): Float32Array {
  const out: number[] = []
  for (const link of nav.links) {
    const line = link.centerline
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]
      const b = line[i]
      if (a[1] < 0.02 && b[1] < 0.02) continue
      if (a[0] === b[0] && a[2] === b[2]) continue
      out.push(...a, ...b, ...link.edges)
    }
  }
  return new Float32Array(out)
}
