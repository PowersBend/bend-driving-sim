import { findGamepad } from './GamepadInput.ts'
import type { ControlMode } from './types.ts'

const deviceDefault = (): ControlMode => (matchMedia('(pointer: coarse)').matches ? 'touch' : 'keyboard')

/**
 * Picks the control mode without asking, and follows a wheel or gamepad being plugged in or out.
 * Browsers usually hide one until a button on it is pressed, so it may appear well after load.
 * Returns a function that stops following, for once the driver has chosen a mode.
 */
export function autoDetectMode(apply: (mode: ControlMode) => void): () => void {
  const pick = () => apply(findGamepad() ? 'wheel' : deviceDefault())
  window.addEventListener('gamepadconnected', pick)
  window.addEventListener('gamepaddisconnected', pick)
  pick()
  return () => {
    window.removeEventListener('gamepadconnected', pick)
    window.removeEventListener('gamepaddisconnected', pick)
  }
}
