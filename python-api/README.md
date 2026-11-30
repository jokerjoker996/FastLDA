# FastLDA Python API

FastLDA Copilot 1.0.0 的离线设计与数据导出 API，支持 Python 3.10+，无第三方依赖。

**完整接口说明见：[PythonAPI_说明表](PythonAPI_说明表.md)。**

快速开始：

```powershell
$env:PYTHONPATH = "$PWD\python-api"
python .\python-api\examples\basic_usage.py
```

最小代码：

```python
from fastlda import Design

design = Design.load("aircraft.fastlda")
design.add_nose_rotor(diameter=300, blade_count=3)
design.save("modified.fastlda")
design.export_data("components.csv", "components-csv")
```

## 自定义机身与共享翼型

```python
from fastlda import Design

design = Design.new("自定义演示")
with design.transaction():
    body = design.add_custom_body(length=700)  # 默认三个可编辑矩形截面
    airfoil_id = design.add_airfoil(
        name="我的翼型",
        license_name="User supplied",
        upper=[[0, 0], [0.25, 0.08], [0.5, 0.07], [1, 0]],
        lower=[[0, 0], [0.25, 0.025], [0.5, 0.02], [1, 0]],
    )
    rotor = design.add_rotor(parent_id=body.id, airfoil_id=airfoil_id, diameter=320)

design.save("custom.fastlda")
```

- `add_custom_body(sections=[(station, [[y, z], ...]), ...])`：3–8 个严格递增站位，每站 3–128 个有限毫米点；自动居中、统一 CCW，自交或非法输入原子失败。
- `add_airfoil()`：上下表面均按前缘到后缘、归一化 x=0..1；名称与许可必填。
- `add_rotor()`：2–6 叶，支持 `airfoil_id`、`pitch`、`hub_diameter`、`hub_height`、`blade_shape`；引用必须先存在。
- 坐标只存于文档翼型库，旋翼参数只保存 `airfoilId`。所有方法沿用同一事务、撤销与项目保存流程。
