/** Stylized low-poly people, in parts that hinge at the shoulder, elbow, hip and knee. About 1.75 m tall, facing +Z. */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export const HIP = 0.9
export const KNEE = 0.48
export const SHOULDER = 1.42
export const ELBOW = 1.14
export const LIMBS = { hipX: 0.095, shoulderX: 0.235 }

export const SKIN = [0xe0b08c, 0xc99b78, 0x9a6a48, 0x6e4a33]
export const HAIR = [0x2a1d16, 0x5b3b22, 0x14110f, 0xa67c45, 0x8b8680]
export const TROUSERS = [0x2b3240, 0x3d4a63, 0x4b4238, 0x23262a, 0x6b6250]

export type PersonMeshes = Record<'torso' | 'head' | 'hair' | 'sleeve' | 'forearm' | 'thigh' | 'shin', THREE.InstancedMesh>

/** A rounded skin through oval slices: height, half width, half depth, and how far forward the middle is. */
function slices(list: readonly (readonly [y: number, w: number, d: number, z?: number])[], sides = 8): THREE.BufferGeometry {
  const position: number[] = []
  const index: number[] = []
  for (const [y, w, d, z = 0] of list) {
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * 2 * Math.PI
      position.push(Math.cos(a) * w, y, Math.sin(a) * d + z)
    }
  }
  const [bottom, top] = [list[0], list[list.length - 1]]
  position.push(0, bottom[0], bottom[3] ?? 0, 0, top[0], top[3] ?? 0)
  const last = (list.length - 1) * sides
  const caps = list.length * sides
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides
    for (let r = 0; r < last; r += sides) index.push(r + i, r + sides + i, r + next, r + next, r + sides + i, r + sides + next)
    index.push(caps, i, next, caps + 1, last + next, last + i)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  return geometry
}

/** Multiplies the person's own color for this part; white leaves it as it is. */
function tint(geometry: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const color = new THREE.Color(hex)
  const colors = new Float32Array(geometry.attributes.position.count * 3)
  for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
  return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
}

export function personMeshes(most: number): PersonMeshes {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true })
  const make = (parts: THREE.BufferGeometry[], count: number) => {
    const mesh = new THREE.InstancedMesh(mergeGeometries(parts), material, count)
    mesh.count = 0
    mesh.castShadow = true
    return mesh
  }
  const white = 0xffffff
  return {
    // A jacket, wider at the shoulders than the waist, with a darker hem.
    torso: make([
      tint(slices([[0.86, 0.165, 0.115], [0.93, 0.17, 0.12]], 10), 0x8a8a8a),
      tint(slices([[0.93, 0.17, 0.12], [1.08, 0.158, 0.112], [1.27, 0.19, 0.125, 0.01], [1.4, 0.205, 0.115], [1.465, 0.14, 0.085], [1.49, 0.07, 0.065]], 10), white),
    ], most),
    head: make([
      tint(slices([[1.46, 0.052, 0.055], [1.55, 0.05, 0.055, 0.01]]), 0xe8e8e8),
      tint(slices([[1.525, 0.045, 0.05, 0.03], [1.57, 0.075, 0.085, 0.015], [1.65, 0.09, 0.105, 0.005], [1.72, 0.082, 0.098], [1.765, 0.045, 0.055]], 10), white),
      tint(slices([[1.6, 0.014, 0.012, 0.108], [1.65, 0.008, 0.008, 0.104]], 5), white),
    ], most),
    hair: make([tint(slices([[1.58, 0.07, 0.05, -0.065], [1.66, 0.099, 0.09, -0.028], [1.72, 0.097, 0.108, -0.01], [1.775, 0.065, 0.075, -0.005], [1.795, 0.02, 0.03]], 10), white)], most),
    // Limbs hang down from their hinge at the origin.
    sleeve: make([tint(slices([[ELBOW - SHOULDER - 0.02, 0.045, 0.047], [-0.1, 0.053, 0.056], [-0.01, 0.06, 0.06], [0.03, 0.035, 0.04]]), white)], most * 2),
    forearm: make([
      tint(slices([[-0.24, 0.028, 0.03], [-0.1, 0.037, 0.038], [0.01, 0.038, 0.04]]), white),
      tint(slices([[-0.33, 0.018, 0.03, 0.008], [-0.28, 0.026, 0.042, 0.005], [-0.23, 0.026, 0.03]], 6), white),
    ], most * 2),
    thigh: make([tint(slices([[KNEE - HIP - 0.02, 0.056, 0.06], [-0.2, 0.074, 0.08], [0.0, 0.086, 0.098], [0.04, 0.06, 0.07]]), white)], most * 2),
    shin: make([
      tint(slices([[-0.41, 0.045, 0.05], [-0.15, 0.056, 0.062, -0.005], [0.02, 0.055, 0.058]]), white),
      tint(slices([[-0.48, 0.05, 0.135, 0.045], [-0.44, 0.05, 0.13, 0.042], [-0.39, 0.042, 0.06, 0.0]]), 0x3a3a3a),
    ], most * 2),
  }
}
