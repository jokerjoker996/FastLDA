/**
 * 翼型错误类型
 * ---------------------------------------------------------------------------
 * 单一错误载体：所有 `E_*` / `W_*` 问题都带 `code`，界面按 01 §5.6.5 的映射呈现。
 */

import type { AirfoilIssueCode } from './types';

/** 翼型子域的异常：`code` 可程序化处理，`message` 给人读。 */
export class AirfoilError extends Error {
  readonly code: AirfoilIssueCode;

  constructor(code: AirfoilIssueCode, message: string) {
    super(message);
    this.name = 'AirfoilError';
    this.code = code;
  }
}
