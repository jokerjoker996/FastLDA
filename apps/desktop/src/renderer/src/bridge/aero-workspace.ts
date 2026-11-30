/** 共享计算工作区：面板与 Copilot 原生工具读取同一份配置、任务和结果。 */

import type {
  AeroPort, AeroResultData, AeroWorkspacePort, AeroWorkspaceSetup, AeroWorkspaceSnapshot,
  DocumentLike,
} from '@fastlda/ui'

const DEFAULT_SETUP: AeroWorkspaceSetup = {
  speedMps: 15, angleOfAttackDeg: 2, temperatureC: 15, pressureKpa: 101.325,
  rpm: 6000, spanwisePanels: 6, chordwisePanels: 3, meshQuality: 'low',
  solverMode: 'hybrid', useAirfoilPolars: true, polarNCrit: 9,
}
const GAS_CONSTANT = 287.05287

function validate(setup: AeroWorkspaceSetup): void {
  const finite = Object.values(setup).filter(value => typeof value === 'number').every(Number.isFinite)
  if (!finite) throw new Error('E_AERO_SETUP: 工况参数必须是有限数')
  if (setup.speedMps < 0.1 || setup.speedMps > 100) throw new Error('E_AERO_SPEED: 来流速度应在 0.1–100 m/s')
  if (setup.angleOfAttackDeg < -20 || setup.angleOfAttackDeg > 20) throw new Error('E_AERO_ALPHA: 攻角应在 −20°～20°；大攻角分离不在当前模型范围内')
  if (setup.temperatureC <= -273.15 || setup.pressureKpa <= 0) throw new Error('E_AERO_DENSITY: 温度和气压必须换算为正的空气密度')
  if (setup.rpm < 100 || setup.rpm > 100_000) throw new Error('E_AERO_RPM: 旋翼转速应在 100–100000 RPM')
  if (!Number.isInteger(setup.spanwisePanels) || setup.spanwisePanels < 2 || setup.spanwisePanels > 48) throw new Error('E_AERO_MESH: 展向格数应为 2–48 的整数')
  if (!Number.isInteger(setup.chordwisePanels) || setup.chordwisePanels < 1 || setup.chordwisePanels > 24) throw new Error('E_AERO_MESH: 弦向格数应为 1–24 的整数')
  if (!['low', 'medium', 'high'].includes(setup.meshQuality)) throw new Error('E_AERO_MESH: 未知实体精度')
  if (!['hybrid', 'panel3d', 'panel3d-lifting'].includes(setup.solverMode)) throw new Error('E_AERO_MODE: 未知求解模式')
  if (!Number.isInteger(setup.polarNCrit) || setup.polarNCrit < 1 || setup.polarNCrit > 20) throw new Error('E_AERO_NCRIT: Ncrit 应为 1–20 的整数')
}

export function createAeroWorkspace(port: AeroPort): AeroWorkspacePort {
  let snapshot: AeroWorkspaceSnapshot = {
    setup: { ...DEFAULT_SETUP }, busy: false, stage: 'idle', error: null, result: null,
    resultRevision: null, jobId: null, loadedPolars: null, polarNotice: null,
  }
  const listeners = new Set<() => void>()
  let controller: AbortController | null = null
  const set = (patch: Partial<AeroWorkspaceSnapshot>): void => {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    setSetup(patch) {
      const setup = { ...snapshot.setup, ...patch }
      validate(setup)
      set({ setup, error: null })
      return setup
    },
    setLoadedPolars(polars, notice = null) { set({ loadedPolars: polars, polarNotice: notice, error: null }) },
    cancel() { controller?.abort(); set({ stage: 'idle', error: '计算已取消' }) },
    async run(document) {
      if (snapshot.busy) throw new Error('E_AERO_BUSY: 已有计算任务在运行')
      const setup = { ...snapshot.setup }
      validate(setup)
      const needsAirfoilData = setup.solverMode !== 'panel3d' || Object.values(document.components).some(component => component.type === 'rot' || component.type === 'prop')
      if (setup.useAirfoilPolars && needsAirfoilData && Object.keys(document.airfoils ?? {}).length === 0) {
        throw new Error('E_AERO_AIRFOIL_MISSING: 当前项目没有翼型数据；请先配置翼型，或关闭极曲线进行无黏对照')
      }
      const density = setup.pressureKpa * 1000 / (GAS_CONSTANT * (setup.temperatureC + 273.15))
      const rotorRpm: Record<string, number> = {}
      for (const component of Object.values(document.components)) if (component.type === 'rot' || component.type === 'prop') rotorRpm[component.id] = setup.rpm
      const jobId = `aero_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      controller = new AbortController()
      set({ busy: true, stage: 'idle', error: null, jobId })
      try {
        const result = await port.run(document, {
          freestream: [-setup.speedMps, 0, 0], angleOfAttackDeg: setup.angleOfAttackDeg, density,
          spanwisePanels: setup.spanwisePanels, chordwisePanels: setup.chordwisePanels,
          meshQuality: setup.meshQuality, solverMode: setup.solverMode,
          useAirfoilPolars: setup.useAirfoilPolars, polarNCrit: setup.polarNCrit,
          ...(snapshot.loadedPolars ? { airfoilPolars: snapshot.loadedPolars } : {}),
          rotorRpm, maxIterations: 20, relaxation: 0.4, tolerance: 1e-3,
        }, { signal: controller.signal, onProgress: stage => { if (snapshot.jobId === jobId) set({ stage }) } })
        if (snapshot.jobId !== jobId) throw new Error('AI_E_CANCELLED: 计算结果属于已结束任务')
        set({ result, resultRevision: document.revision, busy: false, stage: 'idle', error: null })
        return result
      } catch (error) {
        if (snapshot.jobId === jobId) set({ busy: false, stage: 'idle', error: error instanceof Error ? error.message : String(error) })
        throw error
      } finally {
        if (snapshot.jobId === jobId) controller = null
      }
    },
  }
}
