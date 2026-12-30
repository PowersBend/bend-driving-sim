/** Small helpers for building HUD elements. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

/** A button that gives up focus once pressed, so Space and Enter go back to driving. */
export function button(className: string, text: string, title: string, press: () => void): HTMLButtonElement {
  const node = el('button', className, text)
  node.type = 'button'
  if (title && title !== text) {
    node.title = title
    node.setAttribute('aria-label', title)
  }
  node.addEventListener('click', () => {
    node.blur()
    press()
  })
  return node
}

export const TIER_NAMES = { gold: 'Gold', green: 'Green', yellow: 'Yellow', red: 'Red' } as const

// Storage can be blocked, for example in private windows. Choices then last until the page closes.
export function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Not saved; see above.
  }
}
