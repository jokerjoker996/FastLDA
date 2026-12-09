/** 将 UI 的 CommandBusPort/DocumentPort 适配为参数工作流端口。 */
import type { DesignCommand } from '@fastlda/contracts'
import type { FastLDADocument } from '@fastlda/io'
import type { EditorPorts, UiCommand } from '../ports'
import type { ParametricWorkflowBus } from './parametric-workflow'

export function createParametricWorkflowBus(ports: EditorPorts, revision: () => number): ParametricWorkflowBus {
  if (!ports.bus.preview || !ports.bus.rejectPreview) throw new Error('E_NATIVE_UNAVAILABLE: 当前命令层不支持参数候选预览')
  return {
    document: () => ports.document.getDocument() as unknown as FastLDADocument,
    revision,
    preview: (commands: DesignCommand[], opts) => ports.bus.preview!(commands as unknown as UiCommand[], opts) as ReturnType<ParametricWorkflowBus['preview']>,
    rejectPreview: (previewId: string) => ports.bus.rejectPreview!(previewId),
  }
}
