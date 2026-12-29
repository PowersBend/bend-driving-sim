import * as THREE from 'three'

const FEET = 0.3048
const SPACING = 50 * FEET
const GROUND_SIZE = SPACING * 100
const POSTS_PER_SIDE = 24
const POST_OFFSET = 6
const SIGN_OFFSET = 7.2

/** Temporary endless asphalt pad with 50-ft grid lines, posts and distance signs along +Z. */
export class TestGrid {
  readonly group = new THREE.Group()
  private ground: THREE.Mesh
  private posts: THREE.InstancedMesh
  private signs: DistanceSign[] = []

  constructor(maxAnisotropy: number) {
    const texture = asphaltTexture()
    texture.repeat.set(GROUND_SIZE / SPACING, GROUND_SIZE / SPACING)
    texture.anisotropy = maxAnisotropy
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: texture, roughness: 0.95 }),
    )
    this.ground.receiveShadow = true

    const postGeometry = new THREE.CylinderGeometry(0.06, 0.09, 1, 8).translate(0, 0.5, 0)
    const postMaterial = new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.6 })
    this.posts = new THREE.InstancedMesh(postGeometry, postMaterial, POSTS_PER_SIDE * 2)
    const matrix = new THREE.Matrix4()
    for (let i = 0; i < POSTS_PER_SIDE; i++) {
      const z = (i - POSTS_PER_SIDE / 2) * SPACING
      this.posts.setMatrixAt(i * 2, matrix.makeTranslation(POST_OFFSET, 0, z))
      this.posts.setMatrixAt(i * 2 + 1, matrix.makeTranslation(-POST_OFFSET, 0, z))
    }

    this.group.add(this.ground, this.posts)
    for (let i = 0; i < POSTS_PER_SIDE; i++) {
      const sign = new DistanceSign()
      this.signs.push(sign)
      this.group.add(sign.group)
    }
    this.update(0, 0)
  }

  /** Re-centers the pad on the car in whole grid steps, so it looks fixed but never ends. */
  update(x: number, z: number): void {
    const col = Math.round(x / SPACING)
    const row = Math.round(z / SPACING)
    this.ground.position.set(col * SPACING, 0, row * SPACING)
    this.posts.position.z = row * SPACING
    const first = row - POSTS_PER_SIDE / 2
    for (let r = first; r < first + POSTS_PER_SIDE; r++) {
      const slot = ((r % POSTS_PER_SIDE) + POSTS_PER_SIDE) % POSTS_PER_SIDE
      this.signs[slot].setRow(r)
    }
  }
}

class DistanceSign {
  readonly group = new THREE.Group()
  private row: number | null = null
  private context: CanvasRenderingContext2D
  private texture: THREE.CanvasTexture

  constructor() {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 128
    this.context = canvas.getContext('2d')!
    this.texture = new THREE.CanvasTexture(canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    const material = new THREE.MeshBasicMaterial({ map: this.texture })
    // Two one-sided faces keep the text readable from both directions.
    const front = new THREE.Mesh(signGeometry, material)
    const back = new THREE.Mesh(signGeometry, material)
    back.rotation.y = Math.PI
    front.position.z = 0.01
    back.position.z = -0.01
    this.group.add(front, back)
  }

  setRow(row: number): void {
    if (row === this.row) return
    this.row = row
    this.group.position.set(-SIGN_OFFSET, 1.1, row * SPACING)
    const ctx = this.context
    ctx.fillStyle = '#0b5d3b'
    ctx.fillRect(0, 0, 256, 128)
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 6
    ctx.strokeRect(8, 8, 240, 112)
    ctx.fillStyle = '#fff'
    ctx.font = 'bold 60px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(`${row * 50} ft`, 128, 68, 220)
    this.texture.needsUpdate = true
  }
}

const signGeometry = new THREE.PlaneGeometry(1.8, 0.9)

/** One 50-ft square: speckled asphalt with a painted line along two edges. */
function asphaltTexture(): THREE.CanvasTexture {
  const size = 1024
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#4a4c50'
  ctx.fillRect(0, 0, size, size)
  for (let i = 0; i < 14000; i++) {
    const shade = 55 + Math.random() * 50
    ctx.fillStyle = `rgba(${shade}, ${shade}, ${shade + 4}, 0.5)`
    ctx.fillRect(Math.random() * size, Math.random() * size, 2, 2)
  }
  // The pad has an even number of tiles, so tile edges land on multiples of 50 ft.
  ctx.fillStyle = '#d9dade'
  const half = 4
  ctx.fillRect(0, 0, size, half)
  ctx.fillRect(0, size - half, size, half)
  ctx.fillRect(0, 0, half, size)
  ctx.fillRect(size - half, 0, half, size)

  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}
