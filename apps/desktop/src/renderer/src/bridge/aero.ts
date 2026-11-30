/** 气动实验端口：Worker 支持阶段进度与取消，Node/单元测试回退为直接调用。 */
import type { AeroPort, AeroResultData, AeroRunControl, AeroRunOptions, DocumentLike } from '@fastlda/ui'
import { cacheGeneratedPolars, withCachedPolars } from './aero-polar-cache'

export function createAeroPort(): AeroPort {
  return {
    run(document: DocumentLike, options: AeroRunOptions, control?: AeroRunControl): Promise<AeroResultData> {
      const effectiveOptions = withCachedPolars(document, options)
      if (typeof Worker !== 'undefined') {
        return new Promise((resolve, reject) => {
          let worker: Worker
          let settled = false
          const cleanup = (): void => { control?.signal?.removeEventListener('abort', abort) }
          const succeed = (result: AeroResultData): void => {
            if (settled) return
            settled = true; cleanup(); worker.terminate(); cacheGeneratedPolars(document, options, result); resolve(result)
          }
          const fail = (error: Error): void => { if (settled) return; settled = true; cleanup(); worker.terminate(); reject(error) }
          const abort = (): void => fail(new Error('AI_E_CANCELLED: 气动计算已取消'))
          try { worker = new Worker(new URL('./aero-worker.ts', import.meta.url), { type: 'module' }) }
          catch (error) {
            const detail = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error)
            reject(new Error(`气动 Worker 创建失败：${detail}`)); return
          }
          worker.onmessage = (event: MessageEvent<{ ok?: boolean; type?: string; stage?: 'polars' | 'solve' | 'visualize'; result?: AeroResultData; error?: string }>): void => {
            if (event.data.type === 'progress' && event.data.stage) { control?.onProgress?.(event.data.stage); return }
            if (event.data.ok && event.data.result) succeed(event.data.result)
            else fail(new Error(event.data.error ?? '气动求解失败'))
          }
          worker.onerror = (event: ErrorEvent): void => {
            const detail = { message: event.message, filename: event.filename, lineno: event.lineno, colno: event.colno, error: event.error instanceof Error ? { name: event.error.name, message: event.error.message, stack: event.error.stack } : event.error }
            console.error('[FastLDA] 气动 Worker 加载或运行失败', detail)
            const location = event.filename ? `（${event.filename}:${event.lineno}:${event.colno}）` : ''
            const cause = event.error instanceof Error && event.error.message && event.error.message !== event.message ? `；${event.error.name}: ${event.error.message}` : ''
            const mode = options.solverMode === 'panel3d-lifting' ? '全三维升力' : options.solverMode === 'panel3d' ? '全三维非升力' : '混合快速'
            const quality = options.meshQuality === 'high' ? '高' : options.meshQuality === 'medium' ? '中' : '低'
            const diagnostic = `${mode}，VLM ${options.spanwisePanels ?? 8}×${options.chordwisePanels ?? 4}，实体精度${quality}`
            const fallback = `浏览器未提供错误详情（${diagnostic}）。请重启本地实验版，确保界面与计算模块来自同一构建；若仍失败，请降低网格精度并查看控制台诊断`
            fail(new Error(`气动 Worker 加载或运行失败：${event.message || fallback}${cause}${location}`))
          }
          worker.onmessageerror = (): void => fail(new Error('气动 Worker 消息反序列化失败：求解结果无法传回界面'))
          if (control?.signal?.aborted) { abort(); return }
          control?.signal?.addEventListener('abort', abort, { once: true })
          try { worker.postMessage({ document, options: effectiveOptions }) }
          catch (error) { fail(new Error(`气动 Worker 输入发送失败：${error instanceof Error ? error.message : String(error)}`)) }
        })
      }
      return import('@fastlda/aero').then(({ buildAeroVisualization, solveDesignIterative }) => {
        control?.onProgress?.('solve')
        const result = solveDesignIterative(document as never, effectiveOptions)
        control?.onProgress?.('visualize')
        const visualization = buildAeroVisualization(document as never, result)
        const cps = result.coupled.bodyPanels.map((panel) => panel.cp)
        const speed = Math.hypot(...options.freestream)
        const alpha = (options.angleOfAttackDeg ?? 0) * Math.PI / 180
        const freestream = [options.freestream[0] * Math.cos(alpha), options.freestream[1], options.freestream[2] + speed * Math.sin(alpha)] as [number, number, number]
        return {
          summary: {
            referenceArea: result.coupled.referenceArea, cl: result.coupled.cl, lift: result.coupled.lift,
            force: result.coupled.force, moment: result.coupled.moment, maxNormalResidual: result.coupled.maxNormalResidual,
            bodyCpMin: cps.length ? Math.min(...cps) : 0, bodyCpMax: cps.length ? Math.max(...cps) : 0,
          },
          conditions: { speed, angleOfAttackDeg: options.angleOfAttackDeg ?? 0, density: options.density ?? 1.225, freestream, solverMode: options.solverMode ?? 'hybrid' },
          wingPanels: result.coupled.wingPanels, bodyPanels: result.coupled.bodyPanels, filaments: result.coupled.filaments,
          rotorModels: result.rotorModels, wakes: [], displayMeshes: visualization.displayMeshes,
          fieldSamples: visualization.fieldSamples, iterations: result.iterations, converged: result.converged,
          residualHistory: result.residualHistory, warnings: result.warnings,
        } as AeroResultData
      })
    },
  }
}
