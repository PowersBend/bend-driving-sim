/** Low-poly, unbadged vehicle shapes for traffic. +Z forward, origin on the ground under the middle. */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export type TrafficKind = 'wagon' | 'pickup' | 'sedan' | 'van' | 'bus' | 'cyclist'

export interface KindSpec {
  length: number
  width: number
  wheelRadius: number
  /** Distance between the axles. */
  wheelbase: number
  /** Tail and signal lamps sit at this height. */
  lampHeight: number
  /** How often it appears among motor vehicles. */
  share: number
  colors: number[]
}

/** Pacific Northwest paint: forest, water, rain and a little rust. */
const PAINT = [0x2f4a3a, 0x2c4b66, 0x6b7a80, 0xd9dcdd, 0x1f2326, 0x8a2f27, 0x5d6b4a, 0xb8bfc4, 0x3f6b73, 0x9a5b2e]

export const KINDS: Record<TrafficKind, KindSpec> = {
  wagon: { length: 4.86, width: 1.86, wheelRadius: 0.35, wheelbase: 2.75, lampHeight: 0.95, share: 0.36, colors: PAINT },
  pickup: { length: 5.8, width: 2.03, wheelRadius: 0.4, wheelbase: 3.6, lampHeight: 1.05, share: 0.26, colors: PAINT },
  sedan: { length: 4.65, width: 1.8, wheelRadius: 0.33, wheelbase: 2.7, lampHeight: 0.85, share: 0.24, colors: PAINT },
  van: { length: 5.9, width: 2.02, wheelRadius: 0.36, wheelbase: 3.65, lampHeight: 1.0, share: 0.1, colors: [0xe8e9e6, 0xd9dcdd, 0x2c4b66] },
  bus: { length: 12.2, width: 2.55, wheelRadius: 0.5, wheelbase: 6.2, lampHeight: 1.1, share: 0.04, colors: [0xdfe6e4] },
  cyclist: { length: 1.8, width: 0.6, wheelRadius: 0.34, wheelbase: 1.05, lampHeight: 0.85, share: 0, colors: [0xd4e634, 0xff7a1f, 0x2aa7d9, 0xe2413a, 0x6a4fa0] },
}

const GLASS = 0x2b3a46
const TRIM = 0x23262a
const SKIN = 0xc99b78

type Block = [w: number, h: number, l: number, x: number, y: number, z: number, taper?: number]

/** A box; `taper` pulls in the top front and back, for windows and noses. */
function block([w, h, l, x, y, z, taper = 0]: Block): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(w, h, l)
  if (taper) {
    const position = geometry.attributes.position
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) > 0) position.setZ(i, position.getZ(i) - Math.sign(position.getZ(i)) * taper)
    }
    geometry.computeVertexNormals()
  }
  return geometry.translate(x, y, z)
}

function colored(parts: [number, Block][]): THREE.BufferGeometry {
  const color = new THREE.Color()
  return mergeGeometries(parts.map(([hex, shape]) => {
    const geometry = block(shape)
    color.setHex(hex)
    const colors = new Float32Array(geometry.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  }))
}

const merged = (blocks: Block[]) => mergeGeometries(blocks.map(block))

/** The painted shell, and the glass and trim that keep their own colors. */
export function bodyGeometry(kind: TrafficKind): { paint: THREE.BufferGeometry; detail: THREE.BufferGeometry } {
  const { length: L, width: W, wheelRadius: r } = KINDS[kind]
  const floor = r * 0.8
  const bumpers: [number, Block][] = [
    [TRIM, [W * 0.98, 0.22, 0.16, 0, floor + 0.11, L / 2 - 0.08]],
    [TRIM, [W * 0.98, 0.22, 0.16, 0, floor + 0.11, -L / 2 + 0.08]],
  ]
  switch (kind) {
    case 'wagon':
      return {
        paint: merged([[W, 0.62, L - 0.12, 0, floor + 0.31, 0], [W * 0.9, 0.09, 2.15, 0, 1.64, -0.75]]),
        detail: colored([...bumpers, [GLASS, [W * 0.92, 0.56, 2.9, 0, 1.33, -0.6, 0.35]]]),
      }
    case 'sedan':
      return {
        paint: merged([[W, 0.55, L - 0.12, 0, floor + 0.27, 0], [W * 0.82, 0.07, 1.15, 0, 1.43, -0.35]]),
        detail: colored([...bumpers, [GLASS, [W * 0.9, 0.57, 2.35, 0, 1.11, -0.3, 0.55]]]),
      }
    case 'pickup':
      return {
        paint: merged([
          [W, 0.62, 3.6, 0, floor + 0.31, 1.0], [W * 0.94, 0.09, 1.55, 0, 1.93, 0.45],
          [0.09, 0.62, 2.1, W / 2 - 0.05, floor + 0.31, -1.82], [0.09, 0.62, 2.1, -W / 2 + 0.05, floor + 0.31, -1.82],
          [W, 0.62, 0.09, 0, floor + 0.31, -2.83],
        ]),
        detail: colored([...bumpers, [TRIM, [W * 0.92, 0.1, 2.1, 0, floor + 0.05, -1.82]],
          [GLASS, [W * 0.93, 0.95, 2.05, 0, 1.43, 0.45, 0.28]]]),
      }
    case 'van':
      return {
        paint: merged([
          [W, 2.2, 4.3, 0, floor + 1.1, -0.72], [W, 1.0, 1.45, 0, floor + 0.5, 2.15],
          [W * 0.97, 0.42, 1.0, 0, 2.28, 1.45, 0.3],
        ]),
        detail: colored([...bumpers, [GLASS, [W * 0.94, 0.82, 1.05, 0, 1.69, 1.95, 0.3]]]),
      }
    case 'bus':
      return {
        paint: merged([[W, 1.05, L - 0.1, 0, floor + 0.53, 0], [W, 0.5, L - 0.1, 0, 2.9, 0]]),
        detail: colored([...bumpers,
          [GLASS, [W * 0.97, 1.2, L - 0.35, 0, 2.05, 0, 0.05]],
          [0x1f7a6b, [W + 0.02, 0.24, L - 0.4, 0, 1.25, 0]]]),
      }
    case 'cyclist':
      // The rider's jacket takes the paint color.
      return {
        paint: merged([[0.42, 0.62, 0.3, 0, 1.25, 0.02], [0.3, 0.14, 0.34, 0, 1.74, 0.2]]),
        detail: colored([
          [TRIM, [0.05, 0.05, 1.05, 0, 0.62, 0]], [TRIM, [0.05, 0.5, 0.05, 0, 0.68, -0.22]],
          [TRIM, [0.05, 0.55, 0.05, 0, 0.66, 0.45]], [TRIM, [0.46, 0.04, 0.05, 0, 0.95, 0.45]],
          [TRIM, [0.3, 0.55, 0.2, 0, 0.72, -0.08]], [SKIN, [0.22, 0.24, 0.22, 0, 1.6, 0.16]],
        ]),
      }
  }
}

/** A tire with a light hub bar, so spinning shows. Radius 1, axle along X. */
export function wheelGeometry(): THREE.BufferGeometry {
  const color = new THREE.Color()
  const paint = (geometry: THREE.BufferGeometry, hex: number) => {
    const colors = new Float32Array(geometry.attributes.position.count * 3)
    color.setHex(hex)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  }
  return mergeGeometries([
    paint(new THREE.CylinderGeometry(1, 1, 0.62, 12).rotateZ(Math.PI / 2), 0x141618),
    paint(new THREE.BoxGeometry(0.66, 1.15, 0.24), 0xaeb4b9),
  ])
}
