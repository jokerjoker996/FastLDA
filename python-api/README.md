# FastLDA Python API

离线参数化建模与训练数据生产 API，支持 Python 3.10+，纯编辑路径无第三方依赖。

**完整接口与限制见：[PythonAPI_说明表](PythonAPI_说明表.md)。**

## 快速开始

在源码仓库根目录：

```powershell
$env:PYTHONPATH = "$PWD\python-api"
python .\python-api\examples\parametric_aircraft.py
```

也可以安装到当前 Python 环境：

```powershell
python -m pip install .\python-api
```

## 创建、编辑、验证、保存

```python
from fastlda import Design

design = Design.new("复合验证机")
with design.transaction():
    body = design.add_custom_body(length=700)  # 三个可编辑矩形截面
    wing = design.add_wing(parent_id=body.id, span=1500, root_chord=300)
    arm = design.add_arm(parent_id=body.id, tip=(400, 0, 0))
    rotor = design.add_rotor(parent_id=arm.id, diameter=300, blade_count=2)
    design.set_global("rotor_diameter", 300)
    design.link_global("rotor_diameter", rotor.id, "diameter")
    wing.set_params({"span": 1600, "incidenceDeg": 2})

report = design.validate()  # 需要 Node.js 24+ 和随仓库提供的无窗口 CLI
assert report["ok"], report["issues"]
design.save("aircraft.fastlda")
design.export_data("aircraft-tree.json", "tree-json")
```

常用方法包括 `add_body`、`add_custom_body`、`add_arm`、`add_rotor`、`add_rotor_disk`、`add_duct`、`add_motor`、`add_wing`、`add_envelope`、`add_hub`、`add_frame_ring`、`add_canopy`、`add_airfoil` 和 `add_naca4`。

其余模板使用统一入口：

```python
part = design.add_parametric(
    "fastlda.envelope", "load", name="电池包络",
    params={"size": [160, 90, 45], "kind": "battery"},
)
print(Design.template_parameters("fastlda.envelope"))
```

## 从 LLM 生成树创建正式设计

```python
from fastlda import Design

candidate = {
    "schema": "fastlda.design-tree-gen/v1",
    "roots": [{
        "ref": "body", "type": "body",
        "geometry": {"templateId": "fastlda.body"},
        "params": {"length": 600, "width": 200, "height": 100},
    }],
}

design = Design.from_generated_tree(candidate, seed="training-task-0001")
```

也可以直接传入带 Markdown 围栏的模型原文：`Design.from_generated_text(text, seed="training-task-0001")`。相同输入、seed、模板版本和编译器版本产生相同正式 ID 与规范化文档。

该入口使用无窗口 TypeScript 核心，不调用模型服务，不执行候选中的代码。失败抛出带 `code`、`path`、`report` 的 `DesignError`；不会生成或覆盖正式输出。

## 环境边界

- **仅编辑、事务、导入导出**：Python 标准库即可。
- **短引用编译、核心校验、真实几何干跑**：需要 Node.js 24+；在源码仓库会自动找到 `scripts/fastlda-design.mjs`，其他位置传 `cli_path`。
- API 不远程控制正在运行的窗口，不调用 CFD 求解器，不下载模型或翼型，不读写 Copilot 密钥。
- 校验报告必须分别查看 `structureStatus`、`geometryStatus`、`requirementsStatus`；`requirementsStatus="skipped"` 不是需求已通过。
