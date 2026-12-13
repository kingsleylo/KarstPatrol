"""API for the one-workstation patrol application. Bind only to loopback."""

import io
import json
import mimetypes
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, UploadFile, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat

from . import detect, geometry, report
from .store import (
    DATA,
    ROOT,
    WORK,
    OUT,
    FOLDERS,
    PICTURES,
    connect,
    dump,
    init,
    folder,
    get,
    rows,
    under,
    name,
    event,
    now,
    uid,
)
from .records import review, change_state, catalog, snapshot
from .ingest import scan, open_img

WEB = ROOT / "web"
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("application/wasm", ".wasm")


def seed():
    mid = uid("DEMO", "2026-05-08")
    with connect(True) as db:
        if not db.execute("SELECT 1 FROM missions WHERE id=? AND active=1", (mid,)).fetchone():
            return
        imgs = rows(db, "SELECT * FROM images WHERE mid=? AND active=1 ORDER BY path", mid)
        if len(imgs) != 3 or db.execute("SELECT 1 FROM issues WHERE pit='DEMO'").fetchone():
            return
        if not (DATA / "DEMO" / "SYNTHETIC.txt").is_file():
            return
        for i, (img, box) in enumerate(
            zip(imgs, [[310, 255, 648, 470], [305, 220, 659, 490], [308, 244, 669, 460]])
        ):
            label = "包装混合堆" if i < 2 else "疑似建筑碎料"
            bid = detect.add_box(
                db, img["id"], dict(label=label, bbox=box, reason="预置教学标注"), "合成样例标注"
            )
            if i == 1:
                continue
            issue = review(db, bid, "确认", label, "演示员", "合成靶标，供演练")
            pos = {
                "xyz": [-2, 1, 0.31] if i == 0 else [5.64, -3.8, 0.1],
                "model": "models/pit.obj",
                "kind": "合成标记",
            }
            db.execute("UPDATE issues SET point=? WHERE id=?", (dump(pos), issue))
            if i == 0:
                m = get(db, "missions", mid)
                v = geometry.measure(
                    m,
                    "geometry/surface.csv",
                    "geometry/base.csv",
                    [[-4, 0], [0, 0], [0, 2], [-4, 2]],
                    0.1,
                    0.05,
                )
                db.execute("UPDATE issues SET volume=? WHERE id=?", (dump(v), issue))
                event(db, issue, "估量", "演示员", "已知几何验证", v)


@asynccontextmanager
async def lifespan(app):
    init()
    app.state.warnings = scan()
    try:
        seed()
    except Exception as e:
        app.state.warnings.append("教学示例缺件 " + str(e))
    yield


api = FastAPI(title="天坑净眸", lifespan=lifespan, docs_url=None, redoc_url=None)
api.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])


@api.middleware("http")
async def local_only(req: Request, call_next):
    origin = req.headers.get("origin")
    if origin and urlsplit(origin).netloc != req.headers.get("host"):
        return JSONResponse({"detail": "仅限本机同源请求"}, status_code=403)
    resp = await call_next(req)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' blob: data:; "
        "connect-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; "
        "worker-src blob: 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'"
    )
    if req.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


@api.exception_handler(ValueError)
@api.exception_handler(OSError)
def bad_input(req, e):
    return JSONResponse({"detail": str(e)[:400]}, status_code=400)


class Body(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, str_max_length=800, extra="forbid")


class Pit(Body):
    title: str = Field(min_length=1, max_length=70)
    region: str = ""
    owner: str = ""
    note: str = ""


class New(Pit):
    pit: str
    batch: str
    mission_note: str = ""


class Action(Body):
    actor: str = Field(min_length=1, max_length=50)
    note: str = ""


class Box(Action):
    label: str = Field(min_length=1, max_length=60)
    bbox: list[FiniteFloat] | None = None
    action: Literal["确认", "排除", "待查"] = "待查"
    link: int | None = None


class Run(Body):
    images: list[str]
    mode: Literal["color", "qwen", "yolo"]
    tiled: bool = False
    allow: bool = False


class Locate(Action):
    xyz: tuple[FiniteFloat, FiniteFloat, FiniteFloat]
    model: str
    kind: Literal["人工选点", "射线候选复核", "经纬高", "手工坐标"] = "人工选点"


class Estimate(Action):
    surface: str
    base: str = ""
    polygon: list[tuple[FiniteFloat, FiniteFloat]]
    step: FiniteFloat = Field(gt=0.0001, le=100)
    noise: FiniteFloat = Field(gt=0, le=10)
    certified: bool = False
    save: bool = False


class Status(Action):
    op: Literal["派单", "提交处置", "退回", "补拍", "通过", "更名"]
    image: str = ""
    visible: bool = False
    owner: str = ""
    due: str = ""
    label: str = ""


@api.get("/")
def home():
    return FileResponse(WEB / "index.html")


@api.get("/api")
def overview():
    return dict(
        pits=catalog(),
        warnings=api.state.warnings,
        qwen=bool(detect.KEY),
        model=detect.MODEL,
        yolo=detect.WEIGHTS.is_file(),
    )


@api.post("/api/scan")
def rescan():
    api.state.warnings = scan()
    seed()
    return overview()


@api.post("/api/new")
def new(body: New):
    pid = name(body.pit)
    bid = name(body.batch)
    if pid.lower() == "demo":
        raise ValueError("DEMO 为保留目录")
    root = under(DATA, pid)
    batch = under(root, bid)
    if (batch / "mission.json").exists():
        raise ValueError("批次已存在，请选择其他日期或直接扫描目录")
    for d in FOLDERS:
        (batch / d).mkdir(parents=True, exist_ok=True)
    if not (root / "pit.json").exists():
        (root / "pit.json").write_text(
            dump(body.model_dump(exclude={"pit", "batch", "mission_note"})), encoding="utf8"
        )
    (batch / "mission.json").write_text(dump({"note": body.mission_note}), encoding="utf8")
    rescan()
    return {"id": uid(pid, bid)}


@api.put("/api/pit/{pid}")
def edit(pid: str, data: Pit):
    with connect(True) as db:
        get(db, "pits", pid)
        db.execute(
            "UPDATE pits SET title=?,region=?,owner=?,note=? WHERE id=?",
            (data.title, data.region, data.owner, data.note, pid),
        )
    return {"ok": True}


@api.get("/api/m/{mid}")
def detail(mid: str):
    return snapshot(mid)


def mission(mid):
    with connect() as db:
        return get(db, "missions", mid)


@api.post("/api/m/{mid}/upload")
def upload(mid: str, files: list[UploadFile]):
    root = folder(mission(mid))
    saved = []
    skipped = []
    for item in files:
        fn = (item.filename or "").split("/")[-1].split(chr(92))[-1]
        ext = Path(fn).suffix.lower()
        if ext not in PICTURES | {".kml", ".kmz"} or ":" in fn:
            skipped.append(fn)
            continue
        dest = under(root, ("images" if ext in PICTURES else "kml") + "/" + fn)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            with dest.open("xb") as dst:
                shutil.copyfileobj(item.file, dst)
            saved.append(fn)
        except FileExistsError:
            skipped.append(fn)
    rescan()
    return {"saved": saved, "skipped": skipped}


@api.get("/assets/{mid}/{path:path}")
def asset(mid: str, path: str):
    f = under(folder(mission(mid)), path)
    if (
        not path.startswith("models/")
        or not f.is_file()
        or f.suffix.lower()
        not in {
            ".json",
            ".b3dm",
            ".i3dm",
            ".cmpt",
            ".pnts",
            ".bin",
            ".obj",
            ".mtl",
            ".gltf",
            ".glb",
            ".ply",
            ".ktx2",
            ".webp",
            ".jpeg",
            ".jpg",
            ".png",
            ".basis",
            ".bmp",
            ".gif",
            ".dds",
            ".wasm",
            ".subtree",
        }
    ):
        raise ValueError("三维资源不可用")
    return FileResponse(f, media_type=mimetypes.guess_type(f)[0] or "application/octet-stream")


@api.get("/api/img/{image}")
def picture(image: str, size: int = 1800, mark: bool = False):
    with connect() as db:
        row = get(db, "images", image)
        boxes = rows(db, "SELECT * FROM boxes WHERE image=?", image)
    cache = WORK / (image + "-thumb.jpg")
    thumbnail = not mark and 0 < size <= 200
    if thumbnail and row["active"] and cache.is_file():
        return FileResponse(cache, media_type="image/jpeg")
    if mark:
        for b in boxes:
            b["bbox"] = json.loads(b["bbox"])
        im = report.annotated(row, boxes)
    else:
        im = open_img(row)
    if size > 0:
        im.thumbnail(((200 if thumbnail else max(size, 120)),) * 2)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=92)
    if thumbnail:
        tmp = WORK / (image + str(time.time_ns()) + ".tmp")
        tmp.write_bytes(out.getvalue())
        try:
            tmp.replace(cache)
        except PermissionError:
            tmp.unlink(missing_ok=True)
    return Response(out.getvalue(), media_type="image/jpeg")


@api.post("/api/m/{mid}/detect")
def detect_images(mid: str, req: Run):
    return {
        "id": detect.submit(mid, list(dict.fromkeys(req.images)), req.mode, req.tiled, req.allow)
    }


@api.get("/api/job/{job}")
def job_status(job: str):
    with connect() as db:
        return get(db, "jobs", job)


@api.post("/api/img/{image}/box")
def manual(image: str, req: Box):
    with connect(True) as db:
        row = get(db, "images", image)
        box = detect.validate_box(req.bbox or [], row["w"], row["h"])
        bid = detect.add_box(
            db, image, dict(label=req.label, bbox=box, reason=req.note), "人工标注"
        )
        iid = review(db, bid, **req.model_dump(exclude={"note"}), reason=req.note)
    return dict(box=bid, issue=iid)


@api.post("/api/box/{bid}")
def editbox(bid: int, req: Box):
    with connect(True) as db:
        return dict(
            box=bid, issue=review(db, bid, **req.model_dump(exclude={"note"}), reason=req.note)
        )


@api.get("/api/box/{bid}/project")
def projection(bid: int, model: str):
    with connect() as db:
        b = get(db, "boxes", bid)
        im = get(db, "images", b["image"])
    return geometry.project(mission(im["mid"]), im, json.loads(b["bbox"]), model)


@api.post("/api/issue/{iid}/point")
def locate(iid: int, req: Locate):
    with connect(True) as db:
        s = get(db, "issues", iid)
        if s["state"] not in ("待处置", "待复查"):
            raise ValueError("已归档，不可编辑")
        m = get(db, "missions", s["mid"])
        a = json.loads(m["assets"])
        if req.model not in a["models"] + a["geometry"] + (["KML"] if a["layers"] else []):
            raise ValueError("点位必须对应初查模型")
        point = dict(xyz=req.xyz, model=req.model, kind=req.kind)
        db.execute("UPDATE issues SET point=?,updated=? WHERE id=?", (dump(point), now(), iid))
        event(db, iid, "更新位置", req.actor, req.note, point)
    return point


@api.get("/api/m/{mid}/points")
def cloud(mid: str, path: str):
    return geometry.preview(mission(mid), path)


@api.post("/api/issue/{iid}/measure")
def estimate(iid: int, req: Estimate):
    if not req.certified:
        raise ValueError("请确认场景适用、配准正确且单位为米")
    with connect() as db:
        s = get(db, "issues", iid)
    result = geometry.measure(
        mission(s["mid"]), req.surface, req.base, req.polygon, req.step, req.noise
    )
    if req.save:
        with connect(True) as db:
            if get(db, "issues", iid)["state"] not in ("待处置", "待复查"):
                raise ValueError("已归档，不可编辑")
            db.execute(
                "UPDATE issues SET volume=?,updated=? WHERE id=?", (dump(result), now(), iid)
            )
            event(db, iid, "估量", req.actor, req.note, result)
    return result


@api.post("/api/issue/{iid}/state")
def action(iid: int, req: Status):
    with connect(True) as db:
        return {"state": change_state(db, iid, req)}


@api.get("/api/m/{mid}/export/{ext}")
def export(mid: str, ext: Literal["xlsx", "pdf", "json"]):
    data = report.expand(snapshot(mid))
    if ext == "xlsx":
        content = report.xlsx(data)
    elif ext == "pdf":
        content = report.pdf(data)
    else:
        content = dump(data).encode()
    filename = f"{data['pit']['id']}_巡护档案_{time.strftime('%Y%m%d_%H%M%S')}_{time.time_ns() % 100000}.{ext}"
    target = OUT / filename
    target.write_bytes(content)
    return FileResponse(target, filename=filename)


api.mount("/static", StaticFiles(directory=WEB), name="web")
