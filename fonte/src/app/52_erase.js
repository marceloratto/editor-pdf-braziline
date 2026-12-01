/*
 * Apagar: marca palavras ou áreas e remove do arquivo de verdade (texto, desenho e imagem),
 * com conferência depois de apagar.
 */

const Erase = { marks: [], mode: prefs.get("eraseMode", "word"), black: prefs.get("eraseBlack", false), seq: 1 };

function eraseKey(i, n) { return i + ":" + n; }
function eraseHasKey(key) { return Erase.marks.find((m) => m.keys && m.keys.includes(key)); }

/** Marca (ou desmarca, se todas já estiverem marcadas) uma lista de palavras da página. */
function eraseToggleWords(i, idxs) {
  const c = Words.get(i);
  if (!c || !idxs.length) return;
  const keys = idxs.map((n) => eraseKey(i, n));
  if (keys.every((k) => eraseHasKey(k))) {
    for (const k of keys) {
      const m = eraseHasKey(k);
      if (!m) continue;
      const at = m.keys.indexOf(k);
      m.keys.splice(at, 1); m.quads.splice(at, 1); m.words.splice(at, 1);
      m.text = m.words.join(" ");
      if (!m.keys.length) Erase.marks.splice(Erase.marks.indexOf(m), 1);
    }
  } else {
    const m = { id: Erase.seq++, page: i, kind: "word", keys: [], quads: [], words: [], text: "" };
    for (const n of idxs) {
      const k = eraseKey(i, n);
      if (eraseHasKey(k)) continue;
      m.keys.push(k); m.quads.push(c.words[n].q); m.words.push(c.words[n].t);
    }
    m.text = m.words.join(" ");
    if (m.keys.length) Erase.marks.push(m);
  }
  eraseChanged([i]);
}

function eraseAddArea(i, rect) {
  Erase.marks.push({ id: Erase.seq++, page: i, kind: "area", rect, text: "" });
  eraseChanged([i]);
}

/** Marca trechos encontrados pela busca. */
function eraseAddHits(hits, label) {
  const pages = new Set();
  for (const h of hits) {
    Erase.marks.push({ id: Erase.seq++, page: h.page, kind: "word", keys: null, quads: h.quads, words: [], text: label || "" });
    pages.add(h.page);
  }
  eraseChanged([...pages]);
}

function eraseRemove(id) {
  const m = Erase.marks.find((x) => x.id === id);
  if (!m) return;
  Erase.marks.splice(Erase.marks.indexOf(m), 1);
  eraseChanged([m.page]);
}
function eraseClear() {
  const pages = [...new Set(Erase.marks.map((m) => m.page))];
  Erase.marks = [];
  eraseChanged(pages);
}

function eraseDraw(i) {
  if (!PV[i] || !PV[i].near) return;
  let html = "";
  for (const m of Erase.marks) {
    if (m.page !== i) continue;
    if (m.kind === "area") html += svgRect(m.rect, "m-mark");
    else for (const q of m.quads) html += svgQuad(q, "m-mark");
  }
  ovSet(i, "marks", html);
}
function eraseChanged(pages) {
  for (const i of pages) eraseDraw(i);
  if (Tool === Tools.erase) { renderPanel(); eraseFloat(); }
}

function markRect(m) {
  if (m.kind === "area") return m.rect;
  let r = quadRect(m.quads[0]);
  for (const q of m.quads) { const b = quadRect(q); r = [Math.min(r[0], b[0]), Math.min(r[1], b[1]), Math.max(r[2], b[2]), Math.max(r[3], b[3])]; }
  return r;
}

function eraseFloat() {
  if (!Erase.marks.length || Tool !== Tools.erase) { if (FB.mode === "erase") fbHide(); return; }
  const n = Erase.marks.length;
  fbShow("erase", [
    fbBtn({ icon: "eraser", label: `Apagar ${n === 1 ? "o marcado" : n + " marcados"}`, cls: "primary", title: "Apagar definitivamente (Enter)", onClick: eraseApply }),
    fbBtn({ icon: "x", label: "Limpar", title: "Desmarcar tudo", onClick: eraseClear }),
  ], () => {
    const m = Erase.marks[Erase.marks.length - 1];
    if (!m || !PV[m.page] || !PV[m.page].near) return null;
    return clientRect(m.page, markRect(m));
  });
}

async function eraseApply() {
  if (!Erase.marks.length) return;
  commitEditor();
  const marks = Erase.marks.map((m) => m.kind === "area" ? { page: m.page, kind: "area", rect: m.rect } : { page: m.page, kind: "word", quads: m.quads });
  const n = marks.length;
  busy("Apagando…", null);
  const r = await run(() => Engine.call("erase", { marks, blackBoxes: Erase.black }));
  busyDone();
  if (!r) return;
  Erase.marks = [];
  await pagesChanged(r.pages);
  for (const i of r.pages) eraseDraw(i);
  if (Tool === Tools.erase) { renderPanel(); eraseFloat(); }
  logAction(`Apagado do arquivo: ${n} ${n === 1 ? "trecho" : "trechos"} em ${r.pages.length} ${r.pages.length === 1 ? "folha" : "folhas"}`);
  if (r.leftovers && r.leftovers.length) {
    const list = el("ul", null, r.leftovers.slice(0, 12).map((x) => el("li", null, [el("b", { text: "Folha " + (x.page + 1) + ": " }), x.text])));
    dialog({
      title: "Parte do texto continua lá",
      body: el("div", null, [
        el("p", { text: "O que estava marcado foi apagado, mas ainda há texto nestas áreas. Pode ser um texto sobreposto ou desenhado de um jeito que o PDF guarda em separado." }),
        list,
        el("p", { text: "Marque de novo o que sobrou e apague outra vez, ou use o modo Área por cima do trecho." }),
      ]),
    });
  } else {
    toast(Erase.black ? "Apagado do arquivo, com tarja preta." : "Apagado do arquivo.", { action: { label: "Desfazer", fn: () => historyStep("undo") } });
  }
}

/** Palavras entre duas (na ordem de leitura da página). */
function wordRange(a, b) { const lo = Math.min(a, b), hi = Math.max(a, b), out = []; for (let n = lo; n <= hi; n++) out.push(n); return out; }

/** Arrasto que escolhe palavras: da palavra inicial até a atual, ou as que caem num retângulo. */
function wordSweep(i, at, opt) {
  const n0 = Words.at(i, at.x, at.y, 1.5), x0 = at.x, y0 = at.y;
  let sel = n0 >= 0 ? [n0] : [], rect = null;
  const draw = () => {
    const c = Words.get(i);
    let html = rect ? svgRect(rect, "m-draw") : "";
    if (c) for (const n of sel) html += svgQuad(c.words[n].q, opt.cls);
    ovSet(i, "tool", html);
  };
  draw();
  return {
    move(e) {
      const p = ptOn(i, e);
      if (n0 >= 0) {
        const n1 = Words.at(i, p[0], p[1], 1.5);
        if (n1 >= 0) {
          sel = wordRange(n0, n1);
          if (opt.sameLine) { const c = Words.get(i), l = c.words[n0].l; sel = sel.filter((n) => c.words[n].l === l); }
        }
      } else {
        rect = normR([x0, y0, p[0], p[1]]);
        sel = Words.inRect(i, rect);
        if (opt.sameLine && sel.length) { const c = Words.get(i), l = c.words[sel[0]].l; sel = sel.filter((n) => c.words[n].l === l); }
      }
      draw();
    },
    up(e, moved) { ovSet(i, "tool", ""); opt.done(sel, moved ? rect : null, moved); },
    cancel() { ovSet(i, "tool", ""); },
  };
}

function areaDrag(i, at, cls, done) {
  const x0 = clamp(at.x, 0, Doc.pages[i].w), y0 = clamp(at.y, 0, Doc.pages[i].h);
  let r = null;
  return {
    move(e) { const p = ptOn(i, e); r = normR([x0, y0, p[0], p[1]]); ovSet(i, "tool", svgRect(r, cls)); },
    up(e, moved) { ovSet(i, "tool", ""); done(moved && r && r[2] - r[0] > 1 && r[3] - r[1] > 1 ? r : null, [x0, y0]); },
    cancel() { ovSet(i, "tool", ""); },
  };
}

Tools.erase = {
  id: "erase", label: "Apagar", icon: "eraser", key: "E", cursor: "cross", title: "Apagar do arquivo",
  enter() { for (let i = 0; i < PV.length; i++) eraseDraw(i); eraseFloat(); },
  leave() { if (FB.mode === "erase") fbHide(); },
  panel() {
    const n = Erase.marks.length;
    const list = el("div", { class: "mklist" }, Erase.marks.map((m) => el("div", { class: "mk" }, [
      el("span", { class: "mk-p", text: "F" + (m.page + 1) }),
      el("button", { class: "mk-t", title: "Mostrar", text: m.kind === "area" ? "Área " + Math.round(ptToMm(m.rect[2] - m.rect[0])) + " × " + Math.round(ptToMm(m.rect[3] - m.rect[1])) + " mm" : (m.text || "trecho"), onclick: () => revealRect(m.page, markRect(m)) }),
      el("button", { class: "mk-x", title: "Desmarcar", onclick: () => eraseRemove(m.id) }, [ic("x", 16)]),
    ])));
    return [
      P_.sec(null, [
        P_.seg([{ v: "word", label: "Palavras" }, { v: "area", label: "Área" }], Erase.mode, (v) => { Erase.mode = v; prefs.set("eraseMode", v); renderPanel(); }),
        P_.hint(Erase.mode === "word"
          ? "Clique nas palavras ou arraste por cima delas. O texto sai do arquivo; não fica só coberto por um retângulo branco."
          : "Arraste um retângulo. Tudo o que estiver dentro some do arquivo: texto, traços do desenho e partes de imagem."),
      ]),
      P_.sec("Marcados", [list], n || ""),
      P_.sec(null, [P_.check("Pôr tarja preta no lugar", Erase.black, (v) => { Erase.black = v; prefs.set("eraseBlack", v); }, "Sem a tarja, o lugar fica em branco.")]),
      el("div", { class: "sticky-apply" }, [
        P_.btn(n ? `Apagar definitivamente (${n})` : "Apagar definitivamente", "eraser", eraseApply, "primary full", { disabled: !n }),
        P_.hint("Enquanto o arquivo estiver aberto, <kbd>Ctrl</kbd>+<kbd>Z</kbd> desfaz."),
      ]),
    ];
  },
  hover(e, at) {
    if (!e || !at || !at.inside) { ovClear("hover"); return; }
    if (Erase.mode === "word") {
      const n = Words.at(at.page, at.x, at.y, 1.5), c = Words.get(at.page);
      ovClear("hover");
      if (n >= 0 && c) ovSet(at.page, "hover", svgQuad(c.words[n].q, "m-hover"));
      setCursor(n >= 0 ? "pointer" : "cross");
    } else setCursor("cross");
  },
  down(e, at) {
    if (!at.inside) return null;
    const i = at.page;
    ovClear("hover");
    if (Erase.mode === "word") {
      return wordSweep(i, at, { cls: "m-mark", done: (sel) => { if (sel.length) eraseToggleWords(i, sel); } });
    }
    return areaDrag(i, at, "m-draw fill", (r) => { if (r) eraseAddArea(i, r); });
  },
  keydown(e) {
    if (e.key === "Enter" && Erase.marks.length) { eraseApply(); return true; }
    if ((e.key === "Backspace" || e.key === "Delete") && Erase.marks.length) { eraseRemove(Erase.marks[Erase.marks.length - 1].id); return true; }
    return false;
  },
  escape() { if (Erase.marks.length) { eraseClear(); return true; } return false; },
};

bus.on("page:show", (i) => eraseDraw(i));
bus.on("words:loaded", (i) => { if (Tool === Tools.erase) eraseDraw(i); });
bus.on("doc:pages", (pages) => {
  // as palavras dessas páginas mudaram de índice: a marca continua valendo pela posição
  for (const m of Erase.marks) if (pages.includes(m.page)) m.keys = null;
});
bus.on("doc:struct", () => { Erase.marks = []; if (Tool === Tools.erase) renderPanel(); });
bus.on("doc:open", () => { Erase.marks = []; });
