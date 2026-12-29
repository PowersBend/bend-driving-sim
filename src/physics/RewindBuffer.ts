/** Fixed-size history of flat state objects. Slots are reused, so recording does not allocate once full. */
export class RewindBuffer<T extends object> {
  private slots: T[] = []
  private next = 0
  private count = 0
  private capacity: number

  constructor(capacity: number) {
    this.capacity = capacity
  }

  push(state: T): void {
    const slot = this.slots[this.next]
    if (slot) Object.assign(slot, state)
    else this.slots[this.next] = { ...state }
    this.next = (this.next + 1) % this.capacity
    this.count = Math.min(this.count + 1, this.capacity)
  }

  /** Copies the oldest state into target and clears the history. Returns false if empty. */
  restoreOldest(target: T): boolean {
    if (this.count === 0) return false
    Object.assign(target, this.slots[(this.next - this.count + this.capacity) % this.capacity])
    this.clear()
    return true
  }

  clear(): void {
    this.count = 0
    this.next = 0
  }
}
