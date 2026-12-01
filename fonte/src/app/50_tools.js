/*
 * Ferramentas: barra lateral de ferramentas, painel de opções, eventos do ponteiro
 * e a ferramenta Selecionar (mover, redimensionar, editar e excluir objetos).
 */

const Tools = {};
const TOOL_ORDER = ["select", "|", "erase", "replace", "search", "|", "text", "note", "library", "|", "draw", "cloud", "arrow", "rect", "highlight", "|", "space", "pages"];
let Tool = null;

function railBuild() {
  const rail = $("rail");
  rail.textContent = "";
  for (const id of TOOL_ORDER) {
    if (id === "|") { rail.append(el("div", { class: "tool-sep" })); continue; }
    const t = Tools[id];
    rail.append(el("button", { class: "tool", "data-tool": id, title: t.label + (t.key ? ` (${t.key})` : ""), "aria-label": t.label, onclick: () => setTool(id) }, [ic(t.icon, 22), el("span", { text: t.short || t.label })]));
  }
}

function setTool(id, opt) {
  if (!Tools[id]) return;
  commitEditor();
  if (Tool && Tool.leave) Tool.leave();
  ovClear("hover"); ovClear("tool");
  if (id !== "select") select(null);
  if (FB.mode && FB.mode !== "sel") fbHide();
  Tool = Tools[id];
  for (const b of $$(".tool", $("rail"))) b.classList.toggle("on", b.dataset.tool === id);
  setCursor(Tool.cursor || "");
  renderPanel();
  if (Tool.enter) Tool.enter(opt || {});
  if (Tool.panel && document.body.classList.contains("side-off") && (opt && opt.showPanel)) sideShow(true);
}

function renderPanel() {
  if (!Tool) return;
  $("sideTitle").textContent = Tool.title || Tool.label;
  const p = $("panel"), keep = p.scrollTop;
  p.textContent = "";
  const content = Tool.panel ? Tool.panel() : null;
  if (content) for (const n of [].concat(content)) if (n) p.append(n);
  hydrateIcons(p);
  p.scrollTop = keep;
}

function sideShow(v) {
  document.body.classList.toggle("side-off", !v);
  $("sideOpen").hidden = v;
  prefs.set("sideOff", !v);
  viewTickSoon();
}

// ------------------------------------------------------------------ peças do painel

const P_ = {
  sec(title, children, sub) {
    return el("div", { class: "sec" }, [title ? el("div", { class: "sec-title" }, [title, sub != null ? el("small", { text: String(sub) }) : null]) : null, ...[].concat(children || [])]);
  },
  hint(html) { return el("p", { class: "hint", html }); },
  seg(options, value, onChange) {
    return el("div", { class: "seg", role: "radiogroup" }, options.map((o) =>
      el("button", { class: o.v === value ? "on" : "", role: "radio", "aria-checked": String(o.v === value), title: o.title || "", onclick: () => onChange(o.v) },
        [o.icon ? ic(o.icon, 17) : null, o.label ? el("span", { text: o.label }) : null])));
  },
  swatches(palette, value, onPick) {
    return el("div", { class: "swatches" }, palette.map((p) => {
      const b = el("button", { class: "sw" + (sameColor(p.c, value) ? " on" : ""), title: p.name, "aria-label": p.name, onclick: () => onPick(p.c) });
      b.style.setProperty("--c", rgbCss(p.c));
      return b;
    }));
  },
  check(label, checked, onChange, sub) {
    const cb = el("input", { type: "checkbox" });
    cb.checked = !!checked;
    cb.addEventListener("change", () => onChange(cb.checked));
    return el("label", { class: "check" }, [cb, el("span", null, [label, sub ? el("small", { class: "hint", style: { display: "block" }, text: sub }) : null])]);
  },
  num(value, opt) {
    const f = el("input", { class: "field num", type: "number", min: opt.min, max: opt.max, step: opt.step || 1, "aria-label": opt.label || "" });
    f.value = String(value);
    f.addEventListener("change", () => {
      let v = parseFloat(String(f.value).replace(",", "."));
      if (!isFinite(v)) v = value;
      v = clamp(v, opt.min, opt.max);
      f.value = String(v);
      opt.onChange(v);
    });
    return el("span", { class: "row" }, [f, opt.unit ? el("span", { class: "unit", text: opt.unit }) : null]);
  },
  btn(label, iconName, onClick, cls, attrs) {
    return el("button", Object.assign({ class: "btn" + (cls ? " " + cls : ""), onclick: onClick }, attrs || {}), [iconName ? ic(iconName, 18) : null, label ? el("span", { text: label }) : null]);
  },
};
const fmtNum = (v) => (Math.round(v * 10) / 10).toString().replace(".", ",");

// ------------------------------------------------------------------ ponteiro

let Drag = null, spaceDown = false, hoverEvt = null, hoverQueued = false;

function setCursor(name) {
  const v = $("viewer");
  v.className = v.className.replace(/\bc-\S+/g, "").trim();
  if (name) v.classList.add("c-" + name);
}

/** Arrastar a folha com a mão. */
function startPan(e) {
  const v = $("viewer"), x0 = e.clientX, y0 = e.clientY, sl = v.scrollLeft, st = v.scrollTop;
  setCursor("grabbing");
  const end = () => setCursor(spaceDown ? "grab" : (Tool && Tool.cursor) || "");
  return {
    pan: true,
    move(ev) { v.scrollLeft = sl - (ev.clientX - x0); v.scrollTop = st - (ev.clientY - y0); },
    up: end, cancel: end,
  };
}

/** Ponto (pt) na página `i`, limitado às bordas da folha. */
function ptOn(i, e) {
  const p = pagePoint(i, e.clientX, e.clientY), pg = Doc.pages[i];
  return [clamp(p[0], 0, pg.w), clamp(p[1], 0, pg.h)];
}

function autoScroll(e) {
  const v = $("viewer"), r = v.getBoundingClientRect(), m = 28;
  let dx = 0, dy = 0;
  if (e.clientY < r.top + m) dy = -(r.top + m - e.clientY); else if (e.clientY > r.bottom - m) dy = e.clientY - (r.bottom - m);
  if (e.clientX < r.left + m) dx = -(r.left + m - e.clientX); else if (e.clientX > r.right - m) dx = e.clientX - (r.right - m);
  if (dx || dy) { v.scrollLeft += dx * 0.6; v.scrollTop += dy * 0.6; }
}

function hoverSoon(e) {
  hoverEvt = e;
  if (hoverQueued) return;
  hoverQueued = true;
  requestAnimationFrame(() => {
    hoverQueued = false;
    const ev = hoverEvt;
    if (!Doc.open || !Tool || Drag || spaceDown) return;
    if (!ev) { if (Tool.hover) Tool.hover(null, null); return; }
    if (Tool.hover) Tool.hover(ev, pageAt(ev.clientX, ev.clientY));
  });
}

function pointerInit() {
  const v = $("viewer");
  v.addEventListener("pointerdown", (e) => {
    if (!Doc.open || !Tool || e.target.closest(".editor")) return;
    if (e.button === 2) return;
    if (Editor) { commitEditor(); e.preventDefault(); return; }
    if (Drag) return;
    const at = pageAt(e.clientX, e.clientY);
    let h = null;
    if (e.button === 1 || spaceDown) h = startPan(e);
    else if (e.button === 0 && Tool.down) h = Tool.down(e, at);
    if (!h) return;
    e.preventDefault();
    Drag = { h, id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false };
    try { v.setPointerCapture(e.pointerId); } catch (err) { /* segue sem captura */ }
  });
  v.addEventListener("pointermove", (e) => {
    if (Drag && e.pointerId === Drag.id) {
      if (!Drag.moved && Math.hypot(e.clientX - Drag.x0, e.clientY - Drag.y0) < 3) return;
      Drag.moved = true;
      if (Drag.h.move) Drag.h.move(e);
      if (!Drag.h.pan) autoScroll(e);
      return;
    }
    hoverSoon(e);
  });
  const finish = (e, cancel) => {
    if (!Drag || (e && e.pointerId !== Drag.id)) return;
    const d = Drag;
    Drag = null;
    try { v.releasePointerCapture(d.id); } catch (err) { /* idem */ }
    if (cancel) { if (d.h.cancel) d.h.cancel(); }
    else if (d.h.up) d.h.up(e, d.moved);
  };
  v.addEventListener("pointerup", (e) => finish(e, false));
  v.addEventListener("pointercancel", (e) => finish(e, true));
  v.addEventListener("pointerleave", () => { if (!Drag) hoverSoon(null); });
  v.addEventListener("dblclick", (e) => {
    if (!Doc.open || !Tool || !Tool.dblclick || e.target.closest(".editor")) return;
    Tool.dblclick(e, pageAt(e.clientX, e.clientY));
  });
  v.addEventListener("contextmenu", (e) => {
    if (!Doc.open || e.target.closest(".editor")) return;
    e.preventDefault();
    contextMenu(e, pageAt(e.clientX, e.clientY));
  });
}
function cancelDrag() { if (!Drag) return false; const d = Drag; Drag = null; if (d.h.cancel) d.h.cancel(); return true; }

// ------------------------------------------------------------------ ações sobre objetos

async function objUpdate(i, id, patch) {
  const r = await run(() => Engine.call("updateObject", i, id, patch));
  if (r) await pagesChanged([i]);
  return r;
}
async function objDelete(i, ids) {
  const r = await run(() => Engine.call("deleteObjects", i, ids));
  if (!r) return;
  if (Sel && Sel.page === i && ids.includes(Sel.id)) select(null);
  await pagesChanged([i]);
  logAction(ids.length > 1 ? "Objetos excluídos" : "Objeto excluído");
}
async function objDuplicate(i, id) {
  const r = await run(() => Engine.call("duplicateObject", i, id, 12, 12));
  if (!r) return;
  await pagesChanged([i]);
  select(i, r.id);
}
/** Insere um objeto novo; devolve o id. */
async function objAdd(i, spec, label) {
  const r = await run(() => Engine.call("addObject", i, spec));
  if (!r) return 0;
  await pagesChanged([i]);
  if (label) logAction("Inserido: " + label + " na folha " + (i + 1));
  return r.id;
}

/** Edita no lugar o texto de um objeto de texto ou nota. */
function editTextObject(i, o) {
  const p = o.props || {}, st = PV[i];
  if (p.angle) {
    promptText({ title: "Editar texto", multiline: true, value: p.text, okLabel: "Aplicar" }).then((t) => { if (t != null && t !== p.text) applyTextEdit(i, o, t); });
    return;
  }
  const cv = st && st.objs.get(o.id) ? st.objs.get(o.id).canvas : null;
  select(null);
  if (cv) cv.classList.add("editing");
  const style = { size: p.size, font: p.font, bold: p.bold, italic: p.italic, color: p.color };
  const ed = openEditor({
    page: i, kind: o.kind === "note" ? "note" : "text", x: o.bounds[0], y: o.bounds[1], wrap: p.wrap, text: p.text,
    size: style.size, font: style.font, bold: style.bold, italic: style.italic, color: style.color,
    onCommit: (t) => {
      if (cv) cv.classList.remove("editing");
      const changed = t !== p.text || style.size !== p.size || style.bold !== p.bold || style.italic !== p.italic || !sameColor(style.color, p.color) || style.font !== p.font;
      if (changed) applyTextEdit(i, o, t, style);
    },
    onCancel: () => { if (cv) cv.classList.remove("editing"); },
  });
  if (ed) fbForEditor(ed, style, o.kind === "note");
}
async function applyTextEdit(i, o, t, style) {
  if (!t.trim()) { await objDelete(i, [o.id]); return; }
  const patch = Object.assign({ text: t }, style || {});
  await objUpdate(i, o.id, patch);
}

/** Barra flutuante enquanto se digita: estilo da letra, aplicado ao campo e ao objeto. */
function fbForEditor(ed, style, isNote) {
  const node = ed.node;
  const apply = () => {
    node.style.setProperty("--fs", style.size);
    node.style.fontFamily = FAMILY_CSS[style.font] || FAMILY_CSS.sans;
    node.style.fontWeight = style.bold ? "700" : "400";
    node.style.fontStyle = style.italic ? "italic" : "normal";
    node.style.color = rgbCss(style.color || [0, 0, 0]);
    build();
  };
  const build = () => {
    const nodes = [];
    if (!isNote) {
      nodes.push(...fbSwatches(PALETTE, style.color, (c) => { style.color = c; apply(); }), fbSep());
      nodes.push(fbBtn({ cls: style.font === "serif" ? "on" : "", label: "Serifa", title: "Letra com serifa (Times)", onClick: () => { style.font = style.font === "serif" ? "sans" : "serif"; apply(); } }));
    }
    nodes.push(
      fbBtn({ icon: "minus", title: "Letra menor", onClick: () => { style.size = Math.max(4, Math.round(style.size - 1)); apply(); } }),
      el("span", { class: "fb-num", text: fmtNum(style.size) }),
      fbBtn({ icon: "plus", title: "Letra maior", onClick: () => { style.size = Math.min(200, Math.round(style.size + 1)); apply(); } }),
    );
    if (!isNote) nodes.push(fbSep(),
      fbBtn({ icon: "bold", cls: style.bold ? "on" : "", title: "Negrito", onClick: () => { style.bold = !style.bold; apply(); } }),
      fbBtn({ icon: "italic", cls: style.italic ? "on" : "", title: "Itálico", onClick: () => { style.italic = !style.italic; apply(); } }));
    nodes.push(fbSep(), fbBtn({ icon: "check", label: "Pronto", cls: "primary", title: "Terminar (Ctrl+Enter)", onClick: () => ed.commit() }));
    fbShow("edit", nodes, () => (Editor === ed ? node.getBoundingClientRect() : null));
  };
  build();
}

/** Barra flutuante do objeto selecionado. */
function fbForSelection(o) {
  const i = Sel.page, nodes = [], p = o.props || {};
  const upd = (patch) => objUpdate(i, o.id, patch);
  const tail = [fbSep(),
    fbBtn({ icon: "copy", title: "Duplicar (Ctrl+D)", onClick: () => objDuplicate(i, o.id) }),
    fbBtn({ icon: "trash", cls: "danger", title: "Excluir (Delete)", onClick: () => objDelete(i, [o.id]) })];
  if (!o.ours) {
    nodes.push(el("span", { class: "fb-note", text: "Anotação de outro programa" }), fbSep(), tail[2]);
  } else if (o.kind === "text" || o.kind === "note") {
    if (o.kind === "text") nodes.push(...fbSwatches(PALETTE, p.color, (c) => { Style.text.color = c; saveStyle(); upd({ color: c }); }), fbSep());
    nodes.push(
      fbBtn({ icon: "minus", title: "Letra menor", onClick: () => upd({ size: Math.max(4, Math.round(p.size - 1)) }) }),
      el("span", { class: "fb-num", text: fmtNum(p.size) }),
      fbBtn({ icon: "plus", title: "Letra maior", onClick: () => upd({ size: Math.min(200, Math.round(p.size + 1)) }) }));
    if (o.kind === "text") nodes.push(fbSep(),
      fbBtn({ icon: "bold", cls: p.bold ? "on" : "", title: "Negrito", onClick: () => upd({ bold: !p.bold }) }),
      fbBtn({ icon: "italic", cls: p.italic ? "on" : "", title: "Itálico", onClick: () => upd({ italic: !p.italic }) }));
    nodes.push(fbSep(), fbBtn({ icon: "edit", label: "Editar", title: "Editar o texto (duplo clique)", onClick: () => editTextObject(i, o) }), ...tail);
  } else if (o.kind === "rect" || o.kind === "cloud" || o.kind === "arrow" || o.kind === "ink") {
    const key = o.kind === "arrow" ? "arrow" : o.kind === "cloud" ? "cloud" : o.kind === "ink" ? "ink" : "shape";
    nodes.push(...fbSwatches(PALETTE, p.color, (c) => { Style[key].color = c; saveStyle(); upd({ color: c }); }), fbSep(),
      fbBtn({ icon: "minus", title: "Traço mais fino", onClick: () => upd({ width: Math.max(0.5, Math.round((p.width - 0.5) * 2) / 2) }) }),
      el("span", { class: "fb-num", text: fmtNum(p.width || 0) }),
      fbBtn({ icon: "plus", title: "Traço mais grosso", onClick: () => upd({ width: Math.min(10, Math.round((p.width + 0.5) * 2) / 2) }) }),
      ...tail);
  } else if (o.kind === "highlight") {
    nodes.push(...fbSwatches(HL_PALETTE, p.color, (c) => { Style.hl.color = c; saveStyle(); upd({ color: c }); }), fbSep(), tail[2]);
  } else if (o.kind === "stamp") {
    nodes.push(...fbSwatches(PALETTE, p.color, (c) => upd({ color: c })), ...tail);
  } else {
    nodes.push(...tail.slice(1));
  }
  fbShow("sel", nodes, () => {
    const so = selObj();
    if (!so || !PV[Sel.page] || !PV[Sel.page].near) return null;
    return clientRect(Sel.page, so.bounds);
  });
}

// ------------------------------------------------------------------ Selecionar

const GRIP_CURSOR = { nw: "nwse", se: "nwse", ne: "nesw", sw: "nesw", n: "ns", s: "ns", e: "ew", w: "ew", a: "cross", b: "cross" };

/** Nós que acompanham o objeto durante o arrasto (desenho + caixa de seleção). */
function selNodes(i, id) {
  const st = PV[i], o = st.objs.get(id);
  return [o && o.canvas, ...$$(".selbox,.grip", st.sel)].filter(Boolean);
}
function canvasBox(cv) {
  const s = cv.style;
  return [parseFloat(s.getPropertyValue("--x")) || 0, parseFloat(s.getPropertyValue("--y")) || 0];
}

function moveDrag(i, o, at) {
  const x0 = at.x, y0 = at.y, b = o.bounds, pg = Doc.pages[i];
  const nodes = selNodes(i, o.id);
  let dx = 0, dy = 0;
  const reset = () => { for (const n of nodes) n.style.transform = ""; selDraw(); };
  return {
    move(e) {
      if (FB.mode === "sel") fbHide();
      const p = pagePoint(i, e.clientX, e.clientY), bw = b[2] - b[0], bh = b[3] - b[1];
      dx = clamp(p[0] - x0, -b[0] - bw * 0.7, pg.w - b[2] + bw * 0.7);
      dy = clamp(p[1] - y0, -b[1] - bh * 0.7, pg.h - b[3] + bh * 0.7);
      const S = View.S();
      for (const n of nodes) n.style.transform = `translate(${dx * S}px, ${dy * S}px)`;
    },
    async up(e, moved) {
      if (!moved || (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05)) { reset(); return; }
      const r = await objUpdate(i, o.id, { move: [dx, dy] });
      if (!r) reset();
    },
    cancel: reset,
  };
}

function resizeDrag(i, o, h) {
  const st = PV[i], cvo = st.objs.get(o.id), cv = cvo ? cvo.canvas : null;
  const grips = $$(".grip", st.sel), box = st.sel.querySelector(".selbox");
  if (h === "a" || h === "b") {
    let A = o.line[0], B = o.line[1];
    if (cv) cv.style.visibility = "hidden";
    for (const g of grips) g.style.display = "none";
    const reset = () => { if (cv) cv.style.visibility = ""; ovSet(i, "tool", ""); selDraw(); };
    return {
      move(e) {
        if (FB.mode === "sel") fbHide();
        const p = ptOn(i, e);
        if (h === "a") A = p; else B = p;
        ovSet(i, "tool", `<line class="m-draw" x1="${A[0]}" y1="${A[1]}" x2="${B[0]}" y2="${B[1]}"/>`);
      },
      async up(e, moved) {
        if (!moved) { reset(); return; }
        ovSet(i, "tool", "");
        const r = await objUpdate(i, o.id, h === "a" ? { a: A } : { b: B });
        if (!r) reset();
      },
      cancel: reset,
    };
  }
  const f = objFrame(o).slice(), fw = f[2] - f[0], fh = f[3] - f[1];
  const corner = h.length === 2;
  const keep = corner && (o.kind === "image" || o.kind === "stamp" || o.kind === "text" || o.kind === "note" || o.kind === "ink");
  let nf = f;
  const cb = cv ? canvasBox(cv) : [f[0], f[1]];
  if (cv) cv.style.transformOrigin = `${(f[0] - cb[0]) * View.S()}px ${(f[1] - cb[1]) * View.S()}px`;
  const reset = () => { if (cv) { cv.style.transform = ""; cv.style.transformOrigin = ""; } selDraw(); };
  return {
    move(e) {
      if (FB.mode === "sel") fbHide();
      const p = pagePoint(i, e.clientX, e.clientY), min = 4;
      let [x0, y0, x1, y1] = f;
      if (h.includes("w")) x0 = Math.min(p[0], x1 - min);
      if (h.includes("e")) x1 = Math.max(p[0], x0 + min);
      if (h.includes("n")) y0 = Math.min(p[1], y1 - min);
      if (h.includes("s")) y1 = Math.max(p[1], y0 + min);
      if (keep) {
        const sc = Math.max((x1 - x0) / fw, (y1 - y0) / fh, 0.05), w = fw * sc, hh = fh * sc;
        if (h.includes("w")) x0 = x1 - w; else x1 = x0 + w;
        if (h.includes("n")) y0 = y1 - hh; else y1 = y0 + hh;
      }
      nf = [x0, y0, x1, y1];
      const S = View.S();
      if (cv) cv.style.transform = `translate(${(nf[0] - f[0]) * S}px, ${(nf[1] - f[1]) * S}px) scale(${(nf[2] - nf[0]) / fw}, ${(nf[3] - nf[1]) / fh})`;
      if (box) setAt(box, nf[0], nf[1], nf[2] - nf[0], nf[3] - nf[1]);
      for (const g of grips) g.style.display = "none";
    },
    async up(e, moved) {
      if (!moved) { reset(); return; }
      let patch;
      if (o.kind === "text" || (o.kind === "note" && corner)) patch = { scale: (nf[3] - nf[1]) / fh, rect: nf };
      else if (o.kind === "note") patch = { wrap: nf[2] - nf[0], rect: nf };
      else patch = { rect: nf };
      const r = await objUpdate(i, o.id, patch);
      if (!r) reset();
      else if (cv) cv.style.transformOrigin = "";
    },
    cancel: reset,
  };
}

/** Empurrar com as setas do teclado: acumula e grava uma vez só. */
const Nudge = { dx: 0, dy: 0, page: -1, id: 0 };
const nudgeCommit = debounce(async () => {
  const { dx, dy, page, id } = Nudge;
  Nudge.dx = Nudge.dy = 0;
  if (!dx && !dy) return;
  const r = await objUpdate(page, id, { move: [dx, dy] });
  if (!r && PV[page] && PV[page].near) { for (const n of selNodes(page, id)) n.style.transform = ""; selDraw(); }
}, 450);
function nudge(dx, dy) {
  const o = selObj();
  if (!o || !o.ours) return;
  if (Nudge.page !== Sel.page || Nudge.id !== o.id) { Nudge.dx = Nudge.dy = 0; Nudge.page = Sel.page; Nudge.id = o.id; }
  Nudge.dx += dx; Nudge.dy += dy;
  const S = View.S();
  for (const n of selNodes(Sel.page, o.id)) n.style.transform = `translate(${Nudge.dx * S}px, ${Nudge.dy * S}px)`;
  fbHide();
  nudgeCommit();
}

Tools.select = {
  id: "select", label: "Selecionar", icon: "cursor", key: "V", cursor: "", title: "Selecionar e mover",
  panel() {
    return [
      P_.sec(null, [P_.hint("Clique num texto, imagem, carimbo ou marcação que você inseriu para <b>mover</b>, mudar o <b>tamanho</b> pelos quadradinhos ou ajustar na barra que aparece. Duplo clique edita um texto.")]),
      P_.sec("Navegar", [P_.hint("Arraste a folha para andar por ela. <b>Ctrl + rodinha</b> aproxima no ponto do mouse; <b>espaço + arrastar</b> anda com qualquer ferramenta.")]),
      P_.sec("Teclado", [P_.hint("<kbd>Delete</kbd> exclui · <kbd>Ctrl</kbd>+<kbd>D</kbd> duplica · setas empurram (com <kbd>Shift</kbd>, 10 vezes mais) · <kbd>Esc</kbd> solta a seleção.")]),
    ];
  },
  hover(e, at) {
    if (!e || !at) { setCursor(""); return; }
    const g = gripAt(at.page, at.x, at.y);
    if (g) { setCursor(GRIP_CURSOR[g]); return; }
    const o = at.inside ? objectAt(at.page, at.x, at.y) : null;
    setCursor(o ? (o.ours ? "move" : "pointer") : "grab");
  },
  down(e, at) {
    const g = gripAt(at.page, at.x, at.y);
    if (g) return resizeDrag(at.page, selObj(), g);
    const o = at.inside ? objectAt(at.page, at.x, at.y) : null;
    if (o) {
      if (!Sel || Sel.page !== at.page || Sel.id !== o.id) select(at.page, o.id);
      return o.ours ? moveDrag(at.page, o, at) : null;
    }
    select(null);
    return startPan(e);
  },
  dblclick(e, at) {
    const o = at.inside ? objectAt(at.page, at.x, at.y) : null;
    if (o && o.ours && (o.kind === "text" || o.kind === "note")) editTextObject(at.page, o);
  },
  keydown(e) {
    const o = selObj();
    if (!o) return false;
    if (e.key === "Delete" || e.key === "Backspace") { objDelete(Sel.page, [o.id]); return true; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { if (o.ours) objDuplicate(Sel.page, o.id); return true; }
    if (e.key === "Enter" && o.ours && (o.kind === "text" || o.kind === "note")) { editTextObject(Sel.page, o); return true; }
    const step = e.shiftKey ? 10 : 1;
    const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (arrows[e.key]) { nudge(...arrows[e.key]); return true; }
    return false;
  },
  escape() { if (Sel) { select(null); return true; } return false; },
};

// ------------------------------------------------------------------ menu do botão direito

function contextMenu(e, at) {
  const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) };
  const o = at.inside ? objectAt(at.page, at.x, at.y) : null;
  const i = at.page;
  const items = [];
  if (o) {
    if (Tool.id !== "select") setTool("select");
    select(i, o.id);
    if (o.ours && (o.kind === "text" || o.kind === "note")) items.push({ label: "Editar o texto", icon: "edit", onClick: () => editTextObject(i, o) });
    if (o.ours) items.push({ label: "Duplicar", icon: "copy", key: "Ctrl+D", onClick: () => objDuplicate(i, o.id) });
    items.push({ label: "Excluir", icon: "trash", key: "Delete", onClick: () => objDelete(i, [o.id]) });
  } else {
    items.push(
      { label: "Girar a folha à direita", icon: "rotR", onClick: () => pagesRotate([i], 90) },
      { label: "Girar a folha à esquerda", icon: "rotL", onClick: () => pagesRotate([i], -90) },
      { sep: true },
      { label: "Inserir folha em branco depois", icon: "blank", onClick: () => pagesBlank(i + 1) },
      { label: "Duplicar esta folha", icon: "copy", onClick: () => pagesDuplicate(i) },
      { label: "Excluir esta folha", icon: "trash", disabled: Doc.count < 2, onClick: () => pagesDelete([i]) },
    );
  }
  showMenu(anchor, items);
}
