"""Review transactions and read models. Each issue can reference many observations."""

import json
from .store import connect, rows, get, now, event, dump
from .detect import validate_box


def unpack(row, *fields):
    return {k: json.loads(v) if k in fields and v is not None else v for k, v in row.items()}


def catalog():
    with connect() as db:
        pits = rows(db, "SELECT * FROM pits ORDER BY id='DEMO',id")
        for pit in pits:
            pit["missions"] = [
                unpack(m, "meta")
                for m in rows(
                    db,
                    """SELECT m.id,batch,meta,active,
                (SELECT count(*) FROM images WHERE mid=m.id AND active=1) AS count
                FROM missions m WHERE pit=? ORDER BY active DESC,batch DESC""",
                    pit["id"],
                )
            ]
    return pits


def snapshot(mid):
    with connect() as db:
        m = unpack(get(db, "missions", mid), "assets", "meta", "warnings")
        pit = get(db, "pits", m["pit"])
        images = [
            unpack(a, "meta", "last_run")
            for a in rows(
                db,
                """SELECT i.*,m.batch FROM images i JOIN missions m ON m.id=i.mid
            WHERE m.pit=? ORDER BY m.batch DESC,i.path""",
                pit["id"],
            )
        ]
        boxes = [
            unpack(a, "bbox", "original")
            for a in rows(
                db,
                """SELECT b.* FROM boxes b JOIN images i ON i.id=b.image JOIN missions m
            ON i.mid=m.id WHERE m.pit=? ORDER BY b.id""",
                pit["id"],
            )
        ]
        issues = [
            unpack(a, "point", "volume")
            for a in rows(db, "SELECT * FROM issues WHERE pit=? ORDER BY id", pit["id"])
        ]
        logs = [
            unpack(a, "extra")
            for a in rows(
                db,
                """SELECT l.* FROM logs l JOIN issues s
             ON s.id=l.issue WHERE s.pit=? ORDER BY l.id DESC""",
                pit["id"],
            )
        ]
        history = [
            unpack(m0, "meta", "warnings")
            for m0 in rows(
                db,
                "SELECT id,batch,meta,active,warnings FROM missions WHERE pit=? ORDER BY batch DESC",
                pit["id"],
            )
        ]
    return dict(
        mission=m, pit=pit, images=images, boxes=boxes, issues=issues, logs=logs, history=history
    )


def review(db, box_id, action, label, actor, reason, link=None, bbox=None):
    b = get(db, "boxes", box_id)
    img = get(db, "images", b["image"])
    m = get(db, "missions", img["mid"])
    if not img["active"] or not m["active"]:
        raise ValueError("历史影像已移除，不能修改")
    if b["issue"] and get(db, "issues", b["issue"])["state"] in ("已销号", "已撤回"):
        raise ValueError("已归档的证据不可修改")
    if b["issue"] and (link != b["issue"] or action != "确认"):
        prior = get(db, "issues", b["issue"])
        if prior["state"] != "待处置":
            raise ValueError("请先完成对已有工单的复查，不能改绑已处置证据")
        others = rows(db, "SELECT id FROM boxes WHERE issue=? AND id!=?", b["issue"], box_id)
        if not others:
            db.execute("UPDATE issues SET state='已撤回',updated=? WHERE id=?", (now(), b["issue"]))
        event(db, b["issue"], "移除观测", actor, reason, {"box": box_id, "撤回": not others})
    state = {"确认": "已确认", "排除": "已排除", "待查": "待复核"}[action]
    iid = None
    box = validate_box(bbox or json.loads(b["bbox"]), img["w"], img["h"])
    if action == "确认":
        if link:
            issue = get(db, "issues", link)
            if issue["pit"] != m["pit"] or issue["state"] not in ("待处置", "待复查"):
                raise ValueError("关联目标须为同坑未销号的问题")
            iid = link
            db.execute("UPDATE issues SET updated=? WHERE id=?", (now(), iid))
        else:
            iid = db.execute(
                """INSERT INTO issues(pit,mid,label,state,created,updated)
                        VALUES(?,?,?,'待处置',?,?)""",
                (m["pit"], img["mid"], label, now(), now()),
            ).lastrowid
        event(
            db,
            iid,
            "确认观测",
            actor,
            reason,
            {"box": box_id, "image": img["id"], "label": label, "bbox": box},
        )
    db.execute(
        "UPDATE boxes SET label=?,state=?,issue=?,bbox=?,reason=? WHERE id=?",
        (label, state, iid, dump(box), f"{actor} / {reason or state}", box_id),
    )
    db.execute(
        """INSERT INTO box_edits(box,actor,action,label,bbox,note,at)
        VALUES (?,?,?,?,?,?,?)""",
        (box_id, actor, action, label, dump(box), reason, now()),
    )
    return iid


def change_state(db, iid, request):
    issue = get(db, "issues", iid)
    state = issue["state"]
    op = request.op
    if state not in ("待处置", "待复查"):
        raise ValueError("已销号或已撤回的记录不可修改")
    payload = request.model_dump(exclude={"actor", "note", "op"})
    if op == "派单":
        if state != "待处置" or not request.owner or not request.due:
            raise ValueError("请指定待处置问题的责任单位和期限")
        db.execute("UPDATE issues SET owner=?,due=? WHERE id=?", (request.owner, request.due, iid))
    if op == "更名":
        if not request.label:
            raise ValueError("请输入类别")
        db.execute("UPDATE issues SET label=? WHERE id=?", (request.label, iid))
    if op in ("提交处置", "通过", "退回", "补拍"):
        if not request.note:
            raise ValueError("请填写处置凭证编号或复查依据")
        if op == "提交处置":
            if state != "待处置" or not issue["owner"]:
                raise ValueError("请先派单，记录责任单位与期限")
            state = "待复查"
        else:
            if state != "待复查":
                raise ValueError("请先提交处置记录")
            if op == "通过":
                if not request.visible or not request.image:
                    raise ValueError("须确认原点位清晰可见并关联复查影像")
                im = get(db, "images", request.image)
                before = get(db, "missions", issue["mid"])
                after = get(db, "missions", im["mid"])
                if (
                    not im["active"]
                    or after["pit"] != issue["pit"]
                    or after["batch"] <= before["batch"]
                    or not after["active"]
                ):
                    raise ValueError("请选择同一天坑、较晚批次的复查影像")
                if rows(
                    db,
                    """SELECT i.id FROM images i JOIN boxes b ON b.image=i.id
                                  WHERE b.issue=? AND i.sha=?""",
                    iid,
                    im["sha"],
                ):
                    raise ValueError("复查图不可与已有观测重复")
                state = "已销号"
            if op == "退回":
                state = "待处置"
    db.execute("UPDATE issues SET state=?,updated=? WHERE id=?", (state, now(), iid))
    event(db, iid, op, request.actor, request.note, payload)
    return state
