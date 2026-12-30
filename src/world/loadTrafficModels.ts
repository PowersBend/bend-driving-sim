import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { TrafficKind, VehicleShape } from './trafficModels.ts'

/** Loads one vehicle built by scripts/build_traffic_fleet.py, sorted into its painted shell and everything else. */
export async function loadTrafficModel(kind: TrafficKind): Promise<VehicleShape> {
  const { scene } = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/traffic/${kind}.glb`)
  scene.updateMatrixWorld(true)
  const paint: THREE.BufferGeometry[] = []
  const detail: THREE.BufferGeometry[] = []
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    const material = object.material as THREE.MeshStandardMaterial
    const source = object.geometry as THREE.BufferGeometry
    const part = new THREE.BufferGeometry()
    part.setIndex(source.index)
    part.setAttribute('position', source.attributes.position)
    part.setAttribute('normal', source.attributes.normal)
    part.applyMatrix4(object.matrixWorld)
    if (material.name === 'Paint') paint.push(part)
    else {
      // One material draws every trim color, so the color moves onto the corners.
      const colors = new Float32Array(part.attributes.position.count * 3)
      for (let i = 0; i < colors.length; i += 3) material.color.toArray(colors, i)
      detail.push(part.setAttribute('color', new THREE.BufferAttribute(colors, 3)))
    }
    material.dispose()
  })
  if (!paint.length || !detail.length) throw new Error(`Traffic model "${kind}" needs both Paint and other materials`)
  return { paint: mergeGeometries(paint), detail: mergeGeometries(detail) }
}
