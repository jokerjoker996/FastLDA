"""运行：python examples/basic_usage.py [已有项目.fastlda]"""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastlda import Design

source = Path(sys.argv[1]) if len(sys.argv) > 1 else None
design = Design.load(source) if source else Design.new("Python 示例固定翼")

if not design.find(type="body"):
    design.add_body(length=220, width=90, height=60)
if not design.find(name="机头三叶旋翼"):
    design.add_nose_rotor(diameter=300, blade_count=3)

body = design.find_one(type="body")
with design.transaction():
    rotor = design.find_one(name="机头三叶旋翼")
    rotor.set_param("diameter", 360)
    body.set_param("length", 240)

output = Path("python-output")
output.mkdir(exist_ok=True)
design.save(output / "example.fastlda")
design.export_data(output / "document.json", "document-json")
design.export_data(output / "tree.json", "tree-json")
design.export_data(output / "components.csv", "components-csv")
print(design.summary())
print(f"已写入：{output.resolve()}")
