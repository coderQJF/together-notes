export type InkPoint = { x: number; y: number }
export type InkBounds = { left: number; top: number; width: number; height: number }
export type InkTouch = { identifier?: number; clientX?: number; clientY?: number; x?: number; y?: number }

// Store relative coordinates so a rotation can replay the same ink on a resized canvas.
export function inkPoint(touch: InkTouch, rect: InkBounds): InkPoint | null {
  const x = touch.clientX == null ? touch.x : touch.clientX - rect.left
  const y = touch.clientY == null ? touch.y : touch.clientY - rect.top
  if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y) || rect.width <= 0 || rect.height <= 0) return null
  return {
    x: Math.min(1, Math.max(0, x / rect.width)),
    y: Math.min(1, Math.max(0, y / rect.height)),
  }
}

export function projectInk(point: InkPoint, rect: InkBounds): InkPoint {
  return { x: point.x * rect.width, y: point.y * rect.height }
}

export function drawInkSegment(context: CanvasRenderingContext2D, from: InkPoint, to: InkPoint) {
  context.strokeStyle = '#29251f'
  context.lineWidth = 2.6
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.beginPath()
  context.moveTo(from.x, from.y)
  context.lineTo(to.x, to.y)
  context.stroke()
}

export function drawInkDot(context: CanvasRenderingContext2D, point: InkPoint) {
  context.fillStyle = '#29251f'
  context.beginPath()
  context.arc(point.x, point.y, 1.3, 0, Math.PI * 2)
  context.fill()
}

export function repaintInk(context: CanvasRenderingContext2D, rect: InkBounds, strokes: InkPoint[][]) {
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, rect.width, rect.height)
  for (const stroke of strokes) {
    if (!stroke.length) continue
    let previous = projectInk(stroke[0], rect)
    drawInkDot(context, previous)
    for (let index = 1; index < stroke.length; index++) {
      const point = projectInk(stroke[index], rect)
      drawInkSegment(context, previous, point)
      previous = point
    }
  }
}
