/* =========================================================
 * Ballot Board — 介面層
 * ========================================================= */
"use strict";

const $ = s => document.querySelector(s);
const norm = s => s.replace(/台/g, "臺");

let DATA = null;
let TICK = 0;
let VIEW = "mayor";
let selected = null;
// 詳細面板的子狀態
let councilIdx = 0;
let villageTown = "";
let villageQuery = "";
const expanded = new Set();

const contestsOf = (county, view = VIEW) => (DATA?.[view]?.[county]) ?? [];
const allContests = (view = VIEW) => Object.values(DATA?.[view] ?? {}).flat();
const color = p => partyInfo(p).color;
const pname = p => partyInfo(p).name;
const dot = p => `<span class="dot-inline" style="background:${color(p)}"></span>`;

/* =========================================================
 * 導覽列
 * ========================================================= */
function renderNavMenu() {
  $("#nav-menu").innerHTML = NAV.map(n => {
    if (!n.views.length) {
      return `<div class="nav-group" data-group="${n.group}">
        <button class="nav-btn" disabled title="等待中選會資料">${n.label}</button></div>`;
    }
    // 公投固定用下拉選單，才看得到案次與主文
    if (n.views.length === 1 && n.group !== "referendum") {
      return `<div class="nav-group" data-group="${n.group}">
        <button class="nav-btn" data-view="${n.views[0][0]}">${n.label}</button></div>`;
    }
    return `<div class="nav-group has-sub" data-group="${n.group}">
      <button class="nav-btn" data-open="${n.group}">${n.label}<span class="caret">▾</span></button>
      <div class="submenu">
        ${n.views.map(([v, l, desc]) => `<button data-view="${v}">${l}${desc ? `<small>${desc}</small>` : ""}</button>`).join("")}
      </div></div>`;
  }).join("");
  if (typeof VIEW !== "undefined") updateNav();
}

function buildNav() {
  renderNavMenu();

  $("#nav").addEventListener("click", e => {
    const openBtn = e.target.closest("[data-open]");
    const viewBtn = e.target.closest("[data-view]");
    if (openBtn) {
      const grp = openBtn.parentElement;
      const willOpen = !grp.classList.contains("open");
      closeMenus();
      grp.classList.toggle("open", willOpen);
      e.stopPropagation();
    } else if (viewBtn) {
      closeMenus();
      setView(viewBtn.dataset.view);
    }
  });
  document.addEventListener("click", e => { if (!e.target.closest(".nav-group")) closeMenus(); });

  const toggle = $("#nav-toggle");
  const applyCollapsed = c => {
    document.body.classList.toggle("nav-collapsed", c);
    toggle.setAttribute("aria-expanded", String(!c));
    localStorage.setItem("bb-nav-collapsed", c ? "1" : "");
  };
  toggle.addEventListener("click", () => { closeMenus(); applyCollapsed(!document.body.classList.contains("nav-collapsed")); });
  $("#nav-current").addEventListener("click", () => applyCollapsed(false));
  applyCollapsed(!!localStorage.getItem("bb-nav-collapsed"));
}

function closeMenus() { document.querySelectorAll(".nav-group.open").forEach(g => g.classList.remove("open")); }

function updateNav() {
  document.querySelectorAll(".nav-group").forEach(g => g.classList.toggle("active", g.dataset.group === groupOf(VIEW)));
  document.querySelectorAll(".submenu [data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === VIEW));
  $("#nav-current").innerHTML = `目前檢視：<b>${viewLabel(VIEW)}</b>${selected ? ` · ${selected}` : ""}`;
}

function setView(view) {
  if (view === VIEW) return;
  VIEW = view;
  councilIdx = 0; villageTown = ""; villageQuery = ""; expanded.clear();
  updateNav();
  updateLegend();
  renderAll(true);
  drawTowns();
  writeHash();
}

/* =========================================================
 * 地圖
 * ========================================================= */
const W = 600, H = 820;
const svg = d3.select("#map").attr("viewBox", `0 0 ${W} ${H}`).attr("preserveAspectRatio", "xMidYMid meet");
const g = svg.append("g");
const zoom = d3.zoom().scaleExtent([1, 60]).on("zoom", e => g.attr("transform", e.transform));
svg.call(zoom).on("dblclick.zoom", null);

let countyFeatures = [];
let townFeatures = [];
const pathOf = new Map();
let townLayer;

const INSETS = {
  "連江縣": [[24, 40], [134, 150]],
  "金門縣": [[24, 190], [134, 300]],
};

async function initMap() {
  const topo = await d3.json("https://cdn.jsdelivr.net/npm/taiwan-atlas/towns-10t.json");
  countyFeatures = topojson.feature(topo, topo.objects.counties).features;
  townFeatures = topojson.feature(topo, topo.objects.towns).features;
  for (const f of [...countyFeatures, ...townFeatures]) f.properties.county = norm(f.properties.COUNTYNAME);
  $("#loading").remove();

  const main = countyFeatures.filter(f => !INSETS[f.properties.county]);
  const mainPath = d3.geoPath(d3.geoMercator().fitExtent([[160, 24], [W - 24, H - 24]], { type: "FeatureCollection", features: main }));

  for (const f of countyFeatures) {
    const n = f.properties.county;
    const box = INSETS[n];
    if (!box) { pathOf.set(n, mainPath); continue; }
    pathOf.set(n, d3.geoPath(d3.geoMercator().fitExtent(box, f)));
    g.append("rect").attr("class", "inset-box")
      .attr("x", box[0][0] - 8).attr("y", box[0][1] - 8)
      .attr("width", box[1][0] - box[0][0] + 16).attr("height", box[1][1] - box[0][1] + 16).attr("rx", 6);
    g.append("text").attr("class", "inset-label").attr("x", box[0][0] - 6).attr("y", box[1][1] + 22).text(n);
  }

  g.selectAll("path.county")
    .data(countyFeatures, f => f.properties.county)
    .join("path")
    .attr("class", "county")
    .attr("d", f => pathOf.get(f.properties.county)(f))
    .on("click", (e, f) => { e.stopPropagation(); select(f.properties.county); })
    .on("mousemove", (e, f) => showTip(e, f.properties.county))
    .on("mouseleave", hideTip);

  townLayer = g.append("g").attr("class", "towns");
  svg.on("click", () => selected && select(null));

  const townsByCounty = {};
  for (const t of [...townFeatures].sort((a, b) => a.properties.TOWNCODE.localeCompare(b.properties.TOWNCODE)))
    (townsByCounty[t.properties.county] ??= []).push(t.properties.TOWNNAME);
  DATA = SOURCE === "mock" ? buildAll(countyFeatures.map(f => f.properties.county), townsByCounty) : {};
}

/** 縣市長：該縣市某鄉鎮市區的開票結果（poller 的 towns 欄位），沒有則回傳 null */
function mayorTown(county, townName) {
  const c = contestsOf(county, "mayor")[0];
  const t = c?.towns?.[norm(townName)] ?? c?.towns?.[townName];
  if (!t) return null;
  const cands = c.candidates.map((k, i) => ({ ...k, votes: t.v[i] ?? 0 }));
  return { stRep: t.st[0], stTot: t.st[1], issued: t.iss, cands, valid: cands.reduce((a, k) => a + k.votes, 0) };
}

function townFill(d) {
  if (VIEW !== "mayor") return null;
  const t = mayorTown(selected, d.properties.TOWNNAME);
  if (!t || !t.valid) return null;
  const lead = t.cands.reduce((a, b) => (b.votes > a.votes ? b : a));
  const c = d3.color(color(lead.party));
  c.opacity = 0.3 + 0.7 * (t.stTot ? t.stRep / t.stTot : 0);
  return c.formatRgb();
}

function drawTowns() {
  const list = selected ? townFeatures.filter(t => t.properties.county === selected) : [];
  const hoverable = VIEW === "village" || VIEW === "mayor";
  townLayer.classed("interactive", hoverable);
  townLayer.selectAll("path")
    .data(list, d => d.properties.TOWNCODE)
    .join(enter => enter.append("path").call(p => p.append("title")))
    .attr("d", d => pathOf.get(selected)(d))
    .style("fill", d => townFill(d))
    .classed("on", d => VIEW === "village" && d.properties.TOWNNAME === villageTown)
    .on("click", (e, d) => {
      e.stopPropagation();
      if (VIEW !== "village") return;
      villageTown = villageTown === d.properties.TOWNNAME ? "" : d.properties.TOWNNAME;
      writeHash();
      renderDetail(true);
      drawTowns();
    })
    .on("mousemove", (e, d) => { if (VIEW === "mayor") showTownTip(e, d.properties.TOWNNAME); })
    .on("mouseleave", hideTip)
    .select("title").text(d => (VIEW === "village" ? d.properties.TOWNNAME : ""));
}

function countyFill(name) {
  const cs = contestsOf(name);
  // 縣市長選定縣市且有鄉鎮市區資料時，底色改中性，讓各鄉鎮市區自己的顏色看得出差異
  if (VIEW === "mayor" && name === selected && cs[0]?.towns && Object.keys(cs[0].towns).length) return "var(--empty)";
  if (!cs.length) return "var(--none)";
  const a = aggregate(cs);
  if (!a.valid) return "var(--empty)";
  const p = a.stRep / a.stTot;
  let base;
  switch (groupOf(VIEW)) {
    case "mayor": base = color(leaderOf(cs[0]).party); break;
    case "council": {
      const seats = Object.entries(seatsByParty(cs)).sort((x, y) => y[1] - x[1]);
      base = seats.length ? color(seats[0][0]) : "#9aa3b5";
      break;
    }
    case "village": base = "#f5c542"; break;
    case "referendum": {
      const [y, n] = cs[0].candidates;
      const share = y.votes / (y.votes + n.votes);
      base = d3.interpolateRgb(color("N"), color("Y"))(Math.max(0, Math.min(1, (share - 0.3) / 0.4)));
      break;
    }
  }
  const c = d3.color(base);
  c.opacity = 0.25 + 0.75 * p;
  return c.formatRgb();
}

function updateLegend() {
  const grp = groupOf(VIEW);
  const grad = $("#legend-grad");
  if (grp === "referendum") {
    $("#legend-l").textContent = "不同意多";
    $("#legend-r").textContent = "同意多";
    grad.style.background = `linear-gradient(90deg, ${color("N")}, ${color("Y")})`;
  } else {
    $("#legend-l").textContent = "開票 0%";
    $("#legend-r").textContent = "100%";
    const base = grp === "village" ? "245,197,66" : "59,111,216";
    grad.style.background = `linear-gradient(90deg, rgba(${base},.25), rgba(${base},1))`;
  }
}

function zoomToCounty(name) {
  const f = countyFeatures.find(f => f.properties.county === name);
  const [[x0, y0], [x1, y1]] = pathOf.get(name).bounds(f);
  const s = Math.min(14, 0.82 / Math.max((x1 - x0) / W, (y1 - y0) / H));
  const t = d3.zoomIdentity.translate(W / 2, H / 2).scale(s).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  svg.transition().duration(850).ease(d3.easeCubicInOut).call(zoom.transform, t);
}
const resetZoom = () => svg.transition().duration(850).ease(d3.easeCubicInOut).call(zoom.transform, d3.zoomIdentity);

/* =========================================================
 * Tooltip
 * ========================================================= */
const tip = $("#tooltip");
function showTip(e, name) {
  const cs = contestsOf(name);
  const row = (k, v) => `<div class="row"><span>${k}</span><span>${v}</span></div>`;
  let body;
  if (!cs.length) {
    body = row("本縣市", "無此類選舉");
  } else {
    const a = aggregate(cs);
    body = row("開票進度", `${pct(a.stRep, a.stTot).toFixed(1)}%`);
    switch (groupOf(VIEW)) {
      case "mayor": {
        const l = leaderOf(cs[0]);
        body += row("領先", l ? `${dot(l.party)}${l.name} ${pct(l.votes, validVotes(cs[0])).toFixed(1)}%` : "尚未開票");
        break;
      }
      case "council": {
        const s = Object.entries(seatsByParty(cs)).sort((x, y) => y[1] - x[1]);
        body += row("選區 / 應選", `${cs.length} 區 / ${a.seats} 席`);
        body += row("預測席次", s.length ? s.map(([p, n]) => `${dot(p)}${n}`).join(" ") : "–");
        break;
      }
      case "village":
        body += row("村里", `${a.done} / ${a.n} 完成`);
        break;
      case "referendum": {
        const [y, n] = cs[0].candidates;
        body += row("同意", `${pct(y.votes, y.votes + n.votes).toFixed(1)}%`);
        body += row("不同意", `${pct(n.votes, y.votes + n.votes).toFixed(1)}%`);
        break;
      }
    }
  }
  tip.innerHTML = `<b>${name}</b>${body}`;
  tip.style.left = e.clientX + 14 + "px";
  tip.style.top = e.clientY + 14 + "px";
  tip.classList.add("show");
}
const hideTip = () => tip.classList.remove("show");

/** 縣市長：滑到鄉鎮市區時顯示各候選人得票數與得票率 */
function showTownTip(e, townName) {
  const t = mayorTown(selected, townName);
  let body;
  if (!t) {
    body = `<div class="row"><span>尚無鄉鎮市區資料</span><span></span></div>`;
  } else {
    body = `<div class="row"><span>投開票所</span><span>${fmt(t.stRep)} / ${fmt(t.stTot)}（${pct(t.stRep, t.stTot).toFixed(0)}%）</span></div>`;
    if (!t.valid) {
      body += `<div class="row"><span>尚未開票</span><span></span></div>`;
    } else {
      body += `<div class="town-cands">${[...t.cands].sort((a, b) => b.votes - a.votes).map(k => `
        <div class="tc-row">
          <span class="tc-name">${dot(k.party)}${k.no} ${k.name}</span>
          <span class="tc-votes">${fmt(k.votes)} 票</span>
          <span class="tc-pct">${pct(k.votes, t.valid).toFixed(1)}%</span>
          <div class="tc-bar"><div style="width:${pct(k.votes, t.valid)}%;background:${color(k.party)}"></div></div>
        </div>`).join("")}</div>
        <div class="row"><span>有效票</span><span>${fmt(t.valid)}</span></div>`;
    }
  }
  tip.innerHTML = `<b>${townName}</b>${body}`;
  tip.classList.add("show");
  // 靠近視窗邊緣時往內放，避免被切掉
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.min(e.clientX + 14, innerWidth - r.width - 8) + "px";
  tip.style.top = Math.min(e.clientY + 14, innerHeight - r.height - 8) + "px";
}

/* =========================================================
 * 選取
 * ========================================================= */
function select(name) {
  selected = name;
  councilIdx = 0; villageTown = ""; villageQuery = ""; expanded.clear();
  document.body.classList.toggle("selected", !!name);
  g.selectAll("path.county").classed("active", f => f.properties.county === name)
    .style("fill", f => countyFill(f.properties.county));
  hideTip();
  updateNav();
  drawTowns();
  if (name) { renderDetail(true); zoomToCounty(name); } else resetZoom();
  writeHash();
}

/* =========================================================
 * 詳細面板
 * ========================================================= */
const RING_R = 44, RING_C = 2 * Math.PI * RING_R;

function renderDetail(rebuild = false) {
  if (!selected) return;
  const el = $("#detail");
  if (rebuild) el.innerHTML = shellHTML();
  updateDetail();
}

function shellHTML() {
  const cs = contestsOf(selected);
  const grp = groupOf(VIEW);
  const titles = {
    mayor: `${selected}長`,
    council: `${selected}議員`,
    village: `${selected} 村里長`,
    referendum: `${selected} · 公投`,
  };
  const head = `
    <div class="detail-head">
      <div>
        <div class="crumb">${viewLabel(VIEW)}</div>
        <h2>${titles[grp]}</h2>
        <div class="sub" id="d-sub"></div>
      </div>
      <div class="head-actions">
        <button class="close-btn" data-act="share" title="複製這個開票結果的連結">🔗 複製連結</button>
        <button class="close-btn" data-act="close">← 返回全國（Esc）</button>
      </div>
    </div>`;
  if (!cs.length) {
    const live = SOURCE === "live" && !allContests().length;
    return head + `<div class="empty-note">${live ? `「${viewLabel(VIEW)}」尚未串接中選會即時資料` : `${selected}本次沒有「${viewLabel(VIEW)}」選舉`}</div>`;
  }

  let controls = "";
  if (grp === "council" && cs.length > 1) {
    controls = `<div class="tabs">${cs.map((c, i) =>
      `<button class="tab ${i === councilIdx ? "on" : ""}" data-district="${i}">${c.title}<small>${c.seats} 席</small></button>`).join("")}</div>`;
  } else if (grp === "village") {
    const towns = [...new Set(cs.map(c => c.town))];
    controls = `<div class="chips">
        <button class="chip ${villageTown ? "" : "on"}" data-town="">全部 ${towns.length} 區</button>
        ${towns.map(t => `<button class="chip ${t === villageTown ? "on" : ""}" data-town="${t}">${t}</button>`).join("")}
      </div>
      <input class="search" id="v-search" placeholder="搜尋村里或候選人…" value="${villageQuery}" />`;
  } else if (grp === "referendum") {
    const ref = REFERENDUMS[VIEW.split(":")[1]];
    controls = `<div class="question"><b>第 ${ref.no} 案</b>　${ref.question}</div>`;
  }

  return head + `
    <div class="progress-card">
      <div class="big-ring">
        <svg viewBox="0 0 104 104">
          <circle class="track" cx="52" cy="52" r="${RING_R}"></circle>
          <circle class="prog" id="d-ring" cx="52" cy="52" r="${RING_R}" stroke-dasharray="${RING_C}" stroke-dashoffset="${RING_C}"></circle>
        </svg>
        <div class="pct"><span id="d-pct">0%</span><small>總開票比例</small></div>
      </div>
      <div class="stat-grid">
        <div><div class="k">投開票所</div><div class="v" id="d-st"></div></div>
        <div><div class="k">已開出有效票</div><div class="v" id="d-valid"></div></div>
        <div><div class="k">領票數（已開票所 / 全部）</div><div class="v" id="d-issued"></div></div>
        <div><div class="k">預測投票率</div><div class="v" id="d-turnout"></div></div>
      </div>
    </div>
    ${controls}
    <div id="dyn"></div>
    <div class="api-note">
      ${SOURCE === "live"
        ? `資料來源：<a href="https://vote.cec.gov.tw/2026-local/zh-TW/indexP.html" target="_blank" rel="noopener" style="color:inherit">中選會計票資訊查詢網站</a>，由 poller 每 60 秒擷取一次。
           「全部投開票所總領票數」在開完票前為推估值（依已開投開票所比例外推）。開票結果以中選會公告為準。`
        : `目前為模擬資料（<code>?source=mock</code>）。`}
    </div>
    <div class="method">
      ${grp === "mayor" && cs[0].pred
        ? `<b>預測方式（分區等比例放大）</b>　各鄉鎮市區分別放大後加總：已開票的鄉鎮市區以「得票 ÷ 已開領票數 × 該區總領票數」推估；
           尚未開票的鄉鎮市區，以已開部分的預測得票率 × 該區投開票所數 × 每所平均票數補上。<br>
           避免先開出的地區左右整個縣市的預測；鄉鎮市區資料約每 4 分鐘更新，開票完成時預測值即等於最終得票。`
        : `<b>預測方式</b>　${grp === "council" ? "各選區分別計算：" : ""}預測得票 ＝ 目前得票 ÷ 已開票投開票所的領票數 × 全部投開票所的總領票數。<br>
           也就是以「得票 / 領票」比例，套用到全部投開票所的領票數；開票完成時預測值即等於最終得票。`}
    </div>`;
}

function updateDetail() {
  const cs = contestsOf(selected);
  if (!cs.length) return;
  const grp = groupOf(VIEW);
  const a = aggregate(cs);
  const p = a.stRep / a.stTot;

  const subs = {
    mayor: `應選 1 名 · 選舉人數 ${fmt(a.voters)} 人 · ${a.done === a.n ? "開票完成" : "開票中"}`,
    council: `${a.n} 個選區 · 應選 ${a.seats} 席 · 選舉人數 ${fmt(a.voters)} 人`,
    village: `${a.n} 個村里 · ${new Set(cs.map(c => c.town)).size} 個鄉鎮市區 · 已完成 ${a.done} 個`,
    referendum: `投票權人數 ${fmt(a.voters)} 人 · ${a.done === a.n ? "開票完成" : "開票中"}`,
  };
  $("#d-sub").textContent = subs[grp];

  const ring = $("#d-ring");
  void ring.getBoundingClientRect(); // 讓初次顯示也有動畫
  ring.style.strokeDashoffset = RING_C * (1 - p);
  $("#d-pct").textContent = `${(p * 100).toFixed(1)}%`;
  $("#d-st").textContent = `${fmt(a.stRep)} / ${fmt(a.stTot)}`;
  $("#d-valid").textContent = fmt(a.valid);
  $("#d-issued").innerHTML = `${fmt(a.issRep)} <small>/ ${fmt(a.issTot)}</small>`;
  $("#d-turnout").textContent = `${pct(a.issTot, a.voters).toFixed(1)}%`;

  const dyn = $("#dyn");
  if (grp === "mayor") dyn.innerHTML = mayorHTML(cs[0]);
  else if (grp === "council") dyn.innerHTML = councilHTML(cs);
  else if (grp === "village") dyn.innerHTML = villageHTML(cs);
  else dyn.innerHTML = referendumHTML(cs[0]);
}

/* ---------- 候選人卡片 ---------- */
function candCard(c, k, i, { compact = false } = {}) {
  const tv = validVotes(c);
  const done = isDone(c);
  const elected = electedOf(c).includes(k);
  const share = pct(k.votes, tv);
  const pv = predVotes(c, k);
  const tag = !tv ? "" : done
    ? (elected ? `<span class="tag win">當選</span>` : "")
    : (elected ? `<span class="tag pred">預測當選</span>` : "");
  return `
    <div class="cand ${compact ? "compact" : ""} ${i === 0 && tv ? "leading" : ""} ${done && !elected ? "out" : ""}">
      <div class="avatar" style="background:${color(k.party)}"><span class="no">${k.no}</span>${k.name[0]}</div>
      <div>
        <div class="name">${k.name} ${tag}</div>
        <div class="party">${k.no} 號 · ${pname(k.party)}</div>
        <div class="bar"><div style="width:${share}%;background:${color(k.party)}"></div></div>
      </div>
      <div class="nums">
        <div class="pct">${share.toFixed(2)}%</div>
        <div class="votes">${fmt(k.votes)} 票</div>
        <div class="pred">預測 ${tv ? fmt(pv) : "–"} 票 <small>· 得票/領票 ${pct(k.votes, c.issuedReported).toFixed(1)}%</small></div>
      </div>
      ${done && elected && !compact ? `<div class="stamp">當選</div>` : ""}
    </div>`;
}

function shareBar(c) {
  const tv = validVotes(c);
  return `<div class="share-bar">${ranked(c).map(k =>
    `<div style="width:${pct(k.votes, tv)}%;background:${color(k.party)}" title="${k.name}"></div>`).join("")}</div>`;
}

/* ---------- 縣市長 ---------- */
/** 預測第一名與第二名的差距，例如「何欣純 +23,513 票」 */
function predGap(c) {
  const byPred = [...c.candidates].sort((a, b) => predVotes(c, b) - predVotes(c, a));
  if (byPred.length < 2) return "–";
  return `${byPred[0].name} +${fmt(predVotes(c, byPred[0]) - predVotes(c, byPred[1]))} 票`;
}
function mayorHTML(c) {
  const list = ranked(c);
  const gap = list.length > 1 ? list[0].votes - list[1].votes : 0;
  return shareBar(c) + `
    <div class="section-title">候選人得票
      <span class="right">${validVotes(c) ? `領先差距 ${fmt(gap)} 票 · 預測差距 ${predGap(c)}` : ""}</span>
    </div>` + list.map((k, i) => candCard(c, k, i)).join("");
}

/* ---------- 縣市議員 ---------- */
function councilHTML(cs) {
  const seats = Object.entries(seatsByParty(cs)).sort((x, y) => y[1] - x[1]);
  const a = aggregate(cs);
  const c = cs[Math.min(councilIdx, cs.length - 1)];
  const list = ranked(c);
  const p = progressOf(c);
  return `
    <div class="section-title">本縣市預測席次<span class="right">應選 ${a.seats} 席</span></div>
    <div class="seat-chips">
      ${seats.length ? seats.map(([pt, n]) => `<span class="seat-chip"><span class="dot" style="background:${color(pt)}"></span>${pname(pt)} <b>${n}</b></span>`).join("")
        : `<span class="seat-chip">尚未開票</span>`}
    </div>
    <div class="district-head">
      <b>${c.title}</b> 應選 ${c.seats} 席 · ${c.candidates.length} 人參選 · 投開票所 ${c.stationsReported}/${c.stationsTotal}
      <div class="mini"><div style="width:${p * 100}%"></div></div> ${(p * 100).toFixed(0)}%
    </div>
    ${list.map((k, i) => candCard(c, k, i, { compact: true }) +
      (i === c.seats - 1 && i < list.length - 1 ? `<div class="cutline">當選線</div>` : "")).join("")}`;
}

/* ---------- 村里長 ---------- */
function villageHTML(cs) {
  const q = villageQuery.trim();
  const rows = cs.filter(c =>
    (!villageTown || c.town === villageTown) &&
    (!q || c.title.includes(q) || c.town.includes(q) || c.candidates.some(k => k.name.includes(q))));
  const unopposed = rows.filter(isUnopposed).length;
  const done = rows.filter(isDone).length;

  const body = rows.map(c => {
    const tv = validVotes(c);
    const l = leaderOf(c);
    const p = progressOf(c);
    const done = isDone(c);
    const elected = electedOf(c);
    let status;
    if (!c.stationsReported) status = `<span class="tag muted">未開票</span>`;
    else if (done) status = elected.length ? `<span class="tag win">當選</span>` : `<span class="tag muted">未達門檻</span>`;
    else status = elected.length ? `<span class="tag pred">預測當選</span>` : `<span class="tag muted">開票中</span>`;
    const open = expanded.has(c.id);
    let html = `
      <tr class="vrow ${open ? "open" : ""}" data-row="${c.id}">
        <td><b>${c.title}</b><small>${c.town}${isUnopposed(c) ? " · 同額競選" : ` · ${c.candidates.length} 人參選`}</small></td>
        <td>${c.stationsReported}/${c.stationsTotal} 所<div class="mini"><div style="width:${p * 100}%"></div></div></td>
        <td>${l ? `${dot(l.party)}${l.name}` : "–"}</td>
        <td class="num">${l ? pct(l.votes, tv).toFixed(1) + "%" : "–"}</td>
        <td class="num">${l ? fmt(predVotes(c, l)) : "–"}</td>
        <td>${status}</td>
      </tr>`;
    if (open) {
      html += `<tr class="vexp"><td colspan="6"><div class="vcands">
        ${ranked(c).map(k => `
          <span>${dot(k.party)}${k.no} 號 ${k.name}</span>
          <div class="bar"><div style="width:${pct(k.votes, tv)}%;background:${color(k.party)}"></div></div>
          <span>${fmt(k.votes)} 票（${pct(k.votes, tv).toFixed(1)}%）</span>
          <span class="p">預測 ${tv ? fmt(predVotes(c, k)) : "–"}</span>`).join("")}
        ${isUnopposed(c) ? `<span style="grid-column:1/-1;color:var(--muted);font-size:12px">同額競選門檻：得票須達選舉人數 20%（${fmt(c.voters * 0.2)} 票）</span>` : ""}
      </div></td></tr>`;
    }
    return html;
  }).join("");

  return `
    <div class="section-title">村里長開票<span class="right">顯示 ${rows.length} 個 · 已完成 ${done} · 同額競選 ${unopposed}</span></div>
    <table class="vtable">
      <thead><tr><th>村里</th><th>開票</th><th>領先</th><th class="num">得票率</th><th class="num">預測得票</th><th>狀態</th></tr></thead>
      <tbody>${body || `<tr><td colspan="6" style="text-align:center;color:var(--muted)">沒有符合的村里</td></tr>`}</tbody>
    </table>`;
}

/* ---------- 公投 ---------- */
function referendumHTML(c) {
  const [y, n] = c.candidates;
  const tv = y.votes + n.votes;
  const nat = referendumNational(DATA[VIEW]);
  const card = (k, other) => `
    <div class="yn-card ${tv && k.votes > other.votes ? "lead" : ""}">
      <div class="lbl">${dot(k.party)}${k.name}</div>
      <div class="big" style="color:${color(k.party)}">${pct(k.votes, tv).toFixed(2)}%</div>
      <div class="votes">${fmt(k.votes)} 票</div>
      <div class="pred">預測 ${tv ? fmt(predVotes(c, k)) : "–"} 票</div>
    </div>`;
  const scale = nat.voters / 2; // 量尺：0 ~ 投票權人數 50%
  return `
    <div class="yn">${card(y, n)}${card(n, y)}</div>
    <div class="share-bar"><div style="width:${pct(y.votes, tv)}%;background:${color("Y")}"></div><div style="width:${pct(n.votes, tv)}%;background:${color("N")}"></div></div>
    <div class="section-title">全國結果（預測）</div>
    <div class="national">
      <div class="row"><span>預測同意票</span><span>${fmt(nat.predYes)}</span></div>
      <div class="row"><span>預測不同意票</span><span>${fmt(nat.predNo)}</span></div>
      <div class="row"><span>通過門檻（投票權人總數 1/4）</span><span>${fmt(nat.threshold)}</span></div>
      <div class="thresh">
        <div class="fill" style="width:${Math.min(100, pct(nat.predYes, scale))}%"></div>
        <div class="mark" style="left:50%"><span>門檻 25%</span></div>
      </div>
      <div class="verdict ${nat.pass ? "pass" : "fail"}">${nat.predYes || nat.predNo ? (nat.pass ? "預測：通過" : "預測：不通過") : "尚未開票"}</div>
      <div style="font-size:12px;color:var(--muted);margin-top:4px">通過條件：有效同意票多於不同意票，且有效同意票達投票權人總數四分之一以上。</div>
    </div>`;
}

/* 詳細面板事件（委派） */
$("#detail").addEventListener("click", e => {
  const t = e.target;
  if (t.closest("[data-act=close]")) return select(null);
  const share = t.closest("[data-act=share]");
  if (share) return copyLink(share);
  const d = t.closest("[data-district]");
  if (d) { councilIdx = +d.dataset.district; writeHash(); return renderDetail(true); }
  const town = t.closest("[data-town]");
  if (town) { villageTown = town.dataset.town; drawTowns(); writeHash(); return renderDetail(true); }
  const row = t.closest("[data-row]");
  if (row) {
    const id = row.dataset.row;
    expanded.has(id) ? expanded.delete(id) : expanded.add(id);
    updateDetail();
  }
});
$("#detail").addEventListener("input", e => {
  if (e.target.id === "v-search") { villageQuery = e.target.value; updateDetail(); }
});

/* =========================================================
 * 全國摘要 / Header
 * ========================================================= */
function overviewHTML() {
  const grp = groupOf(VIEW);
  const counties = Object.keys(DATA[VIEW] ?? {});
  if (!allContests().length) {
    return `<h3>${viewLabel(VIEW)}</h3><div class="q">${SOURCE === "live"
      ? "此類別目前尚未串接中選會即時資料。<br>已串接：縣市長、縣市議員（區域／平地原住民／山地原住民）。"
      : "沒有資料"}</div>`;
  }
  // 依數量排序；只列出有數字的政黨（模擬模式固定列出四黨）
  const partyRows = (counts, suffix = "") => Object.entries(counts)
    .filter(([, n]) => n > 0 || SOURCE === "mock")
    .sort((x, y) => y[1] - x[1])
    .map(([k, n]) => `<div class="party-row"><span class="dot" style="background:${color(k)}"></span>${pname(k)}<span class="n">${n}${suffix}</span></div>`).join("");
  const hint = `<div class="hint">點選縣市查看開票細節。<br>可滾輪縮放、拖曳地圖。</div>`;

  if (grp === "mayor") {
    const counts = baseCounts();
    let none = 0;
    for (const n of counties) { const l = leaderOf(contestsOf(n)[0]); l ? counts[l.party] = (counts[l.party] || 0) + 1 : none++; }
    return `<h3>領先縣市數</h3>${partyRows(counts)}
      <div class="party-row"><span class="dot" style="background:var(--empty)"></span>尚未開票<span class="n">${none}</span></div>
      <div class="hint">顏色＝領先政黨，深淺＝開票進度。<br>點選縣市查看候選人與預測得票。</div>`;
  }
  if (grp === "council") {
    const list = allContests();
    const seats = seatsByParty(list);
    const a = aggregate(list);
    const counts = { ...baseCounts(), ...seats };
    const held = counties.filter(n => contestsOf(n).length).length;
    return `<h3>預測總席次 <small style="color:var(--muted);font-weight:400">應選 ${a.seats} 席</small></h3>
      ${partyRows(counts, "<small>席</small>")}
      <div class="party-row" style="color:var(--muted)">已完成選區<span class="n">${a.done} / ${a.n}</span></div>
      <div class="party-row" style="color:var(--muted)">辦理縣市<span class="n">${held} / ${counties.length}</span></div>
      <div class="hint">顏色＝預測席次最多的政黨。<br>點選縣市查看各選區與當選線。</div>`;
  }
  if (grp === "village") {
    const list = allContests();
    const a = aggregate(list);
    const counts = baseCounts();
    for (const c of list) { const l = leaderOf(c); if (l) counts[l.party] = (counts[l.party] || 0) + 1; }
    return `<h3>村里長開票</h3>
      <div class="party-row">已完成村里<span class="n">${fmt(a.done)} / ${fmt(a.n)}</span></div>
      <div class="meter"><div style="width:${pct(a.done, a.n)}%"></div></div>
      <div class="party-row" style="color:var(--muted)">同額競選<span class="n">${fmt(list.filter(isUnopposed).length)}</span></div>
      <h3 style="margin-top:12px">領先者政黨</h3>${partyRows(counts)}
      <div class="hint">深淺＝開票進度。<br>點選縣市後可再點鄉鎮市區篩選村里。</div>`;
  }
  const ref = REFERENDUMS[VIEW.split(":")[1]];
  const nat = referendumNational(DATA[VIEW]);
  const tv = nat.yes + nat.no;
  return `<h3>公投第 ${ref.no} 案</h3><div class="q">${ref.question}</div>
    <div class="party-row"><span class="dot" style="background:${color("Y")}"></span>同意<span class="n">${pct(nat.yes, tv).toFixed(1)}%</span></div>
    <div class="party-row"><span class="dot" style="background:${color("N")}"></span>不同意<span class="n">${pct(nat.no, tv).toFixed(1)}%</span></div>
    <div class="party-row" style="color:var(--muted)">預測同意 / 門檻<span class="n">${pct(nat.predYes, nat.threshold).toFixed(0)}%</span></div>
    <div class="meter"><div style="width:${Math.min(100, pct(nat.predYes, nat.threshold))}%;background:${color("Y")}"></div></div>
    <div class="verdict ${nat.pass ? "pass" : "fail"}" style="font-size:15px;margin-top:8px">${tv ? (nat.pass ? "預測：通過" : "預測：不通過") : "尚未開票"}</div>
    ${hint}`;
}

const baseCounts = () => SOURCE === "mock" ? Object.fromEntries(CANDIDATE_PARTIES.map(p => [p, 0])) : {};

function renderAll(rebuildDetail = false) {
  const a = aggregate(allContests());
  setText("h-stations", `${fmt(a.stRep)} / ${fmt(a.stTot)}`);
  setText("h-progress", `${pct(a.stRep, a.stTot).toFixed(1)}%`);
  setText("h-votes", fmt(a.valid));
  setText("h-turnout", `${pct(a.issTot, a.voters).toFixed(1)}%`);
  $("#overview").innerHTML = overviewHTML();
  g.selectAll("path.county").style("fill", f => countyFill(f.properties.county));
  if (selected) townLayer.selectAll("path").style("fill", d => townFill(d));
  renderDetail(rebuildDetail);
}

function setText(id, txt) {
  const el = document.getElementById(id);
  if (el.textContent === txt) return;
  el.textContent = txt;
  el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
}

/* =========================================================
 * 輪詢迴圈
 *  live：讀 poller 發布的 results.json（中選會計票網頁的鏡像）
 *  mock：simulateAll() 模擬開票
 * ========================================================= */
const INTERVAL = SOURCE === "live" ? LIVE_POLL_INTERVAL : POLL_INTERVAL;
const pollProg = $("#poll-prog");
const POLL_C = 2 * Math.PI * 10;
pollProg.style.strokeDasharray = POLL_C;
let countdown = INTERVAL;
let lastFetchedAt = null;
let lastRendered = false;

let apiBlockedUntil = 0;

async function fetchLiveJson() {
  if (Date.now() > apiBlockedUntil) {
    try {
      const res = await fetch(LIVE_API, { headers: { Accept: "application/vnd.github.raw+json" }, cache: "no-cache" });
      if (res.ok) return res.json();
      if (res.status === 403 || res.status === 429) {
        const reset = Number(res.headers.get("X-RateLimit-Reset")) * 1000;
        apiBlockedUntil = reset > Date.now() ? reset : Date.now() + 10 * 60 * 1000;
      }
    } catch (err) {
      console.warn("GitHub API 讀取失敗，改用 raw", err);
    }
  }
  const res = await fetch(`${LIVE_RAW}?t=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function loadLive() {
  const json = await fetchLiveJson();
  if (json.fetchedAt === lastFetchedAt) return false;
  lastFetchedAt = json.fetchedAt;
  DATA = liveToData(json);
  return json;
}

async function fetchResults() {
  $("#poll").classList.add("fetching");
  $("#poll-text").textContent = SOURCE === "live" ? "讀取中選會開票資料…" : "模擬開票中…";
  try {
    if (SOURCE === "live") {
      const json = await loadLive();
      if (json) {
        const first = !lastRendered;
        lastRendered = true;
        const t = new Date(json.fetchedAt).toLocaleTimeString("zh-TW", { hour12: false });
        $("#poll-time").textContent = `資料時間 ${t}`;
        if (first) {
          setLiveReferendums(json.referendums);
          renderAll(true);
          applyHash(); // hash 指向的公投案次要等資料到了才知道
        } else {
          renderAll(false);
        }
        if (allFinal()) markFinal();
      }
    } else {
      await new Promise(r => setTimeout(r, 400));
      simulateAll(DATA, TICK++);
      $("#poll-time").textContent = "最後更新 " + new Date().toLocaleTimeString("zh-TW", { hour12: false });
      renderAll();
    }
  } catch (err) {
    console.error(err);
    $("#poll-time").textContent = "讀取失敗，稍後重試";
  } finally {
    $("#poll").classList.remove("fetching");
  }
}

let pollTimer = null;

/** 所有選舉都開完票：停止輪詢，標示為最終結果 */
function allFinal() {
  const cs = Object.values(DATA ?? {}).flatMap(by => Object.values(by).flat());
  return cs.length > 0 && cs.every(isDone);
}

function markFinal() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  $("#poll-text").textContent = "開票已結束";
  pollProg.style.strokeDashoffset = 0;
  const live = $(".live");
  live.textContent = "最終結果";
  live.classList.add("final");
}

function tickCountdown() {
  countdown--;
  if (countdown <= 0) { countdown = INTERVAL; fetchResults(); }
  $("#poll-text").textContent = `${countdown} 秒後更新`;
  pollProg.style.strokeDashoffset = POLL_C * (countdown / INTERVAL);
}

/* =========================================================
 * 網址 hash：直接指向特定開票結果
 *   #/mayor/臺南市
 *   #/council-regional/臺北市/3      （第 3 選區）
 *   #/council-plain/花蓮縣
 *   #/village/桃園市/中壢區           （模擬模式）
 *   #/referendum-r1/高雄市           （模擬模式）
 * ========================================================= */
const allViews = () => NAV.flatMap(n => n.views.map(v => v[0]));
let applyingHash = false;

function hashOfState() {
  const parts = [VIEW.replace(":", "-")];
  if (selected) {
    parts.push(selected);
    if (groupOf(VIEW) === "council" && councilIdx > 0) parts.push(String(councilIdx + 1));
    if (groupOf(VIEW) === "village" && villageTown) parts.push(villageTown);
  }
  return "#/" + parts.map(encodeURIComponent).join("/");
}

function writeHash() {
  if (applyingHash) return;
  const h = hashOfState();
  if (location.hash !== h) history.replaceState(null, "", h === "#/mayor" ? location.pathname + location.search : h);
}

function applyHash() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(s => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  const view = (parts[0] ?? "mayor").replace("-", ":");
  const county = parts[1] ? norm(parts[1]) : null;
  // 公投案次來自中選會資料：資料還沒到時先不動，等第一次載入後再套用（避免被改寫成縣市長）
  if (SOURCE === "live" && !lastRendered && groupOf(view) === "referendum" && !allViews().includes(view)) return;
  applyingHash = true;
  try {
    if (allViews().includes(view)) setView(view);
    const known = countyFeatures.some(f => f.properties.county === county);
    if (known !== !!selected || (known && county !== selected)) select(known ? county : null);
    if (known && parts[2]) {
      if (groupOf(VIEW) === "council") {
        const n = parseInt(parts[2], 10);
        if (n >= 1) councilIdx = n - 1;
      } else if (groupOf(VIEW) === "village") {
        villageTown = parts[2];
        drawTowns();
      }
      renderDetail(true);
    }
  } finally {
    applyingHash = false;
  }
  writeHash(); // 正規化（例如「台」→「臺」、無效的選區）
}

/** 分享用網址：即時模式指向 s/ 底下的分享頁（Discord 等會顯示該選舉的標題），其餘用 hash 網址 */
function shareUrl() {
  const cs = selected ? contestsOf(selected) : [];
  const slugs = { mayor: "mayor", "council:regional": "council-regional", "council:plain": "council-plain", "council:mountain": "council-mountain" };
  if (groupOf(VIEW) === "referendum") slugs[VIEW] = VIEW.replace(":", "-");
  if (SOURCE !== "live" || !cs.length || !slugs[VIEW]) return location.href;
  const base = new URL("s/", location.origin + location.pathname).href;
  const code = cs[0].id.split("-")[1];
  let url = `${base}${slugs[VIEW]}/${code}/`;
  if (VIEW === "council:regional" && councilIdx > 0 && cs[councilIdx]) url += `${cs[councilIdx].id.split("-")[2]}/`;
  return url;
}

async function copyLink(btn) {
  const url = shareUrl();
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = "✓ 已複製";
  } catch {
    prompt("複製這個連結：", url);
  }
  setTimeout(() => (btn.textContent = "🔗 複製連結"), 1600);
}

window.addEventListener("hashchange", applyHash);

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (document.querySelector(".nav-group.open")) closeMenus();
  else if (selected) select(null);
});

if (SOURCE === "live") {
  document.title = "Ballot Board · 2026 台灣地方選舉即時開票";
  $("header h1 small").textContent = "資料來源：中選會計票資訊查詢網站（非官方鏡像，開票結果以中選會公告為準）";
}
buildNav();
updateNav();
updateLegend();
initMap().then(() => {
  renderAll();
  applyHash();
  fetchResults();
  pollTimer = setInterval(tickCountdown, 1000);
}).catch(err => {
  const l = $("#loading");
  if (l) l.textContent = "地圖載入失敗：" + err.message;
  console.error(err);
});
