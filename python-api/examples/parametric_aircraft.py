"""从空设计创建可编辑整机；运行：python examples/parametric_aircraft.py"""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastlda import Design

# 所有修改进入同一事务；任一步失败都会整组回滚。
design = Design.new("Python 参数化验证机")
with design.transaction():
    body = design.add_body(name="机身", length=600, width=200, height=100)
    airfoil = design.add_naca4("0012", points=41)
    design.add_wing(
        name="主翼", parent_id=body.id, airfoil_id=airfoil,
        span=1500, root_chord=300, tip_chord=180, sweepDeg=8,
        position=(100, 0, 70),
    )
    design.set_global("rotor_diameter", 300)
    for index, (x, y) in enumerate(((220, 240), (220, -240), (-220, 240), (-220, -240))):
        arm = design.add_arm(
            name=f"机臂 {index + 1}", parent_id=body.id,
            root=(0, 0, 0), tip=(400, 0, 0),
            position=(x * 0.25, y * 0.25, 0), rotation_deg=(0, 0, index * 90),
        )
        rotor = design.add_rotor(
            name=f"旋翼 {index + 1}", parent_id=arm.id,
            blade_count=2, position=(400, 0, 40), airfoil_id=airfoil,
        )
        design.link_global("rotor_diameter", rotor.id, "diameter")
        design.add_motor(name=f"电机 {index + 1}", parent_id=arm.id, position=(400, 0, 10))

output = Path("python-output")
design.save(output / "parametric.fastlda")
design.export_data(output / "parametric-tree.json", "tree-json")

# 可选但推荐：调用随仓库提供的无窗口核心做真实几何干跑。
# 在源码仓库根目录安装 Node.js 24+ 后可用；此调用不联网、不读取模型密钥。
report = design.validate()
print(design.summary())
print({"structure": report["structureStatus"], "geometry": report["geometryStatus"], "requirements": report["requirementsStatus"]})
print(f"已写入：{output.resolve()}")
