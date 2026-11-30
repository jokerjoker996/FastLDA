/** OCCT 显式加载：浏览器使用构建产物中的本地 WASM，Node 试验使用包内文件。 */
import occtWasmUrl from 'occt-wasm/dist/occt-wasm.wasm?url'

type CadModule = typeof import('brepjs')
let ready: Promise<CadModule> | null = null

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
