/*
 * Visualizador: páginas empilhadas, zoom e desenho.
 *
 * Cada página tem uma imagem de base (resolução fixa, feita uma vez) e, quando o zoom pede
 * mais nitidez, uma imagem de detalhe que cobre só a parte visível. Assim uma prancha A0
 * pode ser ampliada à vontade sem estourar a memória. Os objetos (texto, imagem, marcações)
 * são desenhados à parte, por cima, para poderem ser movidos sem redesenhar a página.
 */

const BASE = 96 / 72;            // pixels de tela por ponto, a 100%
const PAD = 24, GAP = 22;        // precisam bater com o CSS de #pages
const MIN_ZOOM = 0.04, MAX_ZOOM = 64;
const MAX_DETAIL_PX = 14e6;
const SVGNS = "http://www.w3.org/2000/svg";
const dprNow = () => clamp(window.devicePixelRatio || 1, 1, 3);

const View = {
  zoom: 1,
  page: 0,
  tops: [],
  reqs: new Set(),
  S() { return BASE * this.zoom; },
};
let PV = [];                     // estado de cada página na tela

function setAt(node, x, y, w, h) {
  const s = node.style;
  s.setProperty("--x", x); s.setProperty("--y", y);
  if (w != null) { s.setProperty("--bw", w); s.setProperty("--bh", h); }
}
function paint(canvas, r) {
  canvas.width = r.w; canvas.height = r.h;
  canvas.getContext("2d").putImageData(new ImageData(r.pixels, r.w, r.h), 0, 0);
}
function renderReq(kind, a, pri) {
  const r = Engine.render(kind, a, pri);
  View.reqs.add(r.id);
  r.promise.then(() => View.reqs.delete(r.id), () => View.reqs.delete(r.id));
  return r;
}

// ------------------------------------------------------------------ montagem

function viewLayout() {
  const S = View.S();
  let y = PAD;
  View.tops = Doc.pages.map((p) => { const t = y; y += p.h * S + GAP; return t; });
}

/** Monta a pilha de páginas. `keep` = { page, fx, fy } mantém a posição de leitura. */
function viewBuild(keep) {
  Engine.cancel([...View.reqs]); View.reqs.clear();
  const pages = $("pages"), frag = document.createDocumentFragment();
  pages.textContent = "";
  PV = Doc.pages.map((p, i) => {
    const node = el("div", { class: "pg", "data-p": i }, [el("span", { class: "pg-n", text: String(i + 1) })]);
    node.style.setProperty("--w", p.w); node.style.setProperty("--h", p.h);
    frag.append(node);
    return { i, el: node, near: false, base: null, baseRev: -1, baseK: 0, detail: null, detailReq: 0, objs: new Map(), objList: [], objsEl: null, ov: null, sel: null, g: null };
  });
  pages.append(frag);
  pages.style.setProperty("--s", View.S());
  viewLayout();
  const v = $("viewer");
  if (keep && keep.page < Doc.count) {
    const p = Doc.pages[keep.page];
    v.scrollTop = View.tops[keep.page] + keep.fy * p.h * View.S() - v.clientHeight * 0.3;
  } else { v.scrollTop = 0; v.scrollLeft = 0; }
  View.page = clamp(View.page, 0, Math.max(0, Doc.count - 1));
  viewTick(true);
}

/** Posição de leitura atual, para restaurar depois de remontar. */
function viewAnchor() {
  if (!Doc.count) return null;
  const v = $("viewer"), S = View.S(), i = View.page, p = Doc.pages[i];
  if (!p) return null;
  return { page: i, fy: clamp((v.scrollTop + v.clientHeight * 0.3 - View.tops[i]) / (p.h * S), 0, 1) };
}

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVGNS, tag);
  if (attrs) for (const k of Object.keys(attrs)) e.setAttribute(k, attrs[k]);
  return e;
}

function activate(st) {
  if (st.near) return;
  st.near = true;
  const p = Doc.pages[st.i];
  st.base = el("canvas", { class: "base" });
  st.objsEl = el("div", { class: "objs" });
  st.ov = svgEl("svg", { class: "ov", viewBox: `0 0 ${p.w} ${p.h}`, preserveAspectRatio: "none" });
  st.g = {};
  for (const name of ["hits", "marks", "pick", "hover", "tool"]) { st.g[name] = svgEl("g"); st.ov.append(st.g[name]); }
  st.sel = el("div", { class: "sel" });
  st.el.append(st.base, st.objsEl, st.ov, st.sel);
  st.baseRev = -1; st.detail = null;
  requestBase(st);
  loadObjects(st);
  bus.emit("page:show", st.i);
}

function release(st) {
  if (!st.near) return;
  st.near = false;
  if (st.detailReq) Engine.cancel([st.detailReq]);
  for (const node of [st.base, st.objsEl, st.ov, st.sel, st.detail && st.detail.canvas]) if (node) node.remove();
  if (st.base) { st.base.width = 0; st.base.height = 0; }
  st.base = st.objsEl = st.ov = st.sel = st.g = st.detail = null;
  st.objs.clear(); st.objList = []; st.baseRev = -1; st.detailReq = 0;
  bus.emit("page:hide", st.i);
}

function visibleRange() {
  const v = $("viewer"), top = v.scrollTop, bot = top + v.clientHeight, S = View.S(), n = Doc.count;
  if (!n) return [0, -1];
  let lo = 0, hi = n - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (View.tops[m] + Doc.pages[m].h * S < top) lo = m + 1; else hi = m; }
  let b = lo;
  while (b + 1 < n && View.tops[b + 1] < bot) b++;
  return [lo, b];
}

let tickQueued = false;
function viewTickSoon() { if (!tickQueued) { tickQueued = true; requestAnimationFrame(() => { tickQueued = false; viewTick(); }); } }

/** Ativa as páginas perto da área visível, solta as distantes e atualiza a página atual. */
function viewTick(force) {
  if (!Doc.open || !PV.length) return;
  const [a, b] = visibleRange();
  for (let i = Math.max(0, a - 1); i <= Math.min(Doc.count - 1, b + 1); i++) activate(PV[i]);
  for (const st of PV) if (st.near && (st.i < a - 3 || st.i > b + 3)) release(st);
  const v = $("viewer"), mid = v.scrollTop + v.clientHeight * 0.35, S = View.S();
  let cur = a;
  for (let i = a; i <= b; i++) if (View.tops[i] <= mid) cur = i;
  if (cur !== View.page || force) { View.page = cur; bus.emit("view:page", cur); }
  scheduleDetail();
  bus.emit("view:scroll");
}

// ------------------------------------------------------------------ desenho da página

function baseScale(p) { return clamp(1600 / Math.max(p.w, p.h), 0.2, 3); }

function requestBase(st) {
  const i = st.i, p = Doc.pages[i], k = baseScale(p), ep = Doc.epoch, rev = Doc.rev[i];
  const r = renderReq("region", { page: i, k, x: 0, y: 0, w: Math.ceil(p.w * k), h: Math.ceil(p.h * k) }, 10 + Math.abs(i - View.page));
  r.promise.then((res) => {
    if (!res || ep !== Doc.epoch || !st.near || rev !== Doc.rev[i]) return;
    paint(st.base, res);
    st.baseRev = rev; st.baseK = k;
    updateDetail(st);
  }).catch(() => {});
}

function dropDetail(st) { if (st.detail) { st.detail.canvas.remove(); st.detail = null; } }

/** Garante a imagem de detalhe da parte visível da página, se o zoom pedir. */
function updateDetail(st) {
  if (!st.near) return;
  const i = st.i, p = Doc.pages[i], dpr = dprNow(), need = View.S() * dpr, rev = Doc.rev[i];
  if (need <= baseScale(p) * 1.04) { dropDetail(st); return; }
  const vr = $("viewer").getBoundingClientRect(), pr = st.el.getBoundingClientRect();
  const x0 = Math.max(0, vr.left - pr.left), y0 = Math.max(0, vr.top - pr.top);
  const x1 = Math.min(pr.width, vr.right - pr.left), y1 = Math.min(pr.height, vr.bottom - pr.top);
  if (x1 <= x0 || y1 <= y0) return;                    // fora da tela: fica como está
  const d = st.detail;
  if (d && d.rev === rev && Math.abs(d.k - need) < need * 0.002 &&
      d.x <= x0 * dpr + 1 && d.y <= y0 * dpr + 1 && d.x + d.w >= x1 * dpr - 1 && d.y + d.h >= y1 * dpr - 1) return;
  // margem em volta, para rolar um pouco sem redesenhar; reduzida se passar do limite de memória
  let mx = vr.width * 0.5, my = vr.height * 0.5, rx0, ry0, rx1, ry1;
  for (;;) {
    rx0 = Math.max(0, x0 - mx); ry0 = Math.max(0, y0 - my); rx1 = Math.min(pr.width, x1 + mx); ry1 = Math.min(pr.height, y1 + my);
    if ((rx1 - rx0) * (ry1 - ry0) * dpr * dpr <= MAX_DETAIL_PX || mx < 8) break;
    mx *= 0.6; my *= 0.6;
  }
  const X = Math.floor(rx0 * dpr), Y = Math.floor(ry0 * dpr);
  const W = Math.min(Math.ceil(p.w * need), Math.ceil(rx1 * dpr)) - X, H = Math.min(Math.ceil(p.h * need), Math.ceil(ry1 * dpr)) - Y;
  if (W < 1 || H < 1) return;
  if (st.detailReq) Engine.cancel([st.detailReq]);
  const ep = Doc.epoch;
  const r = renderReq("region", { page: i, k: need, x: X, y: Y, w: W, h: H }, Math.abs(i - View.page));
  st.detailReq = r.id;
  r.promise.then((res) => {
    if (st.detailReq === r.id) st.detailReq = 0;
    if (!res || ep !== Doc.epoch || !st.near || rev !== Doc.rev[i]) return;
    const canvas = el("canvas", { class: "detail at" });
    paint(canvas, res);
    setAt(canvas, res.x / res.k, res.y / res.k, res.w / res.k, res.h / res.k);
    const old = st.detail;
    st.base.after(canvas);
    if (old) old.canvas.remove();
    st.detail = { canvas, k: res.k, x: res.x, y: res.y, w: res.w, h: res.h, rev };
    // se o zoom mudou enquanto desenhava, tenta de novo
    if (Math.abs(View.S() * dprNow() - res.k) > res.k * 0.002) scheduleDetail();
  }).catch(() => { if (st.detailReq === r.id) st.detailReq = 0; });
}

const scheduleDetail = debounce(() => {
  if (!Doc.open) return;
  const need = Math.min(View.S() * dprNow(), 16);
  for (const st of PV) {
    if (!st.near) continue;
    updateDetail(st);
    for (const o of st.objs.values()) if (o.k && (need > o.k * 1.45 || need < o.k / 3)) renderObj(st, o);
  }
}, 110);

// ------------------------------------------------------------------ objetos

const objSig = (d) => JSON.stringify([d.type, d.bounds.map((v) => Math.round(v * 100)), d.props || d.contents || 0, d.line || 0, d.quads ? d.quads.length : 0]);

function renderObj(st, o) {
  const ep = Doc.epoch, sig = o.sig;
  const r = renderReq("object", { page: st.i, id: o.d.id, k: Math.min(View.S() * dprNow(), 16), maxPixels: 6e6 }, 3);
  r.promise.then((res) => {
    if (!res || ep !== Doc.epoch || !st.near || o.sig !== sig || st.objs.get(o.d.id) !== o) return;
    paint(o.canvas, res);
    o.k = res.k;
    setAt(o.canvas, res.x / res.k, res.y / res.k, res.w / res.k, res.h / res.k);
    o.canvas.style.transform = ""; o.canvas.style.transformOrigin = ""; o.canvas.style.visibility = "";
  }).catch(() => {});
}

/** Busca a lista de objetos da página e desenha só os que mudaram. */
async function loadObjects(st) {
  const ep = Doc.epoch, rev = Doc.rev[st.i];
  let list;
  try { list = await Engine.call("objects", st.i); } catch (e) { return; }
  if (ep !== Doc.epoch || !st.near || rev !== Doc.rev[st.i]) return;
  st.objList = list;
  const seen = new Set();
  for (const d of list) {
    seen.add(d.id);
    let o = st.objs.get(d.id);
    if (!o) { o = { canvas: el("canvas", { class: "obj at" + (d.type === "Highlight" ? " hl" : "") }), sig: "", k: 0, d }; st.objs.set(d.id, o); }
    o.d = d;
    const sig = objSig(d);
    if (o.sig !== sig) { o.sig = sig; renderObj(st, o); }
    st.objsEl.append(o.canvas);
  }
  for (const [id, o] of st.objs) if (!seen.has(id)) { o.canvas.remove(); st.objs.delete(id); }
  bus.emit("objects:loaded", st.i);
}

bus.on("doc:pages", (pages) => {
  for (const i of pages) {
    const st = PV[i];
    if (!st || !st.near) continue;
    updateDetail(st);
    requestBase(st);
    loadObjects(st);
  }
});

// ------------------------------------------------------------------ coordenadas

/** Ponto da tela → ponto da página `i`, em pt (pode cair fora da página). */
function pagePoint(i, clientX, clientY) {
  const r = PV[i].el.getBoundingClientRect(), S = View.S();
  return [(clientX - r.left) / S, (clientY - r.top) / S];
}
/** Página sob o ponto da tela (a mais próxima na vertical, se estiver num vão). */
function pageAt(clientX, clientY) {
  const v = $("viewer"), vr = v.getBoundingClientRect(), y = clientY - vr.top + v.scrollTop, S = View.S(), n = Doc.count;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (View.tops[m] + Doc.pages[m].h * S + GAP / 2 < y) lo = m + 1; else hi = m; }
  const pt = pagePoint(lo, clientX, clientY), p = Doc.pages[lo];
  return { page: lo, x: pt[0], y: pt[1], inside: pt[0] >= 0 && pt[1] >= 0 && pt[0] <= p.w && pt[1] <= p.h };
}
/** Retângulo da página (pt) → retângulo na tela. */
function clientRect(i, rect) {
  const r = PV[i].el.getBoundingClientRect(), S = View.S();
  return { left: r.left + rect[0] * S, top: r.top + rect[1] * S, right: r.left + rect[2] * S, bottom: r.top + rect[3] * S };
}

// ------------------------------------------------------------------ zoom e navegação

function setZoom(z, cx, cy) {
  if (!Doc.open) return;
  z = clamp(z, MIN_ZOOM, MAX_ZOOM);
  const v = $("viewer"), vr = v.getBoundingClientRect();
  if (cx == null) { cx = vr.left + v.clientWidth / 2; cy = vr.top + v.clientHeight / 2; }
  const a = pageAt(cx, cy);
  View.zoom = z;
  $("pages").style.setProperty("--s", View.S());
  viewLayout();
  const pr = PV[a.page].el.getBoundingClientRect(), S = View.S();
  v.scrollLeft += pr.left + a.x * S - cx;
  v.scrollTop += pr.top + a.y * S - cy;
  prefs.set("zoomMode", "free");
  bus.emit("view:zoom");
  viewTick();
}
function fitWidthZoom() {
  const v = $("viewer"), w = Math.max(...Doc.pages.map((p) => p.w));
  return clamp((v.clientWidth - 2 * PAD - 2) / (w * BASE), MIN_ZOOM, MAX_ZOOM);
}
function fitPageZoom() {
  const v = $("viewer"), p = Doc.pages[View.page] || Doc.pages[0];
  return clamp(Math.min((v.clientWidth - 2 * PAD - 2) / (p.w * BASE), (v.clientHeight - 2 * PAD) / (p.h * BASE)), MIN_ZOOM, MAX_ZOOM);
}
function zoomFit(mode) {
  if (!Doc.open) return;
  const i = View.page;
  setZoom(mode === "page" ? fitPageZoom() : fitWidthZoom());
  goToPage(i);
}
function goToPage(i) {
  if (!Doc.open) return;
  i = clamp(i, 0, Doc.count - 1);
  $("viewer").scrollTop = View.tops[i] - 14;
  viewTick();
}
/** Rola até o retângulo (pt) ficar visível. */
function revealRect(i, rect) {
  const v = $("viewer"), S = View.S();
  if (!PV[i]) return;
  const top = View.tops[i] + rect[1] * S, bottom = View.tops[i] + rect[3] * S;
  if (top < v.scrollTop + 60 || bottom > v.scrollTop + v.clientHeight - 80) v.scrollTop = top - v.clientHeight / 3;
  const pr = PV[i].el.getBoundingClientRect(), vr = v.getBoundingClientRect();
  const left = pr.left + rect[0] * S, right = pr.left + rect[2] * S;
  if (left < vr.left + 20 || right > vr.left + v.clientWidth - 20) v.scrollLeft += left - (vr.left + v.clientWidth / 3);
  viewTick();
}

bus.on("doc:open", () => {
  const rv = Doc.restoreView;            // ao voltar para uma aba: o mesmo zoom e o mesmo lugar
  View.page = rv ? clamp(rv.page, 0, Doc.count - 1) : 0;
  viewBuild(null);
  View.zoom = rv ? rv.zoom : Math.min(fitWidthZoom(), 1.5);
  $("pages").style.setProperty("--s", View.S());
  viewLayout();
  const v = $("viewer");
  if (rv) { v.scrollLeft = rv.sl; v.scrollTop = rv.st; } else { v.scrollLeft = 0; v.scrollTop = 0; }
  bus.emit("view:zoom");
  viewTick(true);
});
bus.on("doc:struct", () => { const keep = viewAnchor(); viewBuild(keep); bus.emit("view:zoom"); });
bus.on("doc:close", () => { Engine.cancel([...View.reqs]); View.reqs.clear(); $("pages").textContent = ""; PV = []; });

function viewInit() {
  const v = $("viewer");
  v.addEventListener("scroll", viewTickSoon, { passive: true });
  new ResizeObserver(() => viewTickSoon()).observe(v);
  v.addEventListener("wheel", (e) => {
    if (!(e.ctrlKey || e.metaKey) || !Doc.open) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    setZoom(View.zoom * Math.exp(-clamp(dy, -240, 240) * 0.0022), e.clientX, e.clientY);
  }, { passive: false });
}
