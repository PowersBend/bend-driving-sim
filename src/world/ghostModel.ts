/** The see-through cyan and gold copy of the player's car that the ghost instructor drives. */
import * as THREE from 'three'

export function ghostModel(model: THREE.Object3D): THREE.Object3D {
  const ghost = model.clone(true)
  const glass = (color: number, emissive: number, opacity: number) =>
    new THREE.MeshStandardMaterial({ color, emissive, transparent: true, opacity, depthWrite: false })
  const body = glass(0x35e0ff, 0x13829e, 0.34)
  const trim = glass(0xffcf4a, 0x8a6a10, 0.6)
  // Dark until the blinker lights it.
  const lamp = glass(0xffcf4a, 0xffb000, 0.8)
  ghost.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    object.material = object.name.startsWith('Signal_') ? lamp : object.name.startsWith('Wheel_') ? trim : body
    object.castShadow = false
    object.receiveShadow = false
  })
  // The dashboard would only clutter the outline.
  const cockpit = ghost.getObjectByName('Cockpit_Interior')
  if (cockpit) cockpit.visible = false
  return ghost
}
