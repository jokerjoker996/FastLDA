/**
 * 参数链接（`links`）的求值与传播（01 §5.5 / 不变量 I3、I7）。
 *
 * 两条硬约束：
 * 1. **不使用 `eval` / `new Function`**：AI 可能生成 `expr`，执行任意代码是红线。
 *    因此自带一个只支持"数字 + 变量 `x` + 四则 + 括号 + 少量一元/二元函数"的递归下降求值器。
 * 2. **参数来源必须写进 `paramSources`**：被 link 驱动的参数一律 `{kind:'link', linkId}`，
 *    否则界面无法回答"这个值是谁写的"（R3 / AC-24）。
 *
 * 传播在**同一事务内**完成（命令 apply 之后、补丁计算之前），因此撤销一次就整体回退。
 */
import type {
  CommandWarning,
  Component,
  ComponentId,
  FastLDADocument,
  Link,
  LinkId,
  ParamScalar
} from '@fastlda/contracts';

/** 求值上下文：目前只暴露一个变量 `x`（链接源值）。 */
export interface ExprScope {
  x: number | string | boolean;
}

/** 表达式求值错误。 */
export class ExpressionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpressionError';
  }
}

/**
 * 安全的算术表达式求值（无 `eval`）。
 *
 * 支持的语法：
 * - 数字字面量（含小数、科学计数法）；
 * - 变量 `x`（链接源值）、常量 `pi`；
 * - 一元 `+`/`-`；四则 `+ - * /` 与括号；
 * - 函数：`abs(v)`、`sqrt(v)`、`round(v)`、`min(a,b)`、`max(a,b)`、`clamp(v,lo,hi)`。
 *
 * 其他任何标识符都抛 `ExpressionError`（白名单式，未知符号绝不"尽力解析"）。
 */
export function evaluateExpression(expression: string, scope: ExprScope): number {
  const tokens = tokenize(expression);
  let index = 0;
  const numericX = typeof scope.x === 'number' ? scope.x : Number(scope.x);

  const peek = (): Token | undefined => tokens[index];
  const next = (): Token => {
    const token = tokens[index];
    if (token === undefined) throw new ExpressionError('表达式意外结束');
    index += 1;
    return token;
  };

  const expect = (kind: Token['kind'], value?: string): Token => {
    const token = next();
    if (token.kind !== kind || (value !== undefined && token.value !== value)) {
      throw new ExpressionError(`期望 ${value ?? kind}，得到 ${token.value}`);
    }
    return token;
  };

  const parseExpression = (): number => {
    let value = parseTerm();
    for (;;) {
      const token = peek();
      if (token === undefined) break;
      if (token.kind === 'op' && (token.value === '+' || token.value === '-')) {
        index += 1;
        const right = parseTerm();
        value = token.value === '+' ? value + right : value - right;
        continue;
      }
      break;
    }
    return value;
  };

  const parseTerm = (): number => {
    let value = parseUnary();
    for (;;) {
      const token = peek();
      if (token === undefined) break;
      if (token.kind === 'op' && (token.value === '*' || token.value === '/')) {
        index += 1;
        const right = parseUnary();
        if (token.value === '/') {
          if (right === 0) throw new ExpressionError('除数为 0');
          value /= right;
        } else {
          value *= right;
        }
        continue;
      }
      break;
    }
    return value;
  };

  const parseUnary = (): number => {
    const token = peek();
    if (token !== undefined && token.kind === 'op' && (token.value === '+' || token.value === '-')) {
      index += 1;
      const value = parseUnary();
      return token.value === '-' ? -value : value;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const token = next();
    if (token.kind === 'number') return Number(token.value);
    if (token.kind === 'paren' && token.value === '(') {
      const value = parseExpression();
      expect('paren', ')');
      return value;
    }
    if (token.kind === 'ident') {
      const name = token.value.toLowerCase();
      if (name === 'x') return numericX;
      if (name === 'pi') return Math.PI;
      if (name === 'e') return Math.E;
      // 函数调用
      expect('paren', '(');
      const args: number[] = [];
      if (peek()?.value !== ')') {
        args.push(parseExpression());
        while (peek()?.value === ',') {
          index += 1;
          args.push(parseExpression());
        }
      }
      expect('paren', ')');
      return applyFunction(name, args);
    }
    throw new ExpressionError(`无法解析的记号 ${token.value}`);
  };

  const result = parseExpression();
  if (index !== tokens.length) {
    throw new ExpressionError(`表达式尾部有多余内容：${tokens[index]?.value ?? ''}`);
  }
  if (!Number.isFinite(result)) throw new ExpressionError('表达式结果不是有限数');
  return result;
}

interface Token {
  kind: 'number' | 'ident' | 'op' | 'paren' | 'comma';
  value: string;
}

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expression.length) {
    const char = expression[i] as string;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      i += 1;
      continue;
    }
    if (char === '(' || char === ')') {
      tokens.push({ kind: 'paren', value: char });
      i += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ kind: 'comma', value: ',' });
      i += 1;
      continue;
    }
    if (char === '+' || char === '-' || char === '*' || char === '/') {
      tokens.push({ kind: 'op', value: char });
      i += 1;
      continue;
    }
    if (char === '_' || /[A-Za-z]/.test(char)) {
      let text = '';
      while (i < expression.length && /[A-Za-z0-9_]/.test(expression[i] as string)) {
        text += expression[i] as string;
        i += 1;
      }
      tokens.push({ kind: 'ident', value: text });
      continue;
    }
    if (/[0-9.]/.test(char)) {
      let text = '';
      while (i < expression.length && /[0-9.eE]/.test(expression[i] as string)) {
        const current = expression[i] as string;
        // 科学计数法的符号位
        if ((current === 'e' || current === 'E') && /[+-]/.test(expression[i + 1] ?? '')) {
          text += current;
          i += 1;
          text += expression[i] as string;
          i += 1;
          continue;
        }
        text += current;
        i += 1;
      }
      if (!Number.isFinite(Number(text))) throw new ExpressionError(`非法数字 ${text}`);
      tokens.push({ kind: 'number', value: text });
      continue;
    }
    throw new ExpressionError(`非法字符 ${char}`);
  }
  return tokens;
}

function applyFunction(name: string, args: number[]): number {
  const require = (count: number): void => {
    if (args.length !== count) throw new ExpressionError(`函数 ${name} 需要 ${count} 个参数`);
  };
  switch (name) {
    case 'abs':
      require(1);
      return Math.abs(args[0] as number);
    case 'sqrt': {
      require(1);
      const value = args[0] as number;
      if (value < 0) throw new ExpressionError('sqrt 的参数不能为负');
      return Math.sqrt(value);
    }
    case 'round':
      require(1);
      return Math.round(args[0] as number);
    case 'floor':
      require(1);
      return Math.floor(args[0] as number);
    case 'ceil':
      require(1);
      return Math.ceil(args[0] as number);
    case 'min':
      require(2);
      return Math.min(args[0] as number, args[1] as number);
    case 'max':
      require(2);
      return Math.max(args[0] as number, args[1] as number);
    case 'clamp': {
      require(3);
      const [value, low, high] = args as [number, number, number];
      return Math.min(high, Math.max(low, value));
    }
    default:
      throw new ExpressionError(`未知函数 ${name}`);
  }
}

/** 一条链接的求值结果。 */
export interface LinkEvaluation {
  linkId: LinkId;
  ok: boolean;
  /** 求得的数值（`ok === true` 时给出）。 */
  value?: number;
  /** 失败原因（`ok === false` 时给出）。 */
  reason?: string;
}

/** 取得链接源值。 */
export function readLinkSource(document: FastLDADocument, link: Link): ParamScalar | undefined {
  if (link.from.scope === 'global') {
    return document.globals[link.from.key];
  }
  const source = document.components[link.from.componentId];
  if (source === undefined) return undefined;
  const raw = source.params[link.from.param];
  return raw as ParamScalar | undefined;
}

/** 求一条链接的目标数值。 */
export function evaluateLink(document: FastLDADocument, link: Link): LinkEvaluation {
  const source = readLinkSource(document, link);
  if (source === undefined) {
    return { linkId: link.id, ok: false, reason: '链接源不存在' };
  }
  if (link.expr !== undefined && link.expr.trim().length > 0) {
    try {
      const value = evaluateExpression(link.expr, { x: source });
      return { linkId: link.id, ok: true, value };
    } catch (error) {
      return {
        linkId: link.id,
        ok: false,
        reason: error instanceof Error ? error.message : '表达式求值失败'
      };
    }
  }
  if (typeof source === 'number' && Number.isFinite(source)) {
    return { linkId: link.id, ok: true, value: source };
  }
  return { linkId: link.id, ok: false, reason: '链接源不是数值' };
}

/** 传播结果。 */
export interface LinkResolution {
  applied: LinkId[];
  skipped: { linkId: LinkId; reason: string }[];
  warnings: CommandWarning[];
}

/**
 * 在 draft 上求解并写入全部启用的链接（就地修改）。
 *
 * 迭代上限为 `links.length + 1`，保证"链式链接"能收敛；出现环时不抛错，
 * 只把未收敛的链接记进 `skipped`（用户错误不该让整个事务失败，但**必须可见**）。
 */
export function resolveLinks(document: FastLDADocument): LinkResolution {
  const result: LinkResolution = { applied: [], skipped: [], warnings: [] };
  const linkIds = Object.keys(document.links).sort();
  const maxRounds = Math.max(1, linkIds.length + 1);
  const pending = new Set(linkIds);

  for (let round = 0; round < maxRounds && pending.size > 0; round += 1) {
    let changed = false;
    for (const linkId of [...pending]) {
      const link = document.links[linkId];
      if (link === undefined || link.enabled === false) {
        pending.delete(linkId);
        continue;
      }
      const target = document.components[link.to.componentId];
      if (target === undefined) {
        result.skipped.push({ linkId, reason: '目标部件不存在' });
        pending.delete(linkId);
        continue;
      }
      const evaluation = evaluateLink(document, link);
      if (!evaluation.ok || evaluation.value === undefined) {
        result.skipped.push({ linkId, reason: evaluation.reason ?? '求值失败' });
        pending.delete(linkId);
        continue;
      }
      const current = target.params[link.to.param];
      if (current !== evaluation.value) {
        target.params[link.to.param] = evaluation.value;
        target.paramSources[link.to.param] = { kind: 'link', linkId };
        changed = true;
      }
      if (!result.applied.includes(linkId)) result.applied.push(linkId);
    }
    if (!changed) break;
  }

  for (const linkId of pending) {
    const link = document.links[linkId];
    if (link === undefined) continue;
    result.skipped.push({ linkId, reason: '链接存在循环或未能收敛' });
    result.warnings.push({
      code: 'W_LINK_OVERRIDDEN',
      message: `参数链接 ${linkId} 存在循环，已跳过`,
      refs: { linkId, componentId: link.to.componentId, param: link.to.param }
    });
  }

  return result;
}

/**
 * 断开链接时把当前值固化为 `manual`（01 §6.2 第 13 条）。
 *
 * 为什么必须做：否则撤销/重做之后"这个数值是谁写的"就没有答案了。
 */
export function freezeParamAsManual(component: Component, param: string): void {
  if (!Object.prototype.hasOwnProperty.call(component.params, param)) return;
  component.paramSources[param] = { kind: 'manual' };
}

/** 某个参数当前是否被链接驱动。 */
export function isParamLinked(component: Component, param: string): boolean {
  const source = component.paramSources[param];
  return source !== undefined && source.kind === 'link';
}

/** 找出控制某个参数的所有链接（用于 `force` 覆盖前的检查与警告）。 */
export function linksControllingParam(
  document: FastLDADocument,
  componentId: ComponentId,
  param: string
): Link[] {
  const out: Link[] = [];
  for (const linkId of Object.keys(document.links).sort()) {
    const link = document.links[linkId];
    if (link === undefined) continue;
    if (link.to.componentId === componentId && link.to.param === param) out.push(link);
  }
  return out;
}

/** 找出把某个参数当作**源**的全部链接（改源之后必须重新求解）。 */
export function linksReadingParam(
  document: FastLDADocument,
  componentId: ComponentId,
  param: string
): Link[] {
  const out: Link[] = [];
  for (const linkId of Object.keys(document.links).sort()) {
    const link = document.links[linkId];
    if (link === undefined) continue;
    if (link.from.scope !== 'component') continue;
    if (link.from.componentId === componentId && link.from.param === param) out.push(link);
  }
  return out;
}

/** 删除指向某部件的全部链接（删除部件时级联用）。 */
export function removeLinksTouching(
  document: FastLDADocument,
  componentIds: ReadonlySet<ComponentId>
): LinkId[] {
  const removed: LinkId[] = [];
  for (const linkId of Object.keys(document.links)) {
    const link = document.links[linkId];
    if (link === undefined) continue;
    const touchesTarget = componentIds.has(link.to.componentId);
    const touchesSource = link.from.scope === 'component' && componentIds.has(link.from.componentId);
    if (touchesTarget || touchesSource) {
      delete document.links[linkId];
      removed.push(linkId);
    }
  }
  return removed;
}
