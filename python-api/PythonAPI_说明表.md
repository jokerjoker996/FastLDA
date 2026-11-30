# FastLDA Copilot 1.0.0 · Python API 说明表

## 1. 适用范围

- Python 3.10 或更高版本，**无第三方依赖**。
- 直接读取、创建和修改 `.fastlda` 项目包及设计 JSON。
- 支持参数化部件、批量设计、事务、撤销重做，以及三种设计数据导出。
- 当前版本操作的是**离线设计文件**，不远程控制正在运行的 FastLDA 窗口，也不调用 Copilot、CFD 或性能分析。

## 2. 安装与运行

安装版进入安装目录，便携版进入解压目录，以下两种方式任选其一。

### 方式 A：直接加入 PYTHONPATH（无需安装）

PowerShell：

```powershell
$env:PYTHONPATH = "$PWD\python-api"
python -c "from fastlda import Design; print(Design.new('测试').summary())"
```

### 方式 B：安装到当前 Python 环境

```powershell
python -m pip install .\python-api
```

运行完整示例：

```powershell
python .\python-api\examples\basic_usage.py
# 或处理已有项目
python .\python-api\examples\basic_usage.py "你的项目.fastlda"
```

## 3. 最小示例

```python
from fastlda import Design

design = Design.load("aircraft.fastlda")
body = design.find_one(type="body")
rotor = design.add_nose_rotor(body_id=body.id, diameter=300, blade_count=3)

with design.transaction():
    rotor.set_param("diameter", 360)
    body.set_param("length", 240)

design.save("modified.fastlda")
design.export_data("tree.json", "tree-json")
design.export_data("components.csv", "components-csv")
print(design.summary())
```

## 4. 设计对象 API

| 分类 | API | 作用 | 主要参数与返回 |
|---|---|---|---|
| 创建 | `Design.new(name="未命名设计")` | 创建空白设计 | 返回 `Design`，初始版本为 1 |
| 读取 | `Design.load(path)` | 读取 `.fastlda` ZIP 项目包或设计 JSON | 返回 `Design`；不支持的格式抛出 `DesignError` |
| 保存 | `design.save(path=None)` | 原子保存设计；按扩展名选择项目包或 JSON | 返回保存后的 `Path`；首次保存必须给路径 |
| 快照 | `design.to_dict()` | 取得完整文档深拷贝 | 返回 `dict`，修改副本不会影响原设计 |
| 摘要 | `design.summary()` | 查看名称、版本、部件数和分类统计 | 返回统计字典 |
| 部件列表 | `design.components` | 取得全部部件引用 | 返回 `list[Component]` |
| 按 ID | `design.get(component_id)` | 精确读取一个部件 | 返回 `Component`；不存在则报错 |
| 查询 | `design.find(name=None, type=None, role=None)` | 按名称片段、类型或翼面角色筛选 | 返回 `list[Component]` |
| 唯一查询 | `design.find_one(**criteria)` | 要求结果恰好一个 | 返回 `Component`；0 个或多个均报错 |
| 通用创建 | `design.add_component(type, **options)` | 创建任意受支持部件 | 可设父级、位置、姿态、参数、几何模板、角色和标签 |
| 快速机身 | `design.add_body(...)` | 创建 `fastlda.body` 三轴椭球 | 可设长、宽、高和位置 |
| 自定义机身 | `design.add_custom_body(...)` | 创建 3–8 个可编辑 Y/Z 截面的放样机身 | 默认三个矩形；支持自定义点列、长度和位置，非法输入原子失败 |
| 翼型资产 | `design.add_airfoil(...)` | 注册归一化上下表面与许可信息 | 返回共享翼型 ID；上下表面按前缘到后缘排列 |
| 旋翼 | `design.add_rotor(...)` | 创建 `fastlda.rot.prop` 参数化旋翼 | 直径、2–6 叶、位置、旋向、共享翼型、桨距、桨毂与外形族 |
| 机头旋翼 | `design.add_nose_rotor(...)` | 按机身长度自动计算 +X 机头位置 | 位置为 `[机身长度/2+20,0,0]`，姿态为 `[0,90,0]` |
| 参数 | `design.set_param(id, name, value)` | 修改参数并标记为手动来源 | 非法桨叶数或非正尺寸会被拒绝 |
| 位姿 | `design.set_frame(id, position=None, rotation_deg=None)` | 修改位置或欧拉角 | 三元数值数组，单位 mm / deg |
| 删除 | `design.remove_component(id, cascade=False)` | 删除部件并清理相关链接和关系 | 有子级时需显式 `cascade=True` |
| 事务 | `with design.transaction(): ...` | 将多次修改合并为一个版本和一次撤销 | 异常时整组回滚；可嵌套 |
| 撤销 | `design.undo()` | 恢复上一笔修改前的设计 | 成功返回 `True`，同时产生新的版本号 |
| 重做 | `design.redo()` | 恢复被撤销的修改 | 成功返回 `True` |
| 历史状态 | `design.can_undo` / `design.can_redo` | 判断是否可撤销或重做 | 布尔值 |
| 设计树 | `design.design_tree()` | 生成嵌套父子层级 | 返回 `fastlda.design-tree/v1` 字典 |
| CSV | `design.components_csv()` | 生成带 UTF-8 BOM 的部件参数表 | 返回 CSV 字符串 |
| 数据导出 | `design.export_data(path, format)` | 导出三种数据格式之一 | 格式见下表，返回输出 `Path` |

## 5. 部件引用 API

| API | 含义 |
|---|---|
| `component.id` | 部件唯一 ID |
| `component.name` | 部件名称 |
| `component.type` | `body`、`wing`、`rot` 等类型 |
| `component.params` | 部件参数字典 |
| `component.frame` | 位置和旋转字典 |
| `component.data` | 部件完整原始字段 |
| `component.set_param(name, value)` | 修改当前部件参数，返回自身以便链式调用 |
| `component.set_frame(position=None, rotation_deg=None)` | 修改当前部件位姿，返回自身 |

## 6. 导出格式

| `format` | 文件建议 | 内容 | 典型用途 |
|---|---|---|---|
| `document-json` | `aircraft.json` | 完整 `fastlda.design/v1` 原始文档 | 备份、程序交换、精细分析 |
| `tree-json` | `aircraft-tree.json` | `fastlda.design-tree/v1` 嵌套设计树 | 生成式模型数据集、层级分析 |
| `components-csv` | `aircraft-components.csv` | 每个部件一行，参数与几何字段为 JSON 字符串 | Excel、pandas、批量参数统计 |

CSV 列顺序：

```text
documentId, projectName, revision, id, type, role, name, parentId, order,
position, rotationDeg, params, geometry, tags
```

CSV 带 UTF-8 BOM，Excel 可直接打开；使用 pandas 时建议 `pd.read_csv(path, encoding="utf-8-sig")`。

## 7. 版本与撤销规则

- 新设计从 `revision = 1` 开始。
- 普通修改每次增加 1 个版本。
- 一个 `transaction()` 内无论修改多少次，只增加 1 个版本。
- 撤销和重做也产生新的版本号，**版本号不会倒退**；恢复的是设计内容。
- 项目包不包含撤销历史，历史只存在于当前 Python 对象中。

## 8. 项目包兼容与安全

- `.fastlda` 使用 ZIP `store`（压缩方法 0），与 FastLDA 当前读取规范一致。
- 保存时更新 `design.json`、`meta.json` 的版本与 SHA-256，并移除过期 `docHash`。
- 已有项目中的 `ui.json`、`preview.png` 和其他资产会保留。
- 使用临时文件加替换写入，避免中途失败留下半份项目。
- API 不读取、不写入任何模型服务密钥。

## 9. 测试

在 `python-api` 目录运行：

```powershell
python -m unittest discover -s tests -v
```

当前覆盖：真实应用项目包读取、项目包回写与哈希、机头旋翼、事务与撤销重做、三种导出、非法参数回滚。
