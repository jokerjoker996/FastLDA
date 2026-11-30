/** XFLR5 风格的连续气动色谱：低值蓝，中间青绿，高值黄红。 */
export const AERO_COLOR_STOPS = [
  { at: 0, color: [18, 45, 125] },
  { at: 0.14, color: [0, 105, 215] },
  { at: 0.28, color: [0, 180, 235] },
  { at: 0.42, color: [0, 190, 150] },
  { at: 0.5, color: [80, 200, 70] },
  { at: 0.58, color: [170, 220, 45] },
  { at: 0.72, color: [255, 220, 20] },
  { at: 0.86, color: [255, 125, 0] },
  { at: 1, color: [200, 20, 25] },
] as const

export function aeroColorRgb(value: number, min: number, max: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (value - min) / Math.max(max - min, 1e-9)))
  for (let index = 1; index < AERO_COLOR_STOPS.length; index += 1) {
    const right = AERO_COLOR_STOPS[index]
    if (t > right.at) continue
    const left = AERO_COLOR_STOPS[index - 1]
    const fraction = (t - left.at) / (right.at - left.at)
    return left.color.map((channel, axis) => channel + (right.color[axis] - channel) * fraction) as [number, number, number]
  }
  return [...AERO_COLOR_STOPS[AERO_COLOR_STOPS.length - 1].color]
}

export function aeroColor(value: number, min: number, max: number): string {
  const [r, g, b] = aeroColorRgb(value, min, max).map(Math.round)
  return `rgb(${r},${g},${b})`
}

export const AERO_COLORBAR_BACKGROUND = `linear-gradient(90deg,${AERO_COLOR_STOPS.map(({ at, color }) => `rgb(${color.join(',')}) ${at * 100}%`).join(',')})`
