import type { Action, EventBus } from '../events.ts'
import { GamepadInput } from './GamepadInput.ts'
import { KeyboardInput } from './KeyboardInput.ts'
import { TouchInput } from './TouchInput.ts'
import type { ControlMode, DriveInput, InputSource } from './types.ts'

/** Command keys work in every mode, so wheel drivers can still reach them. */
const ACTION_KEYS: Record<string, Action> = {
  KeyQ: 'signalLeft',
  KeyE: 'signalRight',
  KeyR: 'rewind',
  KeyC: 'toggleCamera',
  KeyF: 'toggleGear',
  KeyH: 'toggleDebugHud',
}

/** Owns the single active input source; switching modes disposes of the previous one. */
export class InputManager {
  readonly drive: DriveInput = { steer: 0, throttle: 0, brake: 0, analogSteer: false }
  mode: ControlMode | null = null
  private source: InputSource | null = null
  private touchParent: HTMLElement
  private bus: EventBus

  constructor(touchParent: HTMLElement, bus: EventBus) {
    this.touchParent = touchParent
    this.bus = bus
  }

  setMode(mode: ControlMode | null): void {
    this.source?.dispose()
    this.source = null
    window.removeEventListener('keydown', this.onActionKey)
    this.mode = mode
    if (!mode) return

    window.addEventListener('keydown', this.onActionKey)
    if (mode === 'keyboard') this.source = new KeyboardInput()
    else if (mode === 'touch') this.source = new TouchInput(this.touchParent, this.bus)
    else this.source = new GamepadInput(this.bus)
  }

  update(dt: number): void {
    this.source?.update(dt, this.drive)
  }

  private onActionKey = (e: KeyboardEvent): void => {
    // Leave browser shortcuts such as Ctrl+R alone.
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    const action = ACTION_KEYS[e.code]
    if (action) this.bus.emit('action', action)
  }
}
