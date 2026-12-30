import * as THREE from 'three'
import type { Sightlines } from '../modes/CoPilot.ts'

type HeightAt = (x: number, z: number, from: number) => number

const AMBER = 0xffa62b
const CYAN = 0x35e0ff
const GREEN = 0x5fd38a
const LIFT = 0.05
const ZONE_STEPS = 20
const ZONE_HALF = 1.35
const MAX_RINGS = 10
const DASH = 1.1
const DASH_GAP = 0.8
const MAX_DASHES = 80

/** Paints the 100-foot signal zone, rings and sightlines to people who go first, and the edges of a dual-turn lane. */
export class SightlineOverlay {
  readonly group = new THREE.Group()
  private heightAt: HeightAt
  private zone: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  private dashes: THREE.InstancedMesh
  private rings: THREE.Mesh[] = []
  private lines: THREE.Mesh[] = []
  private amber = paint(AMBER)
  private cyan = paint(CYAN)
  private zoneId = ''
  private guideId = ''
  private spot = { x: 0, y: 0, z: 0, heading: 0 }
  private dummy = new THREE.Object3D()

  constructor(heightAt: HeightAt) {
    this.heightAt = heightAt
    // A strip that is brightest at its start, where the blinker goes on.
    const shape = new THREE.BufferGeometry()
    const colors = new Float32Array((ZONE_STEPS + 1) * 8)
    const index: number[] = []
    for (let i = 0; i <= ZONE_STEPS; i++) {
      const alpha = 1 - 0.55 * Math.sqrt(i / ZONE_STEPS)
      colors.set([1, 1, 1, alpha, 1, 1, 1, alpha], i * 8)
      if (i < ZONE_STEPS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
    }
    shape.setAttribute('position', new THREE.BufferAttribute(new Float32Array((ZONE_STEPS + 1) * 6), 3))
    shape.setAttribute('color', new THREE.BufferAttribute(colors, 4))
    shape.setIndex(index)
    this.zone = new THREE.Mesh(shape, paint(AMBER, true))
    this.dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.16, DASH).rotateX(-Math.PI / 2), paint(CYAN), MAX_DASHES)
    this.zone.frustumCulled = this.dashes.frustumCulled = false
    this.zone.visible = this.dashes.visible = false
    this.dashes.material = paint(CYAN)
    this.group.add(this.zone, this.dashes)
    const ring = new THREE.RingGeometry(0.84, 1, 40).rotateX(-Math.PI / 2)
    const line = new THREE.PlaneGeometry(0.14, 1).rotateX(-Math.PI / 2)
    for (let i = 0; i < MAX_RINGS; i++) {
      this.rings.push(new THREE.Mesh(ring, this.amber))
      this.lines.push(new THREE.Mesh(line, this.amber))
    }
    this.group.add(...this.rings, ...this.lines)
  }

  /** Call every frame. `car` is where the sightlines start. */
  update({ zone, watch, guide }: Sightlines, car: { x: number; y: number; z: number; heading: number }, now: number): void {
    const beat = 0.5 + 0.5 * Math.sin(now * 0.005)
    this.zone.visible = !!zone
    if (zone) {
      if (zone.id !== this.zoneId) this.shapeZone(zone, car.y)
      this.zoneId = zone.id
      this.zone.material.color.setHex(zone.signaled ? GREEN : AMBER)
      this.zone.material.opacity = zone.signaled ? 0.4 : 0.6 + 0.3 * beat
    } else this.zoneId = ''
    this.dashes.visible = !!guide
    if (guide && guide.id !== this.guideId) this.shapeGuide(guide, car.y)
    this.guideId = guide?.id ?? ''

    this.amber.opacity = 0.45 + 0.35 * beat
    this.cyan.opacity = 0.28 + 0.2 * beat
    const fromX = car.x + Math.sin(car.heading) * 2.6
    const fromZ = car.z + Math.cos(car.heading) * 2.6
    for (let i = 0; i < MAX_RINGS; i++) {
      const ring = this.rings[i]
      const line = this.lines[i]
      const seen = watch[i]
      ring.visible = line.visible = !!seen
      if (!seen) continue
      const { x, y, z } = seen.body
      const height = this.heightAt(x, z, y) + LIFT
      ring.material = line.material = seen.now ? this.amber : this.cyan
      // Vehicles know their length; people do not have one.
      const size = 'length' in seen.body ? Math.max(1.5, (seen.body.length as number) * 0.62) : 0.9
      ring.scale.setScalar(size * (1 + 0.1 * beat))
      ring.position.set(x, height, z)
      const reach = Math.hypot(x - fromX, z - fromZ) - size
      line.visible = reach > 1
      const share = (reach / 2) / (reach + size)
      line.position.set(fromX + (x - fromX) * share, (height + car.y + LIFT) / 2, fromZ + (z - fromZ) * share)
      line.rotation.set(0, Math.atan2(x - fromX, z - fromZ), 0)
      line.scale.set(1, 1, Math.max(0.1, reach))
    }
  }

  private shapeZone({ path, from, to }: NonNullable<Sightlines['zone']>, y: number): void {
    const position = this.zone.geometry.attributes.position as THREE.BufferAttribute
    let height = y
    for (let i = 0; i <= ZONE_STEPS; i++) {
      path.sample(from + ((to - from) * i) / ZONE_STEPS, this.spot)
      const { x, z, heading } = this.spot
      height = this.heightAt(x, z, height)
      const [ox, oz] = [Math.cos(heading) * ZONE_HALF, -Math.sin(heading) * ZONE_HALF]
      position.setXYZ(i * 2, x + ox, height + LIFT, z + oz)
      position.setXYZ(i * 2 + 1, x - ox, height + LIFT, z - oz)
    }
    position.needsUpdate = true
  }

  /** Dashes down both edges of the lane. */
  private shapeGuide({ points, width }: NonNullable<Sightlines['guide']>, y: number): void {
    let count = 0
    let left = DASH / 2
    let height = y
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]]
      const [dx, dz] = [b[0] - a[0], b[2] - a[2]]
      const length = Math.hypot(dx, dz)
      while (left < length && count + 1 < MAX_DASHES) {
        const t = left / length
        const [x, z] = [a[0] + dx * t, a[2] + dz * t]
        height = this.heightAt(x, z, height || a[1])
        for (const side of [-1, 1]) {
          const out = (side * width) / 2 / length
          this.dummy.position.set(x + dz * out, height + LIFT, z - dx * out)
          this.dummy.rotation.set(0, Math.atan2(dx, dz), 0)
          this.dummy.updateMatrix()
          this.dashes.setMatrixAt(count++, this.dummy.matrix)
        }
        left += DASH + DASH_GAP
      }
      left -= length
    }
    this.dashes.count = count
    this.dashes.instanceMatrix.needsUpdate = true
  }
}

function paint(color: number, vertexColors = false): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color, vertexColors, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  })
}
