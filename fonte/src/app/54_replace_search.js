/*
 * Substituir texto (clicar na palavra e digitar) e Buscar (com marcar para apagar e substituir todos).
 */

/** Família de letra parecida com a do PDF (mesma regra do motor). */
function famOf(f) {
  const n = String((f && f.name) || "").toLowerCase();
  const bold = !!(f && f.bold) || /bold|black|heavy|semibold|demi/.test(n);
  const italic = !!(f && f.italic) || /italic|oblique/.test(n);
  const mono = !!(f && f.mono) || /courier|mono|consol/.test(n);
  const serif = !mono && !/sans/.test(n) && (!!(f && f.serif) || /times|serif|georgia|garamond|cambria|roman|minion|book/.test(n));
  return { font: mono ? "mono" : serif ? "serif" : "sans", bold, italic };
}

const Repl = { align: prefs.get("replAlign", "left") };

function replOpen(i, idxs) {
  const c = Words.get(i);
  if (!c || !idxs.length) return;
  const ws = idxs.map((n) => c.words[n]), first = ws[0], F = c.fonts[first.f] || {};
  const fam = famOf(F), old = ws.map((w) => w.t).join(" ");
  ovSet(i, "pick", ws.map((w) => svgQuad(w.q, "m-pick")).join(""));
  const done = (t) => { ovSet(i, "pick", ""); if (t != null && t !== old) replDo(i, ws, F, old, t); };
  if (Math.abs(quadAngleDeg(first.q)) > 0.3) {
    promptText({ title: "Substituir texto", label: "Novo texto", value: old, okLabel: "Substituir" }).then(done);
    return;
  }
  const ed = openEditor({
    page: i, kind: "repl", x: first.o[0], y: first.o[1], size: first.s, font: fam.font, bold: fam.bold, italic: fam.italic, color: first.c, text: old,
    onCommit: done, onCancel: () => ovSet(i, "pick", ""),
  });
  if (!ed) return;
  const build = () => fbShow("edit", [
    fbBtn({ icon: "alignL", cls: Repl.align === "left" ? "on" : "", title: "Manter o começo no lugar (o texto cresce para a direita)", onClick: () => { Repl.align = "left"; prefs.set("replAlign", "left"); build(); } }),
    fbBtn({ icon: "alignR", cls: Repl.align === "right" ? "on" : "", title: "Manter o fim no lugar (bom para números em colunas)", onClick: () => { Repl.align = "right"; prefs.set("replAlign", "right"); build(); } }),
    fbSep(),
    fbBtn({ icon: "check", label: "Trocar", cls: "primary", title: "Trocar (Enter)", onClick: () => ed.commit() }),
  ], () => (Editor === ed ? ed.node.getBoundingClientRect() : null));
  build();
}

async function replDo(i, ws, F, old, t) {
  const r = await run(() => Engine.call("replaceText", {
    page: i, quads: ws.map((w) => w.q), origin: ws[0].o, oldText: old, fontInfo: F, size: ws[0].s, color: ws[0].c, newText: t, align: Repl.align,
  }));
  if (!r) return;
  await pagesChanged([i]);
  logAction(t.trim() ? `Trocado "${old}" por "${t}" na folha ${i + 1}` : `Apagado "${old}" na folha ${i + 1}`);
}

Tools.replace = {
  id: "replace", label: "Substituir texto", short: "Substituir", icon: "replace", key: "S", cursor: "text",
  panel() {
    return [
      P_.sec(null, [P_.hint("Clique numa palavra (ou arraste por várias da mesma linha) e digite o novo texto. <kbd>Enter</kbd> troca; <kbd>Esc</kbd> cancela."),
        P_.hint("O texto antigo sai do arquivo e o novo entra no mesmo lugar, com letra, tamanho e cor parecidos.")]),
      P_.sec("Ao trocar, manter no lugar", [
        P_.seg([{ v: "left", label: "O começo", icon: "alignL" }, { v: "right", label: "O fim", icon: "alignR" }], Repl.align, (v) => { Repl.align = v; prefs.set("replAlign", v); renderPanel(); }),
        P_.hint("Use <b>o fim</b> para números alinhados à direita, como em tabelas de valores."),
      ]),
      P_.sec("Trocar em todo o documento", [
        P_.hint("Para trocar a mesma palavra em todas as folhas, use a busca."),
        P_.btn("Buscar e substituir", "search", () => setTool("search", { focusReplace: true }), "full"),
      ]),
    ];
  },
  hover(e, at) {
    if (!e || !at || !at.inside) { ovClear("hover"); return; }
    const n = Words.at(at.page, at.x, at.y, 1.5), c = Words.get(at.page);
    ovClear("hover");
    if (n >= 0 && c) ovSet(at.page, "hover", svgQuad(c.words[n].q, "m-hover blue"));
    setCursor(n >= 0 ? "text" : "");
  },
  down(e, at) {
    if (!at.inside) return null;
    const i = at.page;
    if (Words.at(i, at.x, at.y, 1.5) < 0) return null;
    ovClear("hover");
    return wordSweep(i, at, { cls: "m-pick", sameLine: true, done: (sel) => { if (sel.length) setTimeout(() => replOpen(i, sel), 0); } });
  },
};

// ------------------------------------------------------------------ Buscar

const Search = { q: "", cs: false, hits: [], cur: -1, token: 0, busy: false, repl: "", done: false, dirty: false };

function searchDraw(i) {
  if (!PV[i] || !PV[i].near) return;
  let html = "";
  const cur = Search.hits[Search.cur];
  for (let k = 0; k < Search.hits.length; k++) {
    const h = Search.hits[k];
    if (h.page !== i) continue;
    for (const q of h.quads) html += svgQuad(q, h === cur ? "m-hit cur" : "m-hit");
  }
  ovSet(i, "hits", html);
}
function searchDrawAll() { for (let i = 0; i < PV.length; i++) if (PV[i].near) searchDraw(i); }

async function searchRun() {
  const token = ++Search.token, q = Search.q.trim();
  Search.hits = []; Search.cur = -1; Search.done = false; Search.dirty = false;
  searchDrawAll();
  if (!q || !Doc.open) { Search.busy = false; searchPanelUpdate(); return; }
  Search.busy = true; searchPanelUpdate();
  const n = Doc.count, step = 20;
  for (let from = 0; from < n; from += step) {
    let r;
    try { r = await Engine.call("searchPages", { query: q, from, to: Math.min(n, from + step), caseSensitive: Search.cs }); }
    catch (e) { break; }
    if (token !== Search.token) return;
    Search.hits.push(...r.hits);
    for (let i = r.from; i < r.to; i++) searchDraw(i);
    searchPanelUpdate();
  }
  Search.busy = false; Search.done = true;
  if (Search.hits.length) {
    let k = Search.hits.findIndex((h) => h.page >= View.page);
    Search.cur = k < 0 ? 0 : k;
    searchShow();
  }
  searchPanelUpdate();
}
const searchRunSoon = debounce(searchRun, 250);

function searchShow() {
  const h = Search.hits[Search.cur];
  if (!h) return;
  revealRect(h.page, h.rect);
  searchDrawAll();
  searchPanelUpdate();
}
function searchStep(d) {
  if (!Search.hits.length) return;
  Search.cur = (Search.cur + d + Search.hits.length) % Search.hits.length;
  searchShow();
}

function searchPanelUpdate() {
  if (Tool !== Tools.search) return;
  const cnt = $("srCount"), list = $("srList");
  if (!cnt) return;
  const n = Search.hits.length;
  cnt.textContent = !Search.q.trim() ? "" : Search.busy && !n ? "procurando…" : n ? `${Search.cur + 1} de ${n}${Search.busy ? "…" : ""}` : (Search.done ? "nada encontrado" : "");
  $("srPrev").disabled = $("srNext").disabled = !n;
  $("srMark").disabled = $("srAll").disabled = !n || Search.busy;
  // resultados por folha
  const per = new Map();
  for (const h of Search.hits) per.set(h.page, (per.get(h.page) || 0) + 1);
  list.textContent = "";
  for (const [p, c] of per) {
    const cur = Search.hits[Search.cur];
    list.append(el("div", { class: "mk" + (cur && cur.page === p ? " on" : "") }, [
      el("span", { class: "mk-p", text: "F" + (p + 1) }),
      el("button", { class: "mk-t", text: c === 1 ? "1 ocorrência" : c + " ocorrências", onclick: () => { Search.cur = Search.hits.findIndex((h) => h.page === p); searchShow(); } }),
    ]));
  }
}

async function searchReplaceAll() {
  const q = Search.q.trim(), t = Search.repl;
  if (!q || !Search.hits.length) return;
  const n = Search.hits.length;
  const ok = await confirmDialog("Substituir todos?", `Trocar ${n === 1 ? "1 ocorrência" : n + " ocorrências"} de “${q}” por “${t || "(nada)"}”, em todas as folhas. A letra e o tamanho de cada lugar são mantidos.`, "Substituir todos");
  if (!ok) return;
  busy("Substituindo…", null);
  const r = await run(() => Engine.call("replaceAll", { query: q, newText: t, caseSensitive: Search.cs }));
  busyDone();
  if (!r) return;
  if (!r.count) { toast("Nada para trocar."); return; }
  await pagesChanged(r.pages);
  logAction(`Trocado “${q}” por “${t}”: ${r.count} ${r.count === 1 ? "vez" : "vezes"}`);
  const skipped = n - r.count;
  toast(skipped > 0 ? `${r.count} trocadas. ${skipped} ficaram de fora por quebrarem de linha.` : `${r.count} ${r.count === 1 ? "ocorrência trocada" : "ocorrências trocadas"}.`, { action: { label: "Desfazer", fn: () => historyStep("undo") } });
}

Tools.search = {
  id: "search", label: "Buscar", icon: "search", key: "Ctrl+F", cursor: "",
  enter(opt) {
    searchDrawAll();
    setTimeout(() => {
      const f = $(opt && opt.focusReplace ? "srRepl" : "srInput");
      if (f) { f.focus(); f.select(); }
    }, 0);
  },
  leave() { /* os resultados continuam marcados até a busca ser limpa */ },
  panel() {
    const input = el("input", { class: "field", id: "srInput", type: "search", placeholder: "Procurar no documento", "aria-label": "Procurar" });
    input.value = Search.q;
    input.addEventListener("input", () => { Search.q = input.value; Search.dirty = true; searchRunSoon(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (Search.dirty) { searchRunSoon.cancel(); searchRun(); } else searchStep(e.shiftKey ? -1 : 1); }
      else if (e.key === "Escape") { e.stopPropagation(); input.blur(); $("viewer").focus(); }
    });
    const repl = el("input", { class: "field", id: "srRepl", type: "text", placeholder: "Novo texto", "aria-label": "Substituir por" });
    repl.value = Search.repl;
    repl.addEventListener("input", () => { Search.repl = repl.value; });
    repl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); searchReplaceAll(); } });
    const out = [
      P_.sec(null, [
        input,
        el("div", { class: "row" }, [
          el("button", { class: "btn sq", id: "srPrev", title: "Anterior (Shift+Enter)", onclick: () => searchStep(-1) }, [ic("up", 18)]),
          el("button", { class: "btn sq", id: "srNext", title: "Próxima (Enter)", onclick: () => searchStep(1) }, [ic("down", 18)]),
          el("span", { class: "hint grow", id: "srCount" }),
        ]),
        P_.check("Diferenciar maiúsculas", Search.cs, (v) => { Search.cs = v; searchRun(); }, "Acentos nunca fazem diferença: “tecnico” acha “técnico”."),
      ]),
      P_.sec("Encontrado em", [el("div", { class: "mklist", id: "srList" })]),
      P_.sec("Fazer com o que foi encontrado", [
        P_.btn("Marcar tudo para apagar", "eraser", () => { eraseAddHits(Search.hits, Search.q.trim()); setTool("erase"); }, "full", { id: "srMark" }),
        el("label", { class: "lbl", style: { display: "block", margin: "12px 0 5px", fontWeight: "600" }, text: "Substituir por" }),
        repl,
        P_.btn("Substituir todos", "replace", searchReplaceAll, "full", { id: "srAll" }),
      ]),
    ];
    setTimeout(searchPanelUpdate, 0);
    return out;
  },
  escape() {
    if (Search.q) { Search.q = ""; Search.token++; Search.hits = []; Search.cur = -1; searchDrawAll(); renderPanel(); return true; }
    return false;
  },
};

bus.on("page:show", (i) => { if (Search.hits.length) searchDraw(i); });
bus.on("doc:pages", () => { if (Search.q.trim()) searchRunSoon(); });
bus.on("doc:struct", () => { if (Search.q.trim()) searchRunSoon(); });
bus.on("doc:open", () => { Search.hits = []; Search.cur = -1; Search.token++; if (Search.q.trim()) searchRunSoon(); });
