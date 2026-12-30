/**
 * Ponderosa pines, street trees and shrubs. The baker decides where they stand; this only draws them.
 * Each block of the map has its own set of simple trees, so blocks out of view cost nothing. Close to the
 * camera, detailed trees that cast shadows take over, and the shader hides the simple ones standing there.
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { TileNav } from './navTypes.ts'

/** Numbers per plant in the nav files: kind, x, y, z, height. */
const STRIDE = 5
const PINE = 0
const LEAFY = 1
const SHRUB = 2
/** Meters across. A tile is two blocks wide. */
const BLOCK = 250
/** Detailed trees reach this far, about as far as shadows do. */
const NEAR = 80
/** Meters the camera moves before the detailed trees are chosen again. */
const STEP = 8
/** Shrubs shrink away over the last stretch of `NEAR`, so none pop in. */
const SHRUB_FADE = 22
/** The fog in main.ts hides everything past 560 m. */
const FAR = 540
/** How far branches reach, as a share of height: SPREAD in scripts/bake_bend_tiles.py. */
const REACH = [0.19, 0.36]
/** The most plants of each kind drawn in detail. */
const ROOM = [260, 260, 700]

interface Block {
  x: number
  z: number
  plants: number[]
  meshes: THREE.InstancedMesh[]
}

export class FoliageManager {
  readonly group = new THREE.Group()
  private blocks = new Map<string, Block[]>()
  /** Where the detailed trees were last chosen around, and how far they reach. */
  private center = { value: new THREE.Vector3(Infinity, NEAR, 0) }
  private simple = [simpleTree(pine(false)), simpleTree(leafy(false))]
  private simpleMaterial = material()
  private near: THREE.InstancedMesh[]
  private stale = true

  constructor() {
    this.simpleMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.center = this.center
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec3 center;')
        // Shrinks to nothing where a detailed tree stands instead.
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          transformed *= step(center.y, distance(instanceMatrix[3].xz, center.xz));`)
    }
    this.near = [pine(true), leafy(true), shrub()].map((shape, kind) => {
      const mesh = new THREE.InstancedMesh(shape, kind === SHRUB ? shrubMaterial() : nearMaterial(REACH[kind]), ROOM[kind])
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.setColorAt(0, WHITE)
      mesh.count = 0
      mesh.castShadow = kind !== SHRUB
      mesh.receiveShadow = true
      // They always surround the camera.
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      return mesh
    })
    this.group.add(...this.near)
  }

  /** Plants the tiles that arrived and clears the ones that left. */
  load(tiles: Iterable<TileNav>): void {
    const gone = new Set(this.blocks.keys())
    for (const { tile, plants } of tiles) {
      const id = tile.join('_')
      if (gone.delete(id) || this.blocks.has(id)) continue
      this.blocks.set(id, this.plant(plants))
      this.stale = true
    }
    for (const id of gone) {
      for (const mesh of this.blocks.get(id)!.flatMap((block) => block.meshes)) {
        this.group.remove(mesh)
        mesh.dispose()
      }
      this.blocks.delete(id)
      this.stale = true
    }
  }

  update(camera: THREE.Camera): void {
    const { x, z } = camera.position
    for (const blocks of this.blocks.values()) {
      for (const block of blocks) {
        const visible = Math.hypot(Math.max(0, Math.abs(block.x - x) - BLOCK / 2), Math.max(0, Math.abs(block.z - z) - BLOCK / 2)) < FAR
        for (const mesh of block.meshes) mesh.visible = visible
      }
    }
    const center = this.center.value
    if (!this.stale && Math.hypot(center.x - x, center.z - z) < STEP) return
    this.stale = false
    center.x = x
    center.z = z
    this.chooseNear()
  }

  private chooseNear(): void {
    const { x, z } = this.center.value
    // Too many to draw in detail: bring the edge in for everyone, so no tree is ever missing.
    for (let reach = NEAR; ; reach *= 0.85) {
      this.center.value.y = reach
      if (this.fillNear(x, z, reach)) break
    }
    for (const mesh of this.near) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor!.needsUpdate = true
    }
  }

  /** False if they do not all fit. */
  private fillNear(x: number, z: number, reach: number): boolean {
    for (const mesh of this.near) mesh.count = 0
    for (const blocks of this.blocks.values()) {
      for (const { x: bx, z: bz, plants } of blocks) {
        if (Math.abs(bx - x) > BLOCK / 2 + reach || Math.abs(bz - z) > BLOCK / 2 + reach) continue
        for (let i = 0; i < plants.length; i += STRIDE) {
          const dx = plants[i + 1] - x
          const dz = plants[i + 3] - z
          if (dx * dx + dz * dz >= reach * reach) continue
          const mesh = this.near[plants[i]]
          if (mesh.count === ROOM[plants[i]]) return false
          place(mesh, mesh.count++, plants, i)
        }
      }
    }
    return true
  }

  private plant(plants: number[]): Block[] {
    const blocks = new Map<string, Block>()
    for (let i = 0; i < plants.length; i += STRIDE) {
      const bx = Math.floor(plants[i + 1] / BLOCK)
      const bz = Math.floor(plants[i + 3] / BLOCK)
      const id = `${bx}_${bz}`
      let block = blocks.get(id)
      if (!block) blocks.set(id, block = { x: (bx + 0.5) * BLOCK, z: (bz + 0.5) * BLOCK, plants: [], meshes: [] })
      for (let k = 0; k < STRIDE; k++) block.plants.push(plants[i + k])
    }
    for (const block of blocks.values()) {
      for (const kind of [PINE, LEAFY]) {
        const own: number[] = []
        for (let i = 0; i < block.plants.length; i += STRIDE) if (block.plants[i] === kind) own.push(i)
        if (!own.length) continue
        const mesh = new THREE.InstancedMesh(this.simple[kind], this.simpleMaterial, own.length)
        own.forEach((from, slot) => place(mesh, slot, block.plants, from))
        mesh.computeBoundingSphere()
        mesh.matrixAutoUpdate = false
        block.meshes.push(mesh)
        this.group.add(mesh)
      }
    }
    return [...blocks.values()]
  }
}

const WHITE = new THREE.Color(1, 1, 1)
const matrix = new THREE.Matrix4()
const turn = new THREE.Quaternion()
const at = new THREE.Vector3()
const size = new THREE.Vector3()
const tint = new THREE.Color()

/** Turn, width and shade come from the position, so a tree looks the same from near and far. */
function place(mesh: THREE.InstancedMesh, slot: number, plants: number[], from: number): void {
  const [x, y, z, tall] = [plants[from + 1], plants[from + 2], plants[from + 3], plants[from + 4]]
  const luck = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1
  const other = (luck * 97) % 1
  turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, luck * 2 * Math.PI)
  const wide = tall * (0.84 + other * 0.16)
  // Sunk a little, so none floats on a slope.
  mesh.setMatrixAt(slot, matrix.compose(at.set(x, y - 0.12 - tall * 0.006, z), turn, size.set(wide, tall, wide)))
  const shade = 0.82 + other * 0.36
  mesh.setColorAt(slot, tint.setRGB(shade * (0.94 + luck * 0.16), shade, shade * (0.92 + other * 0.1)))
}

function material(): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ vertexColors: true })
}

/** Leaves out a tree while the camera is among its branches, which only happens off the road. */
function nearMaterial(reach: number): THREE.MeshLambertMaterial {
  const trees = material()
  trees.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec3 aside = instanceMatrix[3].xyz - cameraPosition;
      if (length(aside.xz) < length(instanceMatrix[1].xyz) * ${reach} + 0.4 && -aside.y < length(instanceMatrix[1].xyz)) transformed *= 0.0;`)
  }
  trees.customProgramCacheKey = () => `near ${reach}`
  return trees
}

function shrubMaterial(): THREE.MeshLambertMaterial {
  const shrubs = material()
  shrubs.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      transformed *= 1.0 - smoothstep(${(NEAR - STEP - SHRUB_FADE).toFixed(1)}, ${(NEAR - STEP).toFixed(1)}, distance(instanceMatrix[3].xz, cameraPosition.xz));`)
  }
  return shrubs
}

function simpleTree(shape: THREE.BufferGeometry): THREE.BufferGeometry {
  shape.computeBoundingSphere()
  return shape
}

/*
 * The shapes are one meter tall and are stretched to each plant's height. No branch may reach farther out than
 * SPREAD in scripts/bake_bend_tiles.py, which keeps them off roads, sidewalks and buildings.
 */
const BARK = ['#7f4c35', '#94593c', '#613829']
const NEEDLES = ['#334f30', '#3f6038', '#4a6e40']
const LEAVES = ['#456534', '#54753b', '#648444']
const TRUNK = ['#6d5a48', '#7c6853', '#5c4b3d']
const SAGEBRUSH = ['#66785a', '#76886a', '#586c4c']

function dice(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

/** One flat color per face. `pick` gets the face's middle and how much it faces up. */
function paint(shape: THREE.BufferGeometry, pick: (x: number, y: number, z: number, up: number, face: number) => string): THREE.BufferGeometry {
  const flat = shape.index ? shape.toNonIndexed() : shape
  flat.deleteAttribute('uv')
  flat.computeVertexNormals()
  const { position, normal } = flat.attributes
  const colors = new Float32Array(position.count * 3)
  const color = new THREE.Color()
  for (let i = 0; i < position.count; i += 3) {
    const middle = (axis: 'getX' | 'getY' | 'getZ') => (position[axis](i) + position[axis](i + 1) + position[axis](i + 2)) / 3
    color.set(pick(middle('getX'), middle('getY'), middle('getZ'), normal.getY(i), i / 3))
    for (let k = 0; k < 3; k++) color.toArray(colors, (i + k) * 3)
  }
  flat.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  return flat
}

/** Furrowed bark: dark cracks between plates that change with every face. */
function trunk(low: number, high: number, tall: number, sides: number, rows: number, colors: string[]): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(high, low, tall, sides, rows, true).translate(0, tall / 2, 0),
    (_x, _y, _z, _up, face) => colors[(face * 7 + (face >> 1) * 3) % colors.length])
}

/** A layer of drooping boughs: a ragged skirt, dark beneath. */
function boughs(y: number, radius: number, tall: number, points: number, random: () => number): THREE.BufferGeometry {
  const rim: number[][] = []
  for (let i = 0; i < points; i++) {
    const angle = ((i + random() * 0.4) / points) * 2 * Math.PI
    const reach = radius * (i % 2 ? 0.62 + random() * 0.12 : 0.88 + random() * 0.12)
    rim.push([Math.cos(angle) * reach, y - (i % 2 ? 0 : tall * 0.22), Math.sin(angle) * reach])
  }
  const corners: number[] = []
  for (let i = 0; i < points; i++) {
    const [a, b] = [rim[i], rim[(i + 1) % points]]
    corners.push(0, y + tall, 0, ...b, ...a, 0, y + tall * 0.2, 0, ...a, ...b)
  }
  const shape = new THREE.BufferGeometry()
  shape.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3))
  return paint(shape, (_x, _y, _z, up, face) => up < 0 ? '#1f3521' : NEEDLES[(face >> 1) % 3])
}

/** Ponderosa: a tall bare orange-brown trunk under open layers of dark needles. */
function pine(detailed: boolean): THREE.BufferGeometry {
  const random = dice(5)
  // y, radius and height of each layer, bottom to top.
  const layers = detailed
    ? [[0.3, 0.15, 0.13], [0.4, 0.185, 0.15], [0.51, 0.17, 0.15], [0.62, 0.145, 0.14], [0.73, 0.11, 0.13], [0.84, 0.07, 0.16]]
    : [[0.32, 0.18, 0.28], [0.52, 0.155, 0.26], [0.74, 0.1, 0.26]]
  return mergeGeometries([
    detailed ? trunk(0.024, 0.01, 0.8, 7, 5, BARK) : trunk(0.024, 0.016, 0.4, 3, 1, BARK),
    ...layers.map(([y, radius, tall]) => boughs(y, radius, tall, detailed ? 12 : 6, random)),
  ])!
}

/** A lump of leaves, lighter on top. */
function clump(x: number, y: number, z: number, radius: number, squash: number, detail: number, colors: string[], random: () => number): THREE.BufferGeometry {
  const ball = new THREE.IcosahedronGeometry(radius, detail)
  const { position } = ball.attributes
  // Corners that touch must move together, or the lump tears open.
  const moved = new Map<string, number>()
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].map((v) => v.toFixed(4)).join()
    if (!moved.has(key)) moved.set(key, 0.82 + random() * 0.18)
    const by = moved.get(key)!
    position.setXYZ(i, position.getX(i) * by + x, position.getY(i) * by * squash + y, position.getZ(i) * by + z)
  }
  return paint(ball, (_x, _y, _z, up, face) => colors[up > 0.35 ? 2 : up < -0.3 ? 0 : face % 2])
}

function leafy(detailed: boolean): THREE.BufferGeometry {
  const random = dice(9)
  if (!detailed) return mergeGeometries([trunk(0.03, 0.02, 0.45, 3, 1, TRUNK), clump(0, 0.66, 0, 0.34, 1, 0, LEAVES, random)])!
  return mergeGeometries([
    trunk(0.03, 0.016, 0.5, 6, 2, TRUNK),
    clump(0, 0.7, 0, 0.27, 1.1, 1, LEAVES, random),
    clump(0.15, 0.56, 0.06, 0.18, 0.9, 1, LEAVES, random),
    clump(-0.13, 0.58, 0.1, 0.18, 0.95, 0, LEAVES, random),
    clump(-0.03, 0.54, -0.16, 0.18, 0.9, 0, LEAVES, random),
  ])!
}

function shrub(): THREE.BufferGeometry {
  const random = dice(13)
  return mergeGeometries([
    clump(0, 0.42, 0, 0.5, 1.15, 0, SAGEBRUSH, random),
    clump(0.32, 0.3, 0.14, 0.36, 0.95, 0, SAGEBRUSH, random),
    clump(-0.24, 0.28, -0.26, 0.36, 0.9, 0, SAGEBRUSH, random),
  ])!
}
