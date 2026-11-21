/** 稳定编号的类型别名（与 01 §5.3 一致；本包只做字符串搬运，不生成内核编号）。 */

export type ComponentId = string;
export type AssetId = string;
export type AirfoilId = string;
export type LinkId = string;
export type RelationId = string;
export type SectionId = string;
export type TransactionId = string;
export type PreviewId = string;

/** 三维向量：文档内部单位 mm、轴向 +X 前 / +Y 右 / +Z 上（决策 D3）。 */
export type Vec3 = [number, number, number];

/** 注入式时钟：内核与 AI 都不读 `Date.now()`（06 R-B）。 */
export type Clock = () => number;

/** 注入式 id 生成器：测试里必须可确定（06 DT4）。 */
export type IdFactory = (kind: 'aiRun' | 'request' | 'scadRequest' | 'proposal') => string;

/** 默认 id 生成器：单调计数 + 前缀，**不含时间与随机**，因此可复现。 */
export function createDeterministicIdFactory(seed = 0): IdFactory {
  let counter = seed;
  return (kind: string): string => {
    counter += 1;
    const n = String(counter).padStart(4, '0');
    return `${kind}_${n}`;
  };
}
