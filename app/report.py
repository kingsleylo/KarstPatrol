from io import BytesIO
from functools import lru_cache
from pathlib import Path
import re

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from reportlab.lib.colors import HexColor
from PIL import ImageDraw, ImageFont
from .detect import label_color
from .ingest import open_img
from .store import connect, rows, ROOT, dump

FONT = "STSong-Light"
pdfmetrics.registerFont(UnicodeCIDFont(FONT))
for f in [
    ROOT / "fonts" / "cn.ttf",
    Path("C:/Windows/Fonts/simhei.ttf"),
    Path("C:/Windows/Fonts/simsun.ttc"),
]:
    if f.is_file():
        try:
            pdfmetrics.registerFont(TTFont("PatrolCN", str(f), subfontIndex=0))
            FONT = "PatrolCN"
            break
        except Exception:
            pass


@lru_cache(12)
def label_font(size):
    for f in [
        ROOT / "fonts" / "cn.ttf",
        Path("C:/Windows/Fonts/simhei.ttf"),
        Path("C:/Windows/Fonts/msyh.ttc"),
    ]:
        if f.is_file():
            try:
                return ImageFont.truetype(str(f), size)
            except Exception:
                pass
    return ImageFont.load_default()


def annotated(im, boxes):
    pic = open_img(im)
    pen = ImageDraw.Draw(pic)
    w = max(2, max(pic.size) // 350)
    font = label_font(max(14, w * 3))
    for b in boxes:
        if b["image"] == im["id"] and b["state"] != "已排除":
            xy = b["bbox"]
            color = label_color(b["label"])
            pen.rectangle(xy, outline=color, width=w)
            try:
                pen.text(
                    (xy[0] + w, xy[1] + w),
                    f"#{b['id']} {b['label']}",
                    font=font,
                    fill=color,
                    stroke_width=2,
                    stroke_fill="black",
                )
            except Exception:
                pen.text(
                    (xy[0] + w, xy[1] + w),
                    f"#{b['id']}",
                    font=font,
                    fill=color,
                    stroke_width=2,
                    stroke_fill="black",
                )
    return pic


def expand(data):
    result = dict(data)
    with connect() as db:
        result["revisions"] = rows(
            db,
            """SELECT e.* FROM box_edits e JOIN boxes b ON b.id=e.box
            JOIN images i ON i.id=b.image JOIN missions m ON m.id=i.mid WHERE m.pit=?""",
            data["pit"]["id"],
        )
    return result


def xlsx(data):
    wb = Workbook()
    wb.remove(wb.active)

    def sheet(title, headers, records):
        sh = wb.create_sheet(title)
        sh.append(headers)
        for r in records:
            line = []
            for x in r:
                if isinstance(x, (list, dict)):
                    x = dump(x)
                if isinstance(x, str):
                    x = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", x)
                    if x.lstrip().startswith(("=", "+", "-", "@")):
                        x = "'" + x
                line.append(x)
            sh.append(line)
        sh.freeze_panes = "A2"
        sh.auto_filter.ref = sh.dimensions
        for col in range(1, sh.max_column + 1):
            sh.column_dimensions[get_column_letter(col)].width = 25
        for cell in sh[1]:
            cell.font = Font(color="FFFFFF", bold=True)
            cell.fill = PatternFill("solid", fgColor="126458")
        for row in sh.iter_rows(min_row=2):
            for cell in row:
                cell.alignment = Alignment(wrap_text=True, vertical="center")

    p = data["pit"]
    sheet(
        "天坑主档",
        ["编号", "名称", "区域", "责任单位", "备注"],
        [[p[k] for k in ("id", "title", "region", "owner", "note")]],
    )
    sheet(
        "问题清单",
        [
            "问题",
            "初查任务",
            "类别",
            "状态",
            "责任单位",
            "期限",
            "三维位置",
            "投影面积 m²",
            "体积 m³",
            "覆盖率",
            "估量依据",
            "更新时间",
        ],
        (
            [
                s["id"],
                s["mid"],
                s["label"],
                s["state"],
                s["owner"],
                s["due"],
                s["point"],
                (s["volume"] or {}).get("area"),
                (s["volume"] or {}).get("volume"),
                (s["volume"] or {}).get("coverage"),
                s["volume"],
                s["updated"],
            ]
            for s in data["issues"]
        ),
    )
    for title, k, labels in [
        ("巡检任务", "history", "编号 批次 属性 在用 缺件"),
        ("影像索引", "images", "影像编号 任务 路径 SHA256 宽 高 质检 属性 在用 最近识别 批次"),
        ("识别记录", "boxes", "编号 影像 类别 像素坐标 理由 来源 状态 关联问题 时间 原始识别"),
        ("处置历史", "logs", "编号 问题 操作 姓名 说明 详细信息 时间"),
        ("标注修订", "revisions", "编号 标注 操作人 操作 类别 框 备注 时间"),
    ]:
        sheet(title, labels.split(), [list(a.values()) for a in data[k]])
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def pdf(data):
    out = BytesIO()
    c = canvas.Canvas(out, pagesize=(595, 842))
    p = data["pit"]
    c.setTitle("天坑净眸 " + p["title"])

    def head():
        c.setFillColor(HexColor("#13483F"))
        c.rect(0, 780, 595, 62, fill=1, stroke=0)
        c.setFillColorRGB(1, 1, 1)
        c.setFont(FONT, 18)
        c.drawString(35, 803, "天坑净眸    一坑一档巡护报告")
        c.setFont(FONT, 10)
        c.drawRightString(560, 804, str(c.getPageNumber()))
        c.setFillColor(HexColor("#183D3C"))
        return 750

    y = head()

    def line(t, sz=11):
        nonlocal y
        for part in re.findall(r".{1,60}", str(t).replace("\n", " ")):
            while part:
                n = len(part)
                while n > 1 and pdfmetrics.stringWidth(part[:n], FONT, sz) > 520:
                    n -= 1
                if y < 47:
                    c.showPage()
                    y = head()
                c.setFont(FONT, sz)
                c.drawString(36, y, part[:n])
                part = part[n:]
                y -= sz + 8

    line(p["title"] + "    " + p["id"], 16)
    if p["id"] == "DEMO":
        line("合成教学数据，不能作为现场实测结果。")
    line(f"区域  {p['region']}      管护单位  {p['owner']}")
    line(p["note"])
    line("巡检记录", 14)
    for h in data["history"]:
        line(
            f"{h['batch']}    {len([i for i in data['images'] if i['mid'] == h['id'] and i['active']])} 张在用影像    {h['meta'].get('note', '')}"
        )
        for w in h["warnings"][:4]:
            line("提示  " + w, 9)
    line("问题与处置记录", 14)
    for s in data["issues"]:
        if y < 215:
            c.showPage()
            y = head()
        line(
            f"W-{s['id']:03}   {s['label']}    {s['state']}    {s['owner'] or '未派单'}   {s['due'] or ''}",
            13,
        )
        pt = s["point"]
        line(
            "位置  "
            + (
                pt["kind"]
                + "    "
                + ", ".join(str(round(n, 5)) for n in pt["xyz"])
                + "    "
                + pt["model"]
                if pt
                else "待定位"
            ),
            10,
        )
        v = s["volume"] or {}
        line(
            f"面积 {v.get('area', '—')} m²    估算体积 {v['volume'] if v.get('volume') is not None else '未估'} m³    {v.get('method', '')}"
        )
        if v:
            coverage = f"{v['coverage']:.1%}" if "coverage" in v else "未知"
            vrange = " 至 ".join(map(str, v["range"])) + " m³" if "range" in v else "未估"
            line(f"有效覆盖 {coverage}    网格步长 {v['grid']} m    底面敏感性范围 {vrange}", 10)
            line(v.get("reason", ""), 9)
        photos = [b["image"] for b in data["boxes"] if b["issue"] == s["id"]]
        after = [
            e["extra"].get("image")
            for e in data["logs"]
            if e["issue"] == s["id"] and e["op"] == "通过"
        ]
        sel = [a[0] for a in (photos, after) if a]
        if sel and y < 185:
            c.showPage()
            y = head()
        for j, key in enumerate(sel):
            im = next((a for a in data["images"] if a["id"] == key), None)
            if not im:
                continue
            x = 36 + j * 265
            try:
                picture = annotated(im, data["boxes"])
                picture.thumbnail((640, 320))
                c.drawImage(
                    ImageReader(picture),
                    x,
                    y - 110,
                    width=245,
                    height=110,
                    preserveAspectRatio=True,
                )
            except Exception:
                c.setFont(FONT, 10)
                c.drawString(x, y - 40, "原始影像不可用")
            c.setFont(FONT, 8)
            c.drawString(
                x, y - 123, ("初查 " if not j else "复查 ") + im["batch"] + " " + im["path"][-25:]
            )
        if sel:
            y -= 144
        for e in reversed(data["logs"]):
            if e["issue"] == s["id"]:
                line(f"{e['at'][:16]}   {e['op']}  {e['actor']}   {e['note']}", 9)
        y -= 10
    line("体积为有效网格的堆积量估计，未估不代表零。详细数据和原图索引见配套工作簿。", 10)
    c.save()
    return out.getvalue()
