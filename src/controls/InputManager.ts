import type { Action, EventBus } from '../events.ts'
import { GamepadInput } from './GamepadInput.ts'
import { KeyboardInput } from './KeyboardInput.ts'
import { LookControls } from './LookControls.ts'
import { TouchInput } from './TouchInput.ts'
import { clearLook, type ControlMode, type DriveInput, type InputSource, type LookInput } from './types.ts'

/** Command keys work in every mode, so wheel drivers can still reach them. */
const ACTION_KEYS: Record<string, Action> = {
  KeyQ: 'signalLeft',
  KeyE: 'signalRight',
  KeyR: 'rewind',
  KeyC: 'toggleCamera',
  KeyV: 'toggleLookLock',
  KeyF: 'toggleGear',
  KeyH: 'toggleDebugHud',
  KeyM: 'toggleMap',
  KeyG: 'ghostDemo',
  KeyP: 'togglePlanner',
}

/** Owns the single active input source; switching modes disposes of the previous one. */
export class InputManager {
  readonly drive: DriveInput = { steer: 0, throttle: 0, brake: 0, analogSteer: false }
  readonly look: LookInput = {
    left: false, right: false, back: false, dragging: false, dragX: 0, dragY: 0, stickX: 0, stickY: 0,
  }
  mode: ControlMode | null = null
  private lookControls: LookControls | null = null
  private view: HTMLElement
  private source: InputSource | null = null
  private touchParent: HTMLElement
  private bus: EventBus
  private suspended = false

  constructor(touchParent: HTMLElement, view: HTMLElement, bus: EventBus) {
    this.view = view
    this.touchParent = touchParent
    this.bus = bus
  }

  setMode(mode: ControlMode | null): void {
    this.unmount()
    this.mode = mode
    if (mode && !this.suspended) this.mount(mode)
  }

  /** Takes the driving controls away while something else, such as the planner, has the screen. */
  suspend(on: boolean): void {
    if (on === this.suspended) return
    this.suspended = on
    if (on) this.unmount()
    else if (this.mode) this.mount(this.mode)
  }

  private unmount(): void {
    this.source?.dispose()
    this.source = null
    this.lookControls?.dispose()
    this.lookControls = null
    clearLook(this.look)
    Object.assign(this.drive, { steer: 0, throttle: 0, brake: 0 })
    window.removeEventListener('keydown', this.onActionKey)
  }

  private mount(mode: ControlMode): void {
    this.lookControls = new LookControls(this.view, mode === 'touch')
    window.addEventListener('keydown', this.onActionKey)
    if (mode === 'keyboard') this.source = new KeyboardInput()
    else if (mode === 'touch') this.source = new TouchInput(this.touchParent, this.bus)
    else this.source = new GamepadInput(this.bus)
  }

  update(dt: number): void {
    this.lookControls?.update(this.look)
    this.source?.update(dt, this.drive, this.look)
  }

  private onActionKey = (e: KeyboardEvent): void => {
    // Leave browser shortcuts such as Ctrl+R alone.
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    const action = ACTION_KEYS[e.code]
    if (action) this.bus.emit('action', action)
  }
}
