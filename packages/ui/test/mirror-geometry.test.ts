import { describe, expect, it } from 'vitest'
import { generateNaca4 } from '@fastlda/geometry'
import { buildScene } from '../src/scene/sceneModel'
import type { ComponentLike, DocumentLike } from '../src/ports'

describe('通用部件局部几何镜像', () => {
  it('镜像机翼的展向顶点从 +Y 反射到 -Y', () => {
    const naca = generateNaca4('0012')
    const wing: ComponentLike = {
      id: 'wing_source', type: 'wing', name: '主翼', parentId: null, order: 0,
      frame: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      params: {
        wingMode: 'template', span: 500, rootChord: 200, tipChord: 100,
        sweepDeg: 0, dihedralDeg: 0, twistDeg: 0, incidenceDeg: 0, airfoilId: 'a',
      },
      paramSources: {}, geometry: { templateId: 'std.wing.tapered', generatorVersion: '1' },
    }
    const document: DocumentLike = {
      schema: 'fastlda.design/v1', revision: 1, documentId: 'doc', meta: { name: '测试' },
      components: {
        wing_source: wing,
        wing_mirror: { ...wing, id: 'wing_mirror', mirrorPlane: 'xz' },
      },
      airfoils: { a: { id: 'a', name: 'NACA 0012', upperPts: naca.upper, lowerPts: naca.lower } },
    }
    const scene = buildScene(document)
    const sourceY = scene.byId['wing_source']!.faces.flatMap(face => face.points.map(point => point[1]))
    const mirrorY = scene.byId['wing_mirror']!.faces.flatMap(face => face.points.map(point => point[1]))
    expect(Math.min(...sourceY)).toBeCloseTo(0, 5)
    expect(Math.max(...sourceY)).toBeCloseTo(500, 5)
    expect(Math.min(...mirrorY)).toBeCloseTo(-500, 5)
    expect(Math.max(...mirrorY)).toBeCloseTo(0, 5)
  })
})
