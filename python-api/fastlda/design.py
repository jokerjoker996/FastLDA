"""FastLDA 设计文件与参数化部件 API（仅使用 Python 标准库）。"""

from __future__ import annotations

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
PACKAGE_SCHEMA = "fastlda.project/v1"
META_SCHEMA = "fastlda.meta/v1"
APP_VERSION = "1.0.0"
COMPONENT_TYPES = {"asm", "body", "arm", "wing", "rot", "prop", "duct", "motor", "power", "gear", "load", "tilt", "misc"}
CSV_COLUMNS = (
    "documentId", "projectName", "revision", "id", "type", "role", "name", "parentId", "order",
    "position", "rotationDeg", "params", "geometry", "tags",
)


class DesignError(ValueError):
    """设计内容、部件引用或导出格式不合法。"""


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
    ) -> "Component":
        self.design.set_frame(self.id, position=position, rotation_deg=rotation_deg)
        return self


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
    ) -> Component:
        if component_type not in COMPONENT_TYPES:
            raise DesignError(f"未知部件类型：{component_type}")
        if parent_id is not None:
            self.get(parent_id)
        position_value = self._validate_vec3(position, "position")
        rotation_value = self._validate_vec3(rotation_deg, "rotationDeg")
        component_id = _new_id(component_type)
        with self._mutation():
            siblings = [item for item in self._document["components"].values() if item.get("parentId") == parent_id]
            data: dict[str, Any] = {
                "id": component_id,
                "type": component_type,
                "name": name,
                "parentId": parent_id,
                "order": len(siblings),
                "frame": {"position": position_value, "rotationDeg": rotation_value},
                "params": _clone(params or {}),
                "paramSources": {key: {"kind": "default"} for key in (params or {})},
            }
            if geometry is not None:
                data["geometry"] = _clone(geometry)
            if role is not None:
                data["role"] = role
            if tags is not None:
                data["tags"] = list(tags)
            self._document["components"][component_id] = data
            if parent_id is None:
                self._document.setdefault("rootOrder", []).append(component_id)
        return Component(self, component_id)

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
        params = {"diameter": diameter, "bladeCount": blade_count, "spinDir": spin_dir, "display": "blades", "airfoilId": airfoil_id or "", "pitch": pitch, "hubDiameter": hub_diameter, "hubHeight": hub_height, "bladeShape": blade_shape}
        return self.add_component(
            "rot", name=name, parent_id=parent_id, position=position, rotation_deg=rotation_deg,
            params=params, geometry={"templateId": "fastlda.rot.prop", "generatorVersion": "1.0.0"}, tags=tags or ["lift"],
        )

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
    ) -> None:
        component = self.get(component_id)
        position_value = self._validate_vec3(position, "position") if position is not None else None
        rotation_value = self._validate_vec3(rotation_deg, "rotationDeg") if rotation_deg is not None else None
        with self._mutation():
            if position_value is not None:
                component.frame["position"] = position_value
            if rotation_value is not None:
                component.frame["rotationDeg"] = rotation_value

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
