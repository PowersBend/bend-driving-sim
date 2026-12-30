/** What shiny things reflect: Bend's sky, a ring of dark rooftops and pines, and the road below. Drawn once, at startup. */
import * as THREE from 'three'

const WIDTH = 512
const HEIGHT = 256

/** `sun` points from the ground toward the sun. */
export function skyReflections(renderer: THREE.WebGLRenderer, sun: THREE.Vector3): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const g = canvas.getContext('2d')!
  const horizon = HEIGHT / 2

  const sky = g.createLinearGradient(0, 0, 0, horizon)
  sky.addColorStop(0, '#3f78b4')
  sky.addColorStop(0.55, '#86b0d6')
  sky.addColorStop(1, '#dbe6ee')
  g.fillStyle = sky
  g.fillRect(0, 0, WIDTH, horizon)

  // Three.js looks up a direction at u = atan2(z, x) / 2pi + 0.5.
  const direction = sun.clone().normalize()
  const x = (Math.atan2(direction.z, direction.x) / (2 * Math.PI) + 0.5) * WIDTH
  const y = (Math.acos(direction.y) / Math.PI) * HEIGHT
  const glow = g.createRadialGradient(x, y, 2, x, y, 46)
  glow.addColorStop(0, '#fffdf4')
  glow.addColorStop(0.2, 'rgba(255, 246, 220, 0.75)')
  glow.addColorStop(1, 'rgba(255, 240, 210, 0)')
  g.fillStyle = glow
  g.fillRect(0, 0, WIDTH, horizon)

  const clouds = 'rgba(255, 255, 255, 0.35)'
  g.fillStyle = clouds
  for (const [cx, cy, w, h] of [[70, 62, 60, 7], [118, 70, 46, 5], [250, 50, 70, 8], [330, 78, 55, 6], [440, 58, 62, 7]]) {
    g.beginPath()
    g.ellipse(cx, cy, w, h, 0, 0, 2 * Math.PI)
    g.fill()
  }

  const ground = g.createLinearGradient(0, horizon, 0, HEIGHT)
  ground.addColorStop(0, '#8f8a78')
  ground.addColorStop(0.25, '#5e5f60')
  ground.addColorStop(1, '#3c3d40')
  g.fillStyle = ground
  g.fillRect(0, horizon, WIDTH, HEIGHT - horizon)

  // Rooflines and pines, the same every time.
  let seed = 11
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let at = 0; at < WIDTH;) {
    if (random() < 0.4) {
      const tall = 9 + random() * 12
      g.fillStyle = '#2f3d2f'
      g.beginPath()
      g.moveTo(at, horizon + 1)
      g.lineTo(at + 4, horizon - tall)
      g.lineTo(at + 8, horizon + 1)
      g.fill()
      at += 6
    } else {
      const wide = 12 + random() * 22
      const tall = 5 + random() * 10
      g.fillStyle = ['#5a4a40', '#6a5c50', '#4a4d52', '#75604d'][Math.floor(random() * 4)]
      g.fillRect(at, horizon - tall, wide, tall + 1)
      at += wide + random() * 6
    }
  }

  const picture = new THREE.CanvasTexture(canvas)
  picture.colorSpace = THREE.SRGBColorSpace
  picture.mapping = THREE.EquirectangularReflectionMapping
  const pmrem = new THREE.PMREMGenerator(renderer)
  const { texture } = pmrem.fromEquirectangular(picture)
  picture.dispose()
  pmrem.dispose()
  return texture
}

/** River water: mirrors the sky, with small ripples that drift. Set `time` each frame. */
export function waterMaterial(time: { value: number }): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: 0x2f6275, roughness: 0.16, metalness: 0.05 })
  material.onBeforeCompile = (shader) => {
    shader.uniforms.time = time
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vAt;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = (modelMatrix * vec4(position, 1.0)).xz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vAt;
        uniform float time;
        vec2 ripple(vec2 way, float size, float speed, float tall) {
          return way * cos(dot(vAt, way) * size + time * speed) * tall;
        }`)
      .replace('#include <normal_fragment_maps>', `
        // Far off, ripples are smaller than a pixel and would only sparkle.
        float calm = 1.0 - smoothstep(30.0, 220.0, length(vViewPosition));
        vec2 slope = ripple(vec2(0.8, 0.6), 1.1, 1.3, 0.05) + ripple(vec2(-0.45, 0.89), 2.3, 1.9, 0.045)
          + ripple(vec2(0.2, -0.98), 4.1, 2.6, 0.035) + ripple(vec2(-0.93, -0.37), 6.7, 3.4, 0.025);
        normal = normalize((viewMatrix * vec4(-slope.x * calm, 1.0, -slope.y * calm, 0.0)).xyz);`)
  }
  return material
}
