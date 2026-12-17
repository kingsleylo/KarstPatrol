import { mount, issueID } from "./viewer.js";
import { measureDialog } from "./measure.js";
const $ = (q) => document.querySelector(q),
  $$ = (q) => [...document.querySelectorAll(q)];
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const ic = (n) => `<svg class="ic" aria-hidden="true"><use href="/static/icons.svg#${n}"/></svg>`;
const btn = (id, icon, t = "", cls = "") =>
  `<button type="button" id="${id}" class="${cls}">${ic(icon)}${t}</button>`;
const opt = (k, v, chosen) =>
  `<option value="${esc(k)}" ${k == chosen ? "selected" : ""}>${esc(v)}</option>`;
const field = (title, id, v = "", placeholder = "", type = "text") =>
  `<label>${title}<input id="${id}" value="${esc(v)}" placeholder="${esc(placeholder)}" type="${type}"></label>`;
const no = (t) => `<div class="empty">${ic("folder-open")}${esc(t)}</div>`;
const chip = (s) =>
  `<span class="tag ${["已销号", "已确认", "可预览"].includes(s) ? "green" : ["已排除", "已撤回"].includes(s) ? "muted" : ""}">${esc(s)}</span>`;
const val = (sel) => $(sel)?.value.trim() || "";
const on = (sel, fn) => {
  if ($(sel))
    $(sel).onclick = async (e) => {
      try {
        await fn(e);
      } catch (err) {
        error(err);
      }
    };
};
const modal = $("#modal");
let toastTimer,
  meta,
  D,
  mid,
  model = "",
  page = 0,
  viewer,
  imgid = "",
  bid = 0,
  iid = 0,
  raw = false,
  picking = false,
  job = null;
let actor = localStorage.operator || "巡护员";
const panels = [
  ["layers", "三维核查"],
  ["scan-search", "影像识别"],
  ["notebook-tabs", "一坑一档"],
  ["clipboard-check", "处置复查"],
  ["chart-no-axes-combined", "统计分析"],
];
const task = () => D?.mission;
const box = () => D?.boxes.find((b) => b.id === bid);
const issue = () => D?.issues.find((s) => s.id === iid);
const photos = () => D.images.filter((i) => i.mid === mid && i.active);
const photo = () => D?.images.find((i) => i.id === imgid);
const currentBoxes = () => D.boxes.filter((b) => b.image === imgid);
const activeIssues = () => D.issues.filter((s) => s.state !== "已撤回");
const openIssues = () => activeIssues().filter((s) => s.state !== "已销号");
const estimates = () => activeIssues().filter((s) => s.volume?.volume != null);
const total = (arr) => Number(arr.reduce((sum, s) => sum + (s.volume?.volume || 0), 0).toFixed(4));
const pic = (id, w = 1600) => "/api/img/" + id + "?size=" + w;
// 与 app/detect.py 的 WASTE_CLASSES / CATEGORY_COLORS 保持一致：一种垃圾一种颜色、各自独立 bbox。
const WASTE_CLASSES = [
  "塑料包装",
  "袋装混合堆",
  "建筑碎料",
  "金属废物",
  "大件废物",
  "疑似容器",
  "未知固废",
];
const CATEGORY_COLORS = {
  塑料包装: "#FF5D5D",
  袋装混合堆: "#FF9F1C",
  建筑碎料: "#FFD43B",
  金属废物: "#4DABF7",
  大件废物: "#B197FC",
  疑似容器: "#2EE6A6",
  未知固废: "#F783AC",
};
const FALLBACK_COLORS = [
  "#FF5D5D",
  "#FF9F1C",
  "#FFD43B",
  "#4DABF7",
  "#B197FC",
  "#2EE6A6",
  "#F783AC",
  "#63E6BE",
  "#FFA8A8",
  "#A5D8FF",
];
const WASTE_ALIASES = [
  ["塑料", "塑料包装"],
  ["包装", "塑料包装"],
  ["袋装", "袋装混合堆"],
  ["编织袋", "袋装混合堆"],
  ["混合堆", "袋装混合堆"],
  ["建筑", "建筑碎料"],
  ["砖", "建筑碎料"],
  ["混凝土", "建筑碎料"],
  ["渣土", "建筑碎料"],
  ["金属", "金属废物"],
  ["铁", "金属废物"],
  ["大件", "大件废物"],
  ["轮胎", "大件废物"],
  ["家具", "大件废物"],
  ["家电", "大件废物"],
  ["容器", "疑似容器"],
  ["桶", "疑似容器"],
  ["罐", "疑似容器"],
  ["未知", "未知固废"],
  ["其他", "未知固废"],
  ["其它", "未知固废"],
  ["疑似固废", "未知固废"],
];
function labelColor(label) {
  const text = String(label ?? "").trim();
  for (const name of WASTE_CLASSES) if (text.includes(name)) return CATEGORY_COLORS[name];
  for (const [keyword, name] of WASTE_ALIASES)
    if (text.includes(keyword)) return CATEGORY_COLORS[name];
  let h = 2166136261;
  for (const ch of text) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return FALLBACK_COLORS[h % FALLBACK_COLORS.length];
}
const boxVars = (label) => {
  const c = labelColor(label);
  return `--bc:${c};--bg:${c}22`;
};
const where = (s) => (s.point ? s.point.xyz.map((n) => Number(n.toFixed(3))).join(", ") : "待定位");
const short = (p) => p.split("/").pop();
const clickable = (attr, fn) =>
  $$("[" + attr + "]").forEach(
    (n) => (n.onclick = (e) => Promise.resolve(fn(n.getAttribute(attr), e)).catch(error)),
  );
function toast(t, ms = 3200) {
  let n = $("#toast");
  n.textContent = t;
  n.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => n.classList.remove("show"), ms);
}
function error(e) {
  if (modal.open && $("#msg")) {
    $("#msg").textContent = e.message;
    $("#msg").scrollIntoView({ block: "nearest" });
  } else toast(e.message || String(e), 6000);
}
window.addEventListener("unhandledrejection", (e) => error(e.reason));
async function api(path, data, method) {
  const opt = { method: method || (data ? "POST" : "GET") };
  if (data instanceof FormData) opt.body = data;
  else if (data) {
    opt.headers = { "Content-Type": "application/json" };
    opt.body = JSON.stringify(data);
  }
  const r = await fetch(path, opt);
  let content;
  try {
    content = await r.json();
  } catch {
    throw Error("服务未响应，请检查 Python 窗口");
  }
  if (!r.ok) {
    const d = content.detail;
    throw Error(
      Array.isArray(d)
        ? "请检查输入内容 " + d.map((e) => e.loc.at(-1) + " " + e.msg).join(" ")
        : d || "操作失败",
    );
  }
  return content;
}
function dialog(t, html, action = "", fn = null, wide = false) {
  modal.className = wide ? "wide" : "";
  modal.innerHTML = `<form><div class="dh"><h2>${esc(t)}</h2>${btn("close", "x")}</div><div class="dc">${html}<div id="msg"></div></div>
 ${fn ? `<div class="df"><button type="button" id="cancel">取消</button><button type="submit" class="primary">${action}</button></div>` : ""}</form>`;
  if (!modal.open) modal.showModal();
  on("#close", () => modal.close());
  on("#cancel", () => modal.close());
  $("dialog form").onsubmit = async (e) => {
    e.preventDefault();
    if (!fn) return;
    const b = e.submitter;
    if (b) b.disabled = true;
    try {
      const result = await fn();
      if (result !== false) modal.close();
    } catch (x) {
      error(x);
    } finally {
      if (b) b.disabled = false;
    }
  };
}
function tools() {
  $("#nav").innerHTML = panels
    .map(
      ([icon, t], i) =>
        `<button data-page="${i}" class="${page === i ? "active" : ""}">${ic(icon)}${t}</button>`,
    )
    .join("");
  clickable("data-page", (i) => {
    page = +i;
    render();
  });
  $("#actor").innerHTML = ic("user-round") + esc(actor) + ic("chevron-down");
  on("#actor", () =>
    dialog("操作人", field("记录姓名", "username", actor), "保存", () => {
      if (!val("#username")) throw Error("请输入姓名");
      actor = localStorage.operator = val("#username");
      tools();
    }),
  );
  const pit = D?.pit,
    m = task();
  $("#tools").innerHTML = `<div class="tools"><div class="row picks">
 <div class="select title">${ic("map-pin")}<select aria-label="天坑" id="pitSel">${meta.pits.map((p) => opt(p.id, p.title, pit?.id)).join("")}</select>${ic("chevron-down")}</div>
 ${pit?.id === "DEMO" ? '<span class="demo">合成演示</span>' : ""}
 <span class="sep"></span>
 <div class="select">${ic("calendar-days")}<select aria-label="巡检批次" id="missionSel">${
   meta.pits
     .find((p) => p.id === pit?.id)
     ?.missions.map((x) => opt(x.id, x.batch + (x.active ? "" : "（已移出）"), mid))
     .join("") || ""
 }</select>${ic("chevron-down")}</div>
 </div><div class="row">${btn("dataBtn", "folder-up", "数据管理")}${btn("exportBtn", "download", "导出档案", "primary")}</div></div>
 <div id="job"></div>${meta.warnings.length ? `<div class="notice">${esc(meta.warnings.join(" / "))}</div>` : ""}`;
  $("#pitSel").onchange = (e) => load(defaultMid(meta.pits.find((p) => p.id === e.target.value)));
  $("#missionSel").onchange = (e) => load(e.target.value);
  on("#dataBtn", manage);
  on("#exportBtn", exportMenu);
  $("#exportBtn").disabled = !D;
  showJob();
}
function defaultMid(p) {
  return (
    (p?.id === "DEMO" ? p.missions.find((m) => m.batch === "2026-05-08") : null)?.id ||
    p?.missions[0]?.id
  );
}
async function load(key, keep = false) {
  meta = await api("/api");
  const next = meta.pits.some((p) => p.missions.some((m) => m.id === key))
    ? key
    : defaultMid(meta.pits[0]);
  if (!next) {
    D = null;
    mid = null;
    render();
    return;
  }
  if (!keep || mid !== next) {
    model = "";
    imgid = "";
    bid = iid = 0;
  }
  mid = next;
  localStorage.mid = mid;
  D = await api("/api/m/" + mid);
  const a = task().assets;
  if (![...a.models, ...a.geometry, ...(a.layers.length ? ["KML"] : [])].includes(model))
    model = a.models[0] || (a.layers.length ? "KML" : "") || a.geometry[0] || "";
  if (!photos().some((i) => i.id === imgid)) {
    imgid = photos()[0]?.id;
    iid = 0;
  }
  if (!currentBoxes().some((b) => b.id === bid)) bid = currentBoxes()[0]?.id || 0;
  if (!iid) iid = box()?.issue || 0;
  render();
}
function render() {
  viewer?.dispose();
  viewer = null;
  picking = false;
  tools();
  if (!D) {
    $("#content").innerHTML = no("没有数据。点击「数据管理」新建巡检或扫描 data 目录。");
    return;
  }
  [desk, recognition, archive, orders, stats][page]();
}
function metrics() {
  const ids = new Set(photos().map((p) => p.id)),
    bs = D.boxes.filter((b) => ids.has(b.image)),
    es = estimates();
  return `<div class="metrics">${[
    ["images", "本批影像", ids.size, "张"],
    ["scan-line", "本批待复核", bs.filter((b) => b.state === "待复核").length, "个"],
    ["map-pin", "全坑在办问题", openIssues().length, "处"],
    [
      "box",
      "全坑已估体积",
      es.length ? total(es) : "—",
      "m³",
      es.length + "/" + activeIssues().length + " 处",
    ],
  ]
    .map(
      ([i, t, n, u, s]) =>
        `<div><i>${ic(i)}</i><div><span>${t}</span><strong>${n}</strong> <small>${u}</small>${s ? `<em>${s}</em>` : ""}</div></div>`,
    )
    .join("")}</div>`;
}
function desk() {
  const a = task().assets,
    models = [...a.models, ...a.geometry, ...(a.layers.length ? ["KML"] : [])];
  $("#content").innerHTML =
    metrics() +
    `<div class="layout"><section class="card scene"><div class="ch"><h3>${ic("layers")}空间模型</h3>
 <div class="select mini"><select id="models" aria-label="选择模型">${models.map((f) => opt(f, f === "KML" ? "KML 地理图层" : f, model)).join("")}</select>${ic("chevron-down")}</div></div>
 <div class="viewport"><div id="space"></div><div class="float-tools">
 <button id="reset" title="复位">${ic("rotate-ccw")}</button><button id="top" title="俯视">${ic("view")}</button><button id="zoom" title="放大场景">${ic("maximize-2")}</button></div>
 <div id="tips"></div></div><div class="sceneFoot"></div></section>
 <section class="card photo" id="photo"></section></div><section id="issues" class="card"></section>`;
  showPhoto();
  issueList();
  foot();
  $("#models").onchange = (e) => {
    model = e.target.value;
    deskReload();
  };
  on("#reset", () => viewer?.reset());
  on("#top", () => viewer?.top());
  on("#zoom", () => $(".scene").classList.toggle("big"));
  const host = $("#space");
  if (!model) {
    host.innerHTML = no("未导入三维模型或 KML，请在数据管理中查看目录");
    return;
  }
  mount(host, task(), model, activeIssues(), iid, choose, placePoint, api).then((v) => {
    if (host.isConnected) viewer = v;
    else v?.dispose();
  });
}
function deskReload() {
  viewer?.dispose();
  viewer = null;
  picking = false;
  desk();
}
function foot() {
  if (!$(".sceneFoot")) return;
  let s = issue();
  $("#tips").innerHTML = picking
    ? "点击模型表面选点，按 Esc 取消"
    : model === "KML"
      ? "地理图层 · 拖动平移 / 滚轮缩放"
      : "拖动旋转 · 滚轮缩放 · 右键平移";
  $(".sceneFoot").innerHTML =
    `<div class="location"><b>${s ? issueID(s.id) + " " + esc(s.label) : "未选择问题"}</b><small>${s ? esc(s.mid !== mid ? "非初查批次" : s.point && s.point.model !== model ? "请切换至 " + s.point.model : where(s)) : "请先确认标注或选择问题"}</small></div><div class="row">
 ${btn("place", "map-pin", picking ? "取消" : "落点")}${btn("estimate", "ruler", "估量", "primary")}</div>`;
  const writable = s && s.mid === mid && s.state !== "已销号" && s.state !== "已撤回";
  $("#place").disabled = !writable || !model;
  $("#estimate").disabled = !writable;
  on("#place", () => {
    if (!viewer) throw Error("请等待三维资源加载或切换模型");
    picking = !picking;
    viewer.place(picking);
    foot();
  });
  on("#estimate", () => startMeasure(s));
}
function startMeasure(s) {
  if (!task().assets.geometry.length)
    throw Error("请先将 surface.csv、LAS 或其他几何数据放入该批次的 geometry 文件夹，再扫描");
  measureDialog({
    s,
    m: task(),
    api,
    dialog,
    actor,
    load: () => load(mid, true),
    on,
    esc,
    btn,
    opt,
    toast,
  });
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (picking) {
      picking = false;
      viewer?.place(false);
      foot();
    } else $(".scene")?.classList.remove("big");
  }
});
function placePoint(xyz, kind) {
  const s = issue();
  if (!s) return;
  picking = false;
  viewer?.place(false);
  foot();
  dialog(
    "核实点位",
    `<p>${issueID(s.id)}　${esc(s.label)}</p><p>${esc(model)}　${kind}</p><code>${xyz.map((n) => n.toFixed(6)).join(" , ")}</code>
 <p class="help">${model === "KML" ? "经纬度为度，高程 0 为占位。" : "请核对坐标、遮挡和其他视角。局部坐标和全球地心坐标不能混用。"}</p>`,
    "保存位置",
    async () => {
      await api("/api/issue/" + s.id + "/point", { actor, model, xyz, kind });
      await load(mid, true);
    },
  );
}
function issueList() {
  const ss = activeIssues().filter(
    (s) =>
      s.mid === mid || D.boxes.some((b) => b.issue === s.id && photos().some((i) => i.id === b.image)),
  );
  $("#issues").innerHTML =
    `<div class="ch"><h3>${ic("map-pin")}本批关联问题 <small>${ss.length}</small></h3>
 ${btn("allIssues", "arrow-up-right", "查看工单", "textBtn")}</div>` + issueTable(ss);
  on("#allIssues", () => {
    page = 3;
    render();
  });
  bindIssues();
}
function issueTable(ss) {
  return ss.length
    ? `<div class="scroll"><table><thead><tr><th>问题编号</th><th>固废类别</th><th>定位方式</th><th>证据</th><th>估算体积</th><th>状态</th><th></th></tr></thead><tbody>${ss
        .map(
          (s) =>
            `<tr data-issue="${s.id}" class="${s.id === iid ? "sel" : ""}"><td><b>${issueID(s.id)}</b></td><td>${esc(s.label)}</td>
 <td>${esc(s.point?.kind || "待定位")}</td><td>${new Set(D.boxes.filter((b) => b.issue === s.id).map((b) => b.image)).size} 张</td>
 <td>${s.volume?.volume != null ? s.volume.volume + " m³" : "未估"}</td><td>${chip(s.state)}</td>
 <td><button class="textBtn" data-history="${s.id}">详情 ${ic("chevron-right")}</button></td></tr>`,
        )
        .join("")}</tbody></table></div>`
    : no("本批次暂无已确认的问题");
}
function bindIssues() {
  clickable("data-issue", (t) => (page === 0 ? choose(+t) : history(+t)));
  clickable("data-history", (t, e) => {
    e.stopPropagation();
    history(+t);
  });
}
function choose(id) {
  iid = id;
  const s = issue();
  const b =
    box()?.issue === iid
      ? box()
      : D.boxes.find((b) => b.issue === iid && photos().some((i) => i.id === b.image));
  if (b) {
    imgid = b.image;
    bid = b.id;
    raw = false;
    showPhoto();
  }
  if (s?.point && s.mid === mid && s.point.model !== model) {
    model = s.point.model;
    deskReload();
    return;
  }
  viewer?.focus(s);
  issueList();
  foot();
}
function showImage(id) {
  imgid = id;
  raw = false;
  bid = currentBoxes()[0]?.id || 0;
  iid = box()?.issue || 0;
  if (page === 0) {
    showPhoto();
    foot();
    issueList();
    viewer?.highlight(iid);
  } else recognition();
}
function imageMarkup() {
  const im = photo();
  if (!im) return no("当前批次没有影像");
  return `<div class="imgframe"><img src="${pic(im.id)}" draggable="false" alt="巡检影像">${
    raw
      ? ""
      : currentBoxes()
          .filter((b) => b.state !== "已排除")
          .map((b) => {
            const [x, y, r, q] = b.bbox;
            return `<button data-box="${b.id}" class="bbox ${b.issue ? "ok" : ""} ${bid === b.id ? "chosen" : ""}" style="left:${(100 * x) / im.w}%;top:${(100 * y) / im.h}%;width:${(100 * (r - x)) / im.w}%;height:${(100 * (q - y)) / im.h}%;${boxVars(b.label)}" title="${esc(b.label)}"><span>${b.issue ? issueID(b.issue) : "#" + b.id} ${esc(b.label)}</span></button>`;
          })
          .join("")
  }</div>`;
}
function bboxLegend() {
  const labels = [
    ...new Set(currentBoxes().filter((b) => b.state !== "已排除").map((b) => b.label)),
  ];
  if (!labels.length) return "";
  return `<div class="bboxLegend"><span>类别图例</span>${labels
    .map((t) => `<b><i style="background:${labelColor(t)}"></i>${esc(t)}</b>`)
    .join("")}<small>每种垃圾使用独立检测框与颜色</small></div>`;
}
function showPhoto() {
  const im = photo(),
    b = box(),
    zoom = page === 1;
  $("#photo").innerHTML = `<div class="ch"><h3>${ic("scan-line")}影像核查</h3>
 <div class="row"><button class="textBtn" id="raw">${ic(raw ? "eye" : "eye-off")}${raw ? "看标注" : "看原图"}</button>${btn("full", "maximize", "", "square")}</div></div>
 <div class="photowrap">${imageMarkup()}</div>
 ${im ? bboxLegend() : ""}
 ${
   im
     ? `<div class="prow"><b title="${esc(im.path)}">${esc(short(im.path))}</b><small>${photos().indexOf(im) + 1} / ${photos().length}　${im.w} × ${im.h}</small></div>
 <div class="thumbs">${photos()
   .map(
     (i) =>
       `<button data-img="${i.id}" class="${i.id === imgid ? "chosen" : ""}"><img loading="lazy" src="${pic(i.id, 180)}" alt="${esc(short(i.path))}"></button>`,
   )
   .join("")}</div>
 <div class="paction">${btn("ai", "scan-search", "智能识别", "primary")}${btn("draw", "square-dashed", "手工标注")}${btn("review", "check-check", "复核")}</div>`
     : ""
 }`;
  if (!im) {
    $("#raw").hidden = $("#full").hidden = true;
    return;
  }
  if ($("#review")) $("#review").disabled = !b;
  clickable("data-img", showImage);
  const thumbs = $(".thumbs");
  thumbs.scrollLeft = thumbs.querySelector(".chosen").offsetLeft - thumbs.offsetLeft - 80;
  clickable("data-box", (v) => {
    bid = +v;
    iid = box()?.issue || 0;
    if (iid && page === 0) choose(iid);
    else if (page === 1) recognition();
    else {
      showPhoto();
      foot();
      issueList();
    }
  });
  on("#raw", () => {
    raw = !raw;
    showPhoto();
  });
  on("#ai", detectMenu);
  on("#draw", () => drawBox());
  on("#review", () => reviewMenu(b));
  on("#full", () =>
    dialog(
      "影像原尺寸",
      `<div class="scroll"><img src="${pic(im.id, 0)}"></div><p><a class="link" href="${pic(im.id, 0)}&mark=true" download="marked_${im.id}.jpg">保存标注图</a></p>`,
      "",
      null,
      true,
    ),
  );
}
function recognition() {
  const im = photo();
  $("#content").innerHTML = `<div class="layout recog"><section class="card photo" id="photo"></section>
 <section class="card"><div class="ch"><h3>${ic("scan-search")}识别与校核</h3>${im ? chip(im.quality) : ""}</div>
 ${
   im
     ? `<div class="pad"><div class="help">${esc(im.meta.camera || "无相机信息")}　亮度 ${im.meta.light}　清晰度参考 ${im.meta.sharp}</div>
 <p>${im.last_run ? esc(im.last_run.source + " · " + im.last_run.count + " 个目标 · " + im.last_run.note) : "本批影像可逐张或批量分析。"}</p></div>
 ${
   currentBoxes()
     .map(
       (
         b,
       ) => `<div class="boxrow ${bid === b.id ? "sel" : ""}"><div class="between"><b><i class="catDot" style="background:${labelColor(b.label)}"></i>#${b.id}　${esc(b.label)}</b>${chip(b.state)}</div><p class="help">${esc(b.source)}　${esc(b.reason)}</p>
 <div class="row"><button data-r="${b.id}">复核</button><button data-d="${b.id}">修框</button>
 ${b.issue ? `<button data-p="${b.id}">射线投影</button>` : ""}</div></div>`,
     )
     .join("") || no("暂无候选，可进行识别或手工补标")
 }
 <div class="pad"><a class="link" href="${pic(im.id, 0)}&mark=true" download="marked_${im.id}.jpg">下载标注图</a></div>`
     : no("请导入照片")
 }</section></div>`;
  showPhoto();
  clickable("data-r", (k) => reviewMenu(D.boxes.find((t) => t.id == k)));
  clickable("data-d", (k) => drawBox(D.boxes.find((t) => t.id == k)));
  clickable("data-p", async (k) => {
    const b = D.boxes.find((t) => t.id == k);
    const obj =
      task().assets.models.find((n) => n === model && /\.(obj|ply)$/i.test(n)) ||
      task().assets.models.find((n) => /\.(obj|ply)$/i.test(n));
    if (!obj || !task().assets.at.includes("AT/cameras.json"))
      throw Error("需 OBJ / PLY 网格和 AT/cameras.json，请查阅数据说明");
    iid = b.issue;
    if (issue().mid !== mid) throw Error("请在初查任务中投影");
    const result = await api("/api/box/" + k + "/project?model=" + encodeURIComponent(obj));
    model = obj;
    page = 0;
    render();
    placePoint(result.xyz, "射线候选复核");
    $("#msg").textContent =
      "有效射线 " +
      result.hits.length +
      " 条，最大偏离 " +
      result.max_spread +
      " 个模型单位。请核对其他视角。";
  });
}
function detectMenu() {
  if (job) throw Error("请等待当前识别任务完成");
  const n = photos().length;
  dialog(
    "分析影像",
    `<label>识别方式<select id="mode">
 <option value="color">本地色斑筛查（非语义检测）</option>
 <option value="qwen" ${meta.qwen ? "" : "disabled"}>${esc(meta.model)} ${meta.qwen ? "" : "· 未配置密钥"}</option>
 <option value="yolo" ${meta.yolo ? "" : "disabled"}>本地 YOLO ${meta.yolo ? "" : "· 未提供权重"}</option></select></label>
 <label>范围<select id="scope"><option value="one">当前照片</option><option value="all">本批次全部 ${n} 张</option></select></label>
 <div id="cloudInfo" hidden><label class="check"><input type="checkbox" id="tiled">1024 像素重叠切片，可能显著增加费用</label>
 <p id="price"></p><label class="check"><input type="checkbox" id="allow">已取得授权并确认影像中无敏感内容，同意把所选图像像素发送到配置的千问服务，并承担相应费用。</label></div>
 <div class="notice" id="modeHelp"></div>`,
    "开始分析",
    async () => {
      const ids = val("#scope") === "all" ? photos().map((i) => i.id) : [imgid];
      const r = await api("/api/m/" + mid + "/detect", {
        mode: val("#mode"),
        images: ids,
        tiled: $("#tiled").checked,
        allow: $("#allow").checked,
      });
      job = { id: r.id, mid, state: "排队", info: "", total: ids.length, done: 0 };
      poll();
    },
  );
  const advice = () => {
    let mode = val("#mode");
    $("#cloudInfo").hidden = mode !== "qwen";
    const count = (n) => Math.ceil(Math.max(n - 1024, 0) / 819) + 1;
    const list = val("#scope") === "all" ? photos() : [photo()];
    $("#price").textContent =
      "预计最多请求 " +
      list.reduce((s, i) => s + ($("#tiled").checked ? count(i.w) * count(i.h) : 1), 0) +
      " 次，不含失败重试。";
    $("#modeHelp").textContent =
      mode === "qwen"
        ? "上传前会移除 EXIF；全图模式会发送选中影像的压缩图。千问按垃圾类别分别输出独立 bbox，不同类别用不同颜色标注。允许启用切片模式，命中已有缓存时跳过请求。"
        : mode === "color"
          ? "本地算法仅找出明显红、橙、蓝等高饱和色区，不能判定垃圾类别。灰白或被遮挡的目标可能遗漏。千问密钥可在项目 .env 中配置。"
          : "仅加载可信的本地权重。请先安装可选依赖。";
  };
  $("#mode").onchange = $("#scope").onchange = $("#tiled").onchange = advice;
  if (meta.qwen) $("#mode").value = "qwen";
  advice();
}
function showJob() {
  if ($("#job"))
    $("#job").innerHTML = job
      ? `<div class="notice">影像分析　${job.done}/${job.total}　${esc(job.state)}　${esc(job.info)}</div>`
      : "";
}
async function poll() {
  try {
    job = await api("/api/job/" + job.id);
    showJob();
    if (["排队", "运行中"].includes(job.state)) {
      setTimeout(poll, 800);
      return;
    }
    const r = job;
    job = null;
    if (mid === r.mid) await load(mid, true);
    showJob();
    toast(r.info, 6500);
  } catch (e) {
    job = null;
    showJob();
    error(e);
  }
}
function drawBox(existing) {
  const im = photo();
  let box = null,
    start = null;
  dialog(
    existing ? "拖动重画检测框" : "拖动圈出疑似固废",
    `<div class="drawArea"><img draggable="false" src="${pic(imgid)}"><div id="rect"></div></div>
 <p class="help">按住鼠标左键或触屏拖动，松开生成选区，可反复重画。</p>`,
    "下一步",
    () => {
      if (!box) throw Error("请先框出目标");
      reviewMenu(existing, box);
      return false;
    },
    true,
  );
  const d = $(".drawArea");
  const xy = (e) => {
    const r = d.getBoundingClientRect();
    return [
      Math.min(1, Math.max(0, (e.clientX - r.x) / r.width)),
      Math.min(1, Math.max(0, (e.clientY - r.y) / r.height)),
    ];
  };
  d.onpointerdown = (e) => {
    start = xy(e);
    d.setPointerCapture(e.pointerId);
  };
  d.onpointermove = (e) => {
    if (!start) return;
    let [a, b] = start,
      [x, y] = xy(e);
    let l = Math.min(a, x),
      t = Math.min(b, y),
      w = Math.abs(a - x),
      h = Math.abs(b - y);
    $("#rect").style.cssText =
      `display:block;left:${l * 100}%;top:${t * 100}%;width:${w * 100}%;height:${h * 100}%`;
    box = w * h > 0.000001 ? [l * im.w, t * im.h, (l + w) * im.w, (t + h) * im.h].map(Math.round) : null;
  };
  d.onpointerup = (e) => {
    d.onpointermove(e);
    start = null;
  };
}
function reviewMenu(b, rectangle) {
  const options = openIssues()
    .map((s) => opt(s.id, issueID(s.id) + " " + s.label, b?.issue))
    .join("");
  const coords = rectangle || b?.bbox;
  dialog(
    "人工复核",
    `<p class="help">原图像素　${esc(coords.join(", "))}</p>
 <label>目标类别<input id="label" value="${esc(b?.label || "疑似固废")}" list="wasteClasses"></label>
 <datalist id="wasteClasses">${WASTE_CLASSES.map((t) => `<option value="${t}"></option>`).join("")}</datalist>
 <label>复核结论<select id="reviewAction"><option>确认</option><option>待查</option><option>排除</option></select></label>
 <label id="linkRow">同一堆体归入同一问题<select id="bind"><option value="">新建一个问题</option>${options}</select></label>
 ${field("依据或修订原因", "note", "", "如，另一视角确认与 W-001 相同")}
 <p class="help">新建将单独计数。若将仅有一张证据的问题改绑或排除，原问题会保留撤回记录。</p>`,
    "保存复核",
    async () => {
      const req = {
        actor,
        label: val("#label"),
        note: val("#note"),
        action: val("#reviewAction"),
        link: val("#reviewAction") === "确认" ? +val("#bind") || null : null,
        bbox: coords,
      };
      if (!req.label) throw Error("需要填写类别");
      const r = await api(b ? "/api/box/" + b.id : "/api/img/" + imgid + "/box", req);
      iid = r.issue || 0;
      bid = r.box;
      raw = false;
      await load(mid, true);
      toast("复核已保存");
    },
  );
  $("#reviewAction").onchange = () => ($("#linkRow").hidden = val("#reviewAction") !== "确认");
}
function archive() {
  const p = D.pit;
  $("#content").innerHTML =
    `<div class="layout archive"><section class="card"><div class="ch"><h3>天坑主档</h3>${btn("editPit", "pencil-line", "编辑")}</div>
 <div class="pad"><h2>${esc(p.title)}</h2><p>${esc(p.id)}　${esc(p.region || "区域待补充")}</p><p>管护单位　${esc(p.owner || "未填写")}</p>
 <p class="help">${esc(p.note)}</p></div><div class="ch"><h3>巡检批次</h3>${btn("newBatch", "plus", "新建")}</div>
 ${D.history
   .map(
     (
       h,
     ) => `<button class="archiveRow ${h.id === mid ? "sel" : ""}" data-m="${h.id}"><b>${esc(h.batch)}</b>
 ${esc(h.meta.note || "巡检记录")} <small>${D.images.filter((i) => i.mid === h.id && i.active).length} 张影像 ${h.active ? "" : "· 已移出"}</small></button>`,
   )
   .join("")}</section>
 <section class="card"><div class="ch"><h3>成果核查</h3>${btn("details", "folder-open", "目录说明")}</div><div class="pad">${fileList()}</div></section></div>
 <section class="card"><div class="ch"><h3>全坑问题与历史档案</h3></div>${issueTable(D.issues)}</section>`;
  bindIssues();
  clickable("data-m", (i) => load(i));
  on("#newBatch", () => newBatch(true));
  on("#details", manage);
  on("#editPit", () =>
    dialog("编辑主档", pitFields(p), "保存", async () => {
      await api("/api/pit/" + p.id, pitValues(), "PUT");
      await load(mid, true);
    }),
  );
}
function fileList() {
  const a = task().assets;
  return (
    `<code>data/${esc(D.pit.id)}/${esc(task().batch)}/</code><p class="help">${esc(task().meta.note)}　${esc(task().meta.device)}　${esc(task().meta.crs)}</p>` +
    [
      ["原始影像", photos().map((i) => i.path)],
      ["三维模型", a.models],
      ["地理图层", a.maps],
      ["几何数据", a.geometry],
      ["相机与空三", a.at],
    ]
      .map(
        ([k, v]) =>
          `<details><summary>${k}　${v.length} 个</summary><p>${esc(v.join(" / "))}</p></details>`,
      )
      .join("") +
    task()
      .warnings.map((t) => `<p class="notice">${esc(t)}</p>`)
      .join("")
  );
}
function orders() {
  $("#content").innerHTML =
    metrics() +
    `<section class="card"><div class="ch"><h3>处置工单</h3>
 <select id="filter">${["全部", "待处置", "待复查", "已销号", "已撤回"].map((k) => opt(k, k)).join("")}</select></div><div id="orders"></div></section>
 <section class="card"><div class="ch"><h3>最近操作</h3></div><div class="pad">${logList(D.logs.slice(0, 12))}</div></section>`;
  function update() {
    let s = val("#filter");
    $("#orders").innerHTML = issueTable(D.issues.filter((i) => s === "全部" || s === i.state));
    bindIssues();
  }
  $("#filter").onchange = update;
  update();
}
function logList(list) {
  return (
    list
      .map(
        (l) =>
          `<div class="log"><small>${esc(l.at.slice(0, 16).replace("T", " "))}</small><b>${issueID(l.issue)}　${esc(l.op)}</b> ${esc(l.actor)}　${esc(l.note)}　${l.op === "派单" ? esc(l.extra.owner + " / " + l.extra.due) : ""}</div>`,
      )
      .join("") || no("暂无操作")
  );
}
function history(id) {
  const s = D.issues.find((v) => v.id === id);
  const first = D.history.find((x) => x.id === s.mid);
  const related = D.boxes.filter((b) => b.issue === s.id);
  const imgs = related.map((b) => D.images.find((i) => i.id === b.image));
  const later = D.images.filter((i) => i.active && i.batch > first.batch);
  const logs = D.logs.filter((e) => e.issue === s.id),
    done = logs.find((l) => l.op === "通过");
  const ops =
    s.state === "待处置"
      ? ["派单", "提交处置", "更名"]
      : s.state === "待复查"
        ? ["通过", "退回", "补拍"]
        : [];
  const v = s.volume;
  dialog(
    issueID(id) + "　" + s.label,
    `<div class="between">${chip(s.state)} <span>${esc(s.owner || "尚未派单")}　${esc(s.due)}</span></div>
 <p>初查 ${esc(first.batch)}　${esc(where(s))}</p>
 <p>投影面积 ${v?.area ?? "—"} m²　堆积体积 ${v?.volume ?? "—"} m³　${esc(v?.method)}</p>
 ${v ? `<p class="help">${esc(v.reason)}　${v.range ? "敏感性范围 " + v.range.join(" ~ ") + " m³" : ""}</p>` : ""}
 <div class="compare"><div><h4>关联证据</h4><div class="thumbs">${imgs.map((i, j) => (i.active ? `<button data-evid="${j}"><img src="${pic(i.id, 350)}&mark=true"></button>` : "原图已移出")).join("")}</div>
 <img id="before" ${imgs[0]?.active ? 'src="' + pic(imgs[0].id, 640) + '&mark=true"' : ""}>
 </div><div><h4>复查影像</h4><select id="afterImage" ${done ? "disabled" : ""}><option value="">请选择后续批次影像</option>${later.map((i) => opt(i.id, i.batch + " / " + short(i.path), done?.extra.image)).join("")}</select><div id="after"></div></div></div>
 ${btn("gotoIssue", "map-pin", "打开初查任务")}
 ${
   ops.length
     ? `<hr><label>工单操作<select id="op">${ops.map((t) => opt(t, t)).join("")}</select></label>
 <div id="assign" class="row">${field("责任单位", "owner", s.owner || D.pit.owner)}${field("期限", "due", s.due, "", "date")}</div>
 <div id="rename">${field("修订问题类别", "newLabel", s.label)}</div>
 <label class="check" id="visibleRow"><input id="visible" type="checkbox">我已核实原点位清晰可见，处置完成，符合销号条件</label>
 ${field("处置凭证编号、复查结论或原因", "opNote")}`
     : ""
 }
 <h4>事件记录</h4>${logList(logs)}`,
    "提交操作",
    ops.length
      ? async () => {
          await api("/api/issue/" + id + "/state", {
            op: val("#op"),
            actor,
            note: val("#opNote"),
            owner: val("#owner"),
            due: val("#due"),
            label: val("#newLabel"),
            image: val("#afterImage"),
            visible: $("#visible").checked,
          });
          await load(mid, true);
          toast("已记录工单操作");
        }
      : null,
    true,
  );
  on("#gotoIssue", async () => {
    modal.close();
    page = 0;
    await load(s.mid);
    if (related.length) {
      imgid = related[0].image;
      bid = related[0].id;
    }
    iid = id;
    if (s.point) model = s.point.model;
    render();
  });
  clickable("data-evid", (j) => ($("#before").src = pic(imgs[j].id, 640) + "&mark=true"));
  const afterView = () =>
    ($("#after").innerHTML = val("#afterImage")
      ? `<img src="${pic(val("#afterImage"), 640)}">`
      : no("需另一次巡检的影像"));
  $("#afterImage").onchange = afterView;
  afterView();
  if (ops.length) {
    const show = () => {
      $("#assign").hidden = val("#op") !== "派单";
      $("#visibleRow").hidden = val("#op") !== "通过";
      $("#rename").hidden = val("#op") !== "更名";
    };
    $("#op").onchange = show;
    show();
  }
}
function stats() {
  const count = (k) =>
    activeIssues().reduce((d, s) => {
      const a = s[k];
      d.set(a, (d.get(a) || 0) + 1);
      return d;
    }, new Map());
  const bars = (title, map) =>
    `<section class="card"><div class="ch"><h3>${title}</h3></div><div class="pad">${[...map.entries()].map(([k, n]) => `<div class="bar"><span>${esc(k)}</span><div><i style="width:${(100 * n) / Math.max(...map.values(), 1)}%"></i></div><b>${n} 处</b></div>`).join("") || no("暂无确认记录")}</div></section>`;
  $("#content").innerHTML =
    metrics() +
    `<div class="layout equal">${bars("全坑固废类别", count("label"))}${bars("处置进度", count("state"))}</div>
 <section class="card"><div class="ch"><h3>按首次发现批次统计</h3></div><div class="scroll"><table><thead><tr><th>批次</th><th>影像数</th><th>待复核框</th><th>新增问题</th><th>可估量</th><th>估算体积</th></tr></thead><tbody>
 ${D.history
   .map((h) => {
     const imgs = D.images.filter((i) => i.active && i.mid === h.id),
       cases = activeIssues().filter((s) => s.mid === h.id),
       vol = cases.filter((s) => s.volume?.volume != null);
     return `<tr><td>${esc(h.batch)}</td><td>${imgs.length}</td><td>${D.boxes.filter((b) => b.state === "待复核" && imgs.some((i) => i.id === b.image)).length}</td><td>${cases.length}</td><td>${vol.length} / ${cases.length}</td><td>${vol.length ? total(vol) + " m³" : "未估"}</td></tr>`;
   })
   .join("")}</tbody></table></div>
 <div class="pad help">本页以唯一问题编号计数。历史已估量包含已销号问题，不代表当前残留量。未估量不计入体积合计。</div></section>`;
}
function pitFields(p = {}) {
  return (
    field("天坑名称", "title", p.title) +
    field("所在区域", "region", p.region) +
    field("管护单位", "owner", p.owner) +
    field("备注与授权范围", "note", p.note)
  );
}
function pitValues() {
  return { title: val("#title"), region: val("#region"), owner: val("#owner"), note: val("#note") };
}
function newBatch(existing = false) {
  const date = new Date();
  const today = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  dialog(
    existing ? "新增巡检批次" : "新建天坑档案",
    field("天坑编号", "pid", existing ? D.pit.id : "", "如 TK-002") +
      field("巡检批次（使用可排序的日期编号）", "date", today) +
      (existing ? "" : pitFields()) +
      field("巡检说明", "mn", "", "如坑底复查") +
      '<p class="help">将自动建立 images、models、kml、geometry 和 AT 目录。DEMO 是独立教学样区。</p>',
    "建立目录",
    async () => {
      if (!existing && meta.pits.some((p) => p.id.toLowerCase() === val("#pid").toLowerCase()))
        throw Error("该编号已存在，请到一坑一档新增批次");
      const r = await api("/api/new", {
        pit: val("#pid"),
        batch: val("#date"),
        ...(existing ? { title: D.pit.title } : pitValues()),
        mission_note: val("#mn"),
      });
      page = 0;
      await load(r.id);
      manage();
      return false;
    },
  );
  if (existing) $("#pid").disabled = true;
}
function manage() {
  dialog(
    "数据管理",
    `<div class="row wrap">${btn("scan", "refresh-cw", "扫描 data 目录", "primary")}${btn("newPit", "plus", "新建天坑")}${D && D.pit.id !== "DEMO" ? btn("newMission", "calendar-days", "新增批次") : ""}</div>
 <p class="help">进入项目的 data 文件夹，按天坑编号和巡检批次存放原始数据。大文件直接复制，完成后重新扫描。请保留原始文件，不要覆盖历史批次。</p>
 <code>data/TK-001/2026-01-01/</code>
 <ul><li>images　无人机 JPG、PNG、WebP 或 TIFF</li><li>models　完整 3D Tiles 目录，或 OBJ 和纹理、PLY、GLB</li>
 <li>geometry　surface.csv / .las 等当期表面，base.csv 为可选底面</li><li>kml　KML、KMZ 作业区或航线</li><li>AT　空三文件及标准化 cameras.json</li></ul>
 ${
   D
     ? `<hr><h3>当前任务</h3>${fileList()}<p>向上述批次补充照片或 KML，已有同名文件将跳过。</p>
 <input id="up" type="file" multiple accept=".jpg,.jpeg,.tif,.tiff,.png,.webp,.kml,.kmz">
 <p>${btn("upload", "upload", "上传到当前批次")}</p>`
     : ""
 }`,
  );
  on("#newPit", () => newBatch());
  on("#newMission", () => newBatch(true));
  on("#scan", async () => {
    $("#scan").disabled = true;
    $("#scan").textContent = "正在扫描…";
    try {
      const r = await api("/api/scan", {});
      let m = r.pits.find((p) => p.id !== "DEMO" && p.missions.some((m) => m.active));
      await load((!D || D.pit.id === "DEMO") && m ? defaultMid(m) : mid);
      modal.close();
      toast("目录已更新");
    } finally {
      if ($("#scan")) $("#scan").disabled = false;
    }
  });
  on("#upload", async () => {
    const files = [...$("#up").files];
    if (!files.length) throw Error("请选择影像或边界文件");
    let form = new FormData();
    files.forEach((f) => form.append("files", f));
    let r = await api("/api/m/" + mid + "/upload", form);
    await load(mid, true);
    modal.close();
    toast("已保存 " + r.saved.length + " 个文件，跳过 " + r.skipped.length + " 个");
  });
}
function exportMenu() {
  dialog(
    "导出全坑档案",
    `<p>${esc(D.pit.title)}　包含全部巡检批次及历史处置记录。</p>
 ${[
   ["pdf", "file-text", "PDF 巡护报告", "含初查与复查图"],
   ["xlsx", "file-spreadsheet", "Excel 台账", "主档、问题、观测、工单及修订"],
   ["json", "file-json", "JSON 数据", "结构化记录与文件索引"],
 ]
   .map(
     ([ext, icon, t, sub]) =>
       `<a class="export" href="/api/m/${mid}/export/${ext}" download>${ic(icon)}<b>${t}</b><small>${sub}</small>${ic("download")}</a>`,
   )
   .join("")}
 <p class="help">同时保存到项目 outputs 文件夹。文件可能包括真实坐标与敏感影像，请按授权使用。</p>`,
  );
}
load(localStorage.mid);
