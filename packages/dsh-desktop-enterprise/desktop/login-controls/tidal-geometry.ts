// The reference is rotated counterclockwise: its bottom band hugs the left edge.
// Widths and stagger are in CSS pixels, independent of row count and viewport size.
const PITCH = 8
const TAU = 2 * Math.PI
const layers = [
  { thickness: 1.45, offset: 0, profile: [.33,.41,.4,.31,.2,.1,.06,.09,.17,.27] },
  { thickness: 1.6, offset: 3.44, profile: [.33,.24,.24,.29,.33,.36,.43,.51,.55,.44] },
  { thickness: 1.25, offset: .32, profile: [.21,.34,.4,.36,.32,.39,.52,.58,.54,.33] },
  { thickness: 1.15, offset: 1.6, profile: [.56,.48,.61,.76,.74,.69,.64,.63,.61,.69] },
  { thickness: 1.45, offset: .64, profile: [.75,.75,.56,.35,.38,.52,.62,.76,.85,.79] },
  { thickness: 2.8, offset: 4.48, profile: [.9,.93,.88,.91,.94,.89,.92,.87,.81,.82] }
]

function edge(layer: number, position: number, phase: number): number {
  const points = layers[layer]?.profile
  if (!points) return 1
  const t = position + (layer % 2 ? phase : -phase) / TAU
  const u = (t - Math.floor(t)) * points.length
  const index = Math.floor(u)
  const f = u - index
  const sample = (step: number) => points[(index + step + points.length) % points.length] ?? 0
  const a = sample(-1), b = sample(0), c = sample(1), d = sample(2)
  const y = b + .5 * f * (c - a + f * (2*a - 5*b + 4*c - d + f * (3*(b-c) + d-a)))
  const baseline = .16 + .142 * layer
  return baseline + .79 * (y - baseline)
}

export function drawTide(ctx: Pick<CanvasRenderingContext2D, 'fillRect'>, width: number, height: number, phase: number) {
  layers.forEach(({ thickness, offset }, layer) => {
    for (let y = .5 + offset; y + thickness <= height; y += PITCH) {
      const position = y / height
      const from = edge(layer, position, phase)
      const to = edge(layer + 1, position, phase)
      const left = Math.min(1 - from, 1 - to)
      const right = Math.max(1 - from, 1 - to)
      ctx.fillRect(left * width, y, (right - left) * width, thickness)
    }
  })
}
