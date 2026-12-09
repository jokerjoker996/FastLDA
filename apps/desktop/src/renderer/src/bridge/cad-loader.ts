/** OCCT 显式加载：浏览器使用构建产物中的本地 WASM，Node 试验使用包内文件。 */
import occtWasmUrl from 'occt-wasm/dist/occt-wasm.wasm?url'

type CadModule = typeof import('brepjs')
type Kernel = import('occt-wasm').OcctKernel
let ready: Promise<CadModule> | null = null
let kernelInstance: Kernel | null = null

async function initialize(): Promise<CadModule> {
  const [cad, occt] = await Promise.all([import('brepjs'), import('occt-wasm')])
  let kernel
  if (typeof window === 'undefined') {
    kernel = await occt.OcctKernel.init()
  } else {
    const response = await fetch(occtWasmUrl)
    if (!response.ok) throw new Error(`E_CAD_WASM_LOAD: ${response.status}`)
    kernel = await occt.OcctKernel.init({ wasm: await response.arrayBuffer() })
  }
  kernelInstance = kernel
  cad.registerKernel('occt-wasm', cad.OcctWasmAdapter.fromKernel(kernel))
  return cad
}

export function loadCad(): Promise<CadModule> {
  if (!ready) {
    ready = initialize().catch((error) => {
      ready = null
      throw error
    })
  }
  return ready
}

/** 同一 WASM 实例同时服务高级 B-Rep 操作与现有 CAD 读写，避免重复初始化和状态分叉。 */
export async function loadOcctKernel(): Promise<Kernel> {
  await loadCad()
  if (!kernelInstance) throw new Error('E_CAD_WASM_LOAD: OCCT 内核未初始化')
  return kernelInstance
}
