"""Offline integration tests. All changes are restricted to a temporary copy."""

import io
import json
import os
from pathlib import Path
import tempfile
import shutil
import unittest
import zipfile
import time
import base64
import httpx
import numpy as np
from PIL import Image
from openpyxl import load_workbook
from fastapi.testclient import TestClient
import laspy

_TMP = tempfile.TemporaryDirectory()
os.environ["KARST_HOME"] = _TMP.name
os.environ["DASHSCOPE_API_KEY"] = ""
from app.store import DATA, ROOT, WORK, OUT, uid, connect, get
from app.server import api
from app.ingest import parse_map
from app.geometry import measure, points
from app.detect import (
    qwen_tile,
    tiles,
    merge,
    PROMPT,
    WASTE_CLASSES,
    normalize_label,
    label_color,
)
from tools.convert_at import convert
from tools.evaluate import evaluate

MID = uid("DEMO", "2026-05-08")
URL = "/api/m/" + MID
POLY = [[-4, 0], [0, 0], [0, 2], [-4, 2]]


class Project(unittest.TestCase):
    def setUp(self):
        self.assertEqual(DATA.parent, Path(_TMP.name).resolve())
        for f in (DATA, WORK, OUT):
            if f.is_dir():
                shutil.rmtree(f)
        shutil.copytree(ROOT / "data" / "DEMO", DATA / "DEMO")
        self.client = TestClient(api).__enter__()
        self.data = self.client.get(URL).json()
        self.im = next(i for i in self.data["images"] if i["path"] == "images/01_A.jpg")
        self.after = next(i for i in self.data["images"] if i["batch"] == "2026-05-21")
        with connect() as db:
            self.m = get(db, "missions", MID)

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def test_demo_safe_import(self):
        self.assertEqual(len(self.data["issues"]), 2)
        self.assertEqual(len(self.data["images"]), 4)
        self.assertEqual(len(self.data["mission"]["assets"]["layers"]), 2)
        self.assertEqual(self.client.post("/api/scan", json={}).status_code, 200)
        self.assertEqual(self.client.get(URL).json()["issues"], self.data["issues"])

    def test_upload_and_duplicate(self):
        req = dict(pit="TK-09", title="本地试验", batch="2026-09-20")
        mid = self.client.post("/api/new", json=req).json()["id"]
        url = "/api/m/" + mid
        raw = (DATA / "DEMO" / "2026-05-08" / "images" / "01_A.jpg").read_bytes()
        for fn in ("原图.jpg", "再传.jpg", "原图.jpg"):
            r = self.client.post(url + "/upload", files={"files": (fn, raw, "image/jpeg")})
            self.assertEqual(r.status_code, 200)
        self.assertEqual(len(self.client.get(url).json()["images"]), 1)
        self.assertEqual(
            self.client.post("/api/new", json={**req, "pit": "../bad"}).status_code, 400
        )
        self.assertEqual(
            self.client.post("/api/scan", headers={"origin": "https://other.example"}).status_code,
            403,
        )

    def test_qwen_auth(self):
        r = self.client.post(
            URL + "/detect", json=dict(images=[self.im["id"]], mode="qwen", allow=False)
        )
        self.assertEqual(r.status_code, 400)

    def test_tiled_qwen_contract_no_network(self):
        seen = []

        def handler(req):
            data = json.loads(req.content)
            uri = data["messages"][0]["content"][0]["image_url"]["url"]
            with Image.open(io.BytesIO(base64.b64decode(uri.split(",")[1]))) as im:
                self.assertFalse(im.getexif())
                seen.append(im.size)
            content = {
                "readable": True,
                "objects": [{"label": "包装", "bbox_2d": [0, 0, 999, 999], "evidence": "可见包装"}],
            }
            return httpx.Response(
                200, json={"choices": [{"message": {"content": json.dumps(content)}}]}
            )

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            ret = qwen_tile(Image.new("RGB", (400, 300)), (40, 50), c)
        self.assertEqual(seen, [(400, 300)])
        self.assertEqual(ret["objects"][0]["bbox"], [40, 50, 440, 350])
        self.assertEqual(ret["objects"][0]["label"], "塑料包装")
        self.assertEqual(len(merge(ret["objects"] * 2)), 1)
        self.assertEqual(tiles(1999, 1999)[-1][-2:], (1999, 1999))

    def test_qwen_one_box_per_waste_class(self):
        def handler(req):
            content = {
                "readable": True,
                "objects": [
                    {"label": "塑料包装", "bbox_2d": [10, 10, 300, 300], "evidence": "塑料袋"},
                    {"label": "建筑碎料", "bbox_2d": [10, 10, 300, 300], "evidence": "碎砖"},
                    {"label": "玻璃瓶", "bbox_2d": [10, 10, 300, 300], "evidence": "无法归类"},
                    {
                        "label": "金属废物",
                        "bbox_2d": [[400, 10, 600, 200], [700, 10, 900, 200]],
                        "evidence": "废铁皮",
                    },
                ],
            }
            return httpx.Response(
                200, json={"choices": [{"message": {"content": json.dumps(content)}}]}
            )

        with httpx.Client(transport=httpx.MockTransport(handler)) as c:
            ret = qwen_tile(Image.new("RGB", (400, 300)), (0, 0), c)
        labels = [t["label"] for t in ret["objects"]]
        self.assertEqual(labels, ["塑料包装", "建筑碎料", "未知固废", "金属废物", "金属废物"])
        kept = merge(ret["objects"])
        self.assertEqual(len(kept), 5)
        self.assertEqual(sum(t["label"] == "金属废物" for t in kept), 2)
        self.assertEqual(len(merge(kept + [dict(kept[0])])), 5)
        self.assertEqual(len({label_color(c) for c in WASTE_CLASSES}), len(WASTE_CLASSES))
        for c in WASTE_CLASSES:
            self.assertIn(c, PROMPT)
        self.assertIn("独立的 bbox_2d", PROMPT)
        self.assertEqual(normalize_label("塑料瓶/包装"), "塑料包装")
        self.assertEqual(normalize_label("编织袋混合堆"), "袋装混合堆")
        self.assertEqual(normalize_label("疑似固废"), "未知固废")

    def test_annotated_colors_follow_waste_class(self):
        from PIL import ImageColor
        from app.report import annotated

        row = next(i for i in self.data["images"] if i["id"] == self.im["id"])
        boxes = [
            dict(id=101, image=row["id"], label="塑料包装", bbox=[10, 10, 120, 100], state="待复核", issue=None),
            dict(id=102, image=row["id"], label="金属废物", bbox=[140, 10, 260, 100], state="待复核", issue=None),
        ]
        pic = annotated(row, boxes)
        self.assertEqual(pic.getpixel((10, 50))[:3], ImageColor.getrgb("#FF5D5D"))
        self.assertEqual(pic.getpixel((140, 50))[:3], ImageColor.getrgb("#4DABF7"))

    def test_color_job_dedup(self):
        for i in range(2):
            job = self.client.post(
                URL + "/detect", json={"images": [self.im["id"]], "mode": "color"}
            ).json()
            for _ in range(200):
                state = self.client.get("/api/job/" + job["id"]).json()
                if state["state"] == "完成":
                    break
                time.sleep(0.025)
            self.assertEqual(state["state"], "完成")
            data = self.client.get(URL).json()
            if i == 0:
                n = len(data["boxes"])
                self.assertGreater(n, 3)
            else:
                self.assertEqual(len(data["boxes"]), n)
        image = next(i for i in data["images"] if i["id"] == self.im["id"])
        truth = {image["batch"] + "/" + image["path"]: image["last_run"]["objects"]}
        self.assertEqual(evaluate(data, truth, "本地色斑筛查")["F1"], 1)

    def test_known_volume_and_single_epoch(self):
        for base in ("geometry/base.csv", ""):
            r = measure(self.m, "geometry/surface.csv", base, POLY, 0.10, 0.05)
            self.assertAlmostEqual(r["volume"], 2.4, 4)
            self.assertAlmostEqual(r["area"], 8)
            self.assertEqual(r["range"], [2.0, 2.8])
            self.assertEqual(r["coverage"], 1)

    def test_refusal(self):
        badpoly = [[0, 0], [0, 3], [5, 1], [2, 5]]
        with self.assertRaises(ValueError):
            measure(self.m, "geometry/surface.csv", "geometry/base.csv", badpoly, 0.1, 0.05)
        r = measure(
            self.m,
            "geometry/surface.csv",
            "geometry/base.csv",
            [[2, 2], [3, 2], [3, 4], [2, 4]],
            0.1,
            0.05,
        )
        self.assertIsNone(r["volume"])
        self.assertEqual(
            self.client.post(
                "/api/issue/1/measure",
                json=dict(
                    actor="A",
                    surface="geometry/surface.csv",
                    base="",
                    polygon=POLY,
                    step=0.1,
                    noise=0.05,
                ),
            ).status_code,
            400,
        )

    def test_camera_projection(self):
        r = self.client.get("/api/box/1/project", params={"model": "models/pit.obj"}).json()
        self.assertTrue(np.allclose(r["xyz"], [-2, 1, 0.31], atol=0.04))
        self.assertEqual(len(r["hits"]), 5)
        self.assertEqual(
            self.client.get("/api/box/2/project", params={"model": "models/pit.obj"}).status_code,
            400,
        )

    def test_kmz_las_and_xml(self):
        root = DATA / "DEMO" / "2026-05-08"
        with zipfile.ZipFile(root / "kml" / "packed.kmz", "w") as z:
            z.write(root / "kml" / "boundary.kml", "doc.kml")
        self.assertEqual(parse_map(root / "kml" / "packed.kmz")[0]["kind"], "Polygon")
        pc = laspy.create()
        pc.x = [0, 1, 2]
        pc.y = [1, 2, 3]
        pc.z = [0, 1, 3]
        pc.write(root / "geometry" / "points.las")
        self.client.post("/api/scan")
        with connect() as db:
            m = get(db, "missions", MID)
        self.assertEqual(points(m, "geometry/points.las").shape, (3, 3))
        mat = "".join(f"<M_{i}{j}>{int(i == j)}</M_{i}{j}>" for i in range(3) for j in range(3))
        (root / "AT" / "cameras.json").unlink()
        (root / "AT" / "BlocksExchange.xml").write_text(
            "<BlocksExchange><Photogroup><ImageDimensions><Width>960</Width><Height>720</Height></ImageDimensions><FocalLengthPixels>900</FocalLengthPixels><Photo><ImagePath>01_A.jpg</ImagePath><Pose><Rotation>"
            + mat
            + "</Rotation><Center><x>5</x><y>8</y><z>9</z></Center></Pose></Photo></Photogroup></BlocksExchange>"
        )
        convert(root, "models/pit.obj", [2, 3, 4])
        params = json.loads((root / "AT" / "cameras.json").read_text())["images/01_A.jpg"]
        self.assertEqual(params["C"], [3, 5, 5])

    def test_create_box_and_bind(self):
        self.assertEqual(
            self.client.post(
                "/api/box/2", json=dict(actor="A", label="包装混合堆", action="确认", link=1)
            ).status_code,
            200,
        )
        self.assertEqual(len(self.client.get(URL).json()["issues"]), 2)
        url = "/api/img/" + self.im["id"] + "/box"
        r = self.client.post(
            url, json=dict(actor="A", label="其他", action="确认", bbox=[2, 4, 16, 55])
        )
        self.assertEqual(r.json()["issue"], 3)
        self.assertEqual(
            self.client.post(
                url, json=dict(actor="A", label="其他", bbox=[2, 4, 6160, 55])
            ).status_code,
            400,
        )

    def test_closure_requires_later_evidence(self):
        def send(op, **kwargs):
            return self.client.post(
                "/api/issue/1/state", json=dict(op=op, actor="测试甲", note="记录", **kwargs)
            ).status_code

        self.assertEqual(send("通过"), 400)
        self.assertEqual(send("派单", owner="测试队", due="2026-05-10"), 200)
        self.assertEqual(send("提交处置"), 200)
        self.assertEqual(send("补拍"), 200)
        self.assertEqual(send("通过", visible=True, image=self.im["id"]), 400)
        self.assertEqual(send("通过", visible=False, image=self.after["id"]), 400)
        self.assertEqual(send("通过", visible=True, image=self.after["id"]), 200)
        self.assertEqual(send("派单", owner="测试队", due="2026-05-10"), 400)

    def test_original_thumbnail_and_annotation(self):
        url = "/api/img/" + self.im["id"]
        for qs in ("?size=180", "?size=180", "?size=0", "?size=0&mark=true"):
            r = self.client.get(url + qs)
            self.assertEqual(r.status_code, 200)
            image = Image.open(io.BytesIO(r.content))
            self.assertEqual(image.size, (200, 150) if "180" in qs else (960, 720))
        self.assertTrue((WORK / (self.im["id"] + "-thumb.jpg")).exists())

    def test_downloads(self):
        for ext in ["xlsx", "pdf", "json"]:
            r = self.client.get(URL + "/export/" + ext)
            self.assertEqual(r.status_code, 200)
            if ext == "xlsx":
                book = load_workbook(io.BytesIO(r.content))
                self.assertEqual(book["问题清单"]["H2"].value, 8)
                self.assertEqual(book["问题清单"]["I2"].value, 2.4)
            elif ext == "pdf":
                self.assertTrue(r.content.startswith(b"%PDF"))
            else:
                self.assertEqual(r.json()["pit"]["id"], "DEMO")


if __name__ == "__main__":
    unittest.main()
