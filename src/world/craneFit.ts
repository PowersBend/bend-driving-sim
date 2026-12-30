/** Works out how close a tilted camera can come while keeping certain spots on the screen. No Three.js here. */

export interface CraneView {
  x: number
  z: number
  yaw: number
  /** Meters from the camera to the spot it looks at. */
  distance: number
}

/** How much of each half of the screen the spots may use. The rest is for buttons and panels. */
const SIDES = 0.84
const TOP = 0.7
const BOTTOM = 0.68
/** A turned view must be this much closer to be worth turning the map for. */
const WORTH_TURNING = 0.88

/**
 * The closest view that shows every spot. Tries `yaw` up the screen, then a quarter turn either way, because
 * a long street fits a wide screen best lying across it. `fov` is vertical, in radians.
 */
export function fitCrane(spots: readonly { x: number; z: number }[], yaw: number, pitch: number, fov: number, aspect: number, nearest: number): CraneView {
  const ahead = fitAt(spots, yaw, pitch, fov, aspect, nearest)
  const turned = [yaw + Math.PI / 2, yaw - Math.PI / 2].map((y) => fitAt(spots, y, pitch, fov, aspect, nearest))
  const best = turned[0].distance <= turned[1].distance ? turned[0] : turned[1]
  return best.distance < ahead.distance * WORTH_TURNING ? best : ahead
}

function fitAt(spots: readonly { x: number; z: number }[], yaw: number, pitch: number, fov: number, aspect: number, nearest: number): CraneView {
  const [sinY, cosY, sinP, cosP] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)]
  const half = Math.tan(fov / 2)
  // Meters to the right of, and up the screen from, the world origin.
  const flat = spots.map(({ x, z }) => ({ right: -x * cosY + z * sinY, up: x * sinY + z * cosY }))
  const high = Math.max(...flat.map((p) => p.up))
  const low = Math.min(...flat.map((p) => p.up))
  const right = (Math.max(...flat.map((p) => p.right)) + Math.min(...flat.map((p) => p.right))) / 2
  const [top, bottom] = [half * TOP, half * BOTTOM]
  let distance = nearest
  let up = 0
  for (; distance < 1000; distance *= 1.02) {
    // Where the view may be centered so that the highest and lowest spots both fit.
    const least = high - (distance * top) / Math.max(0.01, sinP - top * cosP)
    const most = low + (distance * bottom) / (sinP + bottom * cosP)
    if (least > most) continue
    up = Math.max(least, Math.min(most, (high + low) / 2))
    if (flat.every((p) => Math.abs(p.right - right) <= (distance + (p.up - up) * cosP) * half * aspect * SIDES)) break
  }
  return { x: up * sinY - right * cosY, z: up * cosY + right * sinY, yaw, distance }
}
