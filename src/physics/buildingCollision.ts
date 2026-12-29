/**
 * "Deflect and slide" collision between the car and building outlines, seen from above.
 * The car is pushed back out of a wall, turned gently along it and slowed by how squarely it hit.
 */

/** [outer ring, holes...], each a flat [x0, z0, x1, z1, ...]. */
export type Footprint = readonly (readonly number[])[]

/** What the collision needs from the car. VehicleState satisfies it. */
export interface Body {
  x: number
  z: number
  heading: number
  speed: number
}

const CELL = 24
/** Left between the car and a wall after a push, so contact does not flicker. */
const SKIN = 0.02
const PASSES = 4
/** Fastest the car is turned to run along a wall. */
const DEFLECT_RATE = 1.6
/** Hits squarer than this stop the car rather than turning it. */
const GLANCING = Math.sin((62 * Math.PI) / 180)
/** Seconds clear of every wall before the next touch counts as a new bump. */
const QUIET = 0.6
/** Softest touch worth reporting, in m/s into the wall. */
const AUDIBLE = 0.35

interface Solid {
  rings: Footprint
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export class BuildingCollider {
  /** Speed into the wall of a bump that began during the last step, or 0. */
  impact = 0
  private cells = new Map<number, Solid[]>()
  private near: Solid[] = []
  private clear = QUIET
  private push = { x: 0, z: 0, depth: 0 }
  private total = { x: 0, z: 0 }

  load(footprints: Iterable<Footprint>): void {
    this.cells.clear()
    for (const rings of footprints) {
      const outer = rings[0]
      const solid: Solid = { rings, minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity }
      for (let i = 0; i < outer.length; i += 2) {
        solid.minX = Math.min(solid.minX, outer[i])
        solid.maxX = Math.max(solid.maxX, outer[i])
        solid.minZ = Math.min(solid.minZ, outer[i + 1])
        solid.maxZ = Math.max(solid.maxZ, outer[i + 1])
      }
      for (let cx = Math.floor(solid.minX / CELL); cx <= Math.floor(solid.maxX / CELL); cx++) {
        for (let cz = Math.floor(solid.minZ / CELL); cz <= Math.floor(solid.maxZ / CELL); cz++) {
          const key = cellKey(cx, cz)
          const list = this.cells.get(key)
          if (list) list.push(solid)
          else this.cells.set(key, [solid])
        }
      }
    }
  }

  /** True if a car of this size at this pose overlaps a building. */
  overlaps(body: Body, length: number, width: number): boolean {
    this.gather(body.x, body.z, Math.hypot(length, width) / 2)
    return this.near.length > 0 && this.deepest(body, length / 2, width / 2)
  }

  /**
   * Corrects a car that has just moved from `before`. It can never be left wedged:
   * if no push frees it, it goes back to where it was.
   */
  resolve(body: Body, before: Body, length: number, width: number, dt: number): void {
    this.impact = 0
    this.gather(body.x, body.z, Math.hypot(length, width) / 2 + 1)
    const halfLength = length / 2
    const halfWidth = width / 2
    this.total.x = this.total.z = 0
    let passes = 0
    while (passes < PASSES && this.near.length && this.deepest(body, halfLength, halfWidth)) {
      const { x, z, depth } = this.push
      body.x += x * (depth + SKIN)
      body.z += z * (depth + SKIN)
      this.total.x += x * depth
      this.total.z += z * depth
      passes++
    }
    if (!passes) {
      this.clear += dt
      return
    }

    const size = Math.hypot(this.total.x, this.total.z)
    if (size > 1e-9) this.slide(body, this.total.x / size, this.total.z / size, dt)

    // Squeezed between two walls: stay put, unless the car was already inside something.
    if (passes === PASSES && this.deepest(body, halfLength, halfWidth) && !this.overlaps(before, length, width)) {
      body.x = before.x
      body.z = before.z
      body.heading = before.heading
      body.speed = 0
    }
  }

  /** `nx, nz` points out of the wall. */
  private slide(body: Body, nx: number, nz: number, dt: number): void {
    const sign = body.speed < 0 ? -1 : 1
    const speed = Math.abs(body.speed)
    const vx = Math.sin(body.heading) * sign
    const vz = Math.cos(body.heading) * sign
    const into = Math.max(0, -(vx * nx + vz * nz))
    if (into === 0) return
    const first = this.clear >= QUIET
    this.clear = 0
    if (first && into * speed > AUDIBLE) this.impact = into * speed

    let kept = speed
    // The first blow takes the part of the speed aimed into the wall; after that the wall just drags.
    if (first) kept *= 1 - into * into
    kept = Math.max(0, kept - (into > GLANCING ? 40 : 2.5 * into) * dt)
    body.speed = sign * kept

    if (into > GLANCING) return
    // Turn toward whichever way along the wall the car was already going.
    const along = vx * -nz + vz * nx >= 0 ? 1 : -1
    const target = Math.atan2(-nz * along * sign, nx * along * sign)
    const off = Math.atan2(Math.sin(target - body.heading), Math.cos(target - body.heading))
    body.heading += Math.sign(off) * Math.min(Math.abs(off), DEFLECT_RATE * dt * Math.min(1, speed / 3))
  }

  private gather(x: number, z: number, reach: number): void {
    this.near.length = 0
    for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
      for (let cz = Math.floor((z - reach) / CELL); cz <= Math.floor((z + reach) / CELL); cz++) {
        const list = this.cells.get(cellKey(cx, cz))
        if (!list) continue
        for (const solid of list) {
          if (x + reach < solid.minX || x - reach > solid.maxX || z + reach < solid.minZ || z - reach > solid.maxZ) continue
          if (!this.near.includes(solid)) this.near.push(solid)
        }
      }
    }
  }

  /**
   * Finds the deepest overlap and the way out of it, into `push`. Checks the car's four corners against
   * each building, and each building corner against the car, so a sharp edge cannot poke into a door.
   */
  private deepest(body: Body, halfLength: number, halfWidth: number): boolean {
    const sin = Math.sin(body.heading)
    const cos = Math.cos(body.heading)
    const push = this.push
    push.depth = 0
    for (const solid of this.near) {
      // The middle of the car is inside: corners would pull both ways, so head straight for the nearest wall.
      if (inside(solid.rings, body.x, body.z)) {
        nearestEdge(solid.rings, body.x, body.z)
        push.depth = edge.distance + halfWidth
        push.x = (edge.x - body.x) / (edge.distance || 1)
        push.z = (edge.z - body.z) / (edge.distance || 1)
        return true
      }
      for (let corner = 0; corner < 4; corner++) {
        const forward = corner < 2 ? halfLength : -halfLength
        const left = corner % 2 ? halfWidth : -halfWidth
        const x = body.x + sin * forward + cos * left
        const z = body.z + cos * forward - sin * left
        if (x < solid.minX || x > solid.maxX || z < solid.minZ || z > solid.maxZ || !inside(solid.rings, x, z)) continue
        nearestEdge(solid.rings, x, z)
        if (edge.distance <= push.depth) continue
        push.depth = edge.distance
        push.x = (edge.x - x) / (edge.distance || 1)
        push.z = (edge.z - z) / (edge.distance || 1)
      }
      for (const ring of solid.rings) {
        for (let i = 0; i < ring.length; i += 2) {
          const dx = ring[i] - body.x
          const dz = ring[i + 1] - body.z
          const forward = dx * sin + dz * cos
          const left = dx * cos - dz * sin
          const overForward = halfLength - Math.abs(forward)
          const overLeft = halfWidth - Math.abs(left)
          if (overForward <= 0 || overLeft <= 0) continue
          const depth = Math.min(overForward, overLeft)
          if (depth <= push.depth) continue
          push.depth = depth
          // Away from the corner, along whichever of the car's axes is shorter.
          if (overForward < overLeft) {
            const way = forward > 0 ? -1 : 1
            push.x = sin * way
            push.z = cos * way
          } else {
            const way = left > 0 ? -1 : 1
            push.x = cos * way
            push.z = -sin * way
          }
        }
      }
    }
    return push.depth > 0
  }
}

const cellKey = (cx: number, cz: number) => cx * 100_000 + cz

/** Even-odd test across the outer ring and holes. */
function inside(rings: Footprint, x: number, z: number): boolean {
  let hit = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      if (ring[i + 1] > z === ring[j + 1] > z) continue
      if (x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) hit = !hit
    }
  }
  return hit
}

const edge = { x: 0, z: 0, distance: 0 }

function nearestEdge(rings: Footprint, x: number, z: number): void {
  edge.distance = Infinity
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const dx = ring[i] - ring[j]
      const dz = ring[i + 1] - ring[j + 1]
      const t = Math.max(0, Math.min(1, ((x - ring[j]) * dx + (z - ring[j + 1]) * dz) / (dx * dx + dz * dz || 1)))
      const px = ring[j] + t * dx
      const pz = ring[j + 1] + t * dz
      const distance = Math.hypot(x - px, z - pz)
      if (distance >= edge.distance) continue
      edge.distance = distance
      edge.x = px
      edge.z = pz
    }
  }
}
