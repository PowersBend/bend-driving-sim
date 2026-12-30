/** Green street-name blades. All of them share one picture and one mesh, so they cost a single draw call. */
import * as THREE from 'three'

const SHORT: Record<string, string> = {
  Northeast: 'NE', Northwest: 'NW', Southeast: 'SE', Southwest: 'SW', North: 'N', South: 'S', East: 'E', West: 'W',
  Street: 'St', Avenue: 'Ave', Road: 'Rd', Boulevard: 'Blvd', Drive: 'Dr', Lane: 'Ln', Court: 'Ct', Place: 'Pl', Parkway: 'Pkwy',
  Highway: 'Hwy', Circle: 'Cir', Terrace: 'Ter', Loop: 'Loop',
}

/** "Northeast Olney Avenue" as a sign has it: "NE Olney Ave". */
export function signName(name: string): string {
  const words = name.split(' ')
  return words.map((word, i) => {
    // Only the first word can be a direction and only the last a kind of street, so "Northeast Center Street" is safe.
    const at = i === 0 || i === words.length - 1
    return (at && words.length > 1 && SHORT[word]) || word
  }).join(' ')
}

export interface Blade {
  name: string
  x: number
  y: number
  z: number
  /** The way its front faces. The back says the same. */
  facing: number
  height: number
}

const COLUMNS = 4
const ROWS = 32
const CELL_W = 512
const CELL_H = 64
const PAD = 22

export class StreetSigns {
  readonly mesh: THREE.Mesh
  private canvas = document.createElement('canvas')
  private g: CanvasRenderingContext2D
  private texture: THREE.CanvasTexture
  /** Where each name is in the picture, and how many pixels wide. */
  private cells = new Map<string, { index: number; width: number }>()

  constructor() {
    this.canvas.width = COLUMNS * CELL_W
    this.canvas.height = ROWS * CELL_H
    this.g = this.canvas.getContext('2d')!
    this.texture = new THREE.CanvasTexture(this.canvas)
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.texture.anisotropy = 8
    // A little of its own light, as reflective sheeting has.
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({
      map: this.texture, emissiveMap: this.texture, emissive: 0xffffff, emissiveIntensity: 0.35,
    }))
    this.mesh.castShadow = true
    this.mesh.visible = false
  }

  /** Meters a name takes up on a blade this tall. */
  width(name: string, height: number): number {
    return (this.cell(name).width / CELL_H) * height
  }

  show(blades: readonly Blade[]): void {
    const names = new Set(blades.map((b) => b.name))
    // Start the picture again once it is full of streets left behind.
    if ([...names].filter((n) => !this.cells.has(n)).length + this.cells.size > COLUMNS * ROWS) this.cells.clear()
    const position: number[] = []
    const normal: number[] = []
    const uv: number[] = []
    const index: number[] = []
    for (const { name, x, y, z, facing, height } of blades) {
      const { index: cell, width } = this.cell(name)
      const half = this.width(name, height) / 2
      const [sin, cos] = [Math.sin(facing), Math.cos(facing)]
      const u0 = ((cell % COLUMNS) * CELL_W) / this.canvas.width
      const u1 = u0 + width / this.canvas.width
      const v1 = 1 - Math.floor(cell / COLUMNS) / ROWS
      const v0 = v1 - 1 / ROWS
      for (const side of [1, -1]) {
        const start = position.length / 3
        for (const [across, up] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
          // `across` runs left to right for whoever is reading this side.
          const along = across * side * half
          position.push(x + cos * along + sin * side * 0.012, y + up * height, z - sin * along + cos * side * 0.012)
          normal.push(sin * side, 0, cos * side)
          uv.push(across < 0 ? u0 : u1, up ? v1 : v0)
        }
        index.push(start, start + 1, start + 2, start, start + 2, start + 3)
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    geometry.setIndex(index)
    this.mesh.geometry.dispose()
    this.mesh.geometry = geometry
    this.mesh.visible = blades.length > 0
  }

  private cell(name: string): { index: number; width: number } {
    let cell = this.cells.get(name)
    if (cell) return cell
    const { g } = this
    const index = this.cells.size % (COLUMNS * ROWS)
    const x = (index % COLUMNS) * CELL_W
    const y = Math.floor(index / COLUMNS) * CELL_H
    g.font = '600 42px "Arial Narrow", Arial, sans-serif'
    const width = Math.min(CELL_W, Math.ceil(g.measureText(name).width) + 2 * PAD)
    g.fillStyle = '#0b6b3a'
    g.fillRect(x, y, CELL_W, CELL_H)
    g.strokeStyle = '#fff'
    g.lineWidth = 3
    g.beginPath()
    g.roundRect(x + 4, y + 4, width - 8, CELL_H - 8, 8)
    g.stroke()
    g.fillStyle = '#fff'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText(name, x + width / 2, y + CELL_H / 2 + 2, width - PAD)
    this.texture.needsUpdate = true
    cell = { index, width }
    this.cells.set(name, cell)
    return cell
  }
}
