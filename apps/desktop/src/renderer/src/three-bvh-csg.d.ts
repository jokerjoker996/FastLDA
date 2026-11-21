declare module 'three-bvh-csg' {
  import { BufferGeometry, Mesh } from 'three'

  export const ADDITION: number
  export const SUBTRACTION: number

  export class Brush extends Mesh {
    constructor(geometry?: BufferGeometry)
  }

  export class Evaluator {
    useGroups: boolean
    attributes: string[]
    evaluate(a: Brush, b: Brush, operation: number): Brush
  }
}
