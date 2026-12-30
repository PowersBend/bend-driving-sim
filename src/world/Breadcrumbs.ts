import * as THREE from 'three'
import type { DrivePath } from './laneGraph.ts'

type HeightAt = (x: number, z: number, from: number) => number

const COUNT = 12
const SPACING = 7
/** The nearest one is this far ahead of the car. */
const FIRST = 9
const LIFT = 0.06

/** Faint chevrons on the pavement that show the way along a route. */
export class Breadcrumbs {
  readonly mesh: THREE.InstancedMesh
  private heightAt: HeightAt
  private spot = { x: 0, y: 0, z: 0, heading: 0 }
  private dummy = new THREE.Object3D()
  private shown = NaN
  private path: DrivePath | null = null

  constructor(heightAt: HeightAt) {
    this.heightAt = heightAt
    const shape = new THREE.BufferGeometry()
    // A chevron pointing along +Z, lying flat.
    const half = 0.75
    const points = [[0, 0.55], [half, -0.2], [half, -0.6], [0, 0.15], [-half, -0.6], [-half, -0.2]]
    shape.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap(([x, z]) => [x, 0, z]), 3))
    shape.setIndex([0, 3, 1, 1, 3, 2, 0, 5, 3, 3, 5, 4])
    const paint = new THREE.MeshBasicMaterial({ toneMapped: false,
      color: 0x7fe9ff, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
    })
    this.mesh = new THREE.InstancedMesh(shape, paint, COUNT)
    this.mesh.visible = false
    this.mesh.frustumCulled = false
  }

  /** `s` is how far along the path the car is; a null path hides them. */
  update(path: DrivePath | null, s: number, y: number): void {
    this.mesh.visible = !!path
    if (!path) return
    // They stay put on the road, and the car drives over them.
    const first = Math.ceil((s + FIRST) / SPACING)
    if (first === this.shown && path === this.path) return
    this.shown = first
    this.path = path
    let count = 0
    let height = y
    for (let i = 0; i < COUNT; i++) {
      const at = (first + i) * SPACING
      if (at > path.end) break
      path.sample(at, this.spot)
      const { x, z, heading } = this.spot
      height = this.heightAt(x, z, height)
      this.dummy.position.set(x, height + LIFT, z)
      this.dummy.rotation.set(0, heading, 0)
      this.dummy.updateMatrix()
      this.mesh.setMatrixAt(count++, this.dummy.matrix)
    }
    this.mesh.count = count
    this.mesh.instanceMatrix.needsUpdate = true
  }
}
