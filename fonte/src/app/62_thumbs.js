/*
 * Miniaturas das folhas: navegação, escolha de várias folhas e reordenação por arrasto.
 */

const Thumbs = { sel: new Set(), items: [], io: null, anchor: -1, MAXW: 136, MAXH: 168 };

function thumbsShow(v) {
  document.body.classList.toggle("thumbs-off", !v);
  $("thumbsOpen").hidden = v;
  prefs.set("thumbsOff", !v);
  viewTickSoon();
  if (v) thumbsBuild();
}

function thumbsBuild() {
  const list = $("thumbList");
  if (Thumbs.io) Thumbs.io.disconnect();
  for (const t of Thumbs.items) if (t.req) Engine.cancel([t.req]);
  list.textContent = "";
  Thumbs.items = [];
  $("thumbCount").textContent = Doc.open ? String(Doc.count) : "";
  if (!Doc.open || document.body.classList.contains("thumbs-off")) return;
  Thumbs.io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const t = Thumbs.items[+en.target.dataset.p];
      if (!t) continue;
      t.visible = en.isIntersecting;
      if (t.visible && t.rev !== Doc.rev[t.i]) thumbRender(t);
    }
  }, { root: list, rootMargin: "300px 0px" });
  const frag = document.createDocumentFragment();
  Doc.pages.forEach((p, i) => {
    const sc = Math.min(Thumbs.MAXW / p.w, Thumbs.MAXH / p.h), w = Math.round(p.w * sc), h = Math.round(p.h * sc);
    const paper = el("span", { class: "th-paper", style: { width: w + "px", height: h + "px" } });
    const b = el("button", { class: "th", draggable: "true", "data-p": i, title: `Folha ${i + 1} — ${sheetFormat(p.w, p.h)}` }, [paper, el("span", { class: "th-n", text: String(i + 1) })]);
    b.addEventListener("click", (e) => thumbClick(i, e));
    b.addEventListener("contextmenu", (e) => { e.preventDefault(); thumbMenu(i, e); });
    b.addEventListener("dragstart", (e) => {
      if (!Thumbs.sel.has(i)) { Thumbs.sel = new Set([i]); thumbsMarkSel(); }
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-eqp-pages", "1");
      b.classList.add("dragging");
    });
    b.addEventListener("dragend", () => { b.classList.remove("dragging"); thumbsDropMark(-1); });
    frag.append(b);
    const t = { i, b, paper, w, h, rev: -1, req: 0, visible: false, canvas: null };
    Thumbs.items.push(t);
  });
  list.append(frag);
  for (const t of Thumbs.items) Thumbs.io.observe(t.b);
  thumbsMarkCur(View.page);
  thumbsMarkSel();
}

function thumbRender(t) {
  const p = Doc.pages[t.i], dpr = clamp(window.devicePixelRatio || 1, 1, 2), k = (t.w / p.w) * dpr, rev = Doc.rev[t.i], ep = Doc.epoch;
  if (t.req) Engine.cancel([t.req]);
  const r = Engine.render("region", { page: t.i, k, x: 0, y: 0, w: Math.ceil(p.w * k), h: Math.ceil(p.h * k), annots: true }, 40 + Math.abs(t.i - View.page));
  t.req = r.id;
  t.rev = rev;
  r.promise.then((res) => {
    if (t.req === r.id) t.req = 0;
    if (!res || ep !== Doc.epoch || Thumbs.items[t.i] !== t) return;
    if (rev !== Doc.rev[t.i]) { t.rev = -1; if (t.visible) thumbRender(t); return; }
    if (!t.canvas) { t.canvas = el("canvas"); t.paper.append(t.canvas); }
    paint(t.canvas, res);
    if (t.i === 0) bus.emit("thumb:first", t.canvas);
  }).catch(() => { if (t.req === r.id) t.req = 0; t.rev = -1; });
}

function thumbsMarkCur(i) {
  for (const t of Thumbs.items) t.b.classList.toggle("on", t.i === i);
  const t = Thumbs.items[i];
  if (t) {
    const list = $("thumbList"), top = t.b.offsetTop, bottom = top + t.b.offsetHeight;
    if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 2 + t.b.offsetHeight / 2;
  }
}
function thumbsMarkSel() { for (const t of Thumbs.items) t.b.classList.toggle("picked", Thumbs.sel.has(t.i)); }

function thumbClick(i, e) {
  if (e.ctrlKey || e.metaKey) {
    if (!Thumbs.sel.size) Thumbs.sel.add(View.page);
    if (Thumbs.sel.has(i)) Thumbs.sel.delete(i); else Thumbs.sel.add(i);
    Thumbs.anchor = i;
  } else if (e.shiftKey) {
    const a = Thumbs.anchor >= 0 ? Thumbs.anchor : View.page;
    Thumbs.sel = new Set(wordRange(a, i));
  } else {
    Thumbs.sel.clear();
    Thumbs.anchor = i;
    goToPage(i);
  }
  thumbsMarkSel();
  if (Tool === Tools.pages) renderPanel();
}

function thumbMenu(i, e) {
  if (!Thumbs.sel.has(i)) { Thumbs.sel.clear(); thumbsMarkSel(); }
  const list = Thumbs.sel.size ? chosenPages() : [i];
  const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) };
  showMenu(anchor, [
    { label: "Girar à direita", icon: "rotR", onClick: () => pagesRotate(list, 90) },
    { label: "Girar à esquerda", icon: "rotL", onClick: () => pagesRotate(list, -90) },
    { sep: true },
    { label: "Duplicar", icon: "copy", disabled: list.length !== 1, onClick: () => pagesDuplicate(list[0]) },
    { label: "Folha em branco depois", icon: "blank", onClick: () => pagesBlank(list[list.length - 1] + 1) },
    { label: "Extrair para outro PDF…", icon: "cut", onClick: () => pagesExtract(list) },
    { sep: true },
    { label: list.length > 1 ? `Excluir ${list.length} folhas` : "Excluir", icon: "trash", disabled: list.length >= Doc.count, onClick: () => pagesDelete(list) },
  ]);
}

// ---- arrastar para reordenar

let dropAt = -1;
function thumbsDropMark(at) {
  dropAt = at;
  for (const t of Thumbs.items) { t.b.classList.toggle("drop-before", t.i === at); t.b.classList.toggle("drop-after", at === Doc.count && t.i === Doc.count - 1); }
}
function thumbsDndInit() {
  const list = $("thumbList");
  list.addEventListener("dragover", (e) => {
    if (!e.dataTransfer.types.includes("application/x-eqp-pages")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const b = e.target.closest(".th");
    if (!b) { thumbsDropMark(Doc.count); return; }
    const r = b.getBoundingClientRect(), i = +b.dataset.p;
    thumbsDropMark(e.clientY > r.top + r.height / 2 ? i + 1 : i);
  });
  list.addEventListener("dragleave", (e) => { if (!list.contains(e.relatedTarget)) thumbsDropMark(-1); });
  list.addEventListener("drop", (e) => {
    if (!e.dataTransfer.types.includes("application/x-eqp-pages")) return;
    e.preventDefault();
    const at = dropAt;
    thumbsDropMark(-1);
    if (at >= 0) pagesMoveTo(chosenPages(), at);
  });
}

bus.on("doc:open", () => { Thumbs.sel.clear(); Thumbs.anchor = -1; thumbsBuild(); });
bus.on("doc:struct", () => { thumbsBuild(); });
bus.on("doc:close", () => { Thumbs.sel.clear(); thumbsBuild(); });
bus.on("doc:pages", (pages) => {
  for (const i of pages) { const t = Thumbs.items[i]; if (t) { t.rev = -1; if (t.visible) thumbRender(t); } }
});
bus.on("view:page", (i) => thumbsMarkCur(i));
