// OptimusKG explorer — plain JavaScript, no libraries. Every edge shown is a row of the raw release.
"use strict";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KINDS = ["DIS", "DRG", "GEN", "PHE", "ANA", "BPO", "MFN", "CCO", "PWY", "EXP"];
const color = (l) => getComputedStyle(document.documentElement).getPropertyValue("--" + l).trim() || "#7a8597";
const words = (s) => String(s ?? "").toLowerCase().replace(/_/g, " ");
const short = (s, n = 30) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const fmt = (n) => Number(n ?? 0).toLocaleString();
const DIR_TEXT = { 0: "undirected", 1: "this → other", 2: "other → this" };

const state = { meta: null, mode: "home", node: null, summary: [], props: null, open: new Map(), selected: null,
                between: null, history: [] };

// ---------------------------------------------------------------------------- API
async function api(path) {
  try {
    const r = await fetch(path);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  } catch (e) {
    toast(e.message || String(e));
    throw e;
  }
}
let toastTimer;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), 4000);
}

// ---------------------------------------------------------------------------- search
let searchTimer, searchSeq = 0, activeIdx = -1;
function setupSearch() {
  const q = $("#q"), box = $("#results");
  const run = async () => {
    const text = q.value.trim(); const seq = ++searchSeq;
    if (text.length < 2) { box.classList.add("hidden"); return; }
    const kind = $("#kind").value;
    const res = await api(`/api/search?q=${encodeURIComponent(text)}&limit=30${kind ? "&label=" + kind : ""}`).catch(() => []);
    if (seq !== searchSeq) return;
    activeIdx = -1;
    box.innerHTML = res.length ? res.map((n, i) => `<div class="item" data-id="${esc(n.id)}" data-i="${i}">
        <span class="kind"><i style="background:${color(n.label)}"></i></span><b>${esc(n.name)}</b>
        <span class="id">${esc(n.id)}</span><span class="muted" style="margin-left:auto">${esc(n.kind)} · ${fmt(n.degree)} links</span></div>`).join("")
      : `<div class="item muted">No match</div>`;
    box.classList.remove("hidden");
  };
  q.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(run, 180); });
  $("#kind").addEventListener("change", run);
  q.addEventListener("keydown", (e) => {
    const items = [...box.querySelectorAll(".item[data-id]")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); if (!items.length) return;
      activeIdx = (activeIdx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach((x, i) => x.classList.toggle("active", i === activeIdx));
    } else if (e.key === "Enter") {
      const it = items[activeIdx >= 0 ? activeIdx : 0]; if (it) pickSearch(it.dataset.id);
    } else if (e.key === "Escape") box.classList.add("hidden");
  });
  box.addEventListener("click", (e) => { const it = e.target.closest(".item[data-id]"); if (it) pickSearch(it.dataset.id); });
  document.addEventListener("click", (e) => { if (!e.target.closest(".searchwrap")) box.classList.add("hidden"); });
}
let pickTarget = null;   // when set, the next search pick fills the comparison
function pickSearch(id) {
  $("#results").classList.add("hidden"); $("#q").value = "";
  if (pickTarget) { const a = pickTarget; pickTarget = null; $("#q").placeholder = "Search a disease, drug, gene, phenotype… (name or id)"; go(`between/${enc(a)}/${enc(id)}`); }
  else go(`node/${enc(id)}`);
}
const enc = encodeURIComponent;

// ---------------------------------------------------------------------------- routing
function go(hash) { if (location.hash.slice(1) !== hash) location.hash = hash; else route(); }
async function route() {
  const parts = location.hash.slice(1).split("/").map(decodeURIComponent);
  if (parts[0] === "node" && parts[1]) return showNode(parts[1]);
  if (parts[0] === "between" && parts[1] && parts[2]) return showBetween(parts[1], parts[2], parts[3] || "");
  showHome();
}
function remember(n) {
  state.history = [n, ...state.history.filter((x) => x.id !== n.id)].slice(0, 8);
  $("#crumbs").innerHTML = state.history.length ? `<span class="muted">Recent:</span>` + state.history.map((x) =>
    `<a href="#node/${enc(x.id)}" title="${esc(x.id)}"><span class="kind"><i style="background:${color(x.label)}"></i></span> ${esc(short(x.name, 34))}</a>`).join("") : "";
}

// ---------------------------------------------------------------------------- home
function showHome() {
  state.mode = "home";
  const m = state.meta;
  $("#left").innerHTML = `<h2>Explore OptimusKG</h2>
    <p class="hint">Search any node above. You will see every kind of relationship it has, grouped by the relation the source states, and can open each group, inspect the evidence on an edge, step to the neighbour, or compare two nodes.</p>
    <h3>Node kinds</h3>${(m?.node_kinds || []).map((k) => `<div class="group" data-kind="${k.label}"><span class="kind"><i style="background:${color(k.label)}"></i>${esc(k.kind)}</span><span class="cnt">${fmt(k.count)}</span></div>`).join("")}
    <h3>Try</h3>
    ${[["MONDO_0005148", "type 2 diabetes mellitus"], ["CHEMBL1431", "metformin"], ["ENSG00000141510", "TP53"], ["HP_0001873", "thrombocytopenia"]]
      .map(([id, n]) => `<div class="group" data-go="${id}"><span class="rel">${esc(n)}</span><span class="id cnt">${id}</span></div>`).join("")}
    <div class="actions"><button class="primary" data-cmp="MONDO_0005148|CHEMBL1431">Compare: type 2 diabetes ↔ metformin</button></div>`;
  $("#left").onclick = (e) => {
    const g = e.target.closest("[data-go]"); if (g) return go(`node/${g.dataset.go}`);
    const c = e.target.closest("[data-cmp]"); if (c) { const [a, b] = c.dataset.cmp.split("|"); return go(`between/${a}/${b}`); }
    const k = e.target.closest("[data-kind]"); if (k) { $("#kind").value = k.dataset.kind; $("#q").focus(); }
  };
  $("#right").innerHTML = `<h3>How to read it</h3>
    <p class="hint">• Each <b>coloured dot</b> is a node; its colour is its kind (legend bottom-left).</p>
    <p class="hint">• Around a node, each <b>box</b> is one relationship group, e.g. <i>INDICATION · Drug (397)</i>. Click a box to show its nodes.</p>
    <p class="hint">• Click a neighbour to see <b>the raw edge</b> (sources, trial phase, references, frequency…) in this panel.</p>
    <p class="hint">• <b>Compare</b> two nodes to see their direct edges and the nodes they share.</p>
    <p class="hint">Arrows follow the direction the source states; undirected edges have none.</p>`;
  $("#graphtitle").textContent = ""; drawEmpty("Search a node to start");
}

// ---------------------------------------------------------------------------- node view
async function showNode(id) {
  state.mode = "node"; state.selected = null; state.open = new Map();
  $("#left").innerHTML = `<div class="loading">Loading ${esc(id)}…</div>`;
  let d; try { d = await api(`/api/node/${enc(id)}`); } catch { return showHome(); }
  state.node = d.node; state.summary = d.summary; state.props = d.properties;
  remember(d.node);
  // open the largest non-gene group first if small enough, so something is visible straight away
  const first = d.summary.find((g) => g.other_label !== "GEN" && g.edges <= 400) || d.summary[0];
  if (first) await openGroup(first, false);
  renderNode();
  showNodeDetail();
}
const gkey = (g) => `${g.type}|${g.dir}|${g.other_label}`;
async function openGroup(g, rerender = true) {
  const k = gkey(g);
  if (state.open.has(k)) { state.open.delete(k); if (rerender) renderNode(); return; }
  state.open.set(k, { g, items: [], total: 0, offset: 0, q: "", loading: true });
  if (rerender) renderNode();
  await loadGroup(k, 0);
  if (rerender) renderNode();
}
async function loadGroup(k, offset) {
  const o = state.open.get(k); if (!o) return;
  const g = o.g;
  const r = await api(`/api/neighbors?id=${enc(state.node.id)}&type=${g.type}&dir=${g.dir}&other=${g.other_label}&offset=${offset}&limit=40${o.q ? "&q=" + enc(o.q) : ""}`).catch(() => null);
  if (!r || !state.open.has(k)) return;
  o.items = offset ? o.items.concat(r.items) : r.items; o.total = r.total; o.offset = offset; o.loading = false;
}
function renderNode() {
  const n = state.node;
  const groups = state.summary;
  $("#left").innerHTML = `
    <span class="kind"><i style="background:${color(n.label)}"></i>${esc(n.kind)}</span>
    <h2>${esc(n.name)}</h2><div class="id">${esc(n.id)}</div>
    <div class="actions"><button data-act="compare">Compare with another node…</button><button data-act="props">Node properties</button></div>
    <h3>Relationships (${fmt(n.degree)} edges)</h3>
    ${groups.length ? "" : `<div class="hint">This node has no edges.</div>`}
    ${groups.map((g) => { const k = gkey(g), o = state.open.get(k); return `
      <div class="group ${o ? "open" : ""}" data-g="${esc(k)}" title="${esc(g.edge_label)} · ${esc(DIR_TEXT[g.dir])}">
        <span class="kind"><i style="background:${color(g.other_label)}"></i></span>
        <span><span class="rel">${esc(g.relation)}</span> <span class="muted">· ${esc(g.other_kind)}</span><br><span class="dir">${esc(DIR_TEXT[g.dir])}</span></span>
        <span class="cnt">${fmt(g.nodes)}</span></div>
      ${o ? groupList(k, o) : ""}`; }).join("")}`;
  $("#left").onclick = onLeftClick; $("#left").oninput = onLeftInput;
  $("#graphtitle").innerHTML = `<b>${esc(n.name)}</b> <span class="muted">— click a box to show or hide that group · click a node for the edge evidence · double-click to open it</span>`;
  drawNode();
}
function groupList(k, o) {
  if (o.loading) return `<div class="list"><div class="loading">Loading…</div></div>`;
  return `<div class="list" data-list="${esc(k)}">
    ${o.total > 15 || o.q ? `<input data-filter="${esc(k)}" placeholder="Filter these ${fmt(o.g.nodes)}…" value="${esc(o.q)}">` : ""}
    ${o.items.map((x) => `<div class="row ${state.selected?.id === x.id ? "sel" : ""}" data-pick="${esc(x.id)}" data-k="${esc(k)}">
      <span>${esc(short(x.name, 40))}</span><span class="deg">${fmt(x.degree)}</span></div>`).join("") || `<div class="hint">No match.</div>`}
    ${o.items.length < o.total ? `<div class="more" data-more="${esc(k)}">Show more (${fmt(o.items.length)} of ${fmt(o.total)})</div>` : ""}</div>`;
}
let filterTimer;
function onLeftInput(e) {
  const f = e.target.closest("[data-filter]"); if (!f) return;
  const k = f.dataset.filter, o = state.open.get(k); if (!o) return;
  o.q = f.value; clearTimeout(filterTimer);
  filterTimer = setTimeout(async () => { await loadGroup(k, 0); renderNode(); const el = document.querySelector(`[data-filter="${CSS.escape(k)}"]`); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 250);
}
async function onLeftClick(e) {
  const a = e.target.closest("[data-act]");
  if (a?.dataset.act === "compare") { pickTarget = state.node.id; $("#q").placeholder = `Compare ${state.node.name} with…`; $("#q").focus(); toast("Search the second node"); return; }
  if (a?.dataset.act === "props") return showNodeDetail();
  const more = e.target.closest("[data-more]");
  if (more) { const o = state.open.get(more.dataset.more); await loadGroup(more.dataset.more, o.items.length); return renderNode(); }
  const p = e.target.closest("[data-pick]");
  if (p) { const o = state.open.get(p.dataset.k); const x = o?.items.find((i) => i.id === p.dataset.pick); if (x) selectNeighbor(x); return; }
  if (e.target.closest("input")) return;
  const g = e.target.closest("[data-g]");
  if (g) { const grp = state.summary.find((s) => gkey(s) === g.dataset.g); if (grp) openGroup(grp); }
}
async function selectNeighbor(x) {
  state.selected = x; renderNode();
  $("#right").innerHTML = `<div class="loading">Loading edge evidence…</div>`;
  const edges = await api(`/api/edges?ids=${x.edges.map((e) => e.eid).join(",")}`).catch(() => []);
  $("#right").innerHTML = `
    <span class="kind"><i style="background:${color(x.label)}"></i>${esc(x.kind)}</span>
    <h2>${esc(x.name)}</h2><div class="id">${esc(x.id)} · ${fmt(x.degree)} links</div>
    <div class="actions"><button class="primary" data-open="${esc(x.id)}">Open this node</button>
      <button data-cmp="${esc(state.node.id)}|${esc(x.id)}">Compare with ${esc(short(state.node.name, 22))}</button></div>
    <h3>${edges.length} edge${edges.length === 1 ? "" : "s"} between them (raw rows)</h3>
    ${edges.map(edgeCard).join("")}`;
  $("#right").onclick = rightClick;
}
function showNodeDetail() {
  const n = state.node;
  $("#right").innerHTML = `<span class="kind"><i style="background:${color(n.label)}"></i>${esc(n.kind)}</span>
    <h2>${esc(n.name)}</h2><div class="id">${esc(n.id)}</div>
    <h3>Node properties (raw)</h3>${state.props ? propsTable(state.props) : `<div class="hint">This id appears only on edges; the release has no node row for it.</div>`}`;
  $("#right").onclick = rightClick;
}
function rightClick(e) {
  const o = e.target.closest("[data-open]"); if (o) return go(`node/${enc(o.dataset.open)}`);
  const c = e.target.closest("[data-cmp]"); if (c) { const [a, b] = c.dataset.cmp.split("|"); return go(`between/${enc(a)}/${enc(b)}`); }
  const x = e.target.closest(".expand"); if (x) { const l = x.previousElementSibling; l.classList.toggle("open"); x.textContent = l.classList.contains("open") ? "show less" : "show all"; }
}

// ---------------------------------------------------------------------------- edge / property rendering
function edgeCard(e) {
  const p = e.properties || {};
  const asserted = (p.relation_assertions || []).map((a) => `${a.source}: ${a.relation}`);
  const flags = [];
  if (p.relation_conflict) flags.push(`<span class="pill red">sources conflict</span>`);
  if (p.qualifier_not) flags.push(`<span class="pill red">negated (NOT)</span>`);
  if (p.highest_clinical_trial_phase != null) flags.push(`<span class="pill">phase ${esc(p.highest_clinical_trial_phase)}</span>`);
  const dir = e.undirected ? "—" : "→";
  return `<div class="card"><div class="head"><span class="pill blue">${esc(e.relation)}</span><span class="pill">${esc(e.edge_label)}</span>${flags.join("")}</div>
    <div style="margin:6px 0 2px"><b>${esc(short(e.from.name || e.from.id, 34))}</b> ${dir} <b>${esc(short(e.to.name || e.to.id, 34))}</b></div>
    ${asserted.length ? `<div class="hint">Asserted by: ${esc(asserted.join(" · "))}</div>` : ""}
    ${propsTable(p, ["relation_assertions"])}
    <div class="id" style="margin-top:4px">edges.parquet row ${fmt(e.eid)}</div></div>`;
}
function propsTable(obj, skip = []) {
  const rows = Object.entries(obj || {}).filter(([k, v]) => !skip.includes(k) && v !== null && v !== "" && !(Array.isArray(v) && !v.length));
  if (!rows.length) return `<div class="hint">No properties.</div>`;
  return `<table class="props">${rows.map(([k, v]) => `<tr><td title="${esc(k)}">${esc(words(k))}</td><td>${valueHtml(v)}</td></tr>`).join("")}</table>`;
}
function valueHtml(v) {
  let s;
  if (Array.isArray(v)) s = v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(" · ");
  else if (typeof v === "object") s = Object.entries(v).map(([a, b]) => `${a}: ${Array.isArray(b) ? b.join(", ") : typeof b === "object" ? JSON.stringify(b) : b}`).join(" · ");
  else s = String(v);
  const linked = esc(s).replace(/\b(NCT\d{8})\b/g, `<a href="https://clinicaltrials.gov/study/$1" target="_blank" rel="noopener">$1</a>`)
                       .replace(/\bPMID:(\d+)\b/g, `<a href="https://pubmed.ncbi.nlm.nih.gov/$1/" target="_blank" rel="noopener">PMID:$1</a>`);
  return s.length > 220 ? `<div class="long">${linked}</div><span class="expand">show all</span>` : linked;
}

// ---------------------------------------------------------------------------- between view
async function showBetween(a, b, via) {
  state.mode = "between"; state.selected = null;
  $("#left").innerHTML = `<div class="loading">Comparing…</div>`;
  let d; try { d = await api(`/api/between?a=${enc(a)}&b=${enc(b)}&limit=40${via ? "&via=" + via : ""}`); } catch { return showHome(); }
  state.between = { ...d, via };
  remember(d.a); remember(d.b);
  const kinds = Object.entries(d.shared_by_kind);
  $("#left").innerHTML = `<h3>Comparing</h3>
    ${[d.a, d.b].map((n) => `<div class="group" data-open="${esc(n.id)}"><span class="kind"><i style="background:${color(n.label)}"></i></span><span><b>${esc(n.name)}</b><br><span class="id">${esc(n.id)} · ${esc(n.kind)}</span></span></div>`).join("")}
    <div class="actions"><button data-swap>Swap</button><button data-open="${esc(d.a.id)}">Open first</button><button data-open="${esc(d.b.id)}">Open second</button></div>
    <h3>Direct edges</h3>${d.direct.length ? d.direct.map((e) => `<div class="group" data-edge="${e.eid}"><span class="rel">${esc(e.relation)}</span><span class="muted">${esc(e.edge_label)}</span><span class="cnt">row ${fmt(e.eid)}</span></div>`).join("") : `<div class="hint">No direct edge in the release.</div>`}
    <h3>Shared neighbours (${fmt(d.shared_total)})</h3>
    <div class="group ${!via ? "open" : ""}" data-via=""><span class="rel">All kinds</span><span class="cnt">${fmt(d.shared_total)}</span></div>
    ${kinds.map(([k, n]) => { const [name, lab] = k.split("|"); return `<div class="group ${via === lab ? "open" : ""}" data-via="${lab}"><span class="kind"><i style="background:${color(lab)}"></i></span><span>${esc(name)}</span><span class="cnt">${fmt(n)}</span></div>`; }).join("")}
    <p class="hint">The graph shows up to 40 shared neighbours, least-connected first (the most specific links).</p>`;
  $("#left").onclick = (e) => {
    const o = e.target.closest("[data-open]"); if (o) return go(`node/${enc(o.dataset.open)}`);
    if (e.target.closest("[data-swap]")) return go(`between/${enc(d.b.id)}/${enc(d.a.id)}${via ? "/" + via : ""}`);
    const v = e.target.closest("[data-via]"); if (v) return go(`between/${enc(d.a.id)}/${enc(d.b.id)}${v.dataset.via ? "/" + v.dataset.via : ""}`);
    const ed = e.target.closest("[data-edge]"); if (ed) return betweenDirect();
  };
  $("#graphtitle").innerHTML = `<b>${esc(short(d.a.name, 40))}</b> ↔ <b>${esc(short(d.b.name, 40))}</b> <span class="muted">— click a middle node to see both of its edges</span>`;
  betweenDirect();
  drawBetween();
}
function betweenDirect() {
  const d = state.between;
  $("#right").innerHTML = `<h3>Direct edges between them</h3>${d.direct.length ? d.direct.map(edgeCard).join("") : `<div class="hint">The release has no edge directly between these two nodes. Shared neighbours (middle of the graph) show how they are connected indirectly.</div>`}`;
  $("#right").onclick = rightClick;
}
async function selectShared(x) {
  const d = state.between; state.selected = x; drawBetween();
  $("#right").innerHTML = `<div class="loading">Loading…</div>`;
  const [A, B] = await Promise.all([d.a.id, d.b.id].map((o) => api(`/api/pair?a=${enc(o)}&b=${enc(x.id)}`).catch(() => [])));
  if (state.selected?.id !== x.id) return;
  $("#right").innerHTML = `<span class="kind"><i style="background:${color(x.label)}"></i>${esc(x.kind)}</span>
    <h2>${esc(x.name)}</h2><div class="id">${esc(x.id)} · ${fmt(x.degree)} links</div>
    <div class="actions"><button class="primary" data-open="${esc(x.id)}">Open this node</button></div>
    <h3>Edge with ${esc(short(d.a.name, 30))}</h3>${A.map(edgeCard).join("") || `<div class="hint">—</div>`}
    <h3>Edge with ${esc(short(d.b.name, 30))}</h3>${B.map(edgeCard).join("") || `<div class="hint">—</div>`}`;
  $("#right").onclick = rightClick;
}

// ---------------------------------------------------------------------------- SVG drawing
const svg = $("#graph");
let view = { x: -600, y: -420, w: 1200, h: 840 }, fitBox = null;
const NS = "http://www.w3.org/2000/svg";
function el(tag, attrs, parent) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); (parent || svg).appendChild(e); return e; }
function setView(v) { view = v; svg.setAttribute("viewBox", `${v.x} ${v.y} ${v.w} ${v.h}`); }
function fit() { if (!fitBox) return; const r = svg.getBoundingClientRect(); const ar = (r.width || 1) / (r.height || 1);
  let { x, y, w, h } = fitBox; if (w / h < ar) { const nw = h * ar; x -= (nw - w) / 2; w = nw; } else { const nh = w / ar; y -= (nh - h) / 2; h = nh; } setView({ x, y, w, h }); }
function zoom(f, cx, cy) { const v = view; cx ??= v.x + v.w / 2; cy ??= v.y + v.h / 2; setView({ x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f, w: v.w * f, h: v.h * f }); }
function setupPanZoom() {
  let drag = null;
  svg.addEventListener("wheel", (e) => { e.preventDefault(); const r = svg.getBoundingClientRect();
    const cx = view.x + (e.clientX - r.left) / r.width * view.w, cy = view.y + (e.clientY - r.top) / r.height * view.h;
    zoom(e.deltaY > 0 ? 1.12 : 1 / 1.12, cx, cy); }, { passive: false });
  svg.addEventListener("mousedown", (e) => { if (e.target.closest(".node,.cluster")) return; drag = { x: e.clientX, y: e.clientY, v: { ...view } }; svg.classList.add("dragging"); });
  window.addEventListener("mousemove", (e) => { if (!drag) return; const r = svg.getBoundingClientRect();
    setView({ ...drag.v, x: drag.v.x - (e.clientX - drag.x) / r.width * drag.v.w, y: drag.v.y - (e.clientY - drag.y) / r.height * drag.v.h }); });
  window.addEventListener("mouseup", () => { drag = null; svg.classList.remove("dragging"); });
  $("#zin").onclick = () => zoom(1 / 1.25); $("#zout").onclick = () => zoom(1.25); $("#zfit").onclick = fit;
  window.addEventListener("resize", fit);
}
function clear() { while (svg.firstChild) svg.removeChild(svg.firstChild);
  const defs = el("defs", {}); const m = el("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
  el("path", { d: "M0,0 L10,5 L0,10 z", fill: "#8f9bb0" }, m); }
function drawEmpty(msg) { clear(); fitBox = { x: -300, y: -100, w: 600, h: 200 }; fit(); const t = el("text", { x: 0, y: 0, "text-anchor": "middle" }); t.textContent = msg; t.style.fontSize = "15px"; t.style.fill = "#8a94a6"; legend([]); }
function legend(labels) { $("#legend").innerHTML = [...new Set(labels)].map((l) => `<span><i style="background:${color(l)}"></i>${esc(state.meta?.node_kinds.find((k) => k.label === l)?.kind || l)}</span>`).join(""); }
function circle(x, y, r, n, cls, title, onClick, onDbl) {
  const c = el("circle", { cx: x, cy: y, r, class: "node" + (cls ? " " + cls : ""), fill: color(n.label) });
  const t = el("title", {}, c); t.textContent = `${n.name}\n${n.id} · ${n.kind ?? ""}${n.degree != null ? " · " + fmt(n.degree) + " links" : ""}`;
  if (onClick) c.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
  if (onDbl) c.addEventListener("dblclick", (e) => { e.stopPropagation(); onDbl(); });
  return c;
}
function label(x, y, text, anchor = "middle", cls = "") { const t = el("text", { x, y, "text-anchor": anchor, class: cls }); t.textContent = text; return t; }
function line(x1, y1, x2, y2, dir, cls = "edge") {   // dir: 0 none, 1 from (x1,y1) to (x2,y2), 2 reverse
  const a = { x1, y1, x2, y2, class: cls };
  if (dir === 1) a["marker-end"] = "url(#arrow)"; if (dir === 2) a["marker-start"] = "url(#arrow)";
  return el("line", a);
}
function shorten(x1, y1, x2, y2, r1, r2) { const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1; return [x1 + dx / L * r1, y1 + dy / L * r1, x2 - dx / L * r2, y2 - dy / L * r2]; }

function drawNode() {
  clear();
  const n = state.node, groups = state.summary.slice(0, 16);
  const labs = [n.label];
  const R1 = 210, R2 = 400;
  const sector = (2 * Math.PI) / Math.max(groups.length, 1);
  let maxR = 120;
  groups.forEach((g, i) => {
    const ang = -Math.PI / 2 + i * sector;
    const cx = Math.cos(ang) * R1, cy = Math.sin(ang) * R1;
    const k = gkey(g), o = state.open.get(k);
    const col = color(g.other_label); labs.push(g.other_label);
    // centre -> group box
    const [a1, b1, a2, b2] = shorten(0, 0, cx, cy, 26, 34);
    line(a1, b1, a2, b2, g.dir, "edge strong").style.stroke = col + "99";
    // group box
    const box = el("g", { class: "cluster", transform: `translate(${cx},${cy})` });
    const text1 = `${g.relation}`, text2 = `${fmt(g.nodes)} ${g.other_kind}${g.nodes === 1 ? "" : "s"}`;
    const w = Math.max(text1.length, text2.length) * 6.6 + 22;
    el("rect", { x: -w / 2, y: -19, width: w, height: 38, stroke: col }, box);
    const t1 = el("text", { x: 0, y: -3, "text-anchor": "middle", class: "ctext" }, box); t1.textContent = text1; t1.style.fill = col;
    const t2 = el("text", { x: 0, y: 12, "text-anchor": "middle" }, box); t2.textContent = (o ? "▾ " : "▸ ") + text2;
    const tt = el("title", {}, box); tt.textContent = `${g.edge_label} · ${g.relation} · ${DIR_TEXT[g.dir]}\nclick to ${o ? "hide" : "show"} these nodes`;
    box.addEventListener("click", (e) => { e.stopPropagation(); openGroup(g); });
    // expanded neighbours on an arc in this sector
    if (o && o.items.length) {
      const items = o.items.slice(0, 28);
      const span = Math.min(Math.max(items.length * 0.075, 0.35), Math.PI * 0.85);
      items.forEach((x, j) => {
        const t = items.length === 1 ? 0 : j / (items.length - 1) - 0.5;
        const rr = R2 + (j % 3) * 60;
        const nx = Math.cos(ang + t * span) * rr, ny = Math.sin(ang + t * span) * rr;
        const [p1, q1, p2, q2] = shorten(cx, cy, nx, ny, 22, 9);
        line(p1, q1, p2, q2, g.dir).style.stroke = col + "66";
        circle(nx, ny, 8, x, state.selected?.id === x.id ? "sel" : "", null, () => selectNeighbor(x), () => go(`node/${enc(x.id)}`));
        const anchor = Math.cos(ang + t * span) > 0.25 ? "start" : Math.cos(ang + t * span) < -0.25 ? "end" : "middle";
        label(nx + (anchor === "start" ? 12 : anchor === "end" ? -12 : 0), ny + (anchor === "middle" ? 21 : 4), short(x.name, 24), anchor);
        maxR = Math.max(maxR, rr + 170);
      });
      if (o.items.length < o.total) label(Math.cos(ang) * (R2 + 150), Math.sin(ang) * (R2 + 150), `+${fmt(o.total - Math.min(28, o.items.length))} more (list on the left)`, "middle", "elabel");
    }
    maxR = Math.max(maxR, R1 + 120);
  });
  const c = el("g", { class: "center" });
  circle(0, 0, 24, n, "", null, () => showNodeDetail());
  const ct = label(0, 44, short(n.name, 40)); c.appendChild(ct);
  if (state.summary.length > 16) label(0, maxR - 60, `${state.summary.length - 16} smaller groups are listed on the left only`, "middle", "elabel");
  fitBox = { x: -maxR, y: -maxR, w: 2 * maxR, h: 2 * maxR }; fit(); legend(labs);
}
function drawBetween() {
  clear();
  const d = state.between, A = { x: -340, y: 0 }, B = { x: 340, y: 0 };
  const items = d.shared.slice(0, 40), labs = [d.a.label, d.b.label];
  const H = Math.max((items.length - 1) * 24, 0);
  const top = -H / 2;
  // direct edges as arcs above the column of shared neighbours
  d.direct.forEach((e, i) => {
    const peak = top - 70 - i * 34, ctrl = 2 * peak;   // quadratic: apex sits at half the control height
    const p = el("path", { d: `M${A.x},${A.y - 24} Q0,${ctrl} ${B.x},${B.y - 24}`, class: "edge strong" });
    p.style.stroke = "#2f5fd0";
    if (!e.undirected) p.setAttribute(e.from.id === d.a.id ? "marker-end" : "marker-start", "url(#arrow)");
    const t = label(0, (A.y - 24 + ctrl) / 2 - 8, `direct: ${e.relation}${e.properties?.highest_clinical_trial_phase != null ? " · phase " + e.properties.highest_clinical_trial_phase : ""}`, "middle", "ctext");
    t.style.fill = "#2f5fd0";
  });
  items.forEach((x, j) => {
    const y = top + j * 24;
    labs.push(x.label);
    const sel = state.selected?.id === x.id;
    const la = line(...shorten(A.x, A.y, 0, y, 26, 8), 0); la.style.stroke = sel ? "#f0a500" : "#c7cfdb";
    const lb = line(...shorten(0, y, B.x, B.y, 8, 26), 0); lb.style.stroke = sel ? "#f0a500" : "#c7cfdb";
    circle(0, y, 7, x, sel ? "sel" : "", null, () => selectShared(x), () => go(`node/${enc(x.id)}`));
    label(12, y + 4, short(x.name, 30), "start");
    label(-12, y + 4, short(x.to_a.map((e) => e.relation).join(", "), 26), "end", "elabel");
  });
  circle(A.x, A.y, 24, d.a, "", null, () => go(`node/${enc(d.a.id)}`));
  label(A.x, A.y + 44, short(d.a.name, 34)).style.fontWeight = "700";
  circle(B.x, B.y, 24, d.b, "", null, () => go(`node/${enc(d.b.id)}`));
  label(B.x, B.y + 44, short(d.b.name, 34)).style.fontWeight = "700";
  if (!items.length && !d.direct.length) label(0, 0, "No direct edge and no shared neighbour", "middle", "elabel");
  const y0 = Math.min(top - 24, (A.y - 24 + 2 * (top - 70 - (d.direct.length - 1) * 34)) / 2 - 30, -80);
  const y1 = Math.max(top + H + 30, 80);
  fitBox = { x: -470, y: y0, w: 940, h: y1 - y0 }; fit(); legend(labs);
}

// ---------------------------------------------------------------------------- start
(async function start() {
  setupSearch(); setupPanZoom();
  try {
    state.meta = await api("/api/meta");
    $("#meta").textContent = `· ${fmt(state.meta.nodes)} nodes · ${fmt(state.meta.edges)} edges · read-only`;
    $("#kind").innerHTML = `<option value="">All kinds</option>` + state.meta.node_kinds.map((k) => `<option value="${k.label}">${esc(k.kind)}</option>`).join("");
  } catch { /* toast already shown */ }
  window.addEventListener("hashchange", route);
  route();
})();
