/*
 * Camadas por cima da página: palavras (para apontar texto), marcas, seleção de objetos,
 * barra flutuante e o editor de texto no lugar.
 */

// ------------------------------------------------------------------ geometria de quads (ul, ur, ll, lr)

const quadPoly = (q) => `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[6]},${q[7]} ${q[4]},${q[5]}`;
const quadRect = (q) => [Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]), Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])];
const rectQuad = (r) => [r[0], r[1], r[2], r[1], r[0], r[3], r[2], r[3]];
function ptInQuad(x, y, q, tol) {
  const ux = q[2] - q[0], uy = q[3] - q[1], vx = q[4] - q[0], vy = q[5] - q[1], det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-9) return false;
  const px = x - q[0], py = y - q[1], s = (px * vy - py * vx) / det, t = (ux * py - uy * px) / det;
  const ts = tol / (Math.hypot(ux, uy) || 1), tt = tol / (Math.hypot(vx, vy) || 1);
  return s >= -ts && s <= 1 + ts && t >= -tt && t <= 1 + tt;
}
const quadAngleDeg = (q) => Math.atan2(-(q[3] - q[1]), q[2] - q[0]) * 180 / Math.PI;
const normR = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
const rectsTouch = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

// ------------------------------------------------------------------ palavras da página

const Words = {
  cache: new Map(),       // página -> { rev, words, fonts, grid } | { rev, loading }
  CELL: 56,

  /** Devolve as palavras já carregadas (ou null, disparando o carregamento). */
  get(i) {
    const c = this.cache.get(i);
    if (c && c.rev === Doc.rev[i] && c.words) return c;
    if (!c || c.rev !== Doc.rev[i]) this.load(i);
    return null;
  },
  async load(i) {
    const rev = Doc.rev[i], ep = Doc.epoch;
    const entry = { rev, loading: true };
    this.cache.set(i, entry);
    try {
      const r = await Engine.call("words", i);
      if (ep !== Doc.epoch || rev !== Doc.rev[i] || this.cache.get(i) !== entry) return null;
      entry.words = r.words; entry.fonts = r.fonts; entry.grid = this.index(r.words); entry.loading = false;
      // guarda poucas páginas na memória
      while (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value);
      bus.emit("words:loaded", i);
      return entry;
    } catch (e) { this.cache.delete(i); return null; }
  },
  index(words) {
    const grid = new Map(), C = this.CELL;
    words.forEach((w, n) => {
      const r = quadRect(w.q);
      for (let cx = Math.floor(r[0] / C); cx <= Math.floor(r[2] / C); cx++)
        for (let cy = Math.floor(r[1] / C); cy <= Math.floor(r[3] / C); cy++) {
          const key = cx + "," + cy;
          let a = grid.get(key); if (!a) grid.set(key, a = []);
          a.push(n);
        }
    });
    return grid;
  },
  /** Índice da palavra sob o ponto (pt), ou -1. */
  at(i, x, y, tol) {
    const c = this.get(i);
    if (!c) return -1;
    const cell = c.grid.get(Math.floor(x / this.CELL) + "," + Math.floor(y / this.CELL));
    if (!cell) return -1;
    for (const n of cell) if (ptInQuad(x, y, c.words[n].q, tol == null ? 1 : tol)) return n;
    return -1;
  },
  /** Palavras cujo centro cai dentro do retângulo. */
  inRect(i, rect) {
    const c = this.get(i), out = [];
    if (!c) return out;
    c.words.forEach((w, n) => {
      const cx = (w.q[0] + w.q[2] + w.q[4] + w.q[6]) / 4, cy = (w.q[1] + w.q[3] + w.q[5] + w.q[7]) / 4;
      if (cx >= rect[0] && cx <= rect[2] && cy >= rect[1] && cy <= rect[3]) out.push(n);
    });
    return out;
  },
  clear() { this.cache.clear(); },
};
bus.on("doc:pages", (pages) => { for (const i of pages) Words.cache.delete(i); });
bus.on("doc:struct", () => Words.clear());
bus.on("doc:open", () => Words.clear());
bus.on("doc:close", () => Words.clear());

// ------------------------------------------------------------------ desenho nas camadas SVG

function ovSet(i, group, html) { const st = PV[i]; if (st && st.near) st.g[group].innerHTML = html; }
function ovClear(group) { for (const st of PV) if (st.near && st.g[group].firstChild) st.g[group].innerHTML = ""; }
const svgRect = (r, cls) => `<rect class="${cls}" x="${r[0]}" y="${r[1]}" width="${Math.max(0, r[2] - r[0])}" height="${Math.max(0, r[3] - r[1])}"/>`;
const svgQuad = (q, cls) => `<polygon class="${cls}" points="${quadPoly(q)}"/>`;

// ------------------------------------------------------------------ seleção de objetos

let Sel = null;        // { page, id }

function selObj() {
  const st = Sel && PV[Sel.page];
  return st && st.near ? (st.objList.find((o) => o.id === Sel.id) || null) : null;
}
function objFrame(o) { return (o.kind === "rect" || o.kind === "cloud") && o.rect ? o.rect : o.bounds; }

function gripsFor(o) {
  if (!o.ours) return [];
  const k = o.kind;
  if (k === "arrow" && o.line) return [{ h: "a", x: o.line[0][0], y: o.line[0][1] }, { h: "b", x: o.line[1][0], y: o.line[1][1] }];
  if (k === "highlight") return [];
  if ((k === "text" || k === "note") && o.props && o.props.angle) return [];
  const [x0, y0, x1, y1] = objFrame(o), mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  const g = [{ h: "nw", x: x0, y: y0 }, { h: "ne", x: x1, y: y0 }, { h: "se", x: x1, y: y1 }, { h: "sw", x: x0, y: y1 }];
  if (k === "rect" || k === "cloud") g.push({ h: "n", x: mx, y: y0 }, { h: "e", x: x1, y: my }, { h: "s", x: mx, y: y1 }, { h: "w", x: x0, y: my });
  if (k === "note") g.push({ h: "e", x: x1, y: my }, { h: "w", x: x0, y: my });
  return g;
}

function selClearDom() { for (const st of PV) if (st.near) for (const n of $$(".selbox,.grip,.ghost-box", st.sel)) n.remove(); }

function selDraw() {
  selClearDom();
  const o = selObj();
  if (!o) { if (FB.mode === "sel") fbHide(); return; }
  const st = PV[Sel.page];
  if (!(o.kind === "arrow" && o.line)) {
    const f = objFrame(o), box = el("div", { class: "selbox at" + (o.ours ? "" : " foreign") });
    setAt(box, f[0], f[1], f[2] - f[0], f[3] - f[1]);
    st.sel.append(box);
  }
  for (const g of gripsFor(o)) { const n = el("div", { class: "grip", "data-h": g.h }); setAt(n, g.x, g.y); st.sel.append(n); }
  fbForSelection(o);
}

function select(page, id) {
  Sel = id == null ? null : { page, id };
  selDraw();
}
bus.on("objects:loaded", (i) => { if (Sel && Sel.page === i) { if (!selObj()) Sel = null; selDraw(); } });
bus.on("page:show", (i) => { if (Sel && Sel.page === i) selDraw(); });
bus.on("doc:struct", () => { Sel = null; fbHide(); });
bus.on("doc:open", () => { Sel = null; fbHide(); });

function distToSeg(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1) : 0;
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}

/** Objeto mais acima sob o ponto (pt), ou null. */
function objectAt(i, x, y) {
  const st = PV[i];
  if (!st || !st.near) return null;
  const t = 5 / View.S();
  for (let n = st.objList.length - 1; n >= 0; n--) {
    const o = st.objList[n], b = o.bounds;
    if (x < b[0] - t || x > b[2] + t || y < b[1] - t || y > b[3] + t) continue;
    if (o.kind === "arrow" && o.line) { if (distToSeg(x, y, o.line[0], o.line[1]) <= Math.max(t, (o.props.width || 1) * 0.8)) return o; continue; }
    if (o.strokes && o.strokes.length) {
      const tw = Math.max(t, ((o.props && o.props.width) || (o.ours ? 1 : 2)) / 2 + 2 / View.S());
      let hit = false;
      for (const s of o.strokes) {
        if (s.length === 1 && Math.hypot(x - s[0][0], y - s[0][1]) <= tw) { hit = true; break; }
        for (let k = 1; k < s.length && !hit; k++) if (distToSeg(x, y, s[k - 1], s[k]) <= tw) hit = true;
        if (hit) break;
      }
      if (hit || (Sel && Sel.page === i && Sel.id === o.id)) return o;
      continue;
    }
    if (o.kind === "rect" || o.kind === "cloud") {
      const f = objFrame(o), w = Math.max(t, (o.props.width || 1) + (o.kind === "cloud" ? 5 : 0));
      const inner = x > f[0] + w && x < f[2] - w && y > f[1] + w && y < f[3] - w;
      if (!inner || (Sel && Sel.page === i && Sel.id === o.id)) return o;
      continue;
    }
    if (o.quads && o.quads.length) { if (o.quads.some((q) => ptInQuad(x, y, q, t))) return o; continue; }
    return o;
  }
  return null;
}

/** "Grip" da seleção sob o ponto, ou null. */
function gripAt(i, x, y) {
  if (!Sel || Sel.page !== i) return null;
  const o = selObj();
  if (!o) return null;
  const t = 7 / View.S();
  for (const g of gripsFor(o)) if (Math.abs(x - g.x) <= t && Math.abs(y - g.y) <= t) return g.h;
  return null;
}

// ------------------------------------------------------------------ barra flutuante

const FB = { mode: null, anchor: null };

function fbHide() { $("floatbar").hidden = true; FB.mode = null; FB.anchor = null; }

/** Mostra a barra com os nós dados, presa a um retângulo de tela calculado por `anchor()`. */
function fbShow(mode, nodes, anchor) {
  const fb = $("floatbar");
  fb.textContent = "";
  for (const n of nodes) if (n) fb.append(n);
  fb.hidden = false;
  FB.mode = mode; FB.anchor = anchor;
  fbPlace();
}
function fbPlace() {
  if (!FB.anchor) return;
  const fb = $("floatbar"), a = FB.anchor();
  if (!a) { fb.style.visibility = "hidden"; return; }
  const sr = $("stage").getBoundingClientRect(), w = fb.offsetWidth, h = fb.offsetHeight;
  let left = (a.left + a.right) / 2 - w / 2 - sr.left;
  left = clamp(left, 10, Math.max(10, $("viewer").clientWidth - w - 10));
  let top = a.top - sr.top - h - 12;
  if (top < 8) top = a.bottom - sr.top + 12;
  top = clamp(top, 8, Math.max(8, $("viewer").clientHeight - h - 8));
  fb.style.left = left + "px"; fb.style.top = top + "px"; fb.style.visibility = "";
}
bus.on("view:scroll", () => { if (FB.anchor) fbPlace(); });

function fbBtn(opt) {
  const b = el("button", { class: "fb-btn" + (opt.cls ? " " + opt.cls : ""), title: opt.title || "", onclick: opt.onClick }, [opt.icon ? ic(opt.icon, 18) : null, opt.label ? el("span", { text: opt.label }) : null]);
  // não tira o foco do editor de texto ao clicar na barra
  b.addEventListener("mousedown", (e) => e.preventDefault());
  return b;
}
const fbSep = () => el("span", { class: "fb-sep" });
function fbSwatches(palette, current, onPick) {
  return palette.map((p) => {
    const b = fbBtn({ cls: "swb" + (sameColor(p.c, current) ? " on" : ""), title: p.name, onClick: () => onPick(p.c) });
    const s = el("span", { class: "fb-sw" }); s.style.setProperty("--c", rgbCss(p.c)); b.append(s);
    return b;
  });
}

// ------------------------------------------------------------------ editor de texto no lugar

let Editor = null;
const FAMILY_CSS = { sans: 'Arial, "Helvetica Neue", Helvetica, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };

/**
 * Abre um campo de texto sobre a página.
 * opt: { page, x, y, size, font, bold, italic, color, text, kind: "text" | "note" | "repl", wrap, onCommit(text), onCancel() }
 * x, y = canto superior esquerdo da caixa (em pt); em "repl", a origem da linha de base.
 */
function openEditor(opt) {
  commitEditor();
  const st = PV[opt.page];
  if (!st || !st.near) return null;
  const node = el("div", { class: "editor " + opt.kind, spellcheck: "false" });
  try { node.contentEditable = "plaintext-only"; } catch (e) { node.contentEditable = "true"; }
  node.textContent = opt.text || "";
  const fs = opt.size;
  node.style.setProperty("--fs", fs);
  node.style.fontFamily = FAMILY_CSS[opt.font] || FAMILY_CSS.sans;
  node.style.fontWeight = opt.bold ? "700" : "400";
  node.style.fontStyle = opt.italic ? "italic" : "normal";
  node.style.color = rgbCss(opt.color || [0, 0, 0]);
  if (opt.kind === "repl") { setAt(node, opt.x - fs * 0.12, opt.y - fs * 0.947); node.style.padding = "0 0.12em"; }
  else if (opt.kind === "note") { setAt(node, opt.x, opt.y); node.style.width = `calc(${opt.wrap || 170} * var(--s) * 1px)`; }
  else { setAt(node, opt.x, opt.y); node.style.padding = "0.17em 0.12em 0.1em"; }
  st.sel.append(node);
  const ed = { node, opt, done: false };
  Editor = ed;
  const finish = (commit) => {
    if (ed.done) return;
    ed.done = true;
    const text = node.innerText.replace(/ /g, " ").replace(/\n+$/, "");
    node.remove();
    if (Editor === ed) Editor = null;
    if (FB.mode === "edit") fbHide();
    if (commit) opt.onCommit(text); else if (opt.onCancel) opt.onCancel();
  };
  ed.commit = () => finish(true);
  ed.cancel = () => finish(false);
  node.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); ed.cancel(); }
    else if (e.key === "Enter" && (opt.kind === "repl" || e.ctrlKey || e.metaKey)) { e.preventDefault(); ed.commit(); }
  });
  node.addEventListener("paste", (e) => {
    if (node.contentEditable === "plaintext-only") return;
    e.preventDefault();
    document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain"));
  });
  node.addEventListener("blur", () => setTimeout(() => { if (!ed.done && document.activeElement !== node) ed.commit(); }, 0));
  node.addEventListener("pointerdown", (e) => e.stopPropagation());
  node.focus();
  const range = document.createRange();
  range.selectNodeContents(node);
  if (opt.kind !== "repl") range.collapse(false);
  const s = getSelection(); s.removeAllRanges(); s.addRange(range);
  return ed;
}
function commitEditor() { if (Editor) Editor.commit(); }
function cancelEditor() { if (Editor) Editor.cancel(); }
bus.on("page:hide", (i) => { if (Editor && Editor.opt.page === i) Editor.cancel(); });
