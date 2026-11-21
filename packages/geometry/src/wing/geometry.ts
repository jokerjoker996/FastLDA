/**
 * 翼面放样（多截面 loft）—— 本领域**唯一**的翼面网格实现
 * ---------------------------------------------------------------------------
 * 依据：07 §3.2（多截面放样为首版路线）、§5.3（不变量）、§5.5（导出映射）。
 *
 * 变换顺序（固定，测试按此断言）：
 *   ① 单位弦翼型 → 局部：`x = −chord·x_af`（后缘在 −X 侧）、`z = chord·thicknessScale·y_af`
 *   ② 扭转：绕 **+Y** 过 25% 弦点，角度 = `−twistDeg`（前缘上抬为正，01 §5.6.4）
 *   ③ 上反：绕 **+X** 过截面原点，角度 = `+dihedralDeg`（梢部向上为正）
 *   ④ 平移：`+ leadingEdge`（由 `stationSpan` / `leOffset` / 逐段上反累计得到）
 *   ⑤ 安装角：整翼绕 **+Y** 过翼根前缘（局部原点），角度 = `−incidenceDeg`
 *   ⑥ 部件 `frame`：`Rz·Ry·Rx` 旋转 + 平移（01 D3）
 *
 * 端盖：`flat`（首版默认）用扇形封闭每个端面；`none` 不封闭。
 * 法线：先按"面法线与该面到形心方向同侧"纠正绕序，再按面法线累加到顶点，
 *       因此**不依赖** ring 的初始绕序（左右翼/倒置翼型都能得到朝外的法线）。
 *
 * 本文件不 import three.js：输出普通数组，渲染层自行包 `BufferGeometry`
 * （06 §4.1：几何包零渲染依赖）。
 */

import { generateNaca4 } from '../airfoil/naca4';
import { cosineSpacingStations, interpolateY } from '../airfoil/normalize';
import type { AirfoilGeometry } from '../airfoil/types';
import {
  degToRad,
  dihedralDegToRotXRad,
  pitchUpDegToRotYRad,
  rotateAboutX,
  rotateAboutY,
} from './angles';
import { WingError } from './errors';
import { resolveWingSections } from './sections';
import type {
  BBox,
  ResolvedWingSection,
  Vec3,
  WingFrame,
  WingParams,
  WingStyleOptions,
  WingSurface,
} from './types';

/** 默认弦向采样点数（含前缘与后缘）。 */
export const DEFAULT_CHORDWISE_POINTS = 41;
/** 每个 ring 的最少点数（等效于每面 3 点）。 */
const MIN_CHORDWISE_POINTS = 5;
/** 兜底翼型：NACA 0012（公开公式，无许可风险），仅在调用方没给翼型时使用。 */
let fallbackAirfoilCache: AirfoilGeometry | undefined;

/** 兜底翼型（NACA 0012）。 */
export function fallbackAirfoil(): AirfoilGeometry {
  if (!fallbackAirfoilCache) fallbackAirfoilCache = generateNaca4('0012');
  return fallbackAirfoilCache;
}

export interface BuildWingSurfaceInput {
  params: WingParams;
  /** 全翼默认翼型（`params.airfoilId` 不在翼型表里时的兜底）。 */
  airfoil?: AirfoilGeometry;
  /** 按 `airfoilId` 的翼型表（`document.airfoils` 的几何视图）。 */
  airfoils?: Record<string, AirfoilGeometry>;
  /** 部件局部变换；给出时网格直接落在父级坐标系。 */
  frame?: WingFrame;
  /** 模板模式物化截面数（默认 2）。 */
  sectionCount?: number;
  /** 模板模式站位分布。 */
  distribution?: 'linear' | 'cosine';
  style?: WingStyleOptions;
}

/**
 * 取某截面的翼型。
 * 规则：段覆盖 → 全翼默认 → 传入兜底 → NACA 0012。
 * **给了翼型表却查不到该 id** 时抛 `E_AIRFOIL_MISSING`（01 I12）：静默用假翼型会让
 * 导出几何与用户所见不一致。
 */
export function resolveSectionAirfoil(
  section: ResolvedWingSection,
  input: Pick<BuildWingSurfaceInput, 'airfoil' | 'airfoils'>,
): AirfoilGeometry {
  const table = input.airfoils;
  if (table) {
    const found = section.airfoilId ? table[section.airfoilId] : undefined;
    if (found) return found;
    if (section.airfoilId) {
      throw new WingError(
        'E_AIRFOIL_MISSING',
        `截面 ${section.sid} 引用的翼型 ${section.airfoilId} 不在翼型库中（01 I12 E_AIRFOIL_MISSING）`,
        { sid: section.sid, param: 'airfoilId' },
      );
    }
  }
  return input.airfoil ?? fallbackAirfoil();
}

/** 弦向采样站位（余弦分布，含 0 与 1）。 */
function chordwiseStations(count: number): number[] {
  const n = Math.max(MIN_CHORDWISE_POINTS, Math.floor(count));
  return cosineSpacingStations(n);
}

/**
 * 生成某截面的环（ring）点：上表面 前缘→后缘，再沿下表面 后缘→前缘（不含重复前缘）。
 * 返回翼面**局部系**下的三维点（尚未施加安装角与 `frame`）。
 */
export function sectionRingPoints(
  section: ResolvedWingSection,
  airfoil: AirfoilGeometry,
  options: Pick<WingStyleOptions, 'airfoilInvert' | 'chordwisePoints'> = {},
): Vec3[] {
  const n = Math.max(MIN_CHORDWISE_POINTS, Math.floor(options.chordwisePoints ?? DEFAULT_CHORDWISE_POINTS));
  const stations = chordwiseStations(n);
  const chord = section.chord;
  const thicknessScale = section.thicknessScale > 0 ? section.thicknessScale : 1;
  const invert = options.airfoilInvert === true ? -1 : 1;
  const twistRad = pitchUpDegToRotYRad(section.twistDeg);
  const dihedralRad = dihedralDegToRotXRad(section.dihedralDeg);
  const pivotX = -0.25 * chord;

  const toLocal = (xAf: number, yAf: number): Vec3 => {
    // ① 单位弦 → 局部（前缘 x=0、后缘 x=−chord）
    const base: Vec3 = [-chord * xAf, 0, chord * thicknessScale * yAf * invert];
    // ② 扭转（绕 +Y 过 25% 弦点）
    const twisted = rotateAboutY([base[0] - pivotX, base[1], base[2]], twistRad);
    const afterTwist: Vec3 = [twisted[0] + pivotX, twisted[1], twisted[2]];
    // ③ 上反（绕 +X 过截面原点）
    const afterDihedral = rotateAboutX(afterTwist, dihedralRad);
    // ④ 平移到截面站位
    return [
      afterDihedral[0] + section.leadingEdge[0],
      afterDihedral[1] + section.leadingEdge[1],
      afterDihedral[2] + section.leadingEdge[2],
    ];
  };

  const ring: Vec3[] = [];
  for (let index = 0; index < n; index += 1) {
    const x = stations[index];
    ring.push(toLocal(x, interpolateY(airfoil.upper, x)));
  }
  for (let index = n - 2; index >= 1; index -= 1) {
    const x = stations[index];
    ring.push(toLocal(x, interpolateY(airfoil.lower, x)));
  }
  return ring;
}

/** 整翼安装角（绕 +Y 过局部原点）+ 部件 frame（`Rz·Ry·Rx`）。 */
export function applyIncidenceAndFrame(points: readonly Vec3[], incidenceDeg: number, frame?: WingFrame): Vec3[] {
  const incidenceRad = pitchUpDegToRotYRad(incidenceDeg ?? 0);
  const rx = frame ? degToRad(frame.rotationDeg[0]) : 0;
  const ry = frame ? degToRad(frame.rotationDeg[1]) : 0;
  const rz = frame ? degToRad(frame.rotationDeg[2]) : 0;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  return points.map((point) => {
    const afterIncidence = rotateAboutY(point, incidenceRad);
    let x = afterIncidence[0];
    let y = afterIncidence[1];
    let z = afterIncidence[2];
    // R = Rz·Ry·Rx（先 X，再 Y，最后 Z）
    const x1 = x;
    const y1 = y * cx - z * sx;
    const z1 = y * sx + z * cx;
    const x2 = x1 * cy + z1 * sy;
    const y2 = y1;
    const z2 = -x1 * sy + z1 * cy;
    x = x2 * cz - y2 * sz;
    y = x2 * sz + y2 * cz;
    z = z2;
    if (!frame) return [x, y, z];
    return [x + frame.position[0], y + frame.position[1], z + frame.position[2]];
  });
}

/** 包围盒。 */
export function computeBBox(positions: readonly number[]): BBox {
  if (positions.length === 0) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[index + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return { min, max };
}

/** 顶点形心。 */
function centroidOf(positions: readonly number[]): Vec3 {
  const count = Math.max(1, positions.length / 3);
  let x = 0;
  let y = 0;
  let z = 0;
  for (let index = 0; index < positions.length; index += 3) {
    x += positions[index];
    y += positions[index + 1];
    z += positions[index + 2];
  }
  return [x / count, y / count, z / count];
}

/** 三角形绕序纠正：法线须背离整体形心。 */
function pushOrientedTriangle(
  positions: readonly number[],
  indices: number[],
  a: number,
  b: number,
  c: number,
  centroid: Vec3,
): void {
  const pa = a * 3;
  const pb = b * 3;
  const pc = c * 3;
  const ux = positions[pb] - positions[pa];
  const uy = positions[pb + 1] - positions[pa + 1];
  const uz = positions[pb + 2] - positions[pa + 2];
  const vx = positions[pc] - positions[pa];
  const vy = positions[pc + 1] - positions[pa + 1];
  const vz = positions[pc + 2] - positions[pa + 2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const faceX = (positions[pa] + positions[pb] + positions[pc]) / 3 - centroid[0];
  const faceY = (positions[pa + 1] + positions[pb + 1] + positions[pc + 1]) / 3 - centroid[1];
  const faceZ = (positions[pa + 2] + positions[pb + 2] + positions[pc + 2]) / 3 - centroid[2];
  if (nx * faceX + ny * faceY + nz * faceZ >= 0) {
    indices.push(a, b, c);
  } else {
    indices.push(a, c, b);
  }
}

/** 由三角形累加顶点法线并单位化（退化顶点回退 +Z）。 */
export function computeVertexNormals(positions: readonly number[], indices: readonly number[]): number[] {
  const normals = new Array<number>(positions.length).fill(0);
  for (let index = 0; index + 2 < indices.length; index += 3) {
    const ia = indices[index] * 3;
    const ib = indices[index + 1] * 3;
    const ic = indices[index + 2] * 3;
    const ux = positions[ib] - positions[ia];
    const uy = positions[ib + 1] - positions[ia + 1];
    const uz = positions[ib + 2] - positions[ia + 2];
    const vx = positions[ic] - positions[ia];
    const vy = positions[ic + 1] - positions[ia + 1];
    const vz = positions[ic + 2] - positions[ia + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    normals[ia] += nx;
    normals[ia + 1] += ny;
    normals[ia + 2] += nz;
    normals[ib] += nx;
    normals[ib + 1] += ny;
    normals[ib + 2] += nz;
    normals[ic] += nx;
    normals[ic + 1] += ny;
    normals[ic + 2] += nz;
  }
  for (let index = 0; index < normals.length; index += 3) {
    const len = Math.hypot(normals[index], normals[index + 1], normals[index + 2]);
    if (len > 1e-12) {
      normals[index] /= len;
      normals[index + 1] /= len;
      normals[index + 2] /= len;
    } else {
      normals[index] = 0;
      normals[index + 1] = 0;
      normals[index + 2] = 1;
    }
  }
  return normals;
}

function interpolateWingRings(source: readonly Vec3[][], subdivisionsInput: number, smooth: boolean): Vec3[][] {
  const subdivisions = Math.max(1, Math.min(12, Math.round(subdivisionsInput)));
  if ((subdivisions === 1 && !smooth) || source.length < 2) return source.map(ring => ring.map(point => [...point] as Vec3));
  const output: Vec3[][] = [];
  for (let segment = 0; segment + 1 < source.length; segment += 1) {
    for (let step = 0; step < subdivisions; step += 1) {
      const t = step / subdivisions;
      const first = source[segment]!;
      const second = source[segment + 1]!;
      const before = source[Math.max(0, segment - 1)]!;
      const after = source[Math.min(source.length - 1, segment + 2)]!;
      output.push(first.map((point, index) => {
        const p0 = before[index] ?? point;
        const p1 = point;
        const p2 = second[index] ?? point;
        const p3 = after[index] ?? p2;
        return [0, 1, 2].map(axis => {
          if (!smooth) return p1[axis] + (p2[axis] - p1[axis]) * t;
          return 0.5 * (2 * p1[axis] + (-p0[axis] + p2[axis]) * t +
            (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t +
            (-p0[axis] + 3 * p1[axis] - 3 * p2[axis] + p3[axis]) * t * t * t);
        }) as Vec3;
      }));
    }
  }
  output.push(source[source.length - 1]!.map(point => [...point] as Vec3));
  return output;
}

/**
 * 构建翼面网格。**纯函数**：相同输入必得相同输出（01 D15 的 `f(type, templateId, params)`）。
 */
export function buildWingSurface(input: BuildWingSurfaceInput): WingSurface {
  const { params } = input;
  if (!params || (params.wingMode !== 'template' && params.wingMode !== 'sections')) {
    throw new WingError('E_INVALID_PARAM', '翼面 params 缺少合法的 wingMode（template|sections）');
  }
  const style = input.style ?? {};
  const chordwisePointCount = Math.max(
    MIN_CHORDWISE_POINTS,
    Math.floor(style.chordwisePoints ?? DEFAULT_CHORDWISE_POINTS),
  );
  const sections = resolveWingSections(params, {
    sectionCount: input.sectionCount,
    distribution: input.distribution,
  });
  if (sections.length < 2) {
    throw new WingError('E_INVALID_PARAM', `翼面至少需要 2 个截面（当前 ${sections.length}）`);
  }

  const warnings: string[] = [];
  for (const section of sections) {
    if (Math.abs(section.leadingEdge[1] - section.stationSpan) > 1e-6) {
      warnings.push(`截面 ${section.sid} 的 leOffset[1] 非零，展向位置已叠加`);
      break;
    }
  }

  // ① 定义截面 → 插值截面环；不同翼型也直接混合对应的三维坐标。
  const definitionRings: Vec3[][] = sections.map((section) =>
    sectionRingPoints(section, resolveSectionAirfoil(section, input), {
      airfoilInvert: style.airfoilInvert,
      chordwisePoints: chordwisePointCount,
    }),
  );
  const rings = interpolateWingRings(
    definitionRings,
    style.spanwiseSubdivisions ?? 1,
    style.smoothInterpolation === true,
  );
  const ringSize = rings[0].length;

  // ② 安装角 + frame，一次性作用到所有点
  const flattened = applyIncidenceAndFrame(rings.flat(), params.incidenceDeg ?? 0, input.frame);
  const positions: number[] = [];
  for (const point of flattened) positions.push(point[0], point[1], point[2]);
  const centroid = centroidOf(positions);

  // ③ 环起点索引
  const ringStart = rings.map((_ring, index) => index * ringSize);

  // ④ 相邻截面之间铺四边形 → 两个三角形
  const indices: number[] = [];
  for (let index = 0; index + 1 < rings.length; index += 1) {
    const a0 = ringStart[index];
    const a1 = ringStart[index + 1];
    for (let k = 0; k < ringSize; k += 1) {
      const kNext = (k + 1) % ringSize;
      pushOrientedTriangle(positions, indices, a0 + k, a0 + kNext, a1 + kNext, centroid);
      pushOrientedTriangle(positions, indices, a0 + k, a1 + kNext, a1 + k, centroid);
    }
  }

  // ⑤ 端盖（扇形封闭）
  const capRoot = style.capRoot ?? 'flat';
  const capTip = style.capTip ?? 'flat';
  const addFlatCap = (start: number): void => {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < ringSize; k += 1) {
      cx += positions[(start + k) * 3];
      cy += positions[(start + k) * 3 + 1];
      cz += positions[(start + k) * 3 + 2];
    }
    const centerIndex = positions.length / 3;
    positions.push(cx / ringSize, cy / ringSize, cz / ringSize);
    for (let k = 0; k < ringSize; k += 1) {
      pushOrientedTriangle(positions, indices, centerIndex, start + k, start + (k + 1) % ringSize, centroid);
    }
  };
  if (capRoot === 'flat') addFlatCap(ringStart[0]);
  if (capTip === 'flat') addFlatCap(ringStart[ringStart.length - 1]);

  const normals = computeVertexNormals(positions, indices);
  if (normals.length !== positions.length) {
    throw new WingError('E_INVARIANT', '翼面网格顶点与法线数量不一致');
  }

  return {
    positions,
    normals,
    indices,
    ringSize,
    sectionCount: sections.length,
    triangleCount: indices.length / 3,
    chordwisePointCount,
    sections,
    bbox: computeBBox(positions),
    warnings,
  };
}

/** 前缘线（翼面局部系；供 05 导出与 AC-03 前缘线断言）。 */
export function wingLeadingEdgeLine(
  params: WingParams,
  options: { sectionCount?: number; distribution?: 'linear' | 'cosine' } = {},
): Vec3[] {
  return resolveWingSections(params, options).map((section) => section.leadingEdge);
}

/** 1/4 弦线（后掠的几何表达）。 */
export function wingQuarterChordLine(
  params: WingParams,
  options: { sectionCount?: number; distribution?: 'linear' | 'cosine' } = {},
): Vec3[] {
  return resolveWingSections(params, options).map((section) => section.quarterChord);
}

/** 后缘线。 */
export function wingTrailingEdgeLine(
  params: WingParams,
  options: { sectionCount?: number; distribution?: 'linear' | 'cosine' } = {},
): Vec3[] {
  return resolveWingSections(params, options).map((section) => section.trailingEdge);
}

/** 某站位处的截面环（截面编辑视图/站位高亮；含安装角与 frame）。 */
export function wingRingAtStation(input: BuildWingSurfaceInput, stationSpan: number): Vec3[] {
  const sections = resolveWingSections(input.params, {
    sectionCount: input.sectionCount,
    distribution: input.distribution,
  });
  if (sections.length === 0) {
    throw new WingError('E_INVALID_PARAM', '翼面没有可用截面，无法取站位环');
  }
  let section = sections[0];
  let bestDistance = Infinity;
  for (const candidate of sections) {
    const distance = Math.abs(candidate.stationSpan - stationSpan);
    if (distance < bestDistance) {
      bestDistance = distance;
      section = candidate;
    }
  }
  const ring = sectionRingPoints(section, resolveSectionAirfoil(section, input), {
    airfoilInvert: input.style?.airfoilInvert,
    chordwisePoints: input.style?.chordwisePoints,
  });
  return applyIncidenceAndFrame(ring, input.params.incidenceDeg ?? 0, input.frame);
}
