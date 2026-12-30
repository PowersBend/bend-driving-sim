/** Low-poly, unbadged vehicle shapes for traffic. +Z forward, origin on the ground under the middle. */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export type TrafficKind = 'wagon' | 'pickup' | 'sedan' | 'van' | 'bus' | 'cyclist'

/** Meters left of the middle, up, and forward of the vehicle's middle, then width and height. */
export type Lamp = readonly [x: number, y: number, z: number, w: number, h: number]

export interface VehicleShape {
  paint: THREE.BufferGeometry
  detail: THREE.BufferGeometry
}

export interface KindSpec {
  length: number
  width: number
  wheelRadius: number
  /** Distance between the axles. */
  wheelbase: number
  /** The lamps that light up, set into the model's housings. The left one of each pair. */
  lamps: Record<'brake' | 'rearTurn' | 'frontTurn', Lamp>
  /** How often it appears among motor vehicles. */
  share: number
  colors: number[]
}

/** Pacific Northwest paint: forest, water, rain and a little rust. */
const PAINT = [0x2f4a3a, 0x2c4b66, 0x6b7a80, 0xd9dcdd, 0x1f2326, 0x8a2f27, 0x5d6b4a, 0xb8bfc4, 0x3f6b73, 0x9a5b2e]

/** Sizes must match SIZES in scripts/build_traffic_fleet.py. */
export const KINDS: Record<TrafficKind, KindSpec> = {
  wagon: { length: 4.86, width: 1.86, wheelRadius: 0.35, wheelbase: 2.75, 
    lamps: { brake: [0.73, 0.95, -2.4, 0.19, 0.12], rearTurn: [0.73, 0.8, -2.4, 0.19, 0.1], frontTurn: [0.62, 0.655, 2.4, 0.24, 0.06] },
    share: 0.36, colors: PAINT },
  pickup: { length: 5.8, width: 2.03, wheelRadius: 0.4, wheelbase: 3.6, 
    lamps: { brake: [0.92, 1.03, -2.89, 0.14, 0.14], rearTurn: [0.92, 0.87, -2.89, 0.14, 0.13], frontTurn: [0.74, 0.81, 2.88, 0.26, 0.07] },
    share: 0.26, colors: PAINT },
  sedan: { length: 4.65, width: 1.8, wheelRadius: 0.33, wheelbase: 2.7, 
    lamps: { brake: [0.67, 0.8, -2.3, 0.15, 0.12], rearTurn: [0.52, 0.8, -2.3, 0.12, 0.1], frontTurn: [0.57, 0.565, 2.29, 0.24, 0.05] },
    share: 0.24, colors: PAINT },
  van: { length: 5.9, width: 2.02, wheelRadius: 0.36, wheelbase: 3.65, 
    lamps: { brake: [0.92, 1.28, -2.94, 0.12, 0.2], rearTurn: [0.92, 1.04, -2.94, 0.12, 0.18], frontTurn: [0.71, 0.75, 2.92, 0.24, 0.07] },
    share: 0.1, colors: [0xe8e9e6, 0xd9dcdd, 0x2c4b66] },
  bus: { length: 12.2, width: 2.55, wheelRadius: 0.5, wheelbase: 6.2, 
    lamps: { brake: [1.02, 1.62, -6.08, 0.15, 0.2], rearTurn: [1.02, 1.38, -6.08, 0.15, 0.2], frontTurn: [0.95, 0.69, 6.1, 0.3, 0.09] },
    share: 0.04, colors: [0xdfe6e4] },
  cyclist: { length: 1.8, width: 0.6, wheelRadius: 0.34, wheelbase: 1.05, 
    lamps: { brake: [0, 0.86, -0.45, 0.06, 0.06], rearTurn: [0.09, 0.86, -0.42, 0.05, 0.05], frontTurn: [0.14, 0.95, 0.45, 0.05, 0.05] },
    share: 0, colors: [0xd4e634, 0xff7a1f, 0x2aa7d9, 0xe2413a, 0x6a4fa0] },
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

/** Simple boxes that stand in until the real model arrives, and stay if it cannot load: a painted shell, and glass and trim. */
export function bodyGeometry(kind: TrafficKind): VehicleShape {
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

/** A thin bicycle tire and rim with wire spokes. Radius 1, axle along X. */
export function bikeWheelGeometry(): THREE.BufferGeometry {
  const color = new THREE.Color()
  const paint = (geometry: THREE.BufferGeometry, hex: number) => {
    const colors = new Float32Array(geometry.attributes.position.count * 3)
    color.setHex(hex)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  }
  const parts = [
    paint(new THREE.TorusGeometry(0.95, 0.05, 5, 22).rotateY(Math.PI / 2), 0x17191b),
    paint(new THREE.TorusGeometry(0.88, 0.03, 4, 22).rotateY(Math.PI / 2), 0xaeb4b9),
    paint(new THREE.CylinderGeometry(0.07, 0.07, 0.24, 6).rotateZ(Math.PI / 2), 0xaeb4b9),
  ]
  for (let i = 0; i < 6; i++) parts.push(paint(new THREE.BoxGeometry(0.014, 1.76, 0.014).rotateX((i * Math.PI) / 6), 0xc4c9cd))
  return mergeGeometries(parts)
}

/** A tire with rounded shoulders on a five-spoke wheel, so spinning shows. Radius 1, axle along X. */
export function wheelGeometry(): THREE.BufferGeometry {
  const color = new THREE.Color()
  const paint = (geometry: THREE.BufferGeometry, hex: number) => {
    const colors = new Float32Array(geometry.attributes.position.count * 3)
    color.setHex(hex)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    return geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  }
  const profile = [[0.68, -0.3], [0.9, -0.33], [1, -0.24], [1, 0.24], [0.9, 0.33], [0.68, 0.3]].map(([r, w]) => new THREE.Vector2(r, w))
  const parts = [
    paint(new THREE.LatheGeometry(profile, 18).rotateZ(Math.PI / 2), 0x17191b),
    paint(new THREE.CylinderGeometry(0.69, 0.69, 0.46, 18).rotateZ(Math.PI / 2), 0x25282b),
    paint(new THREE.CylinderGeometry(0.17, 0.17, 0.6, 8).rotateZ(Math.PI / 2), 0xb4babf),
  ]
  for (let i = 0; i < 5; i++) {
    parts.push(paint(new THREE.BoxGeometry(0.56, 0.6, 0.15).translate(0, 0.38, 0).rotateX((i * 2 * Math.PI) / 5), 0xb4babf))
  }
  return mergeGeometries(parts)
}
