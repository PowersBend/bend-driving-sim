/** Works out how close a tilted camera can come while keeping certain spots on the screen. No Three.js here. */

export interface CraneView {
  x: number
  z: number
  yaw: number
  /** Meters from the camera to the spot it looks at. */
  distance: number
}

/** How much of each half of the screen the spots may use. The rest is for buttons and panels. */
const SIDES = 0.82
const TOP = 0.64
/** On an upright phone the lesson's title wraps, and hangs lower. */
const TOP_UPRIGHT = 0.52
const BOTTOM = 0.76
/** A turned view must be this much closer to be worth turning the map for. */
const WORTH_TURNING = 0.88
/** A route that ends this many meters to one side of its start has turned. */
const TURNS = 15

/**
 * The closest view that shows every spot. Tries `yaw` up the screen, then a quarter turn either way, because
 * a long street fits a wide screen best lying across it. `fov` is vertical, in radians. The view never moves
 * to fit the `extras`, but a street lying across is seen from the side that shows more of them. A route that
 * turns off is seen with its first street, where `spots` begins, in front, so no building stands before it.
 */
export function fitCrane(spots: readonly { x: number; z: number }[], yaw: number, pitch: number, fov: number, aspect: number, nearest: number,
  extras: readonly { x: number; z: number }[] = []): CraneView {
  const ahead = fitAt(spots, yaw, pitch, fov, aspect, nearest)
  const turned = [yaw + Math.PI / 2, yaw - Math.PI / 2].map((y) => fitAt(spots, y, pitch, fov, aspect, nearest))
  const shown = turned.map((view) => extras.filter((p) => inView(view, p, pitch, fov, aspect)).length)
  const [first, last] = [spots[0], spots[spots.length - 1]]
  /** How much farther up the screen the end is than the start, in the first of the two. */
  const rise = (last.x - first.x) * Math.sin(turned[0].yaw) + (last.z - first.z) * Math.cos(turned[0].yaw)
  const best = Math.abs(rise) > TURNS ? rise : shown[0] - shown[1] || turned[1].distance - turned[0].distance
  const across = best >= 0 ? turned[0] : turned[1]
  return across.distance < ahead.distance * WORTH_TURNING ? across : ahead
}

function inView(view: CraneView, { x, z }: { x: number; z: number }, pitch: number, fov: number, aspect: number): boolean {
  const [sin, cos] = [Math.sin(view.yaw), Math.cos(view.yaw)]
  const half = Math.tan(fov / 2) * 0.94
  const up = (x - view.x) * sin + (z - view.z) * cos
  const depth = view.distance + up * Math.cos(pitch)
  return depth > 0 && Math.abs(up * Math.sin(pitch)) < depth * half && Math.abs((x - view.x) * cos - (z - view.z) * sin) < depth * half * aspect
}

function fitAt(spots: readonly { x: number; z: number }[], yaw: number, pitch: number, fov: number, aspect: number, nearest: number): CraneView {
  const [sinY, cosY, sinP, cosP] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)]
  const half = Math.tan(fov / 2)
  // Meters to the right of, and up the screen from, the world origin.
  const flat = spots.map(({ x, z }) => ({ right: -x * cosY + z * sinY, up: x * sinY + z * cosY }))
  const high = Math.max(...flat.map((p) => p.up))
  const low = Math.min(...flat.map((p) => p.up))
  const right = (Math.max(...flat.map((p) => p.right)) + Math.min(...flat.map((p) => p.right))) / 2
  /** Height on the screen, from -1 to 1. */
  const seen = (p: number, at: number, distance: number) => ((p - at) * sinP) / (distance + (p - at) * cosP) / half
  const top = aspect < 0.8 ? TOP_UPRIGHT : TOP
  let distance = nearest
  let up = 0
  for (; distance < 1000; distance *= 1.02) {
    // Aim where the highest and lowest spots come equally close to the bars above and below.
    let [from, to] = [low, high]
    for (let i = 0; i < 20; i++) {
      up = (from + to) / 2
      if (seen(high, up, distance) / top + seen(low, up, distance) / BOTTOM > 0) from = up
      else to = up
    }
    if (seen(high, up, distance) > top) continue
    if (flat.every((p) => Math.abs(p.right - right) <= (distance + (p.up - up) * cosP) * half * aspect * SIDES)) break
  }
  return { x: up * sinY - right * cosY, z: up * cosY + right * sinY, yaw, distance }
}
