/** 自研气动内核的 SI 单位向量与稠密矩阵基础。 */
export type Vec3 = [number, number, number]

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const magnitude = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
export const normalize = (a: Vec3): Vec3 => {
  const length = magnitude(a)
  if (!(length > 1e-14) || !Number.isFinite(length)) throw new Error('E_AERO_ZERO_VECTOR')
  return scale(a, 1 / length)
}

/** 有限涡线段的单位环量诱导速度，公式为 Biot–Savart 积分。 */
export function vortexSegmentVelocity(point: Vec3, a: Vec3, b: Vec3, coreOffset = 0): Vec3 {
  const r0 = sub(point, a)
  const r1 = sub(point, b)
  const segment = sub(b, a)
  const r0Length = magnitude(r0)
  const r1Length = magnitude(r1)
  const segmentLength = magnitude(segment)
  if (r0Length < 1e-12 || r1Length < 1e-12 || segmentLength < 1e-12) return [0, 0, 0]
  const crossProduct = cross(r0, r1)
  const denominator = dot(crossProduct, crossProduct) + coreOffset * coreOffset
  if (denominator < 1e-24) return [0, 0, 0]
  const coefficient = dot(segment, sub(scale(r0, 1 / r0Length), scale(r1, 1 / r1Length)))
    / (4 * Math.PI * denominator)
  return scale(crossProduct, coefficient)
}

/** 带部分主元选取的高斯消元；实验规模使用稠密 O(N³)，禁止静默接受奇异矩阵。 */
export function solveDense(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
  const n = rhs.length
  if (matrix.length !== n || n === 0 || matrix.some((row) => row.length !== n)) {
    throw new Error('E_AERO_MATRIX_SHAPE')
  }
  const a = matrix.map((row, i) => [...row, rhs[i]])
  for (let column = 0; column < n; column += 1) {
    let pivot = column
    for (let row = column + 1; row < n; row += 1) {
      if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row
    }
    const pivotMagnitude = Math.abs(a[pivot][column])
    if (!(pivotMagnitude > 1e-14) || !Number.isFinite(pivotMagnitude)) {
      throw new Error(`E_AERO_SINGULAR_MATRIX:${column}`)
    }
    if (pivot !== column) [a[pivot], a[column]] = [a[column], a[pivot]]
    for (let row = column + 1; row < n; row += 1) {
      const factor = a[row][column] / a[column][column]
      if (factor === 0) continue
      for (let j = column; j <= n; j += 1) a[row][j] -= factor * a[column][j]
    }
  }
  const x = new Array<number>(n).fill(0)
  for (let row = n - 1; row >= 0; row -= 1) {
    let value = a[row][n]
    for (let column = row + 1; column < n; column += 1) value -= a[row][column] * x[column]
    x[row] = value / a[row][row]
    if (!Number.isFinite(x[row])) throw new Error('E_AERO_NONFINITE_SOLUTION')
  }
  return x
}
