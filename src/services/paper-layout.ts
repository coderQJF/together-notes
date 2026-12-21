// Native Android reports the keyboard above the navigation inset. Count only
// the part of that inset inside the page, then subtract any viewport resize.
export function keyboardDockOffset(keyboard: number, baseline: number, viewport: number, inset = 0, screenHeight = 0) {
  if (keyboard <= 0) return 0
  const coveredInset = screenHeight > 0 ? Math.max(0, Math.min(inset, baseline - (screenHeight - inset))) : 0
  return Math.max(0, keyboard + coveredInset - Math.max(0, baseline - viewport))
}

export function paperScrollTarget(scrollTop: number, fieldTop: number, fieldBottom: number, safeTop: number, safeBottom: number) {
  if (fieldBottom > safeBottom) return Math.max(0, scrollTop + fieldBottom - safeBottom)
  // A long paragraph cannot show both its start and its caret. Once the caret
  // is visible, never scroll back to its start on the next layout notification.
  if (fieldBottom - fieldTop > safeBottom - safeTop && fieldBottom >= safeTop) return null
  if (fieldTop < safeTop) return Math.max(0, scrollTop + fieldTop - safeTop)
  return null
}
