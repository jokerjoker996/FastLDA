/** 自研气动 Worker：先生成真实翼型数据，再返回可结构化克隆的结果。 */
import {
  buildAeroVisualization, buildDuctModels, createRotorWake, resolveRotorAirfoil, solveDesignIterative,
} from '@fastlda/aero'
import type { AeroResultData, AeroRunOptions } from '@fastlda/ui'
import { generateAirfoilPolars } from './xfoil-polar'

type AeroDocument = Parameters<typeof solveDesignIterative>[0]

function referencedAirfoils(document: AeroDocument, options: AeroRunOptions): AeroDocument['airfoils'] {
  const ids = new Set<string>()
  for (const component of Object.values(document.components)) {
    // 全三维非升力模式不生成翼面曲线；有旋翼时仅保留 BEM 所需翼型。
    if (component.type === 'wing' && options.solverMode !== 'panel3d') {
      const defaultId = component.params.airfoilId
      if (typeof defaultId === 'string' && defaultId) ids.add(defaultId)
      const sections = component.params.sections
      if (Array.isArray(sections)) {
        for (const section of sections) {
          if (!section || typeof section !== 'object') continue
          const id = (section as Record<string, unknown>).airfoilId
          if (typeof id === 'string' && id) ids.add(id)
        }
      }
    }
    if ((component.type === 'rot' || component.type === 'prop') && options.rotorRpm?.[component.id] !== undefined) {
      const id = resolveRotorAirfoil(document, component).airfoilId
      if (id) ids.add(id)
    }
  }
  return Object.fromEntries(Object.entries(document.airfoils).filter(([id]) => ids.has(id)))
}

self.onmessage = async (event: MessageEvent<{ document: Parameters<typeof solveDesignIterative>[0]; options: AeroRunOptions }>): Promise<void> => {
  try {
    const { document, options } = event.data
    self.postMessage({ type: 'progress', stage: 'polars' })
    let airfoilPolars = options.airfoilPolars
    let generationWarnings: string[] = []
    if (options.useAirfoilPolars !== false && !airfoilPolars) {
      const maxTipMach = Object.entries(options.rotorRpm ?? {}).reduce((maximum, [componentId, rpm]) => {
        const component = document.components[componentId]
        if (!component) return maximum
        const diameter = typeof component.params.diameter === 'number' ? component.params.diameter : 800
        return Math.max(maximum, rpm * Math.PI * diameter / 1000 / 60 / 343)
      }, 0)
      const generated = await generateAirfoilPolars(referencedAirfoils(document, options), {
        reynolds: options.polarReynolds,
        mach: options.polarMach ?? (maxTipMach > 0.3 ? [0, 0.3, 0.6] : [0, 0.3]),
        nCrit: options.polarNCrit,
        alphaMinDeg: -12, alphaMaxDeg: 20, alphaStepDeg: 2,
      })
      airfoilPolars = generated.polars
      generationWarnings = generated.warnings
    }
    self.postMessage({ type: 'progress', stage: 'solve' })
    const result = solveDesignIterative(document, { ...options, airfoilPolars })
    const ducts = buildDuctModels(document)
    const alpha = (options.angleOfAttackDeg ?? 0) * Math.PI / 180
    const speed = Math.hypot(...options.freestream)
    const freestream = [
      options.freestream[0] * Math.cos(alpha), options.freestream[1], options.freestream[2] + speed * Math.sin(alpha),
    ] as [number, number, number]
    const wakes = result.rotorModels.map((model) => {
      const wake = createRotorWake(model, model.result?.thrust ?? 0, freestream, options.density, ducts)
      return {
        center: model.center, axis: model.axis, radius: model.radius,
        farWakeRadius: wake.farWakeRadius, inducedVelocityAtDisk: wake.inducedVelocityAtDisk,
        wakeDirection: wake.wakeDirection, componentId: model.componentId,
        ...(model.ductId ? { ductId: model.ductId } : {}),
      }
    })
    self.postMessage({ type: 'progress', stage: 'visualize' })
    const visualization = buildAeroVisualization(document, result)
    const cps = result.coupled.bodyPanels.map((panel) => panel.cp)
    const response: AeroResultData = {
      summary: {
        referenceArea: result.coupled.referenceArea,
        cl: result.coupled.cl, lift: result.coupled.lift,
        force: result.coupled.force, moment: result.coupled.moment,
        profileDrag: result.coupled.profileDrag ?? 0,
        profileMoment: result.coupled.profileMoment,
        stalledPanels: result.coupled.wingPanels.filter(panel => panel.polarStatus === 'outside-cl').length,
        polarMissingPanels: result.coupled.wingPanels.filter(panel => panel.polarStatus === 'no-data').length,
        maxNormalResidual: result.coupled.maxNormalResidual,
        bodyCpMin: cps.length ? Math.min(...cps) : 0,
        bodyCpMax: cps.length ? Math.max(...cps) : 0,
      },
      conditions: {
        speed, angleOfAttackDeg: options.angleOfAttackDeg ?? 0,
        density: options.density ?? 1.225, freestream,
        solverMode: options.solverMode ?? 'hybrid',
      },
      airfoilPolars,
      wingPanels: result.coupled.wingPanels,
      bodyPanels: result.coupled.bodyPanels,
      filaments: result.coupled.filaments,
      rotorModels: result.rotorModels,
      wakes,
      displayMeshes: visualization.displayMeshes,
      fieldSamples: visualization.fieldSamples,
      iterations: result.iterations,
      converged: result.converged,
      residualHistory: result.residualHistory,
      warnings: [...generationWarnings, ...result.warnings],
    }
    self.postMessage({ ok: true, result: response })
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
