/** A touchscreen too small to spare room for extra HUD, held either way up. */
export const isPhone = () => matchMedia('(pointer: coarse) and (max-width: 720px), (pointer: coarse) and (max-height: 500px)').matches
