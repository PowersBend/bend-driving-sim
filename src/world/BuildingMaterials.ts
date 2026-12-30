/** Brick, stucco, basalt, cedar, lap siding, shingles and glass for the baked buildings. Everything is painted at startup; nothing is downloaded. */
import * as THREE from 'three'

/** What the baker stores in a wall's vertex alpha. Must match PLAIN to CEDAR in scripts/bake_bend_tiles.py. */
export const SURFACES = { plain: 1, stucco: 0.93, brick: 0.8, siding: 0.6, shingle: 0.4, basalt: 0.25, cedar: 0.1 }

/** Meters covered by one repeat of the picture, across and up. */
const REPEAT = 2.4
const SIZE = 512
const COURSES = 24
const BRICKS_ACROSS = 10
const LAPS = 12
const SHINGLE_ROWS = 10

/** One picture for three materials, so a wall needs one lookup. Red: brick. Green: siding. Blue: shingles. */
function paintWalls(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  let seed = 41
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const image = g.createImageData(SIZE, SIZE)
  const pixels = image.data
  const fill = (channel: number, x0: number, y0: number, x1: number, y1: number, value: (x: number, y: number) => number) => {
    for (let y = Math.round(y0); y < Math.round(y1); y++) {
      for (let x = Math.round(x0); x < Math.round(x1); x++) {
        pixels[(((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)) * 4 + channel] = value(x, y) * 255
      }
    }
  }
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255

  // Zero is mortar; bricks run from 0.4 to 1.
  const course = SIZE / COURSES
  const brick = SIZE / BRICKS_ACROSS
  for (let row = 0; row < COURSES; row++) {
    for (let i = 0; i < BRICKS_ACROSS; i++) {
      const x = (i + (row % 2) / 2) * brick
      const shade = 0.52 + random() * 0.4
      fill(0, x + 1.5, row * course + 1.5, x + brick - 1.5, (row + 1) * course - 1.5, () => shade + (random() - 0.5) * 0.12)
    }
  }
  // Each board is lit along its lower edge, with a line of shadow under it and a faint grain.
  const lap = SIZE / LAPS
  for (let row = 0; row < LAPS; row++) {
    const tone = (random() - 0.5) * 0.12
    const grain = Array.from({ length: Math.ceil(lap) + 1 }, () => (random() - 0.5) * 0.1)
    const end = random() * SIZE
    fill(1, 0, row * lap, SIZE, (row + 1) * lap, (x, y) => {
      const down = y - row * lap
      if (down < 4) return 0.2 + down * 0.1
      if (Math.abs(x - end) < 1.2) return 0.4
      return 0.72 + tone + (down / lap) * 0.14 + grain[Math.floor(down)] * Math.sin(x * 0.0245 * (1 + (row % 3)) + row)
    })
  }
  const shingles = SIZE / SHINGLE_ROWS
  for (let row = 0; row < SHINGLE_ROWS; row++) {
    for (let i = 0; i < 8; i++) {
      const x = (i + (row % 2) / 2) * (SIZE / 8)
      const shade = 0.6 + random() * 0.35
      fill(2, x, row * shingles, x + SIZE / 8, (row + 1) * shingles, (px, y) =>
        y - row * shingles < 5 ? 0.3 : px - x < 2 ? 0.42 : shade + (random() - 0.5) * 0.14)
    }
  }
  g.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.anisotropy = 4
  return texture
}

/** The other three. Red: basalt blocks, 0 in the joints. Green: vertical cedar boards. Blue: troweled stucco. */
function paintStone(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  let seed = 97
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const image = g.createImageData(SIZE, SIZE)
  const pixels = image.data
  // Soft bumps on a coarse grid that wraps around, smoothed between its points.
  const bumps = (cells: number) => {
    const grid = Array.from({ length: cells * cells }, random)
    const ease = (t: number) => t * t * (3 - 2 * t)
    return (x: number, y: number) => {
      const [u, v] = [(x / SIZE) * cells, (y / SIZE) * cells]
      const [i, j] = [Math.floor(u), Math.floor(v)]
      const at = (a: number, b: number) => grid[((b + cells) % cells) * cells + ((a + cells) % cells)]
      const [s, t] = [ease(u - i), ease(v - j)]
      return (at(i, j) * (1 - s) + at(i + 1, j) * s) * (1 - t) + (at(i, j + 1) * (1 - s) + at(i + 1, j + 1) * s) * t
    }
  }
  const [rough, fine, wide] = [bumps(32), bumps(96), bumps(7)]
  // Courses of split stone in uneven heights, each block with its own width and shade.
  const courses = [0, 62, 104, 178, 226, 300, 344, 420, 470, SIZE]
  const stone = new Float32Array(SIZE * SIZE)
  for (let c = 0; c < courses.length - 1; c++) {
    const start = Math.floor(random() * 90)
    for (let x = 0; x < SIZE;) {
      const width = SIZE - x < 130 ? SIZE - x : 55 + Math.floor(random() * 70)
      const shade = 0.5 + random() * 0.4
      for (let y = courses[c]; y < courses[c + 1]; y++) {
        for (let k = 0; k < width; k++) {
          const rim = Math.min(k, width - 1 - k, y - courses[c], courses[c + 1] - 1 - y) + (rough(x + k, y) - 0.5) * 3
          stone[y * SIZE + ((x + k + start) % SIZE)] = rim < 2 ? 0.05 : Math.min(1, shade + (rough(x + k, y) - 0.5) * 0.35 + (fine(x + k, y) - 0.5) * 0.25 + (rim < 5 ? -0.1 : 0))
        }
      }
      x += width
    }
  }
  const BOARDS = 16
  const tones = Array.from({ length: BOARDS }, () => [0.62 + random() * 0.3, random() * 9])
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const board = Math.floor((x * BOARDS) / SIZE)
      const across = x - (board * SIZE) / BOARDS
      const [tone, turn] = tones[board]
      const grain = Math.sin(across * 0.9 + turn + Math.sin((y / SIZE) * Math.PI * 2 + turn) * 2.2) * 0.05
      const i = (y * SIZE + x) * 4
      pixels[i] = stone[y * SIZE + x] * 255
      pixels[i + 1] = (across < 3 ? 0.18 : tone + grain + (fine(x, y) - 0.5) * 0.08) * 255
      pixels[i + 2] = (0.5 + (wide(x, y) - 0.5) * 0.35 + (rough(x, y) - 0.5) * 0.2 + (fine(x, y) - 0.5) * 0.2) * 255
      pixels[i + 3] = 255
    }
  }
  g.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.anisotropy = 4
  return texture
}

/**
 * Works out where the picture goes on each face, in meters from the face's first corner: along the wall and up it.
 * Done here instead of in the tiles, to keep them small.
 */
export function addWallCoords(geometry: THREE.BufferGeometry): void {
  const { position } = geometry.attributes
  const index = geometry.index!
  const out = new Float32Array(position.count * 2)
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i)
    const ux = position.getX(index.getX(i + 1)) - position.getX(a)
    const uy = position.getY(index.getX(i + 1)) - position.getY(a)
    const uz = position.getZ(index.getX(i + 1)) - position.getZ(a)
    const vx = position.getX(index.getX(i + 2)) - position.getX(a)
    const vy = position.getY(index.getX(i + 2)) - position.getY(a)
    const vz = position.getZ(index.getX(i + 2)) - position.getZ(a)
    const nx = uy * vz - uz * vy
    const nz = ux * vy - uy * vx
    const ny = uz * vx - ux * vz
    const flat = Math.hypot(nx, nz)
    if (flat < 1e-6) continue
    // Level along the face; up is square to that, so it follows a roof's slope.
    const tx = -nz / flat
    const tz = nx / flat
    const steep = Math.hypot(nx, ny, nz) / flat
    for (let k = 0; k < 3; k++) {
      const v = index.getX(i + k)
      out[v * 2] = (position.getX(v) - position.getX(a)) * tx + (position.getZ(v) - position.getZ(a)) * tz
      out[v * 2 + 1] = position.getY(v) * steep
    }
  }
  geometry.setAttribute('wall', new THREE.BufferAttribute(out, 2))
}

export function buildingMaterial(options: THREE.MeshLambertMaterialParameters): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, ...options })
  const walls = { value: paintWalls() }
  const stone = { value: paintStone() }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.walls = walls
    shader.uniforms.stone = stone
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 wall;\nvarying vec2 vWall;\nflat varying float vCode;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvWall = wall / ${REPEAT.toFixed(1)};\nvCode = color.a;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vWall;\nflat varying float vCode;\nuniform sampler2D walls;\nuniform sampler2D stone;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 made = texture2D(walls, vWall).rgb;
        vec3 laid = texture2D(stone, vWall).rgb;
        if (vCode < 0.17) diffuseColor.rgb *= 0.2 + laid.g * 1.05;
        else if (vCode < 0.32) diffuseColor.rgb = mix(vec3(0.3, 0.29, 0.27), diffuseColor.rgb * (0.35 + laid.r * 1.05), smoothstep(0.08, 0.3, laid.r));
        else if (vCode < 0.5) diffuseColor.rgb *= 0.45 + made.b * 0.8;
        else if (vCode < 0.7) diffuseColor.rgb *= 0.25 + made.g * 0.98;
        else if (vCode < 0.9) diffuseColor.rgb = mix(vec3(0.36, 0.32, 0.27), diffuseColor.rgb * (0.4 + made.r * 0.85), smoothstep(0.12, 0.4, made.r));
        else if (vCode < 0.96) diffuseColor.rgb *= 0.72 + laid.b * 0.56;`)
  }
  return material
}

/** Turns the baked panes, two opposite corners each, into rectangles that know their own size. */
export function windowGeometry(corners: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferGeometry {
  const count = corners.count / 2
  const position = new Float32Array(count * 12)
  const normal = new Float32Array(count * 12)
  const pane = new Float32Array(count * 16)
  const index = count * 4 > 65535 ? new Uint32Array(count * 6) : new Uint16Array(count * 6)
  for (let i = 0; i < count; i++) {
    const [ax, low, az] = [corners.getX(i * 2), corners.getY(i * 2), corners.getZ(i * 2)]
    const [bx, high, bz] = [corners.getX(i * 2 + 1), corners.getY(i * 2 + 1), corners.getZ(i * 2 + 1)]
    const wide = Math.hypot(bx - ax, bz - az)
    const tall = high - low
    position.set([ax, low, az, ax, high, az, bx, high, bz, bx, low, bz], i * 12)
    const nx = (bz - az) / wide
    const nz = (ax - bx) / wide
    for (let k = 0; k < 4; k++) normal.set([nx, 0, nz], i * 12 + k * 3)
    pane.set([0, 0, wide, tall, 0, tall, wide, tall, wide, tall, wide, tall, wide, 0, wide, tall], i * 16)
    index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  geometry.setAttribute('pane', new THREE.BufferAttribute(pane, 4))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  return geometry
}

/** Dark tinted glass that mirrors the painted sky, in a pale frame with a bar down the middle of the wider ones. */
export function windowMaterial(options: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: 0x71899a, roughness: 0.06, metalness: 0.85, envMapIntensity: 1.6, ...options })
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 pane;\nvarying vec4 vPane;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPane = pane;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vPane;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 rim = min(vPane.xy, vPane.zw - vPane.xy);
        float bar = vPane.z > 1.35 ? abs(vPane.x - vPane.z * 0.5) + 0.05 : 1.0;
        float edge = min(min(rim.x, rim.y), bar);
        float framed = 1.0 - smoothstep(0.08, 0.08 + fwidth(edge), edge);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.5, 0.46), framed);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.8, framed);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = mix(metalness, 0.0, framed);')
  }
  return material
}
