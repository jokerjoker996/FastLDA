/** 从模板注册表生成 LLM 设计树 JSON Schema；禁止维护第二份参数表。 */

import { DESIGN_TREE_GEN_SCHEMA } from '@fastlda/contracts'
import { ensureDefaultTemplates, listTemplates, type ApiParamSpec, type PartTemplate } from '@fastlda/geometry'
import { canonicalJson } from '../util/canonical-json'
import { sha256Digest } from '../util/sha256'

export interface GeneratedDesignTreeSchema {
  schema: Record<string, unknown>
  schemaHash: string
  templateVersions: Record<string, string>
}

function parameterSchema(spec: ApiParamSpec): Record<string, unknown> {
  const base: Record<string, unknown> = { description: spec.note ?? spec.key, default: spec.default }
  if (spec.unit !== undefined) base.unit = spec.unit
  if (spec.kind === 'length' || spec.kind === 'ratio' || spec.kind === 'angle' || spec.kind === 'int') {
    base.type = spec.kind === 'int' ? 'integer' : 'number'
    if (spec.min !== undefined) base.minimum = spec.min
    if (spec.max !== undefined) base.maximum = spec.max
    if (spec.step !== undefined) base.multipleOf = spec.step
    return base
  }
  if (spec.kind === 'bool') return { ...base, type: 'boolean' }
  if (spec.kind === 'enum') return { ...base, type: 'string', enum: [...(spec.values ?? [])] }
  if (spec.kind === 'string') return { ...base, type: 'string' }
  if (spec.kind === 'vec3') return { ...base, type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }
  return {
    ...base,
    type: 'array',
    items: {
      type: 'object', additionalProperties: false,
      properties: {
        station: { type: 'number', minimum: 0, maximum: 1 },
        width: { type: 'number', exclusiveMinimum: 0 },
        height: { type: 'number', exclusiveMinimum: 0 },
        family: { type: 'string' },
        cornerRadius: { type: 'number', minimum: 0 },
        customLoop: { type: 'array', minItems: 3, maxItems: 128, items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
      },
    },
  }
}

function templateRule(template: PartTemplate): Record<string, unknown> {
  return {
    if: { properties: { geometry: { properties: { templateId: { const: template.templateId } } } } },
    then: {
      properties: {
        type: { enum: [...template.types] },
        params: {
          type: 'object', additionalProperties: false,
          properties: Object.fromEntries(template.parameters.map(spec => [spec.key, parameterSchema(spec)])),
        },
        geometry: { properties: { generatorVersion: { const: template.generatorVersion } } },
      },
    },
  }
}

/** 递归结构保留完整约束；不支持条件 schema 的服务端仍需由本地权威校验器兜底。 */
export function createDesignTreeGenSchema(providedTemplates?: readonly PartTemplate[]): GeneratedDesignTreeSchema {
  const templates = providedTemplates ?? (ensureDefaultTemplates(), listTemplates())
  const frame = {
    type: 'object', additionalProperties: false,
    properties: {
      position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
      rotationDeg: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
      scale: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 3, maxItems: 3 },
    },
  }
  const node: Record<string, unknown> = {
    type: 'object', additionalProperties: false,
    required: ['ref', 'type', 'geometry'],
    properties: {
      ref: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_:-]{0,63}$' },
      type: { type: 'string', enum: [...new Set(templates.flatMap(template => template.types))].sort() },
      name: { type: 'string', minLength: 1 },
      role: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 32 },
      notes: { type: 'array', items: { type: 'string' }, maxItems: 32 },
      geometry: {
        type: 'object', additionalProperties: false, required: ['templateId'],
        properties: { templateId: { type: 'string', enum: templates.map(template => template.templateId) }, generatorVersion: { type: 'string' } },
      },
      params: { type: 'object' },
      frame,
      children: { type: 'array', items: { $ref: '#/$defs/node' } },
    },
    allOf: templates.map(templateRule),
  }
  const schema: Record<string, unknown> = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: DESIGN_TREE_GEN_SCHEMA,
    type: 'object', additionalProperties: false,
    required: ['schema', 'roots'],
    properties: {
      schema: { const: DESIGN_TREE_GEN_SCHEMA },
      name: { type: 'string', minLength: 1 },
      roots: { type: 'array', items: { $ref: '#/$defs/node' } },
      globals: { type: 'object', additionalProperties: { type: ['number', 'string', 'boolean'] } },
      relations: { type: 'array', items: { type: 'object' } },
      links: { type: 'array', items: { type: 'object' } },
      acceptance: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false, required: ['check'],
          properties: {
            check: { type: 'string' }, ref: { type: 'string' }, otherRef: { type: 'string' }, type: { type: 'string' },
            param: { type: 'string' }, path: { type: 'string' }, equals: {}, value: {}, min: { type: 'number' }, max: { type: 'number' },
            minGap: { type: 'number' }, plane: { enum: ['xy', 'xz', 'yz'] }, tolerance: { type: 'number', minimum: 0 },
          },
        },
      },
    },
    $defs: { node },
  }
  return {
    schema,
    schemaHash: sha256Digest(canonicalJson(schema)),
    templateVersions: Object.fromEntries(templates.map(template => [template.templateId, template.generatorVersion])),
  }
}
