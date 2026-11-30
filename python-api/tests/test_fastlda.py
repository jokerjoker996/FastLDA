import csv
import hashlib
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastlda import Design, DesignError


class FastLdaDesignTests(unittest.TestCase):
    def setUp(self):
        self.design = Design.new("测试,固定翼")
        self.body = self.design.add_body(length=220, width=90, height=60)

    def test_nose_rotor_transaction_and_undo_redo(self):
        rotor = self.design.add_nose_rotor(body_id=self.body.id, diameter=300, blade_count=3)
        self.assertEqual(rotor.frame["position"], [130.0, 0.0, 0.0])
        self.assertEqual(rotor.frame["rotationDeg"], [0.0, 90.0, 0.0])
        self.assertEqual(self.design.revision, 3)

        with self.design.transaction():
            rotor.set_param("diameter", 400)
            rotor.set_param("bladeCount", 5)
        self.assertEqual(self.design.revision, 4, "事务内两次修改只增加一个版本")

        self.assertTrue(self.design.undo())
        self.assertEqual(rotor.params["diameter"], 300)
        self.assertEqual(rotor.params["bladeCount"], 3)
        self.assertEqual(self.design.revision, 5)
        self.assertTrue(self.design.redo())
        self.assertEqual(rotor.params["diameter"], 400)
        self.assertEqual(rotor.params["bladeCount"], 5)

    def test_package_round_trip_hash_and_ui_preservation(self):
        self.design.add_nose_rotor(body_id=self.body.id)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "aircraft.fastlda"
            self.design._package_entries["ui.json"] = b'{"schema":"fastlda.session/v1"}'
            self.design.save(path)
            with zipfile.ZipFile(path) as package:
                design_bytes = package.read("design.json")
                meta = json.loads(package.read("meta.json"))
                self.assertIn("ui.json", package.namelist())
                self.assertTrue(all(item.compress_type == zipfile.ZIP_STORED for item in package.infolist()))
            self.assertEqual(meta["schema"], "fastlda.meta/v1")
            self.assertEqual(meta["snapshot"]["revision"], self.design.revision)
            self.assertEqual(meta["snapshot"]["contentHash"], "sha256:" + hashlib.sha256(design_bytes).hexdigest())
            self.assertFalse(meta["secretsIncluded"])
            loaded = Design.load(path)
            self.assertEqual(loaded.summary()["componentCount"], 2)
            self.assertEqual(loaded.find_one(name="三叶").params["bladeCount"], 3)
            self.assertIn("ui.json", loaded._package_entries)

    def test_three_export_formats(self):
        self.design.add_nose_rotor(body_id=self.body.id)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            document_path = self.design.export_data(root / "document.json", "document-json")
            tree_path = self.design.export_data(root / "tree.json", "tree-json")
            csv_path = self.design.export_data(root / "components.csv", "components-csv")
            self.assertEqual(json.loads(document_path.read_text(encoding="utf-8"))["schema"], "fastlda.design/v1")
            tree = json.loads(tree_path.read_text(encoding="utf-8"))
            self.assertEqual(tree["schema"], "fastlda.design-tree/v1")
            self.assertEqual(tree["roots"][0]["children"][0]["params"]["bladeCount"], 3)
            text = csv_path.read_text(encoding="utf-8-sig")
            rows = list(csv.reader(io.StringIO(text)))
            self.assertEqual(rows[0][0:3], ["documentId", "projectName", "revision"])
            self.assertEqual(rows[1][1], "测试,固定翼")
            params = json.loads(rows[1][11])
            self.assertEqual(params["length"], 220)

    def test_validation_does_not_change_document(self):
        with self.assertRaises(DesignError):
            self.design.add_nose_rotor(body_id=self.body.id, blade_count=7)
        self.assertEqual(len(self.design), 1)
        with self.assertRaises(DesignError):
            self.design.set_param(self.body.id, "length", -1)
        self.assertEqual(self.body.params["length"], 220)

    def test_load_real_application_package(self):
        fixture = Path(__file__).resolve().parent / "fixtures" / "fixedwing.fastlda"
        if not fixture.exists():
            self.skipTest("未提供应用项目包样本")
        design = Design.load(fixture)
        self.assertGreaterEqual(len(design), 4)
        design.add_nose_rotor(diameter=300, blade_count=3)
        with tempfile.TemporaryDirectory() as directory:
            path = design.save(Path(directory) / "modified.fastlda")
            self.assertEqual(len(Design.load(path)), 5)

    def test_custom_body_airfoil_and_rotor_transaction(self):
        airfoil_id = self.design.add_airfoil(
            name="试验弯度翼型", license_name="User supplied",
            upper=[[0, 0], [0.25, 0.08], [0.5, 0.07], [1, 0]],
            lower=[[0, 0], [0.25, 0.025], [0.5, 0.02], [1, 0]],
        )
        with self.design.transaction():
            body = self.design.add_custom_body(length=600)
            rotor = self.design.add_rotor(parent_id=body.id, airfoil_id=airfoil_id, diameter=320)
        self.assertEqual(body.data["geometry"]["templateId"], "fastlda.body")
        self.assertEqual(body.params["shape"], "custom")
        self.assertEqual(len(body.params["sections"]), 3)
        self.assertEqual(rotor.data["geometry"]["templateId"], "fastlda.rot.prop")
        self.assertEqual(rotor.params["airfoilId"], airfoil_id)
        self.assertNotIn("airfoils", rotor.params, "坐标只保留在文档翼型库")
        self.assertTrue(self.design.undo())
        self.assertNotIn(body.id, self.design.to_dict()["components"])
        self.assertNotIn(rotor.id, self.design.to_dict()["components"])
        self.assertTrue(self.design.redo())
        self.assertEqual(self.design.get(rotor.id).params["airfoilId"], airfoil_id)

    def test_custom_geometry_validation_is_atomic(self):
        before = self.design.to_dict()
        with self.assertRaisesRegex(DesignError, "自交"):
            self.design.add_custom_body(sections=[
                (0, [[-1, -1], [1, 1], [-1, 1], [1, -1]]),
                (0.5, [[-1, -1], [1, -1], [1, 1]]),
                (1, [[-1, -1], [1, -1], [1, 1]]),
            ])
        self.assertEqual(self.design.to_dict(), before)
        with self.assertRaisesRegex(DesignError, "翼型不存在"):
            self.design.add_rotor(parent_id=self.body.id, airfoil_id="af_missing")
        self.assertEqual(self.design.to_dict(), before)


if __name__ == "__main__":
    unittest.main()
