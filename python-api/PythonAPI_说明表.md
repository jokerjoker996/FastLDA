# FastLDA Copilot 1.0.0 · Python API 说明表

## 1. 能力与运行边界

- Python 3.10+；文档编辑、事务、项目包和数据导出仅使用标准库。
- 读取／创建 `.fastlda` 项目包、完整设计 JSON 和严格设计树 JSON。
- 常用部件快捷方法 + `add_parametric()` 通用模板入口；模板默认值与参数目录由 TypeScript 注册表生成。
- `from_generated_tree/text()` 与 `validate()` 调用同一无窗口核心，需要 Node.js 24+ 和 `scripts/fastlda-design.mjs`。
- 不远程控制正在运行的窗口，不调用 Copilot、CFD 或性能求解，不执行任意 Python/Shell，不下载远程资产。

安装或直接运行：

```powershell
$env:PYTHONPATH = "$PWD\python-api"
python -m pip install .\python-api                 # 可选安装
python .\python-api\examples\parametric_aircraft.py
```

## 2. 参数化建模

```python
from fastlda import Design

design = Design.new("参数化复合验证机")
with design.transaction():
    body = design.add_body(length=600, width=200, height=100)
    airfoil = design.add_naca4("0012", points=41)
    wing = design.add_wing(
        parent_id=body.id, airfoil_id=airfoil,
        span=1500, root_chord=300, tip_chord=180,
        sweepDeg=8, incidenceDeg=2,
    )
    arm = design.add_arm(parent_id=body.id, tip=(400, 0, 0), section="round")
    rotor = design.add_rotor(parent_id=arm.id, diameter=300, blade_count=2)
    design.set_global("rotor_diameter", 320)
    design.link_global("rotor_diameter", rotor.id, "diameter", expr="clamp(x, 50, 3000)")
    wing.set_params({"span": 1600, "tipChord": 170})

report = design.validate()
assert report["ok"], report["issues"]
design.save("aircraft.fastlda")
design.export_data("aircraft-tree.json", "tree-json")
```

### 部件与模板

| 快捷方法 | 模板 / 用途 | 关键输入 |
|---|---|---|
| `add_body()` | `fastlda.body` 快速椭球机身 | `length/width/height/position` |
| `add_custom_body()` | 同一机身模板的自定义截面模式 | 3–8 个递增 `station`，每站 3–128 个 `[y,z]` 毫米点 |
| `add_arm()` | `fastlda.arm` 两点式机臂 | `root/tip/section/diameter/taper/width/height` |
| `add_rotor()` | `fastlda.rot.prop` 叶片旋翼 | `diameter/blade_count/spin_dir/airfoil_id/pitch/blade_shape` |
| `add_rotor_disk()` | `fastlda.rot.disk` 轻量桨盘 | 注册表键 `diameter/discThickness/...` |
| `add_duct()` | `fastlda.duct` 涵道 | `inner_diameter/height/wall_thickness/lip_type/exit_contraction` |
| `add_motor()` | `fastlda.motor` 电机 | 定子、输出轴和安装孔分布直径参数 |
| `add_wing(wing_mode="template")` | `fastlda.wing.template` | `span/root_chord/tip_chord`，以及 `sweepDeg/dihedralDeg/twistDeg/...` |
| `add_wing(wing_mode="sections")` | `fastlda.wing.sections` | 2–12 个截面；`sid/stationSpan/chord/leOffset/twistDeg` |
| `add_envelope()` | `fastlda.envelope` 载荷／电池／航电包络 | `size/cornerRadius/kind` |
| `add_hub()` | `fastlda.hub` 桨毂 | `hubDiameter/hubHeight/clampCount` |
| `add_frame_ring()` | `fastlda.frame_ring` 环形／网架 | `ringRadius/tubeRadius/nodes/layerCount` |
| `add_canopy()` | `fastlda.canopy` 座舱罩片体 | `length/width/height/family` |

所有快捷方法仍返回统一 `Component`。更多模板使用：

```python
component = design.add_parametric(
    "fastlda.envelope", "load", name="电池",
    parent_id=body.id, position=(0, 0, 20),
    params={"size": [160, 90, 45], "kind": "battery"},
)
```

`add_parametric()` 会补齐目录中的默认值、检查类型与范围、拒绝未知参数；不静默夹紧。`geometry` 只保存 `templateId + generatorVersion`，参数唯一真相仍是 `Component.params`。

### 翼型

- `add_airfoil(name, upper, lower, license_name, source="selig")`：注册归一化上下表面，返回共享 `af_*` ID；两面均按前缘到后缘、x=0..1 排列。
- `add_naca4("0012", points=41)`：用公开公式生成四位 NACA 翼型。
- 旋翼与翼面的 `airfoil_id` 引用同一翼型表；不复制坐标到部件参数。
- 翼面空引用使用放样器公开的内置 NACA 0012 回退；非空引用必须存在。

## 3. 完整编辑操作

| 分类 | API | 行为 |
|---|---|---|
| 通用创建 | `add_component(type, name=..., ...)` | 支持父级、位姿、参数、模板、角色、标签、notes、mount、mesh 和扩展字段 |
| 模板创建 | `add_parametric(template_id, type, ...)` | 任意已注册模板，自动默认值与严格输入检查 |
| 参数 | `set_param(id, name, value)` | 单参数修改，来源标为 `manual` |
| 批量参数 | `set_params(id, values)` | 一个事务内修改多个参数，失败整组回滚 |
| 位姿 | `set_frame(id, position=..., rotation_deg=..., scale=...)` | 长度 mm、角度 deg；缩放分量必须为正 |
| 命名 | `rename_component(id, name)` | 非空名称，可撤销 |
| 层级 | `reparent(id, parent_id)` | 更新父级与根顺序；拒绝自身／后代成环 |
| 复制 | `clone_component(id, name=..., parent_id=..., include_children=True)` | 默认复制子树、保留原父级；新 ID 独立，原链接目标转手动 |
| 安装 | `set_mount(id, mount)` | 支持锚点、free/anchored、容差和解绑标记 |
| 删除 | `remove_component(id, cascade=False)` | 默认拒绝带子级删除；清理相关链接与关系 |
| 全局量 | `set_global(name, value)` / `remove_global(name)` | 数值／字符串／布尔；仍被引用时拒绝删除 |
| 关系 | `upsert_relation(kind, member_ids, rule=..., ...)` | `mirror/array/coaxial/tilt`，规则保存而非隐式复制部件 |
| 关系删除 | `remove_relation(relation_id)` | 删除规则，相关规则参数来源转手动 |
| 部件链接 | `link_params(source_id, source_param, target_id, target_param, expr=...)` | 参数同步与来源跟踪 |
| 全局链接 | `link_global(key, target_id, target_param, expr=...)` | 全局变量驱动部件参数 |
| 断链 | `remove_link(link_id)` | 当前目标值固化为 `manual` |

`Component` 提供对应的 `set_param()`、`set_params()`、`set_frame()`、`rename()`、`reparent()`、`clone()`、`set_mount()`、`remove()` 转发方法，可链式调用。

链接表达式只支持 `x/pi/e`、有限数值、括号、一元 `+/-`、四则 `+ - * /`，以及 `abs/sqrt/round/floor/ceil/min/max/clamp`。不使用 `eval`，不解析导入或属性调用；链接环和悬空引用会报错。

## 4. 查询、事务与版本

| API | 返回 / 规则 |
|---|---|
| `design.components` / `iter(design)` | 全部 `Component`；`len(design)` 为部件数 |
| `design.get(id)` | 按正式 ID 精确读取 |
| `design.find(name=None, type=None, role=None)` | 名称片段、类型和翼面角色筛选 |
| `design.find_one(...)` | 恰好一个，否则报错 |
| `design.to_dict()` | 完整文档深拷贝 |
| `design.summary()` | 名称、revision、总数和类型统计 |
| `with design.transaction(): ...` | 多次修改只增加一个 revision；异常整组回滚；支持嵌套 |
| `undo()` / `redo()` | 恢复设计内容，revision 单调增加 |
| `can_undo` / `can_redo` | 历史是否可用 |

新空设计从 revision 1 开始；生成树编译产物保留编译器的初始 revision。项目包不保存 Python 撤销历史。

## 5. 生成树、核心校验与训练数据

```python
import json

candidate = {
    "schema": "fastlda.design-tree-gen/v1",
    "roots": [{
        "ref": "body", "type": "body",
        "geometry": {"templateId": "fastlda.body"},
        "params": {"length": 600, "width": 200, "height": 100},
    }],
}
first = Design.from_generated_tree(candidate, seed="task-0001")
second = Design.from_generated_text("```json\n" + json.dumps(candidate) + "\n```", seed="task-0001")
assert first.to_dict() == second.to_dict()
```

| API | 语义 |
|---|---|
| `Design.from_generated_tree(tree, seed=..., cli_path=None)` | 编译短引用生成树；正式 ID、版本和默认值由核心物化 |
| `Design.from_generated_text(text, seed=..., cli_path=None)` | 接受原始 JSON、Markdown 围栏和说明文字 |
| `design.validate(geometry=True, properties=None, cli_path=None)` | 只读运行核心／几何／验收检查，返回完整机器报告 |
| `Design.list_templates()` | 模板 ID、合法类型、生成器版本和参数规格 |
| `Design.template_parameters(template_id)` | 参数默认值、范围、枚举、单位与说明 |
| `template_catalog()` | 随包分发的完整 schema、schemaHash 和模板版本快照 |

失败时 `DesignError` 带 `code`、`path` 和 `report`。例如未知参数返回 `PARAM_UNKNOWN` 与 `roots[0].params.unknownLength`；失败不会覆盖正式输出。

`properties` 可传验收数组或 `{"acceptance":[...]}`。报告分别查看 `structureStatus`、`geometryStatus`、`requirementsStatus`；`skipped` 不表示需求已通过。

## 6. 导入、保存与导出

| API | 说明 |
|---|---|
| `Design.load(path)` | 读取 `.fastlda`、完整设计 JSON 或 `fastlda.design-tree/v1` |
| `Design.from_tree(tree)` | 从嵌套字典恢复完整设计；检查重复 ID、层级矛盾、深度和节点上限 |
| `design.design_tree()` | 生成带 `schemaVersion:1` 的严格嵌套树 |
| `design.save(path=None)` | 原子保存；`.fastlda` 为 ZIP 项目包，其他扩展名写完整 JSON |
| `design.export_data(path, "document-json")` | 完整正式文档 |
| `design.export_data(path, "tree-json")` | 严格嵌套设计树 |
| `design.export_data(path, "components-csv")` | UTF-8 BOM 参数表 |

项目包保存更新 `design.json`、`meta.json`、revision 与 SHA-256，保留已有 UI 和资产条目；不写入模型密钥。严格树包含参数、模板、关系、链接、全局量、资产和翼型，不是只有名称的摘要树。

## 7. 测试

```powershell
cd python-api
python -m unittest discover -s tests -v
```

测试覆盖原项目包兼容、全部已注册模板的实际几何干跑、事务／撤销／重做、复制与层级、链接与危险表达式、NACA 与共享翼型、严格树回读、生成树确定性及失败报告。无 Node.js 的环境会明确跳过权威 CLI 集成用例，不把它伪装成通过。
