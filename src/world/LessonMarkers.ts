import * as THREE from 'three'

type HeightAt = (x: number, z: number, from: number) => number
interface Mark { x: number; y: number; z: number; found: boolean }

/** Pulsing rings around things to watch out for and the car to draw from, and a flag where a lesson ends. */
export class LessonMarkers {
  readonly group = new THREE.Group()
  private heightAt: HeightAt
  private rings: THREE.Mesh[] = []
  private ring = new THREE.RingGeometry(2.5, 3.1, 40).rotateX(-Math.PI / 2)
  private amber = paint(0xffa62b)
  private found = paint(0x5fd38a)
  private blue = paint(0x35e0ff)
  private carRing = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.6, 48).rotateX(-Math.PI / 2), this.blue)
  private flag = new THREE.Group()

  constructor(heightAt: HeightAt) {
    this.heightAt = heightAt
    const disc = new THREE.Mesh(new THREE.RingGeometry(1.5, 2, 36).rotateX(-Math.PI / 2), paint(0xffcf4a))
    disc.renderOrder = 4
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 6, 8).translate(0, 3, 0), new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xf4f6f8 }))
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(3, 1.9).translate(1.5, 5, 0), new THREE.MeshBasicMaterial({ toneMapped: false, map: checkers(), side: THREE.DoubleSide }))
    this.flag.add(disc, pole, cloth)
    this.carRing.renderOrder = 4
    this.group.add(this.flag, this.carRing)
  }

  /** Call every frame. `car` is given while the learner may draw from it. */
  update(goal: { x: number; y: number; z: number } | null, marks: readonly Mark[], car: { x: number; y: number; z: number } | null, camera: THREE.Camera, now: number): void {
    this.group.visible = !!goal
    if (!goal) return
    this.flag.position.set(goal.x, this.heightAt(goal.x, goal.z, goal.y), goal.z)
    // Side on to the viewer, so the cloth can always be seen.
    this.flag.rotation.y = Math.atan2(camera.position.x - goal.x, camera.position.z - goal.z)
    while (this.rings.length < marks.length) {
      const ring = new THREE.Mesh(this.ring, this.amber)
      ring.renderOrder = 4
      this.rings.push(ring)
      this.group.add(ring)
    }
    const pulse = 1 + 0.16 * Math.sin(now * 0.006)
    this.amber.opacity = 0.65 + 0.3 * Math.sin(now * 0.006)
    this.carRing.visible = !!car
    if (car) {
      // Slower and gentler than the hazards.
      const beat = Math.sin(now * 0.0035)
      this.blue.opacity = 0.6 + 0.25 * beat
      this.carRing.scale.setScalar(1 + 0.07 * beat)
      this.carRing.position.set(car.x, this.heightAt(car.x, car.z, car.y) + 0.12, car.z)
    }
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i]
      const mark = marks[i]
      ring.visible = !!mark && mark.y > -50
      if (!ring.visible) continue
      ring.material = mark.found ? this.found : this.amber
      ring.scale.setScalar(mark.found ? 0.9 : pulse)
      ring.position.set(mark.x, this.heightAt(mark.x, mark.z, mark.y) + 0.12, mark.z)
    }
  }
}

function paint(color: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ toneMapped: false, color, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false })
}

function checkers(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 96
  canvas.height = 64
  const g = canvas.getContext('2d')!
  for (let x = 0; x < 6; x++) {
    for (let y = 0; y < 4; y++) {
      g.fillStyle = (x + y) % 2 ? '#14181c' : '#ffffff'
      g.fillRect(x * 16, y * 16, 16, 16)
    }
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}
