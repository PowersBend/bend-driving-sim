/** Grass, sidewalk and lot surfaces. The detail is painted once at startup and laid over the world by position. */
import * as THREE from 'three'

const SIZE = 256
/** Repeatable random numbers, so the ground looks the same every time. */
function randomFrom(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

/** Middle gray changes nothing. Red: grass blades and tufts. Green: concrete speckle. Blue: broad soft patches. */
function paintDetail(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  g.fillStyle = 'rgb(128, 128, 128)'
  g.fillRect(0, 0, SIZE, SIZE)
  const random = randomFrom(77)
  // Each stroke changes one channel: adding only that color lightens it, multiplying by the other two darkens it.
  const layer = (channel: 0 | 1 | 2, draw: () => void) => {
    for (const light of [true, false]) {
      g.globalCompositeOperation = light ? 'lighter' : 'multiply'
      g.fillStyle = g.strokeStyle = (light ? ['#ff0000', '#00ff00', '#0000ff'] : ['#00ffff', '#ff00ff', '#ffff00'])[channel]
      draw()
    }
  }
  /** Draws at a spot and again wherever it crosses the edge, so the picture repeats without a seam. */
  const wrapped = (x: number, y: number, reach: number, draw: (x: number, y: number) => void) => {
    for (const dx of [-SIZE, 0, SIZE]) {
      for (const dy of [-SIZE, 0, SIZE]) {
        if (x + dx > -reach && x + dx < SIZE + reach && y + dy > -reach && y + dy < SIZE + reach) draw(x + dx, y + dy)
      }
    }
  }
  layer(0, () => {
    for (let i = 0; i < 2600; i++) {
      g.globalAlpha = 0.05 + random() * 0.13
      g.lineWidth = 1 + random()
      const lean = (random() - 0.5) * 5
      const tall = 3 + random() * 6
      wrapped(random() * SIZE, random() * SIZE, 10, (x, y) => {
        g.beginPath()
        g.moveTo(x, y)
        g.lineTo(x + lean, y - tall)
        g.stroke()
      })
    }
  })
  layer(1, () => {
    for (let i = 0; i < 2200; i++) {
      g.globalAlpha = 0.03 + random() * 0.09
      g.fillRect(Math.floor(random() * SIZE), Math.floor(random() * SIZE), 1 + random() * 2, 1 + random() * 2)
    }
  })
  layer(2, () => {
    for (let i = 0; i < 26; i++) {
      const radius = 22 + random() * 46
      g.globalAlpha = 0.018
      wrapped(random() * SIZE, random() * SIZE, radius, (x, y) => {
        for (let ring = 1; ring <= 8; ring++) {
          g.beginPath()
          g.arc(x, y, (radius * ring) / 8, 0, 2 * Math.PI)
          g.fill()
        }
      })
    }
  })
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.anisotropy = 4
  return texture
}

let detail: THREE.CanvasTexture | null = null

/** Adds GLSL that adjusts `diffuseColor`. It can read `vAt` (world x and z), `vCode` (the vertex alpha) and `detail`. */
function surface(options: THREE.MeshLambertMaterialParameters, paint: string): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ flatShading: true, ...options })
  detail ??= paintDetail()
  const uniform = { value: detail }
  const coded = options.vertexColors ? 'vCode = color.a;' : 'vCode = 1.0;'
  material.onBeforeCompile = (shader) => {
    shader.uniforms.detail = uniform
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vAt;\nflat varying float vCode;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvAt = (modelMatrix * vec4(position, 1.0)).xz;\n${coded}`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vAt;\nflat varying float vCode;\nuniform sampler2D detail;')
      .replace('#include <color_fragment>', `#include <color_fragment>\n${paint}`)
  }
  material.customProgramCacheKey = () => paint + coded
  return material
}

/** Blades up close, tufts and patches from farther off. The three sizes never line up, which hides the repeats. */
const GRASS = `
  float blades = texture2D(detail, vAt / 2.7).r - 0.5;
  float tufts = texture2D(detail, vAt.yx / 11.3).r - 0.5;
  float patches = texture2D(detail, vAt / 61.0).b - 0.5;
  diffuseColor.rgb *= 1.0 + blades * 1.1 + tufts * 0.7 + patches * 0.9;
  // Drier where it is lighter.
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.22, 1.06, 0.8), clamp(patches * 3.0 + 0.3, 0.0, 1.0));`

/** Joints cross the sidewalk every 1.5 m. The vertex alpha says which way the street runs. */
const SIDEWALK = `
  float along = vCode * 3.14159265;
  float walked = dot(vAt, vec2(cos(along), sin(along))) / 1.5;
  float pixel = fwidth(walked);
  float joint = 1.0 - smoothstep(0.012, 0.012 + max(pixel, 0.006), abs(fract(walked) - 0.5));
  diffuseColor.rgb *= 1.0 - joint * 0.42 * clamp(0.03 / max(pixel, 0.03), 0.0, 1.0);
  diffuseColor.rgb *= 1.0 + (texture2D(detail, vAt / 1.9).g - 0.5) * 0.7;`

/** Old asphalt: faded and oil-dark patches, squares of repair, and wandering cracks sealed with tar. */
const LOT = `
  float faded = texture2D(detail, vAt / 29.0).b - 0.5;
  float grit = texture2D(detail, vAt / 2.3).g - 0.5;
  vec2 repair = floor(vAt / vec2(9.0, 6.5) + faded * 0.4);
  float mended = step(0.86, fract(sin(dot(repair, vec2(12.9898, 78.233))) * 43758.5453));
  vec2 bent = vAt / vec2(7.3, 9.1) + vec2(texture2D(detail, vAt.yx / 37.0).b, texture2D(detail, vAt / 43.0).b) * 1.3;
  vec2 spread = fwidth(bent);
  vec2 lines = 1.0 - smoothstep(vec2(0.004), vec2(0.004) + max(spread, vec2(0.003)), abs(fract(bent) - 0.5));
  float cracks = max(lines.x, lines.y) * clamp(0.02 / max(spread.x, 0.02), 0.0, 1.0);
  diffuseColor.rgb *= 1.0 + grit * 0.8 + faded * 1.2 - mended * 0.16;
  diffuseColor.rgb *= 1.0 - cracks * 0.45;`

export const grassMaterial = (options: THREE.MeshLambertMaterialParameters) => surface(options, GRASS)
export const sidewalkMaterial = (options: THREE.MeshLambertMaterialParameters) => surface(options, SIDEWALK)
export const lotMaterial = (options: THREE.MeshLambertMaterialParameters) => surface(options, LOT)
