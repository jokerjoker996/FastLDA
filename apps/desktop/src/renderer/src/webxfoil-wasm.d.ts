declare module 'webxfoil-wasm/dist/xfoil.js' {
  const factory: (options?: Record<string, unknown>) => Promise<unknown>
  export default factory
}

declare module 'webxfoil-wasm' {
  export interface XfoilInput {
    naca(code: string): this
    add(line: string): this
    oper(): this
    loadAirfoilText(text: string, options?: { path?: string; name?: string }): unknown
    readonly files: { path: string; data: string | Uint8Array }[]
    toString(): string
  }
  export interface XfoilRunResult {
    raw: { exitCode: number }
    output: { hasConvergenceFail: boolean; hasFortranError: boolean; text: string }
  }
  export class WebXFOIL {
    static input(): XfoilInput
    static load(options?: {
      moduleFactory?: (options?: Record<string, unknown>) => Promise<unknown>
      wasmUrl?: string
      wasmBinary?: Uint8Array | ArrayBuffer
    }): Promise<WebXFOIL>
    run(input: string, options?: { workDir?: string; files?: { path: string; data: string | Uint8Array }[] }): XfoilRunResult
    readFile(path: string, encoding?: string): string
    reset(): Promise<void>
    destroy(): void
  }
  export function parsePolarRows(text: string): { alpha: number; cl: number; cd: number; cm: number }[]
}
