import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { VehicleConfig } from '../physics/vehicles.ts'

/** Loads a car's .glb. Rejects if the file is missing or unreadable. */
export async function loadVehicleModel(config: VehicleConfig): Promise<THREE.Group> {
  const { scene } = await new GLTFLoader().loadAsync(import.meta.env.BASE_URL + config.modelPath)
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    // Glass would otherwise cast a solid shadow.
    object.castShadow = !(object.material as THREE.Material).transparent
  })
  // Easter egg: stays hidden until a Gold score unlocks it. Not every car has one.
  const mascot = scene.getObjectByName('Dash_Mascot')
  if (mascot) mascot.visible = false
  return scene
}

/** Frees the GPU memory held by a model that is no longer shown. */
export function disposeModel(model: THREE.Object3D): void {
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    object.geometry.dispose()
    for (const material of [object.material].flat()) material.dispose()
  })
}
