"""FastLDA 设计文件与参数化部件 API（仅使用 Python 标准库）。"""

from __future__ import annotations

import ast
import copy
import csv
import hashlib
import io
import json
import math
import os
import tempfile
import uuid
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

SCHEMA = "fastlda.design/v1"
TREE_SCHEMA = "fastlda.design-tree/v1"
GEN_TREE_SCHEMA = "fastlda.design-tree-gen/v1"
PACKAGE_SCHEMA = "fastlda.project/v1"
META_SCHEMA = "fastlda.meta/v1"
APP_VERSION = "1.0.0"
COMPONENT_TYPES = {"asm", "body", "arm", "wing", "rot", "prop", "duct", "motor", "power", "gear", "load", "tilt", "misc"}
CSV_COLUMNS = (
    "documentId", "projectName", "revision", "id", "type", "role", "name", "parentId", "order",
    "position", "rotationDeg", "params", "geometry", "tags",
)


class DesignError(ValueError):
    """带稳定错误码、路径和结构化报告的设计异常。"""

    def __init__(self, message: str, *, code: str = "E_DESIGN", path: str = "$", report: Optional[dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = code
        self.path = path
        self.report = _clone(report) if report else None


def _clone(value: Any) -> Any:
    return copy.deepcopy(value)


def _new_id(component_type: str) -> str:
    return f"{component_type}_{uuid.uuid4().hex.upper()[:26]}"


def _json_bytes(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _compact(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def _sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def template_catalog() -> dict[str, Any]:
    """返回从 TypeScript 模板注册表生成的目录快照，不维护第二份参数表。"""
    path = Path(__file__).with_name("template-catalog.json")
    if not path.is_file():
        raise DesignError("缺少随包分发的 template-catalog.json", code="E_TEMPLATE_CATALOG", path=str(path))
    return _clone(json.loads(path.read_text(encoding="utf-8")))


def _template_entry(template_id: str) -> dict[str, Any]:
    catalog = template_catalog()
    node = catalog.get("schema", {}).get("$defs", {}).get("node", {})
    for rule in node.get("allOf", []):
        marker = rule.get("if", {}).get("properties", {}).get("geometry", {}).get("properties", {}).get("templateId", {})
        if marker.get("const") != template_id:
            continue
        then = rule.get("then", {}).get("properties", {})
        return {
            "templateId": template_id,
            "types": list(then.get("type", {}).get("enum", [])),
            "generatorVersion": then.get("geometry", {}).get("properties", {}).get("generatorVersion", {}).get("const", catalog.get("templateVersions", {}).get(template_id)),
            "parameters": _clone(then.get("params", {}).get("properties", {})),
        }
    raise DesignError(f"未知模板：{template_id}", code="TEMPLATE_UNKNOWN", path="geometry.templateId", report={"catalogSchemaHash": catalog.get("schemaHash")})


def _validate_catalog_value(name: str, value: Any, spec: dict[str, Any]) -> None:
    expected = spec.get("type")
    valid = True
    if expected in {"number", "integer"}:
        valid = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        if expected == "integer":
            valid = valid and isinstance(value, int)
        if valid and "minimum" in spec:
            valid = value >= spec["minimum"]
        if valid and "maximum" in spec:
            valid = value <= spec["maximum"]
    elif expected == "string":
        valid = isinstance(value, str) and (not spec.get("enum") or value in spec["enum"])
    elif expected == "boolean":
        valid = isinstance(value, bool)
    elif expected == "array":
        valid = isinstance(value, list)
        if valid and "minItems" in spec:
            valid = len(value) >= spec["minItems"]
        if valid and "maxItems" in spec:
            valid = len(value) <= spec["maxItems"]
    if not valid:
        raise DesignError(f"参数 {name} 不符合模板约束：{value!r}", code="PARAM_TYPE_MISMATCH", path=f"params.{name}", report={"expected": spec, "actual": value})


def _safe_expression(expression: str, x: Any) -> float:
    """与核心链接白名单一致的数学表达式求值；只遍历 AST，从不执行代码。"""
    if not isinstance(expression, str) or len(expression) > 512:
        raise DesignError("链接表达式为空或超过 512 字符", code="E_SCHEMA", path="links.expr")
    functions = {
        "abs": (1, abs), "sqrt": (1, math.sqrt), "round": (1, lambda value: math.floor(value + 0.5)),
        "floor": (1, math.floor), "ceil": (1, math.ceil), "min": (2, min), "max": (2, max),
        "clamp": (3, lambda value, low, high: min(high, max(low, value))),
    }

    def visit(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return visit(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return float(node.value)
        if isinstance(node, ast.Name):
            if node.id == "x":
                return float(x)
            if node.id == "pi":
                return math.pi
            if node.id == "e":
                return math.e
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            value = visit(node.operand)
            return value if isinstance(node.op, ast.UAdd) else -value
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
            left, right = visit(node.left), visit(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            if right == 0:
                raise DesignError("链接表达式除数不能为零", code="E_SCHEMA", path="links.expr")
            return left / right
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in functions and not node.keywords:
            count, function = functions[node.func.id]
            if len(node.args) != count:
                raise DesignError(f"函数 {node.func.id} 需要 {count} 个参数", code="E_SCHEMA", path="links.expr")
            return float(function(*(visit(argument) for argument in node.args)))
        raise DesignError("表达式只允许 x/pi/e、数值、+ - * / 与白名单数学函数", code="E_SCHEMA", path="links.expr")

    try:
        parsed = ast.parse(expression, mode="eval")
    except (SyntaxError, ValueError) as error:
        raise DesignError(f"链接表达式无法解析：{error}", code="E_SCHEMA", path="links.expr") from error
    result = visit(parsed)
    if not math.isfinite(result):
        raise DesignError("链接表达式结果必须是有限数值", code="E_SCHEMA", path="links.expr")
    return result


@dataclass(frozen=True)
class Component:
    """部件引用；修改方法会转发给所属 Design，并进入其事务历史。"""

    design: "Design"
    id: str

    @property
    def data(self) -> dict[str, Any]:
        return self.design._document["components"][self.id]

    @property
    def name(self) -> str:
        return str(self.data.get("name", self.id))

    @property
    def type(self) -> str:
        return str(self.data["type"])

    @property
    def params(self) -> dict[str, Any]:
        return self.data.setdefault("params", {})

    @property
    def frame(self) -> dict[str, Any]:
        return self.data["frame"]

    def set_param(self, name: str, value: Any) -> "Component":
        self.design.set_param(self.id, name, value)
        return self

    def set_frame(
        self,
        position: Optional[list[float] | tuple[float, float, float]] = None,
        rotation_deg: Optional[list[float] | tuple[float, float, float]] = None,
        scale: Optional[list[float] | tuple[float, float, float]] = None,
    ) -> "Component":
        self.design.set_frame(self.id, position=position, rotation_deg=rotation_deg, scale=scale)
        return self

    def set_params(self, values: dict[str, Any]) -> "Component":
        self.design.set_params(self.id, values)
        return self

    def rename(self, name: str) -> "Component":
        self.design.rename_component(self.id, name)
        return self

    def reparent(self, parent_id: Optional[str]) -> "Component":
        self.design.reparent(self.id, parent_id)
        return self

    def clone(self, *, name: Optional[str] = None, parent_id: Any = ..., include_children: bool = True) -> "Component":
        return self.design.clone_component(self.id, name=name, parent_id=parent_id, include_children=include_children)

    def set_mount(self, **mount: Any) -> "Component":
        self.design.set_mount(self.id, mount)
        return self

    def remove(self, *, cascade: bool = False) -> None:
        self.design.remove_component(self.id, cascade=cascade)


class Design:
    """一个可编辑、可撤销、可保存的 FastLDA 设计文档。"""

    def __init__(
        self,
        document: dict[str, Any],
        *,
        source_path: Optional[Path] = None,
        package_entries: Optional[dict[str, bytes]] = None,
        package_meta: Optional[dict[str, Any]] = None,
    ) -> None:
        if not isinstance(document, dict):
            raise DesignError("设计文档必须是对象")
        if document.get("schema") != SCHEMA:
            raise DesignError(f"仅支持 {SCHEMA}，收到 {document.get('schema')!r}")
        if not isinstance(document.get("components"), dict):
            raise DesignError("设计文档缺少 components 部件表")
        self._document = _clone(document)
        self._source_path = source_path
        self._package_entries = dict(package_entries or {})
        self._package_meta = _clone(package_meta) if package_meta else None
        self._undo: list[dict[str, Any]] = []
        self._redo: list[dict[str, Any]] = []
        self._transaction_depth = 0

    @classmethod
    def new(cls, name: str = "未命名设计") -> "Design":
        document_id = "doc_" + uuid.uuid4().hex.upper()[:26]
        document = {
            "schema": SCHEMA,
            "schemaVersion": 1,
            "revision": 1,
            "documentId": document_id,
            "meta": {"name": name, "createdAtMs": int(datetime.now(timezone.utc).timestamp() * 1000), "appVersion": APP_VERSION},
            "rootOrder": [],
            "components": {},
            "relations": {},
            "links": {},
            "globals": {},
            "assets": {},
            "airfoils": {},
            "units": {"length": "mm", "angle": "deg", "mass": "g"},
            "axes": {"forward": "+X", "right": "+Y", "up": "+Z", "eulerOrder": "Rz*Ry*Rx"},
        }
        return cls(document)

    @classmethod
    def from_tree(cls, tree: dict[str, Any]) -> "Design":
        """从严格 roots/children 交换树恢复完整文档，保留参数、关系、链接和资产。"""
        if not isinstance(tree, dict) or tree.get("schema") != TREE_SCHEMA:
            raise DesignError(f"仅支持 {TREE_SCHEMA}", code="E_TREE_SCHEMA", path="schema")
        if not isinstance(tree.get("roots"), list) or not isinstance(tree.get("documentId"), str):
            raise DesignError("设计树需要 roots 数组和稳定 documentId", code="E_TREE_ROOTS", path="roots")
        components: dict[str, Any] = {}
        root_order: list[str] = []
        remaining = 4096

        def visit(raw: Any, parent_id: Optional[str], depth: int, path: str) -> None:
            nonlocal remaining
            if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not raw["id"]:
                raise DesignError("节点必须包含非空 id", code="E_TREE_COMPONENT", path=path)
            component_id = raw["id"]
            if depth > 64 or remaining <= 0 or component_id in components:
                raise DesignError("设计树重复、过深或超过节点上限", code="E_TREE_DUPLICATE", path=path)
            if "parentId" in raw and raw["parentId"] != parent_id:
                raise DesignError("parentId 与嵌套层级矛盾", code="E_TREE_PARENT_MISMATCH", path=f"{path}.parentId")
            remaining -= 1
            children = raw.get("children", [])
            if not isinstance(children, list):
                raise DesignError("children 必须是数组", code="E_TREE_CHILDREN", path=f"{path}.children")
            data = {key: _clone(value) for key, value in raw.items() if key not in {"children", "cycle"}}
            data["parentId"] = parent_id
            data.setdefault("params", {})
            data.setdefault("paramSources", {key: {"kind": "default"} for key in data["params"]})
            components[component_id] = data
            if parent_id is None:
                root_order.append(component_id)
            for index, child in enumerate(children):
                visit(child, component_id, depth + 1, f"{path}.children[{index}]")

        for index, root in enumerate(tree["roots"]):
            visit(root, None, 0, f"roots[{index}]")
        document = {
            "schema": SCHEMA, "schemaVersion": tree.get("schemaVersion", 1), "revision": tree.get("revision", 0),
            "documentId": tree["documentId"], "meta": _clone(tree.get("meta", {"name": "导入设计"})),
            "units": _clone(tree.get("units", {"length": "mm", "angle": "deg", "mass": "g"})),
            "axes": _clone(tree.get("axes", {"forward": "+X", "right": "+Y", "up": "+Z", "eulerOrder": "Rz*Ry*Rx"})),
            "rootOrder": root_order, "components": components,
            "relations": _clone(tree.get("relations", {})), "links": _clone(tree.get("links", {})),
            "globals": _clone(tree.get("globals", {})), "assets": _clone(tree.get("assets", {})),
            "airfoils": _clone(tree.get("airfoils", {})),
        }
        return cls(document)

    @classmethod
    def from_generated_tree(
        cls, tree: dict[str, Any], *, seed: str, cli_path: Optional[str | os.PathLike[str]] = None, timeout_s: float = 120,
    ) -> "Design":
        """用权威 CLI 将短引用树编译成正式设计；相同输入与 seed 可复现。"""
        if not isinstance(tree, dict) or tree.get("schema") != GEN_TREE_SCHEMA:
            raise DesignError(f"生成树必须使用 {GEN_TREE_SCHEMA}", code="E_SCHEMA", path="schema")
        return cls.from_generated_text(_json_bytes(tree).decode("utf-8"), seed=seed, cli_path=cli_path, timeout_s=timeout_s)

    @classmethod
    def from_generated_text(
        cls, text: str, *, seed: str, cli_path: Optional[str | os.PathLike[str]] = None, timeout_s: float = 120,
    ) -> "Design":
        """从纯 JSON、Markdown 围栏或带说明文字的 LLM 输出创建设计，不执行其中代码。"""
        from .runtime import CliError, run_cli
        with tempfile.TemporaryDirectory(prefix="fastlda-python-") as directory:
            root = Path(directory)
            source, document, report = root / "candidate.txt", root / "design.json", root / "report.json"
            _atomic_write(source, text.encode("utf-8"))
            try:
                result = run_cli([
                    "compile", "--input", str(source), "--seed", seed, "--strict",
                    "--document-out", str(document), "--report-out", str(report),
                ], cli_path=cli_path, timeout_s=timeout_s)
            except CliError as error:
                details = error.report
                issues = details.get("issues") or []
                first = issues[0] if issues and isinstance(issues[0], dict) else {}
                raise DesignError(str(error), code=str(first.get("code", "E_COMPILE")), path=str(first.get("path", "$")), report=details) from error
            instance = cls(json.loads(document.read_text(encoding="utf-8")))
            instance._last_compile_report = _clone(result)
            return instance

    def validate(
        self, *, geometry: bool = True, properties: Optional[list[dict[str, Any]] | dict[str, Any]] = None,
        cli_path: Optional[str | os.PathLike[str]] = None, timeout_s: float = 120,
    ) -> dict[str, Any]:
        """无窗口运行核心、几何和需求检查；失败报告原样返回，不修改文档。"""
        from .runtime import CliError, run_cli
        with tempfile.TemporaryDirectory(prefix="fastlda-validate-") as directory:
            root = Path(directory)
            source = root / "design.json"
            _atomic_write(source, _json_bytes(self._document))
            arguments = ["validate", "--input", str(source), "--strict"]
            if geometry:
                arguments.append("--geometry")
            if properties is not None:
                properties_path = root / "properties.json"
                _atomic_write(properties_path, _json_bytes(properties))
                arguments.extend(["--properties", str(properties_path)])
            try:
                report = run_cli(arguments, cli_path=cli_path, timeout_s=timeout_s)
            except CliError as error:
                if not error.report:
                    raise DesignError(str(error), code="E_CLI_UNAVAILABLE", report=error.report) from error
                report = error.report
            self._last_validation = _clone(report)
            return report

    @staticmethod
    def list_templates() -> list[dict[str, Any]]:
        catalog = template_catalog()
        ids = [rule.get("if", {}).get("properties", {}).get("geometry", {}).get("properties", {}).get("templateId", {}).get("const") for rule in catalog.get("schema", {}).get("$defs", {}).get("node", {}).get("allOf", [])]
        return [_template_entry(template_id) for template_id in sorted(item for item in ids if isinstance(item, str))]

    @staticmethod
    def template_parameters(template_id: str) -> dict[str, Any]:
        return _template_entry(template_id)["parameters"]

    @classmethod
    def load(cls, path: str | os.PathLike[str]) -> "Design":
        source = Path(path)
        if zipfile.is_zipfile(source):
            with zipfile.ZipFile(source, "r") as package:
                entries = {name: package.read(name) for name in package.namelist() if not name.endswith("/")}
            if "design.json" not in entries:
                raise DesignError("项目包缺少 design.json")
            document = json.loads(entries["design.json"].decode("utf-8"))
            meta = json.loads(entries["meta.json"].decode("utf-8")) if "meta.json" in entries else None
            return cls(document, source_path=source, package_entries=entries, package_meta=meta)
        document = json.loads(source.read_text(encoding="utf-8-sig"))
        if isinstance(document, dict) and document.get("schema") == TREE_SCHEMA:
            design = cls.from_tree(document)
            design._source_path = source
            return design
        return cls(document, source_path=source)

    @property
    def revision(self) -> int:
        return int(self._document.get("revision", 0))

    @property
    def name(self) -> str:
        return str(self._document.get("meta", {}).get("name", "未命名设计"))

    @property
    def components(self) -> list[Component]:
        return [Component(self, component_id) for component_id in self._document["components"]]

    @property
    def can_undo(self) -> bool:
        return bool(self._undo)

    @property
    def can_redo(self) -> bool:
        return bool(self._redo)

    def __len__(self) -> int:
        return len(self._document["components"])

    def __iter__(self) -> Iterator[Component]:
        return iter(self.components)

    def to_dict(self) -> dict[str, Any]:
        return _clone(self._document)

    def summary(self) -> dict[str, Any]:
        by_type: dict[str, int] = {}
        for component in self._document["components"].values():
            component_type = component["type"]
            by_type[component_type] = by_type.get(component_type, 0) + 1
        return {"name": self.name, "revision": self.revision, "componentCount": len(self), "byType": by_type}

    def get(self, component_id: str) -> Component:
        if component_id not in self._document["components"]:
            raise DesignError(f"部件不存在：{component_id}")
        return Component(self, component_id)

    def find(
        self,
        *,
        name: Optional[str] = None,
        type: Optional[str] = None,
        role: Optional[str] = None,
    ) -> list[Component]:
        needle = name.casefold() if name else None
        result = []
        for component_id, data in self._document["components"].items():
            if needle and needle not in str(data.get("name", "")).casefold():
                continue
            if type is not None and data.get("type") != type:
                continue
            if role is not None and data.get("role") != role:
                continue
            result.append(Component(self, component_id))
        return result

    def find_one(self, **criteria: Any) -> Component:
        matches = self.find(**criteria)
        if len(matches) != 1:
            raise DesignError(f"希望找到 1 个部件，实际找到 {len(matches)} 个：{criteria}")
        return matches[0]

    @contextmanager
    def _mutation(self) -> Iterator[None]:
        before = self.to_dict()
        try:
            yield
        except Exception:
            self._document = before
            raise
        else:
            if self._document != before and self._document.get("links"):
                self._evaluate_links()
            if self._transaction_depth == 0 and self._document != before:
                self._undo.append(before)
                self._redo.clear()
                self._document["revision"] = int(before.get("revision", 0)) + 1

    @contextmanager
    def transaction(self) -> Iterator["Design"]:
        """将一组修改合并为一个版本和一次撤销。"""
        if self._transaction_depth > 0:
            self._transaction_depth += 1
            try:
                yield self
            finally:
                self._transaction_depth -= 1
            return
        before = self.to_dict()
        self._transaction_depth = 1
        try:
            yield self
        except Exception:
            self._document = before
            raise
        else:
            if self._document != before:
                self._undo.append(before)
                self._redo.clear()
                self._document["revision"] = int(before.get("revision", 0)) + 1
        finally:
            self._transaction_depth = 0

    def undo(self) -> bool:
        if not self._undo:
            return False
        current = self.to_dict()
        previous = self._undo.pop()
        previous["revision"] = self.revision + 1
        self._redo.append(current)
        self._document = previous
        return True

    def redo(self) -> bool:
        if not self._redo:
            return False
        current = self.to_dict()
        following = self._redo.pop()
        following["revision"] = self.revision + 1
        self._undo.append(current)
        self._document = following
        return True

    @staticmethod
    def _validate_vec3(value: Any, label: str) -> list[float]:
        if not isinstance(value, (list, tuple)) or len(value) != 3 or not all(isinstance(item, (int, float)) for item in value):
            raise DesignError(f"{label} 必须是三个数值")
        return [float(item) for item in value]

    @staticmethod
    def _validate_blade_count(value: Any) -> int:
        if not isinstance(value, int) or isinstance(value, bool) or not 2 <= value <= 6:
            raise DesignError("bladeCount 必须是 2–6 的整数")
        return value

    def add_component(
        self,
        component_type: str,
        *,
        name: str,
        parent_id: Optional[str] = None,
        position: list[float] | tuple[float, float, float] = (0, 0, 0),
        rotation_deg: list[float] | tuple[float, float, float] = (0, 0, 0),
        params: Optional[dict[str, Any]] = None,
        geometry: Optional[dict[str, str]] = None,
        role: Optional[str] = None,
        tags: Optional[list[str]] = None,
        scale: Optional[list[float] | tuple[float, float, float]] = None,
        notes: Optional[list[str]] = None,
        asset_id: Optional[str] = None,
        mount: Optional[dict[str, Any]] = None,
        mesh: Optional[dict[str, Any]] = None,
        extra: Optional[dict[str, Any]] = None,
    ) -> Component:
        if component_type not in COMPONENT_TYPES:
            raise DesignError(f"未知部件类型：{component_type}", code="E_COMPONENT_TYPE", path="type")
        if not isinstance(name, str) or not name.strip():
            raise DesignError("部件名称不能为空", code="E_SCHEMA", path="name")
        if parent_id is not None:
            self.get(parent_id)
        position_value = self._validate_vec3(position, "position")
        rotation_value = self._validate_vec3(rotation_deg, "rotationDeg")
        scale_value = self._validate_vec3(scale, "scale") if scale is not None else None
        if scale_value is not None and min(scale_value) <= 0:
            raise DesignError("scale 三个分量必须大于 0", code="SCALE_NON_POSITIVE", path="frame.scale")
        component_id = _new_id(component_type)
        with self._mutation():
            siblings = [item for item in self._document["components"].values() if item.get("parentId") == parent_id]
            data: dict[str, Any] = {
                "id": component_id, "type": component_type, "name": name.strip(), "parentId": parent_id,
                "order": len(siblings), "frame": {"position": position_value, "rotationDeg": rotation_value},
                "params": _clone(params or {}),
                "paramSources": {key: {"kind": "default"} for key in (params or {})},
            }
            if scale_value is not None:
                data["frame"]["scale"] = scale_value
            for key, value in (("geometry", geometry), ("role", role), ("tags", tags), ("notes", notes), ("assetId", asset_id), ("mount", mount), ("mesh", mesh)):
                if value is not None:
                    data[key] = _clone(value)
            for key, value in (extra or {}).items():
                if key in data or key == "paramSources":
                    raise DesignError(f"extra 不得覆盖正式字段 {key}", code="E_SCHEMA", path=f"extra.{key}")
                data[key] = _clone(value)
            self._document["components"][component_id] = data
            if parent_id is None:
                self._document.setdefault("rootOrder", []).append(component_id)
        return Component(self, component_id)

    def add_parametric(
        self, template_id: str, component_type: Optional[str] = None, *, name: str,
        parent_id: Optional[str] = None, position: list[float] | tuple[float, float, float] = (0, 0, 0),
        rotation_deg: list[float] | tuple[float, float, float] = (0, 0, 0),
        params: Optional[dict[str, Any]] = None, role: Optional[str] = None, tags: Optional[list[str]] = None,
    ) -> Component:
        """按注册模板补默认值、严格检查输入，并创建参数化部件；不静默夹紧。"""
        template = _template_entry(template_id)
        actual_type = component_type or (template["types"][0] if template["types"] else None)
        if actual_type not in template["types"]:
            raise DesignError(f"模板 {template_id} 不支持部件类型 {actual_type}", code="E_COMPONENT_TYPE", path="type", report={"expected": template["types"], "actual": actual_type})
        specifications = template["parameters"]
        supplied = dict(params or {})
        for key in supplied:
            if key not in specifications:
                raise DesignError(f"模板 {template_id} 没有参数 {key}", code="PARAM_UNKNOWN", path=f"params.{key}")
        values = {key: _clone(spec.get("default")) for key, spec in specifications.items() if "default" in spec}
        values.update(_clone(supplied))
        for key, value in values.items():
            _validate_catalog_value(key, value, specifications[key])
        return self.add_component(
            actual_type, name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg,
            params=values, geometry={"templateId": template_id, "generatorVersion": template["generatorVersion"]},
            role=role, tags=tags,
        )

    def add_arm(self, *, name: str = "机臂", parent_id: Optional[str] = None,
                root: Any = (0, 0, 0), tip: Any = (400, 0, 0), section: str = "round",
                diameter: float = 25, taper: float = 0.8, width: float = 40, height: float = 20,
                position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0), tags: Optional[list[str]] = None) -> Component:
        return self.add_parametric("fastlda.arm", "arm", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg,
                                   params={"root": list(root), "tip": list(tip), "section": section, "diameter": diameter, "taper": taper, "width": width, "height": height}, tags=tags)

    def add_duct(self, *, name: str = "涵道", parent_id: Optional[str] = None, inner_diameter: float = 320,
                 height: float = 120, wall_thickness: float = 8, lip_radius: float = 4,
                 lip_type: str = "round", exit_contraction: float = 0, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0)) -> Component:
        return self.add_parametric("fastlda.duct", "duct", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg,
                                   params={"innerDiameter": inner_diameter, "height": height, "wallThickness": wall_thickness, "lipRadius": lip_radius, "lipType": lip_type, "exitContraction": exit_contraction})

    def add_motor(self, *, name: str = "电机", parent_id: Optional[str] = None, stator_diameter: float = 28.4,
                  stator_height: float = 31.2, shaft_diameter: float = 5, shaft_length: float = 12,
                  mount_bolt_circle: float = 19, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0)) -> Component:
        return self.add_parametric("fastlda.motor", "motor", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg,
                                   params={"statorDiameter": stator_diameter, "statorHeight": stator_height, "shaftDiameter": shaft_diameter, "shaftLength": shaft_length, "mountBoltCircle": mount_bolt_circle})

    def add_wing(self, *, name: str = "主翼", parent_id: Optional[str] = None, role: str = "main_wing",
                 wing_mode: str = "template", span: Optional[float] = None, root_chord: Optional[float] = None,
                 tip_chord: Optional[float] = None, sections: Optional[list[dict[str, Any]]] = None,
                 airfoil_id: str = "", incidence_deg: float = 0, position: Any = (0, 0, 0),
                 rotation_deg: Any = (0, 0, 0), **extra_params: Any) -> Component:
        if wing_mode not in {"template", "sections"}:
            raise DesignError("wing_mode 必须是 template 或 sections", code="E_WING_MODE", path="params.wingMode")
        params = {"wingMode": wing_mode, "airfoilId": airfoil_id, "incidenceDeg": incidence_deg, **extra_params}
        if wing_mode == "template":
            if sections is not None:
                raise DesignError("模板模式不得同时提供 sections", code="E_WING_MODE", path="params.sections")
            for key, value in (("span", span), ("rootChord", root_chord), ("tipChord", tip_chord)):
                if value is not None:
                    params[key] = value
        else:
            if any(value is not None for value in (span, root_chord, tip_chord)):
                raise DesignError("截面模式不得混入模板标量", code="E_WING_MODE", path="params")
            params["sections"] = _clone(sections or [])
        template_id = "fastlda.wing.template" if wing_mode == "template" else "fastlda.wing.sections"
        return self.add_parametric(template_id, "wing", name=name, parent_id=parent_id, role=role,
                                   position=position, rotation_deg=rotation_deg, params=params)

    def add_envelope(self, *, name: str = "载荷包络", parent_id: Optional[str] = None, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0), **params: Any) -> Component:
        return self.add_parametric("fastlda.envelope", "load", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg, params=params)

    def add_hub(self, *, name: str = "桨毂", parent_id: Optional[str] = None, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0), **params: Any) -> Component:
        return self.add_parametric("fastlda.hub", "gear", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg, params=params)

    def add_frame_ring(self, *, name: str = "环形网架", parent_id: Optional[str] = None, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0), **params: Any) -> Component:
        return self.add_parametric("fastlda.frame_ring", "misc", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg, params=params)

    def add_canopy(self, *, name: str = "座舱罩", parent_id: Optional[str] = None, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0), **params: Any) -> Component:
        return self.add_parametric("fastlda.canopy", "misc", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg, params=params)


    @staticmethod
    def _custom_section(station: Any, loop: Any) -> dict[str, Any]:
        if not isinstance(station, (int, float)) or isinstance(station, bool) or not math.isfinite(station) or not 0 <= station <= 1:
            raise DesignError("截面站位必须是 0–1 的有限数值")
        if not isinstance(loop, (list, tuple)) or not 3 <= len(loop) <= 128:
            raise DesignError("每个自定义截面需要 3–128 个 [y, z] 点")
        points: list[list[float]] = []
        for point in loop:
            if not isinstance(point, (list, tuple)) or len(point) != 2 or not all(
                isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) for value in point
            ):
                raise DesignError("截面点必须是有限 [y, z] 数值，单位为 mm")
            points.append([float(point[0]), float(point[1])])
        if points[0] == points[-1]:
            points.pop()
        if len(points) < 3:
            raise DesignError("去除重复首尾点后，截面有效点不足 3 个")
        min_y, max_y = min(p[0] for p in points), max(p[0] for p in points)
        min_z, max_z = min(p[1] for p in points), max(p[1] for p in points)
        width, height = max_y - min_y, max_z - min_z
        if min(width, height) <= 1e-6:
            raise DesignError("截面宽度和高度必须大于 0")
        cy, cz = (min_y + max_y) / 2, (min_z + max_z) / 2
        points = [[p[0] - cy, p[1] - cz] for p in points]

        def cross(a: list[float], b: list[float], c: list[float]) -> float:
            return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

        count = len(points)
        for a in range(count):
            for b in range(a + 1, count):
                if b == a + 1 or (a == 0 and b == count - 1):
                    continue
                values = [cross(points[a], points[(a + 1) % count], points[b]), cross(points[a], points[(a + 1) % count], points[(b + 1) % count]), cross(points[b], points[(b + 1) % count], points[a]), cross(points[b], points[(b + 1) % count], points[(a + 1) % count])]
                if all(abs(value) > 1e-8 for value in values) and values[0] * values[1] < 0 and values[2] * values[3] < 0:
                    raise DesignError(f"截面边 {a + 1} 与 {b + 1} 自交")
        area = sum(points[i][0] * points[(i + 1) % count][1] - points[(i + 1) % count][0] * points[i][1] for i in range(count))
        if abs(area) <= 1e-6:
            raise DesignError("截面面积必须大于 0")
        if area < 0:
            points.reverse()
        return {"station": float(station), "width": width, "height": height, "family": "custom", "customLoop": points}

    def add_body(
        self,
        *,
        name: str = "机身",
        length: float = 220,
        width: float = 90,
        height: float = 60,
        position: list[float] | tuple[float, float, float] = (0, 0, 40),
    ) -> Component:
        if min(length, width, height) <= 0:
            raise DesignError("机身长、宽、高必须大于 0")
        return self.add_component(
            "body", name=name, position=position,
            params={"length": length, "width": width, "height": height, "shape": "ellipsoid"},
            geometry={"templateId": "fastlda.body", "generatorVersion": "1.0.0"}, tags=["structure"],
        )

    def add_custom_body(
        self,
        *,
        name: str = "自定义机身",
        length: float = 700,
        sections: Optional[list[tuple[float, list[list[float]]]]] = None,
        position: list[float] | tuple[float, float, float] = (0, 0, 40),
    ) -> Component:
        """添加可编辑 Y/Z 截面机身；缺省是三个矩形截面，所有修改进入事务历史。"""
        if not isinstance(length, (int, float)) or isinstance(length, bool) or not math.isfinite(length) or not 50 <= length <= 6000:
            raise DesignError("机身长度必须是 50–6000 mm 的有限数值")
        source = sections if sections is not None else [
            (station, [[-60, -50], [60, -50], [60, 50], [-60, 50]]) for station in (0, 0.5, 1)
        ]
        if not 3 <= len(source) <= 8:
            raise DesignError("自定义机身需要 3–8 个截面")
        normalized = [self._custom_section(station, loop) for station, loop in source]
        if any(normalized[i]["station"] <= normalized[i - 1]["station"] for i in range(1, len(normalized))):
            raise DesignError("截面站位必须严格递增")
        with self.transaction():
            return self.add_component(
                "body", name=name, position=position,
                params={"length": length, "shape": "custom", "sections": normalized, "noseCap": "flat", "tailCap": "flat"},
                geometry={"templateId": "fastlda.body", "generatorVersion": "1.0.0"}, tags=["structure", "custom-sections"],
            )

    def add_airfoil(
        self,
        *,
        name: str,
        upper: list[list[float]],
        lower: list[list[float]],
        license_name: str,
        source: str = "selig",
    ) -> str:
        """注册归一化上下表面（前缘到后缘），返回供旋翼/机翼共用的资产 ID。"""
        if not name.strip() or not license_name.strip():
            raise DesignError("翼型名称和许可信息不能为空")
        if source not in {"selig", "lednicer", "vsp", "naca4", "cst"}:
            raise DesignError("不支持的翼型来源格式")
        for label, points in (("upper", upper), ("lower", lower)):
            if not isinstance(points, list) or len(points) < 3:
                raise DesignError(f"翼型 {label} 至少需要 3 个点")
            for point in points:
                if not isinstance(point, (list, tuple)) or len(point) != 2 or not all(isinstance(value, (int, float)) and math.isfinite(value) for value in point):
                    raise DesignError("翼型坐标必须是有限数值")
                if not 0 <= point[0] <= 1:
                    raise DesignError("翼型必须使用 0–1 归一化弦长坐标")
            if any(points[i][0] < points[i - 1][0] for i in range(1, len(points))) or points[0][0] != 0 or points[-1][0] != 1:
                raise DesignError("翼型上下表面必须按 x 从 0 到 1 排列")
        airfoil_id = _new_id("af")
        with self._mutation():
            self._document.setdefault("airfoils", {})[airfoil_id] = {
                "id": airfoil_id, "name": name.strip(), "source": source,
                "license": {"name": license_name.strip()},
                "contentHash": _sha256(_compact({"upper": upper, "lower": lower}).encode("utf-8")),
                "upperPts": _clone(upper), "lowerPts": _clone(lower),
            }
        return airfoil_id

    def add_naca4(self, code: str = "0012", *, points: int = 41, name: Optional[str] = None) -> str:
        """用公开 NACA 四位公式生成共享翼型；采样点含前后缘。"""
        if len(code) != 4 or not code.isdigit():
            raise DesignError("NACA 编码必须是四位数字", code="E_INVALID_PARAM", path="code")
        if not 5 <= points <= 501:
            raise DesignError("points 必须在 5–501 之间", code="E_INVALID_PARAM", path="points")
        m, p, thickness = int(code[0]) / 100, int(code[1]) / 10, int(code[2:]) / 100
        if m and not p:
            raise DesignError("有弯度 NACA 翼型的第二位不能为 0", code="E_INVALID_PARAM", path="code")
        upper: list[list[float]] = []
        lower: list[list[float]] = []
        for index in range(points):
            x = (1 - math.cos(math.pi * index / (points - 1))) / 2
            yt = 5 * thickness * (0.2969 * math.sqrt(x) - 0.1260 * x - 0.3516 * x**2 + 0.2843 * x**3 - 0.1036 * x**4)
            if not m:
                camber = 0.0
            elif x < p:
                camber = m / p**2 * (2 * p * x - x**2)
            else:
                camber = m / (1 - p)**2 * ((1 - 2 * p) + 2 * p * x - x**2)
            upper.append([x, camber + yt])
            lower.append([x, camber - yt])
        return self.add_airfoil(name=name or f"NACA {code}", upper=upper, lower=lower, source="naca4", license_name="NACA public formula")

    def add_rotor(
        self,
        *,
        name: str = "旋翼",
        parent_id: Optional[str],
        diameter: float = 300,
        blade_count: int = 3,
        position: list[float] | tuple[float, float, float] = (0, 0, 0),
        rotation_deg: list[float] | tuple[float, float, float] = (0, 0, 0),
        spin_dir: str = "ccw",
        airfoil_id: Optional[str] = None,
        pitch: float = 114.3,
        hub_diameter: float = 60,
        hub_height: float = 40,
        blade_shape: str = "apc_like",
        tags: Optional[list[str]] = None,
        display: str = "blades",
        extra_params: Optional[dict[str, Any]] = None,
    ) -> Component:
        if diameter <= 0 or pitch < 0 or hub_diameter <= 0 or hub_height <= 0:
            raise DesignError("旋翼直径、桨毂尺寸必须大于 0，几何桨距不能为负")
        self._validate_blade_count(blade_count)
        if spin_dir not in {"cw", "ccw"}:
            raise DesignError("spin_dir 必须是 cw 或 ccw")
        if blade_shape not in {"flat", "tapered", "apc_like"}:
            raise DesignError("blade_shape 必须是 flat、tapered 或 apc_like")
        if airfoil_id is not None and airfoil_id not in self._document.get("airfoils", {}):
            raise DesignError(f"翼型不存在：{airfoil_id}；请先调用 add_airfoil")
        params = {"diameter": diameter, "bladeCount": blade_count, "spinDir": spin_dir, "display": display, "airfoilId": airfoil_id or "", "pitch": pitch, "hubDiameter": hub_diameter, "hubHeight": hub_height, "bladeShape": blade_shape, **(extra_params or {})}
        return self.add_parametric(
            "fastlda.rot.prop", "rot", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg,
            params=params, tags=tags or ["lift"],
        )

    def add_rotor_disk(self, *, name: str = "桨盘", parent_id: Optional[str] = None, position: Any = (0, 0, 0), rotation_deg: Any = (0, 0, 0), **params: Any) -> Component:
        """创建轻量桨盘模板，参数使用注册表键（如 diameter、discThickness）。"""
        return self.add_parametric("fastlda.rot.disk", "rot", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg, params=params)

    def add_nose_rotor(
        self,
        *,
        body_id: Optional[str] = None,
        diameter: float = 300,
        blade_count: int = 3,
        name: str = "机头三叶旋翼",
    ) -> Component:
        body = self.get(body_id) if body_id else self.find_one(type="body")
        length = body.params.get("length")
        if not isinstance(length, (int, float)) or length <= 0:
            raise DesignError("机身缺少有效的 length 参数，无法计算机头位置")
        return self.add_rotor(
            name=name, parent_id=body.id, diameter=diameter, blade_count=blade_count,
            position=(length / 2 + 20, 0, 0), rotation_deg=(0, 90, 0), tags=["lift", "cruise"],
        )

    def _evaluate_links(self) -> None:
        """拓扑有界地重算参数链接；不存在 eval，也不允许环或悬空引用。"""
        links = self._document.get("links", {})
        if not isinstance(links, dict):
            raise DesignError("links 必须是对象表", code="E_SCHEMA", path="links")
        dependencies = {
            link["to"]["componentId"]: link["from"].get("componentId")
            for link in links.values()
            if link.get("enabled", True) and link.get("from", {}).get("scope") == "component" and isinstance(link.get("to"), dict)
        }
        for start in dependencies:
            seen: set[str] = set()
            cursor: Optional[str] = start
            while cursor in dependencies:
                if cursor in seen:
                    raise DesignError("参数链接存在循环", code="E_LINK_CYCLE", path="links")
                seen.add(cursor)
                cursor = dependencies[cursor]
                if cursor is None:
                    break
        for _ in range(max(1, len(links) + 1)):
            pending = False
            for link_id, link in links.items():
                if not link.get("enabled", True):
                    continue
                target_id = link.get("to", {}).get("componentId")
                param = link.get("to", {}).get("param")
                target = self._document["components"].get(target_id)
                if not isinstance(target, dict) or param not in target.get("params", {}):
                    raise DesignError(f"链接 {link_id} 的目标不存在", code="E_DANGLING_LINK", path=f"links.{link_id}.to")
                source = link.get("from", {})
                if source.get("scope") == "global":
                    value = self._document.get("globals", {}).get(source.get("key"))
                    if value is None:
                        raise DesignError("全局链接源不存在", code="E_DANGLING_LINK", path=f"links.{link_id}.from")
                else:
                    source_component = self._document["components"].get(source.get("componentId"))
                    if not isinstance(source_component, dict) or source.get("param") not in source_component.get("params", {}):
                        raise DesignError("部件链接源不存在", code="E_DANGLING_LINK", path=f"links.{link_id}.from")
                    value = source_component["params"][source["param"]]
                if link.get("expr"):
                    value = _safe_expression(link["expr"], value)
                if target["params"][param] != value:
                    target["params"][param] = _clone(value)
                    pending = True
                target.setdefault("paramSources", {})[param] = {"kind": "link", "linkId": link_id}
            if not pending:
                return
        raise DesignError("参数链接存在循环或无法收敛", code="E_LINK_CYCLE", path="links")

    def set_params(self, component_id: str, values: dict[str, Any]) -> None:
        if not isinstance(values, dict):
            raise DesignError("批量参数必须是字典", code="E_SCHEMA", path="values")
        with self.transaction():
            for name, value in values.items():
                self.set_param(component_id, name, value)

    def rename_component(self, component_id: str, name: str) -> None:
        if not isinstance(name, str) or not name.strip():
            raise DesignError("部件名称不能为空", code="E_SCHEMA", path="name")
        component = self.get(component_id)
        with self._mutation():
            component.data["name"] = name.strip()

    def reparent(self, component_id: str, parent_id: Optional[str]) -> None:
        component = self.get(component_id)
        if parent_id == component_id:
            raise DesignError("部件不能成为自己的父级", code="E_TREE_CYCLE", path="parentId")
        if parent_id is not None:
            self.get(parent_id)
            cursor: Optional[str] = parent_id
            while cursor is not None:
                if cursor == component_id:
                    raise DesignError("不能移动到自身或后代下面", code="E_TREE_CYCLE", path="parentId")
                cursor = self._document["components"][cursor].get("parentId")
        old_parent = component.data.get("parentId")
        if old_parent == parent_id:
            return
        with self._mutation():
            siblings = [item for item in self._document["components"].values() if item.get("parentId") == parent_id and item["id"] != component_id]
            component.data["parentId"] = parent_id
            component.data["order"] = len(siblings)
            roots = self._document.setdefault("rootOrder", [])
            self._document["rootOrder"] = [item for item in roots if item != component_id]
            if parent_id is None:
                self._document["rootOrder"].append(component_id)

    def clone_component(self, component_id: str, *, name: Optional[str] = None, parent_id: Any = ..., include_children: bool = True) -> Component:
        """复制部件或子树；新 ID 独立，关系不隐式复制，链接来源退为手动。"""
        original = self.get(component_id).data
        original_children = [item["id"] for item in self._document["components"].values() if item.get("parentId") == component_id]
        with self.transaction():
            def copy_node(data: dict[str, Any], new_parent: Optional[str], new_name: Optional[str]) -> Component:
                known = {"id", "type", "name", "parentId", "order", "frame", "params", "paramSources", "geometry", "role", "tags", "notes", "assetId", "mount", "mesh"}
                cloned = self.add_component(
                    data["type"], name=new_name or data["name"], parent_id=new_parent,
                    position=data.get("frame", {}).get("position", [0, 0, 0]),
                    rotation_deg=data.get("frame", {}).get("rotationDeg", [0, 0, 0]),
                    scale=data.get("frame", {}).get("scale"), params=_clone(data.get("params", {})),
                    geometry=_clone(data.get("geometry")), role=data.get("role"), tags=_clone(data.get("tags")),
                    notes=_clone(data.get("notes")), asset_id=data.get("assetId"), mount=_clone(data.get("mount")), mesh=_clone(data.get("mesh")),
                    extra={key: _clone(value) for key, value in data.items() if key not in known},
                )
                sources = _clone(data.get("paramSources", {}))
                for key, source in sources.items():
                    if isinstance(source, dict) and source.get("kind") == "link":
                        sources[key] = {"kind": "manual"}
                cloned.data["paramSources"] = sources
                return cloned
            target_parent = original.get("parentId") if parent_id is ... else parent_id
            root = copy_node(original, target_parent, name or f"{original.get('name', '部件')} 副本")
            if include_children:
                def copy_children(old_id: str, new_id: str) -> None:
                    children = [item for item in list(self._document["components"].values()) if item.get("parentId") == old_id]
                    for child in children:
                        copied = copy_node(child, new_id, None)
                        copy_children(child["id"], copied.id)
                copy_children(component_id, root.id)
            return root

    def set_mount(self, component_id: str, mount: dict[str, Any]) -> None:
        allowed = {"parentAnchor", "ownAnchor", "mode", "toleranceMm", "unbound"}
        unknown = set(mount) - allowed
        if unknown:
            raise DesignError(f"未知安装字段：{sorted(unknown)}", code="E_SCHEMA", path="mount")
        if mount.get("mode") not in {None, "free", "anchored"}:
            raise DesignError("安装 mode 必须是 free 或 anchored", code="E_SCHEMA", path="mount.mode")
        component = self.get(component_id)
        with self._mutation():
            component.data["mount"] = _clone(mount)

    def set_param(self, component_id: str, name: str, value: Any) -> None:
        component = self.get(component_id)
        if name == "bladeCount":
            self._validate_blade_count(value)
        if name in {"diameter", "length", "width", "height", "span", "rootChord", "tipChord", "chord"} and (
            not isinstance(value, (int, float)) or isinstance(value, bool) or value <= 0
        ):
            raise DesignError(f"{name} 必须是大于 0 的数值")
        with self._mutation():
            component.params[name] = value
            component.data.setdefault("paramSources", {})[name] = {"kind": "manual"}

    def set_frame(
        self,
        component_id: str,
        *,
        position: Optional[list[float] | tuple[float, float, float]] = None,
        rotation_deg: Optional[list[float] | tuple[float, float, float]] = None,
        scale: Optional[list[float] | tuple[float, float, float]] = None,
    ) -> None:
        component = self.get(component_id)
        position_value = self._validate_vec3(position, "position") if position is not None else None
        rotation_value = self._validate_vec3(rotation_deg, "rotationDeg") if rotation_deg is not None else None
        scale_value = self._validate_vec3(scale, "scale") if scale is not None else None
        if scale_value is not None and min(scale_value) <= 0:
            raise DesignError("scale 三个分量必须大于 0", code="SCALE_NON_POSITIVE", path="frame.scale")
        with self._mutation():
            if position_value is not None:
                component.frame["position"] = position_value
            if rotation_value is not None:
                component.frame["rotationDeg"] = rotation_value
            if scale_value is not None:
                component.frame["scale"] = scale_value

    def set_global(self, name: str, value: float | str | bool) -> None:
        if not isinstance(name, str) or not name.strip():
            raise DesignError("全局变量名不能为空", code="E_SCHEMA", path="globals")
        if not isinstance(value, (int, float, str, bool)) or (isinstance(value, float) and not math.isfinite(value)):
            raise DesignError("全局变量只能是有限数值、字符串或布尔值", code="E_SCHEMA", path=f"globals.{name}")
        with self._mutation():
            self._document.setdefault("globals", {})[name] = value

    def remove_global(self, name: str) -> None:
        for link_id, link in self._document.get("links", {}).items():
            if link.get("from", {}).get("scope") == "global" and link.get("from", {}).get("key") == name:
                raise DesignError(f"全局变量仍被链接 {link_id} 使用", code="E_DANGLING_LINK", path=f"links.{link_id}")
        with self._mutation():
            self._document.setdefault("globals", {}).pop(name, None)

    def upsert_relation(self, kind: str, member_ids: list[str], *, rule: Optional[dict[str, Any]] = None,
                        link_policy: str = "independent", relation_id: Optional[str] = None) -> str:
        if kind not in {"mirror", "array", "coaxial", "tilt"}:
            raise DesignError(f"未知关系类型 {kind}", code="E_UNKNOWN_COMMAND", path="relation.kind")
        if not member_ids:
            raise DesignError("关系至少需要一个成员", code="E_RELATION_MEMBER_MISSING", path="relation.members")
        for member_id in member_ids:
            self.get(member_id)
        if kind in {"mirror", "coaxial"} and len(member_ids) != 2:
            raise DesignError(f"{kind} 必须恰有两个成员", code="E_RELATION_MEMBER_MISSING", path="relation.members")
        if link_policy not in {"instance", "independent"}:
            raise DesignError("link_policy 必须是 instance 或 independent", code="E_SCHEMA", path="relation.linkPolicy")
        actual_rule = _clone(rule or {})
        if kind == "mirror":
            actual_rule.setdefault("plane", "yz")
            actual_rule.setdefault("space", "parent")
            if actual_rule["plane"] not in {"xy", "xz", "yz"}:
                raise DesignError("镜像 plane 必须是 xy/xz/yz", code="MIRROR_PLANE_UNSUPPORTED", path="relation.rule.plane")
        elif kind == "array":
            actual_rule.setdefault("layoutMode", "circular")
            actual_rule.setdefault("count", 1)
            if not isinstance(actual_rule["count"], int) or isinstance(actual_rule["count"], bool) or actual_rule["count"] < 1:
                raise DesignError("阵列 count 必须是不小于 1 的整数", code="ARRAY_COUNT_INVALID", path="relation.rule.count")
        elif kind == "coaxial":
            actual_rule.setdefault("spacingMm", 260)
            actual_rule.setdefault("stackAxis", "z")
            if not isinstance(actual_rule["spacingMm"], (int, float)) or actual_rule["spacingMm"] <= 0:
                raise DesignError("共轴间距必须大于 0", code="E_INVALID_PARAM", path="relation.rule.spacingMm")
        else:
            actual_rule.setdefault("tiltAxis", [0, 1, 0])
            actual_rule.setdefault("pivotLocal", [0, 0, 0])
            actual_rule.setdefault("tiltAngleDeg", 0)
            actual_rule.setdefault("neutralDeg", 0)
            actual_rule.setdefault("minDeg", -90)
            actual_rule.setdefault("maxDeg", 90)
        relation_id = relation_id or _new_id("rel")
        with self._mutation():
            self._document.setdefault("relations", {})[relation_id] = {
                "id": relation_id, "kind": kind, "memberIds": list(member_ids), "rule": actual_rule, "linkPolicy": link_policy,
            }
        return relation_id

    def remove_relation(self, relation_id: str) -> None:
        relations = self._document.get("relations", {})
        if relation_id not in relations:
            raise DesignError(f"关系不存在：{relation_id}", code="E_RELATION_MEMBER_MISSING", path="relationId")
        with self._mutation():
            relations.pop(relation_id)
            for component in self._document["components"].values():
                for key, source in component.get("paramSources", {}).items():
                    if isinstance(source, dict) and source.get("kind") == "rule" and source.get("relationId") == relation_id:
                        component["paramSources"][key] = {"kind": "manual"}

    def _upsert_link(self, source: dict[str, Any], target: dict[str, str], *, expr: Optional[str], enabled: bool, link_id: Optional[str]) -> str:
        target_component = self.get(target["componentId"])
        if target["param"] not in target_component.params:
            raise DesignError("链接目标参数不存在", code="E_DANGLING_LINK", path="to.param")
        if source.get("scope") == "global":
            if source.get("key") not in self._document.get("globals", {}):
                raise DesignError("链接全局变量不存在", code="E_DANGLING_LINK", path="from.key")
        else:
            source_component = self.get(str(source.get("componentId", "")))
            if source.get("param") not in source_component.params:
                raise DesignError("链接源参数不存在", code="E_DANGLING_LINK", path="from.param")
        for existing_id, link in self._document.get("links", {}).items():
            if existing_id != link_id and link.get("to") == target:
                raise DesignError("一个目标参数只能由一条链接控制", code="E_INVARIANT", path="to")
        if expr:
            sample = self._document.get("globals", {}).get(source.get("key")) if source.get("scope") == "global" else self.get(source["componentId"]).params[source["param"]]
            _safe_expression(expr, sample)
        link_id = link_id or _new_id("lnk")
        with self._mutation():
            value = {"id": link_id, "from": _clone(source), "to": _clone(target), "enabled": enabled, "createdBy": "link.upsert"}
            if expr:
                value["expr"] = expr
            self._document.setdefault("links", {})[link_id] = value
            target_component.data.setdefault("paramSources", {})[target["param"]] = {"kind": "link", "linkId": link_id}
        return link_id

    def link_params(self, source_id: str, source_param: str, target_id: str, target_param: str, *,
                    expr: Optional[str] = None, enabled: bool = True, link_id: Optional[str] = None) -> str:
        return self._upsert_link({"scope": "component", "componentId": source_id, "param": source_param},
                                 {"componentId": target_id, "param": target_param}, expr=expr, enabled=enabled, link_id=link_id)

    def link_global(self, key: str, target_id: str, target_param: str, *,
                    expr: Optional[str] = None, enabled: bool = True, link_id: Optional[str] = None) -> str:
        return self._upsert_link({"scope": "global", "key": key}, {"componentId": target_id, "param": target_param},
                                 expr=expr, enabled=enabled, link_id=link_id)

    def remove_link(self, link_id: str) -> None:
        link = self._document.get("links", {}).get(link_id)
        if link is None:
            raise DesignError(f"链接不存在：{link_id}", code="E_DANGLING_LINK", path="linkId")
        with self._mutation():
            target = self.get(link["to"]["componentId"])
            target.data.setdefault("paramSources", {})[link["to"]["param"]] = {"kind": "manual"}
            self._document["links"].pop(link_id)

    def remove_component(self, component_id: str, *, cascade: bool = False) -> None:
        self.get(component_id)
        children = [item.id for item in self.components if item.data.get("parentId") == component_id]
        if children and not cascade:
            raise DesignError("部件仍有子级；如需一起删除，请显式设置 cascade=True")
        with self._mutation():
            targets = {component_id}
            if cascade:
                pending = list(children)
                while pending:
                    current = pending.pop()
                    targets.add(current)
                    pending.extend(item.id for item in self.components if item.data.get("parentId") == current)
            for target in targets:
                self._document["components"].pop(target, None)
            self._document["rootOrder"] = [item for item in self._document.get("rootOrder", []) if item not in targets]
            links = self._document.get("links", {})
            for link_id, link in list(links.items()):
                source = link.get("from", {})
                target = link.get("to", {})
                if source.get("componentId") in targets or target.get("componentId") in targets:
                    links.pop(link_id, None)
            relations = self._document.get("relations", {})
            for relation_id, relation in list(relations.items()):
                remaining = [item for item in relation.get("memberIds", []) if item not in targets]
                if remaining:
                    relation["memberIds"] = remaining
                else:
                    relations.pop(relation_id, None)

    def design_tree(self) -> dict[str, Any]:
        children: dict[str, list[dict[str, Any]]] = {}
        for data in self._document["components"].values():
            children.setdefault(data.get("parentId") or "", []).append(data)
        for siblings in children.values():
            siblings.sort(key=lambda item: (item.get("order", 0), item["id"]))

        def node(data: dict[str, Any], ancestors: set[str]) -> dict[str, Any]:
            if data["id"] in ancestors:
                return {**_clone(data), "cycle": True, "children": []}
            return {
                **_clone(data),
                "children": [node(child, ancestors | {data["id"]}) for child in children.get(data["id"], [])],
            }

        root_ids = list(self._document.get("rootOrder", []))
        root_ids.extend(
            component_id for component_id, data in self._document["components"].items()
            if data.get("parentId") is None and component_id not in root_ids
        )
        return {
            "schema": TREE_SCHEMA,
            "schemaVersion": 1,
            "documentId": self._document["documentId"],
            "revision": self.revision,
            "meta": _clone(self._document.get("meta", {})),
            "units": _clone(self._document.get("units", {})),
            "axes": _clone(self._document.get("axes", {})),
            "roots": [node(self._document["components"][component_id], set()) for component_id in root_ids if component_id in self._document["components"]],
            "relations": _clone(self._document.get("relations", {})),
            "links": _clone(self._document.get("links", {})),
            "globals": _clone(self._document.get("globals", {})),
            "assets": _clone(self._document.get("assets", {})),
            "airfoils": _clone(self._document.get("airfoils", {})),
        }

    def components_csv(self) -> str:
        output = io.StringIO(newline="")
        writer = csv.writer(output, lineterminator="\r\n")
        writer.writerow(CSV_COLUMNS)
        ordered = sorted(self._document["components"].values(), key=lambda item: (item.get("order", 0), item["id"]))
        for data in ordered:
            writer.writerow([
                self._document["documentId"], self.name, self.revision, data["id"], data["type"], data.get("role", ""),
                data.get("name", ""), data.get("parentId") or "", data.get("order", 0),
                _compact(data["frame"]["position"]), _compact(data["frame"]["rotationDeg"]),
                _compact(data.get("params", {})), _compact(data.get("geometry")), _compact(data.get("tags", [])),
            ])
        return "\ufeff" + output.getvalue()

    def export_data(self, path: str | os.PathLike[str], format: str) -> Path:
        target = Path(path)
        if format == "document-json":
            data = _json_bytes(self._document)
        elif format == "tree-json":
            data = _json_bytes(self.design_tree())
        elif format == "components-csv":
            data = self.components_csv().encode("utf-8")
        else:
            raise DesignError("format 必须是 document-json、tree-json 或 components-csv")
        _atomic_write(target, data)
        return target

    def _package_bytes(self) -> bytes:
        design_bytes = _json_bytes(self._document)
        entries = dict(self._package_entries)
        entries["design.json"] = design_bytes
        now = _utc_now()
        meta = _clone(self._package_meta) if self._package_meta else {
            "schema": META_SCHEMA,
            "packageSchema": PACKAGE_SCHEMA,
            "formatVersion": 1,
            "shareable": False,
            "notes": ["项目包内不含命令历史", "包内不含任何 API 密钥或服务配置"],
        }
        meta.update({
            "schema": META_SCHEMA,
            "packageSchema": PACKAGE_SCHEMA,
            "formatVersion": 1,
            "projectName": self.name,
            "appVersion": APP_VERSION,
            "generatedAt": now,
            "entry": "design.json",
            "shareable": bool(meta.get("shareable", False)),
            "secretsIncluded": False,
            "includesUiState": "ui.json" in entries,
        })
        snapshot = dict(meta.get("snapshot", {}))
        snapshot.update({"revision": self.revision, "contentHash": _sha256(design_bytes)})
        snapshot.pop("docHash", None)
        meta["snapshot"] = snapshot
        meta["assetLicenses"] = [
            {"assetId": asset_id, **_clone(asset.get("license", {}))}
            for asset_id, asset in self._document.get("assets", {}).items()
        ]
        file_list = [{"path": "design.json", "bytes": len(design_bytes), "sha256": _sha256(design_bytes)}]
        for name, data in entries.items():
            if name in {"design.json", "meta.json"}:
                continue
            file_list.append({"path": name, "bytes": len(data), "sha256": _sha256(data)})
        meta["fileList"] = file_list
        entries["meta.json"] = _json_bytes(meta)
        output = io.BytesIO()
        # FastLDA 项目包规范目前只接受 store（压缩方法 0），不接受 deflate。
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as package:
            package.writestr("design.json", entries["design.json"])
            for name, data in entries.items():
                if name not in {"design.json", "meta.json"}:
                    package.writestr(name, data)
            package.writestr("meta.json", entries["meta.json"])
        self._package_entries = entries
        self._package_meta = meta
        return output.getvalue()

    def save(self, path: Optional[str | os.PathLike[str]] = None) -> Path:
        target = Path(path) if path is not None else self._source_path
        if target is None:
            raise DesignError("首次保存必须提供路径")
        if self._transaction_depth:
            raise DesignError("请先退出事务再保存")
        if target.suffix.lower() == ".fastlda":
            _atomic_write(target, self._package_bytes())
        else:
            _atomic_write(target, _json_bytes(self._document))
        self._source_path = target
        return target
