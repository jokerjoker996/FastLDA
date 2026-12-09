/** 桌面装配边界：把真实 OCCT 构建器注入 UI 的结构类型端口。 */
import type { FastLDADocument } from '@fastlda/io'
import type { FairingGeometryPort } from '@fastlda/ui'
import { evaluateFuseFillet, FUSE_FILLET_GENERATOR_VERSION, FUSE_FILLET_TEMPLATE_ID } from './fairing'
import { inspectFairingRebuild, rebuildFuseFillet } from './fairing-rebuild'

export function createFairingGeometryPort(): FairingGeometryPort {
  return {
    templateId: FUSE_FILLET_TEMPLATE_ID,
    generatorVersion: FUSE_FILLET_GENERATOR_VERSION,
    evaluate: (document, input) => evaluateFuseFillet(document as unknown as FastLDADocument, input),
    inspectRebuild: (document, derivedId) => inspectFairingRebuild(document as unknown as FastLDADocument, derivedId),
    rebuild: (document, derivedId) => rebuildFuseFillet(document as unknown as FastLDADocument, derivedId),
  }
}
