/**
 * 模板注册表。
 *
 * 为什么是"注册表"而不是"switch"：
 * 1. 模板 ID 与部件 `type` 不是一一对应（02 表 6-1 注），switch 会写成两层映射；
 * 2. 07（固定翼/复合布局）与后续扩展可以直接 `registerTemplate` 增补，几何包不需要
 *    为每个新模板改动中央分发逻辑；
 * 3. 05（交换校验）与 04（AI）可以 `listTemplates()` 拿到"当前可用模板 + 参数 schema"，
 *    用于校验与 AI 上下文，而不是各自维护一张表。
 */

import type { PartTemplate } from './types.js'
import { GeometryError } from '../shared/issues.js'

const REGISTRY = new Map<string, PartTemplate>()

/** 注册（重复注册以最后一次为准：便于 07 覆盖翼面实现而不改中央文件）。 */
export function registerTemplate(template: PartTemplate): void {
  if (!template.templateId) {
    throw new GeometryError('TEMPLATE_UNKNOWN', '模板必须提供 templateId')
  }
  REGISTRY.set(template.templateId, template)
}

export function registerTemplates(templates: readonly PartTemplate[]): void {
  for (const template of templates) registerTemplate(template)
}

export function hasTemplate(templateId: string): boolean {
  return REGISTRY.has(templateId)
}

export function getTemplate(templateId: string): PartTemplate | null {
  return REGISTRY.get(templateId) ?? null
}

export function requireTemplate(templateId: string): PartTemplate {
  const found = REGISTRY.get(templateId)
  if (!found) {
    throw new GeometryError(
      'TEMPLATE_UNKNOWN',
      `未知模板 \`${templateId}\`；已注册：${listTemplateIds().join(', ') || '（空）'}`,
      [
        {
          code: 'TEMPLATE_UNKNOWN',
          severity: 'error',
          locator: `geometry.templateId`,
          detail: `未知模板 \`${templateId}\``
        }
      ]
    )
  }
  return found
}

export function listTemplateIds(): string[] {
  return [...REGISTRY.keys()].sort()
}

export function listTemplates(): PartTemplate[] {
  return [...REGISTRY.values()].sort((a, b) => a.templateId.localeCompare(b.templateId))
}

/** 按部件 `type` 列出可用模板（界面"新建部件"用）。`type` 用 string 是为了容忍契约扩展而不让本包编译失败。 */
export function listTemplatesForType(type: string): PartTemplate[] {
  return listTemplates().filter((template) => (template.types as readonly string[]).includes(type))
}

/** 清空注册表——**仅供测试**与热重载；生产代码不要调用。 */
export function clearRegistry(): void {
  REGISTRY.clear()
}
