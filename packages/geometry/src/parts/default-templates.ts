/**
 * 首版默认模板注册。
 *
 * 为什么集中在这里注册而不是"import 即注册"：
 * 隐式副作用会让测试的注册顺序变得不可控（`clearRegistry()` 之后就再也回不来）。
 * 因此注册是**显式幂等函数**：`ensureDefaultTemplates()` 可以被测试、界面与 05 随意反复调用。
 *
 * 依赖方向：本文件依赖各模块的 `*Definition`，各模块**不反向依赖**本文件或注册表，
 * 所以模板可以被单独 import 与单测（不需要先注册）。
 */

import { registerTemplate } from './registry.js'
import { createPartTemplate } from './definition.js'
import type { PartDefinition } from './definition.js'
import { rotorDefinitions } from '../rotor/rotor.js'
import { armDefinition } from '../airframe/arm.js'
import { bodyDefinition } from '../airframe/body.js'
import { motorDefinition } from '../airframe/motor.js'
import { ductDefinition } from './duct.js'
import {
  canopyDefinition,
  envelopeDefinition,
  frameRingDefinition,
  hubDefinition
} from './standard-parts.js'
import { wingSectionsDefinition, wingTemplateDefinition } from './wing-template.js'

/** 首版由本包（02 部件几何）提供的全部模板定义。 */
export const DEFAULT_PART_DEFINITIONS: readonly PartDefinition[] = [
  ...rotorDefinitions,
  ductDefinition,
  armDefinition,
  bodyDefinition,
  motorDefinition,
  hubDefinition,
  envelopeDefinition,
  frameRingDefinition,
  canopyDefinition,
  wingTemplateDefinition,
  wingSectionsDefinition
]

/**
 * 幂等**且自愈**地注册首版模板。
 *
 * 为什么不再用"注册过一次就永久跳过"的布尔标记：`clearRegistry()`（测试与热重载会调用）
 * 之后注册表会被清空，而标记仍是 `true`，于是"再调一次 ensureDefaultTemplates 就该恢复"
 * 这个正确预期会失效——注册表永远空着，所有查询都返回未注册。
 * `registerTemplate` 本身是按键覆盖写的幂等操作，重复注册 10 个模板的成本可忽略，
 * 因此这里每次都注册：调用方永远拿到"默认模板一定在"的保证。
 * 注意它只覆盖本包自己的 10 个模板 ID，不会碰 07（翼面）注册的模板。
 */
export function ensureDefaultTemplates(): void {
  for (const definition of DEFAULT_PART_DEFINITIONS) {
    registerTemplate(createPartTemplate(definition))
  }
}
/**
 * @deprecated 已无内部状态需要复位（`ensureDefaultTemplates` 改为无条件幂等注册）。
 * 保留为空函数只为不破坏可能存在的旧调用点。
 */
export function resetDefaultTemplateRegistrationFlag(): void {
  // no-op
}
