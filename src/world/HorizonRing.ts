import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

const PATH = 'models/cascades_horizon.glb'
/** Inside the camera's far plane; the size does not matter because the ring moves with the camera. */
const RADIUS = 800

/** Sky dome and Cascades skyline, centered on the camera so they look infinitely far away. */
export class HorizonRing {
  readonly group = new THREE.Group()

  async load(): Promise<void> {
    const { scene } = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + PATH)
    ;['Sky', 'Cascades'].forEach((name, i) => {
      const mesh = scene.getObjectByName(name)
      if (!(mesh instanceof THREE.Mesh)) throw new Error(`${PATH} is missing mesh "${name}"`)
      // Painted first and without depth, so the whole world covers it.
      mesh.material = new THREE.MeshBasicMaterial({
        vertexColors: true, toneMapped: false, fog: false, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      })
      mesh.renderOrder = i - 10
      mesh.frustumCulled = false
      mesh.scale.setScalar(RADIUS)
      this.group.add(mesh)
    })
  }

  update(camera: THREE.Camera): void {
    this.group.position.copy(camera.position)
  }
}
