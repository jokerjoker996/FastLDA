/**
 * OpenVSP 脚本生成器（`build_vsp.py`）—— **不手写 `.vsp3`**
 * ---------------------------------------------------------------------------
 * 依据 07 §5.5 与 05-交换校验 的共同结论：
 * 生成 Python 脚本 → 由用户本机 OpenVSP 3.56.0 绑定执行 → `.vsp3` 由 OpenVSP 自己写出。
 * 这样既避开 NOSA 1.3 的再分发义务（07 §2.1.2），也不承担私有工程格式漂移的风险。
 *
 * **本生成器只产出文本，不执行任何进程**（05 负责执行与回读校验）。
 *
 * 待验证项（07 §9.2 Q1–Q4，必须在样机 E6 上取证后回填，代码里已标 `TODO(verify)`）：
 * - `SetParmVal` 的组名（`WingGeom` / `XSec_<n>`）与截面 API 的调用顺序；
 * - OpenVSP 的 `+X` 朝向（若朝后则整体绕 Z 转 180°，不是单轴取负）；
 * - 长度单位无显式字段，导出按 `0.001` 换算到米；
 * - 对称开关下的 `TotalSpan` 语义（是否含镜像）。
 *
 * 生成文本**确定性**（无时间戳、无随机），可做黄金用例。
 */

import type { AirfoilGeometry } from '../airfoil/types';
import { resolveWingSections } from './sections';
import type { WingParams, WingStyleOptions } from './types';

/** 生成的脚本默认输出文件名。 */
export const DEFAULT_VSP_SCRIPT_NAME = 'build_vsp.py';
/** mm → m 换算因子（OpenVSP 无显式单位字段）。 */
export const MM_TO_M = 0.001;

export interface VspWingSpec {
  /** OpenVSP 几何名（如 `MAIN_WING`，可带 `CANARD_` 前缀保留 role 语义，07 §5.5）。 */
  name: string
  params: WingParams
  style?: WingStyleOptions
  /** 全翼默认翼型几何。 */
  airfoil?: AirfoilGeometry
  /** 逐截面翼型表（按 `airfoilId`）。 */
  airfoils?: Record<string, AirfoilGeometry>
  /** 是否有 `mirror` 关系 → OpenVSP 对称开关。 */
  mirrored?: boolean
  /** 模板模式物化截面数。 */
  sectionCount?: number
  /** 导出用几何名前缀（`role` 语义只保留在名字里，OpenVSP 无对应字段）。 */
  namePrefix?: string
}

export interface VspScriptOptions {
  /** 输出的 `.vsp3` 路径（脚本内变量）。 */
  outputVspPath?: string
  /** 导出的 STL 路径（可选）。 */
  outputStlPath?: string
  /** 目标 OpenVSP 版本（映射表锚定，07 §5.5）。 */
  openVspVersion?: string
}

/** 单个截面的导出数据（脚本中的数据表条目）。 */
interface VspSectionData {
  span_m: number
  root_chord_m: number
  tip_chord_m: number
  sweep_deg: number
  sweep_location: number
  dihedral_deg: number
  twist_deg: number
  twist_location: number
  airfoil: { name: string; upper: [number, number][]; lower: [number, number][] }
}

/** 数字格式化：固定小数位并去掉尾随 0，保证脚本确定性。 */
function num(value: number, digits = 6): string {
  if (!Number.isFinite(value)) return '0.0';
  const fixed = value.toFixed(digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '.0');
  return fixed === '-0.0' ? '0.0' : fixed;
}

/** Python 字面量（缩进由调用方控制）。 */
function pyLiteral(value: unknown, indent = 0): string {
  const pad = '    '.repeat(indent);
  if (typeof value === 'number') return num(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (value === null || value === undefined) return 'None';
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'number')) {
      return `[${value.map((item) => num(item as number)).join(', ')}]`;
    }
    const items = value.map((item) => pyLiteral(item, indent + 1));
    return `[\n${pad}    ${items.join(`,\n${pad}    `)},\n${pad}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).map(
    ([key, item]) => `${pad}    ${JSON.stringify(key)}: ${pyLiteral(item, indent + 1)}`,
  );
  return `{\n${entries.join(',\n')},\n${pad}}`;
}

/** 把翼面参数整理成脚本数据表。 */
function toSectionData(spec: VspWingSpec): VspSectionData[] {
  const sections = resolveWingSections(spec.params, { sectionCount: spec.sectionCount });
  const data: VspSectionData[] = [];
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index];
    const previous = index > 0 ? sections[index - 1] : undefined;
    const chord = section.chord * MM_TO_M;
    const previousChord = previous ? previous.chord * MM_TO_M : chord;
    const spanSegment = previous ? (section.stationSpan - previous.stationSpan) * MM_TO_M : section.stationSpan * MM_TO_M;
    const sweepRad =
      previous && spanSegment > 1e-9
        ? Math.atan2(previous.quarterChord[0] - section.quarterChord[0], spanSegment)
        : 0;
    const airfoil =
      spec.airfoils?.[section.airfoilId] ?? spec.airfoil ?? undefined;
    data.push({
      span_m: spanSegment,
      root_chord_m: previousChord,
      tip_chord_m: chord,
      sweep_deg: (sweepRad * 180) / Math.PI,
      sweep_location: spec.params.wingMode === 'template' ? (spec.params.sweepLocation ?? 0.25) : 0.25,
      dihedral_deg: section.dihedralDeg,
      twist_deg: section.twistDeg,
      twist_location: 0.25,
      airfoil: {
        name: airfoil?.name ?? section.airfoilId ?? 'naca0012',
        upper: (airfoil?.upper ?? []).map((point) => [point[0], point[1]] as [number, number]),
        lower: (airfoil?.lower ?? []).map((point) => [point[0], point[1]] as [number, number]),
      },
    });
  }
  return data;
}

/**
 * 生成 `build_vsp.py` 文本。
 * 支持单翼或多翼（常规固定翼 = 主翼 + 平尾 + 垂尾 → 3 个 WING 几何）。
 */
export function buildVspPython(
  specs: VspWingSpec | readonly VspWingSpec[],
  options: VspScriptOptions = {},
): string {
  const list: readonly VspWingSpec[] = Array.isArray(specs)
    ? (specs as readonly VspWingSpec[])
    : [specs as VspWingSpec];
  const version = options.openVspVersion ?? '3.56.0';

  const wingEntries = list.map((spec) => {
    const sections = toSectionData(spec);
    const rootChord = sections[0]?.root_chord_m ?? 0;
    const tipChord = sections[sections.length - 1]?.tip_chord_m ?? 0;
    const span = sections.reduce((sum, section) => sum + section.span_m, 0);
    const mirrored = spec.mirrored ?? spec.style?.mirrored ?? false;
    return {
      name: spec.namePrefix ? `${spec.namePrefix}_${spec.name}` : spec.name,
      total_span_m: mirrored ? span * 2 : span,
      mirrored,
      cap_root: spec.style?.capRoot ?? 'flat',
      cap_tip: spec.style?.capTip ?? 'flat',
      airfoil_invert: spec.style?.airfoilInvert === true,
      root_chord_m: rootChord,
      tip_chord_m: tipChord,
      sections,
    };
  });

  const header = [
    '# -*- coding: utf-8 -*-',
    `# FastLDA -> OpenVSP build script (target OpenVSP ${version})`,
    '#',
    '# 由 FastLDA 生成，**仅供概念布局与几何沟通**；不用于气动、强度、适航或制造校核。',
    '# 运行方式：在已安装 OpenVSP 绑定（import openvsp）的 Python 环境中执行本脚本。',
    '#',
    '# TODO(verify) 07 §9.2 Q1-Q4：执行前请用 AddGeom("BOX") 已知尺寸探针确认',
    '#   (a) OpenVSP 的 +X 朝向；(b) 长度单位；(c) Sym+TotalSpan 语义；(d) XSec 组名。',
    '# 生成器不执行本脚本、不读写 .vsp3：由 OpenVSP 自己写出工程文件（07 §5.5）。',
    '',
    'import sys',
    '',
    'try:',
    '    import openvsp as vsp',
    'except Exception as exc:  # noqa: BLE001 - 用户环境缺失时必须给出可读原因',
    '    sys.stderr.write("无法 import openvsp：请安装 OpenVSP 并在其绑定环境中运行。\\n")',
    '    sys.stderr.write(str(exc) + "\\n")',
    '    raise SystemExit(2)',
    '',
    'FACTOR_MM_TO_M = 0.001',
    `OUTPUT_VSP = ${JSON.stringify(options.outputVspPath ?? 'fastlda_export.vsp3')}`,
    `OUTPUT_STL = ${JSON.stringify(options.outputStlPath ?? 'fastlda_export.stl')}`,
    '',
    `WINGS = ${pyLiteral(wingEntries)}`,
    '',
  ].join('\n');

  const body = [
    '',
    'def _safe_set_parm(geom_id, value, parm_name, group_name):',
    '    """容错设置参数：缺参数/组名差异时不中断整脚本，只打印警告。"""',
    '    try:',
    '        vsp.SetParmVal(geom_id, parm_name, group_name, value)',
    '    except Exception as exc:  # noqa: BLE001',
    '        print("WARN " + parm_name + "(" + group_name + "): " + str(exc))',
    '',
    '',
    'def _safe_set_name(geom_id, name):',
    '    try:',
    '        vsp.SetGeomName(geom_id, name)',
    '    except Exception as exc:  # noqa: BLE001',
    '        print("WARN SetGeomName: " + str(exc))',
    '',
    '',
    'def build_wing(spec):',
    '    geom_id = vsp.AddGeom("WING")',
    '    _safe_set_name(geom_id, spec["name"])',
    '    _safe_set_parm(geom_id, spec["total_span_m"], "TotalSpan", "WingGeom")',
    '    if spec["mirrored"]:',
    '        # 对称面：纵向铅垂面（OpenVSP 记 XZ，对应 FastLDA 的 mirror.plane="yz"）',
    '        _safe_set_parm(geom_id, vsp.SYM_XZ, "Sym_Planar_Flag", "Sym")',
    '    _safe_set_parm(geom_id, vsp.FLAT_END_CAP if spec["cap_root"] == "flat" else vsp.NO_END_CAP, "CapUMinOption", "EndCap")',
    '    _safe_set_parm(geom_id, vsp.FLAT_END_CAP if spec["cap_tip"] == "flat" else vsp.NO_END_CAP, "CapUMaxOption", "EndCap")',
    '    vsp.SetDriverGroup(geom_id, 1, vsp.SPAN_DRIVER, vsp.ROOTC_DRIVER, vsp.TIPC_DRIVER)',
    '    xsec_surf = vsp.GetXSecSurf(geom_id, 0)',
    '    for index, section in enumerate(spec["sections"]):',
    '        if index > 0:',
    '            vsp.InsertXSec(geom_id, index - 1, vsp.XS_FILE_AIRFOIL)',
    '        vsp.ChangeXSecShape(xsec_surf, index, vsp.XS_FILE_AIRFOIL)',
    '        xsec = vsp.GetXSec(xsec_surf, index)',
    '        _safe_set_parm(xsec, section["span_m"], "Span", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["root_chord_m"], "Root_Chord", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["tip_chord_m"], "Tip_Chord", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["sweep_deg"], "Sweep", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["sweep_location"], "Sweep_Location", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["dihedral_deg"], "Dihedral", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["twist_deg"], "Twist", "XSec_" + str(index + 1))',
    '        _safe_set_parm(xsec, section["twist_location"], "Twist_Location", "XSec_" + str(index + 1))',
    '        # 翼型点集：FastLDA 内部为"单位弦、前缘→后缘"，OpenVSP 用 SetXSecPnts 写入',
    '        upper = section["airfoil"]["upper"]',
    '        lower = section["airfoil"]["lower"]',
    '        if upper and lower:',
    '            try:',
    '                points = [vsp.Vec3d(x, y, 0.0) for (x, y) in upper]',
    '                vsp.SetXSecPnts(xsec, points, "Upper")',
    '                points = [vsp.Vec3d(x, y, 0.0) for (x, y) in lower]',
    '                vsp.SetXSecPnts(xsec, points, "Lower")',
    '            except Exception as exc:  # noqa: BLE001',
    '                print("WARN SetXSecPnts: " + str(exc))',
    '        if spec["airfoil_invert"]:',
    '            print("INFO 该翼面需要上下翻转翼型（Invert=1）：请在 OpenVSP 中确认截面方向")',
    '    return geom_id',
    '',
    '',
    'def main():',
    '    vsp.ClearVSPModel()',
    '    for spec in WINGS:',
    '        build_wing(spec)',
    '    vsp.Update()',
    '    vsp.WriteVSPFile(OUTPUT_VSP)',
    '    try:',
    '        vsp.ExportFile(OUTPUT_STL, vsp.EXPORT_STL)',
    '    except Exception as exc:  # noqa: BLE001',
    '        print("WARN ExportFile STL: " + str(exc))',
    '    print("已写出 " + OUTPUT_VSP)',
    '',
    '',
    'if __name__ == "__main__":',
    '    main()',
    '',
  ].join('\n');

  return `${header}${body}`;
}

/** 便捷：把常规固定翼的三片翼面（主翼/平尾/垂尾）一次生成脚本。 */
export function buildVspPythonForLayout(
  wings: readonly VspWingSpec[],
  options: VspScriptOptions = {},
): string {
  return buildVspPython(wings, options);
}
