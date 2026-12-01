import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastlda import Design, DesignError, GEN_TREE_SCHEMA, template_catalog


class ExtendedApiTests(unittest.TestCase):
    def test_catalog_driven_parts_and_authoritative_geometry(self):
        design = Design.new("全模板")
        body = design.add_body(length=600, width=200, height=100)
        arm = design.add_arm(parent_id=body.id, tip=(400, 0, 0), section="rect")
        rotor = design.add_rotor(parent_id=arm.id, diameter=300, blade_count=2)
        design.add_duct(parent_id=body.id, inner_diameter=330)
        design.add_motor(parent_id=arm.id)
        design.add_envelope(parent_id=body.id, size=[120, 80, 40])
        design.add_hub(parent_id=rotor.id)
        design.add_frame_ring(parent_id=body.id)
        design.add_canopy(parent_id=body.id, family="ellipse")
        wing = design.add_wing(parent_id=body.id, span=1000, root_chord=300, tip_chord=180)
        design.add_rotor_disk(parent_id=body.id, diameter=280)
        self.assertEqual(wing.data["geometry"]["templateId"], "fastlda.wing.template")
        self.assertGreaterEqual(len(Design.list_templates()), 12)
        self.assertIn("span", Design.template_parameters("fastlda.wing.template"))
        report = design.validate()
        self.assertTrue(report["ok"], json.dumps(report.get("issues"), ensure_ascii=False))
        self.assertEqual(report["geometryStatus"], "pass")
        self.assertEqual(report["componentCount"], len(design))

    def test_links_globals_and_safe_expressions_are_transactional(self):
        design = Design.new("链接")
        body = design.add_body()
        arm = design.add_arm(parent_id=body.id)
        design.set_global("arm_diameter", 30)
        link_id = design.link_global("arm_diameter", arm.id, "diameter", expr="clamp(x * 2, 20, 80)")
        self.assertEqual(arm.params["diameter"], 60)
        self.assertEqual(arm.data["paramSources"]["diameter"], {"kind": "link", "linkId": link_id})
        with design.transaction():
            design.set_global("arm_diameter", 40)
            design.set_param(body.id, "length", 700)
        self.assertEqual(arm.params["diameter"], 80)
        self.assertTrue(design.undo())
        self.assertEqual(arm.params["diameter"], 60)
        self.assertEqual(body.params["length"], 220)
        with self.assertRaises(DesignError):
            design.link_global("arm_diameter", arm.id, "diameter", expr="__import__('os').system('bad')")
        with self.assertRaises(DesignError):
            design.remove_global("arm_diameter")
        design.remove_link(link_id)
        self.assertEqual(arm.data["paramSources"]["diameter"], {"kind": "manual"})
        design.remove_global("arm_diameter")
        self.assertNotIn("arm_diameter", design.to_dict()["globals"])

    def test_clone_reparent_relations_and_wing_modes(self):
        design = Design.new("编辑")
        body = design.add_body()
        arm = design.add_arm(parent_id=body.id)
        rotor = design.add_rotor(parent_id=arm.id)
        copied = arm.clone(name="复制机臂")
        self.assertEqual(len(copied.data.get("children", [])), 0)
        copied_children = [part for part in design if part.data.get("parentId") == copied.id]
        self.assertEqual(len(copied_children), 1)
        self.assertNotEqual(copied_children[0].id, rotor.id)
        self.assertEqual(copied.data["parentId"], body.id)
        design.reparent(copied.id, None)
        self.assertIn(copied.id, design.to_dict()["rootOrder"])
        with self.assertRaises(DesignError):
            design.reparent(copied.id, copied_children[0].id)
        relation = design.upsert_relation("mirror", [arm.id, copied.id], rule={"plane": "xz"})
        self.assertEqual(design.to_dict()["relations"][relation]["kind"], "mirror")
        design.remove_relation(relation)
        with self.assertRaises(DesignError):
            design.add_wing(wing_mode="template", sections=[])
        sectioned = design.add_wing(wing_mode="sections", sections=[
            {"sid": "wsec_root", "stationSpan": 0, "chord": 100, "leOffset": [0, 0, 0], "twistDeg": 0},
            {"sid": "wsec_tip", "stationSpan": 300, "chord": 80, "leOffset": [-10, 0, 0], "twistDeg": 0},
        ])
        self.assertEqual(sectioned.data["geometry"]["templateId"], "fastlda.wing.sections")

    def test_naca_and_strict_tree_load(self):
        design = Design.new("翼型")
        airfoil_id = design.add_naca4("0012", points=21)
        design.add_wing(airfoil_id=airfoil_id)
        with tempfile.TemporaryDirectory() as directory:
            tree_path = design.export_data(Path(directory) / "tree.json", "tree-json")
            loaded = Design.load(tree_path)
            self.assertEqual(loaded.to_dict(), design.to_dict())
            self.assertEqual(len(loaded.to_dict()["airfoils"]), 1)
            self.assertIn("schemaVersion", json.loads(tree_path.read_text(encoding="utf-8")))

    def test_generated_tree_deterministic_compile_and_failure_report(self):
        tree = {
            "schema": GEN_TREE_SCHEMA,
            "roots": [{"ref": "body", "type": "body", "geometry": {"templateId": "fastlda.body"}, "params": {"length": 600, "width": 200, "height": 100}}],
            "acceptance": [{"check": "component_count", "type": "body", "equals": 1}],
        }
        try:
            first = Design.from_generated_tree(tree, seed="python-golden-1")
            second = Design.from_generated_text(f"```json\n{json.dumps(tree)}\n```", seed="python-golden-1")
        except DesignError as error:
            if error.code == "E_CLI_UNAVAILABLE":
                self.skipTest(str(error))
            raise
        self.assertEqual(first.to_dict(), second.to_dict())
        self.assertTrue(first._last_compile_report["validation"]["geometryStatus"] == "pass")
        report = first.validate(properties={"acceptance": [{"check": "param_equals", "ref": first.components[0].id, "param": "length", "equals": 600}]})
        self.assertTrue(report["ok"], report.get("issues"))
        bad = json.loads(json.dumps(tree))
        bad["roots"][0]["params"]["unknownLength"] = 1
        with self.assertRaises(DesignError) as caught:
            Design.from_generated_tree(bad, seed="python-bad")
        self.assertEqual(caught.exception.code, "PARAM_UNKNOWN")
        self.assertEqual(caught.exception.path, "roots[0].params.unknownLength")
        self.assertFalse(caught.exception.report["ok"])


if __name__ == "__main__":
    unittest.main()
