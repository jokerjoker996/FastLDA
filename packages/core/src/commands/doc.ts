/**
 * 文档级命令（01 §6.2 第 1 条）：`doc.init_from_template`。
 *
 * **只在空文档上允许**：模板不是"合并器"，覆盖已有设计会静默毁掉用户的工作。
 * 需要换模板时应当新建项目（或在空文档上重试）。
 */
import type { FastLDADocument } from '@fastlda/contracts';
import { FastLDAError } from '@fastlda/contracts';
import type { CommandSpec } from './spec.js';
import { optionalString, payloadEnum } from './spec.js';
import { TEMPLATE_IDS, applyTemplate, type TemplateId } from '../template.js';
import { isEmptyDocument } from '../document.js';

export interface DocInitPayload {
  templateId: TemplateId;
  name?: string;
}

/** 第 1 条：按模板新建设计内容。 */
export const docInitFromTemplate: CommandSpec<DocInitPayload> = {
  type: 'doc.init_from_template',
  parsePayload(payload) {
    const result: DocInitPayload = {
      templateId: payloadEnum(payload, 'templateId', TEMPLATE_IDS, { fallback: 'empty' })
    };
    const name = optionalString(payload, 'name');
    if (name !== undefined && name.length > 0) result.name = name;
    return result;
  },
  validate(document, payload) {
    if (!isEmptyDocument(document)) {
      throw new FastLDAError({
        code: 'E_INVARIANT',
        message: '只能在空文档上应用模板（当前已有部件或关系）',
        refs: {}
      });
    }
    if (!TEMPLATE_IDS.includes(payload.templateId)) {
      throw new FastLDAError({
        code: 'E_SCHEMA',
        message: `未知模板 ${String(payload.templateId)}`
      });
    }
  },
  apply(draft, payload, ctx) {
    const templateContext: { idFactory: typeof ctx.idFactory; name?: string } = {
      idFactory: ctx.idFactory
    };
    if (payload.name !== undefined) templateContext.name = payload.name;
    applyTemplate(draft, payload.templateId, templateContext);
  },
  affected() {
    return [];
  },
  describe(payload) {
    return `按模板新建（${payload.templateId}）`;
  }
};

/** 供 UI 判断"新建/换模板"是否可用。 */
export function canInitFromTemplate(document: FastLDADocument): boolean {
  return isEmptyDocument(document);
}
