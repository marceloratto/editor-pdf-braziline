/*
 * Inserir: texto, nota, nuvem de revisão, seta, retângulo e marca-texto.
 */

const STYLE_DEFAULTS = {
  text: { font: "sans", size: 11, bold: false, italic: false, color: [0, 0, 0] },
  note: { size: 10 },
  shape: { color: [0.84, 0.1, 0.12], width: 1.5 },
  cloud: { color: [0.84, 0.1, 0.12], width: 1.5 },
  arrow: { color: [0.84, 0.1, 0.12], width: 1.8 },
  hl: { color: [1, 0.9, 0.2] },
  ink: { color: [0.1, 0.4, 0.86], width: 2, soft: false },
};
const Style = (() => {
  const saved = prefs.get("style", null) || {};
  const out = {};
  for (const k of Object.keys(STYLE_DEFAULTS)) out[k] = Object.assign({}, STYLE_DEFAULTS[k], saved[k] || {});
  return out;
})();
function saveStyle() { prefs.set("style", Style); }

const WIDTHS = [{ v: 0.75, label: "Fino" }, { v: 1.5, label: "Médio" }, { v: 3, label: "Grosso" }];

// ------------------------------------------------------------------ texto e nota

function placeTextAt(i, x, y, kind) {
  const isNote = kind === "note";
  const style = isNote ? { size: Style.note.size, font: "sans", bold: false, italic: false, color: [0, 0, 0] } : Object.assign({}, Style.text);
  const pg = Doc.pages[i];
  const y0 = clamp(y - style.size * 0.65, 0, Math.max(0, pg.h - style.size));
  const x0 = clamp(x - (isNote ? 0 : style.size * 0.12), 0, Math.max(0, pg.w - 20));
  const ed = openEditor({
    page: i, kind: isNote ? "note" : "text", x: x0, y: y0, wrap: isNote ? 170 : 0, text: "",
    size: style.size, font: style.font, bold: style.bold, italic: style.italic, color: style.color,
    onCommit: (t) => {
      if (!isNote) { Object.assign(Style.text, style); saveStyle(); }
      else { Style.note.size = style.size; saveStyle(); }
      if (!t.trim()) return;
      const spec = isNote ? { kind: "note", text: t, px: x0, py: y0, size: style.size, wrap: 170 }
        : { kind: "text", text: t, px: x0, py: y0, font: style.font, size: style.size, bold: style.bold, italic: style.italic, color: style.color };
      objAdd(i, spec, isNote ? "nota" : "texto");
    },
  });
  if (ed) fbForEditor(ed, style, isNote);
}

function textToolDown(kind) {
  return function (e, at) {
    if (!at.inside) return null;
    const o = objectAt(at.page, at.x, at.y);
    if (o && o.ours && (o.kind === "text" || o.kind === "note")) {
      return { up: (ev, moved) => { if (!moved) editTextObject(at.page, o); } };
    }
    return { up: (ev, moved) => { if (!moved) placeTextAt(at.page, at.x, at.y, kind); } };
  };
}
function textToolHover(e, at) {
  if (!e || !at || !at.inside) { setCursor(""); return; }
  const o = objectAt(at.page, at.x, at.y);
  setCursor(o && o.ours && (o.kind === "text" || o.kind === "note") ? "pointer" : "text");
}

Tools.text = {
  id: "text", label: "Texto", icon: "text", key: "T", cursor: "text", title: "Inserir texto",
  panel() {
    const s = Style.text, set = (k, v) => { s[k] = v; saveStyle(); renderPanel(); };
    return [
      P_.sec(null, [P_.hint("Clique onde o texto deve começar e digite. <kbd>Enter</kbd> quebra a linha; <kbd>Ctrl</kbd>+<kbd>Enter</kbd> ou clicar fora termina."),
        P_.hint("Para trocar um texto que já está no PDF, use <b>Substituir</b>.")]),
      P_.sec("Letra", [
        P_.seg([{ v: "sans", label: "Sem serifa" }, { v: "serif", label: "Com serifa" }, { v: "mono", label: "Fixa" }], s.font, (v) => set("font", v)),
        el("div", { class: "row" }, [
          P_.num(s.size, { min: 4, max: 200, step: 0.5, unit: "pt", label: "Tamanho", onChange: (v) => set("size", v) }),
          el("span", { class: "grow" }),
          el("button", { class: "btn sq" + (s.bold ? " on" : ""), title: "Negrito", onclick: () => set("bold", !s.bold) }, [ic("bold", 18)]),
          el("button", { class: "btn sq" + (s.italic ? " on" : ""), title: "Itálico", onclick: () => set("italic", !s.italic) }, [ic("italic", 18)]),
        ]),
      ]),
      P_.sec("Cor", [P_.swatches(PALETTE, s.color, (c) => set("color", c))]),
    ];
  },
  hover: textToolHover,
  down: textToolDown("text"),
};

Tools.note = {
  id: "note", label: "Nota", icon: "note", key: "N", cursor: "text", title: "Nota de revisão",
  panel() {
    return [
      P_.sec(null, [P_.hint("Clique na folha e escreva. A nota fica num bloco amarelo, como um lembrete colado na prancha. Arraste as laterais para mudar a largura.")]),
      P_.sec("Tamanho da letra", [P_.num(Style.note.size, { min: 5, max: 60, step: 0.5, unit: "pt", label: "Tamanho", onChange: (v) => { Style.note.size = v; saveStyle(); } })]),
    ];
  },
  hover: textToolHover,
  down: textToolDown("note"),
};

// ------------------------------------------------------------------ nuvem e retângulo

function boxTool(kind) {
  const key = kind === "cloud" ? "cloud" : "shape";
  return {
    hover(e, at) { setCursor(at && at.inside ? "cross" : ""); },
    down(e, at) {
      if (!at.inside) return null;
      const i = at.page;
      return areaDrag(i, at, "m-draw", (r, start) => {
        const st = Style[key];
        if (!r) {
          // clique sem arrastar: um tamanho padrão a partir do ponto
          const pg = Doc.pages[i], w = 110, h = 64;
          r = [clamp(start[0] - w / 2, 0, pg.w - w), clamp(start[1] - h / 2, 0, pg.h - h), 0, 0];
          r[2] = r[0] + w; r[3] = r[1] + h;
        }
        objAdd(i, { kind, rect: r, color: st.color, width: st.width }, kind === "cloud" ? "nuvem de revisão" : "retângulo").then((id) => { if (id && Tool === Tools[kind]) { /* continua na ferramenta */ } });
      });
    },
  };
}

function strokePanel(key, hint) {
  const s = Style[key], set = (k, v) => { s[k] = v; saveStyle(); renderPanel(); };
  return [
    P_.sec(null, [P_.hint(hint)]),
    P_.sec("Cor", [P_.swatches(PALETTE, s.color, (c) => set("color", c))]),
    P_.sec("Traço", [P_.seg(WIDTHS, WIDTHS.reduce((a, w) => Math.abs(w.v - s.width) < Math.abs(a - s.width) ? w.v : a, WIDTHS[0].v), (v) => set("width", v))]),
    P_.sec(null, [P_.hint("Depois de inserir, use <b>Selecionar</b> para mover, mudar o tamanho ou a cor.")]),
  ];
}

Tools.cloud = Object.assign({
  id: "cloud", label: "Nuvem de revisão", short: "Nuvem", icon: "cloud", key: "C", cursor: "cross",
  panel() { return strokePanel("cloud", "Arraste em volta do que foi revisado. Um clique solto põe uma nuvem de tamanho padrão."); },
}, boxTool("cloud"));

Tools.rect = Object.assign({
  id: "rect", label: "Retângulo", icon: "rect", key: "Q", cursor: "cross",
  panel() { return strokePanel("shape", "Arraste para desenhar um retângulo de destaque."); },
}, boxTool("rect"));

// ------------------------------------------------------------------ seta

Tools.arrow = {
  id: "arrow", label: "Seta", icon: "arrow", key: "A", cursor: "cross",
  panel() { return strokePanel("arrow", "Arraste do começo até a ponta da seta."); },
  hover(e, at) { setCursor(at && at.inside ? "cross" : ""); },
  down(e, at) {
    if (!at.inside) return null;
    const i = at.page, a = [at.x, at.y];
    let b = a;
    return {
      move(ev) {
        b = ptOn(i, ev);
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), L = 9 / View.S() * 1.4;
        const h1 = [b[0] - L * Math.cos(ang - 0.42), b[1] - L * Math.sin(ang - 0.42)], h2 = [b[0] - L * Math.cos(ang + 0.42), b[1] - L * Math.sin(ang + 0.42)];
        ovSet(i, "tool", `<line class="m-draw" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/><polyline class="m-draw" points="${h1[0]},${h1[1]} ${b[0]},${b[1]} ${h2[0]},${h2[1]}"/>`);
      },
      up(ev, moved) {
        ovSet(i, "tool", "");
        if (!moved || Math.hypot(b[0] - a[0], b[1] - a[1]) < 4) { if (!moved) toast("Arraste para desenhar a seta."); return; }
        objAdd(i, { kind: "arrow", a, b, color: Style.arrow.color, width: Style.arrow.width }, "seta");
      },
      cancel() { ovSet(i, "tool", ""); },
    };
  },
};

// ------------------------------------------------------------------ desenho à mão livre

const INK_WIDTHS = [{ v: 1, label: "Fino" }, { v: 2, label: "Médio" }, { v: 4, label: "Grosso" }, { v: 8, label: "Extra" }];

/** Tira pontos quase em linha reta (Ramer–Douglas–Peucker), para o traço ficar leve e liso. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, dmax = tol;
    for (let k = a + 1; k < b; k++) { const d = distToSeg(pts[k][0], pts[k][1], pts[a], pts[b]); if (d > dmax) { dmax = d; best = k; } }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}
const r2 = (v) => Math.round(v * 100) / 100;

Tools.draw = {
  id: "draw", label: "Desenhar", icon: "pen", key: "D", cursor: "pen", title: "Desenhar à mão livre",
  panel() {
    const s = Style.ink, set = (k, v) => { s[k] = v; saveStyle(); renderPanel(); };
    return [
      P_.sec(null, [P_.hint("Segure o botão e desenhe na folha, como uma caneta. Cada traço vira um objeto: dá para mover, mudar o tamanho, a cor ou excluir com <b>Selecionar</b>.")]),
      P_.sec("Cor", [P_.swatches(PALETTE, s.color, (c) => set("color", c))]),
      P_.sec("Espessura do traço", [
        P_.seg(INK_WIDTHS, INK_WIDTHS.reduce((a, w) => Math.abs(w.v - s.width) < Math.abs(a - s.width) ? w.v : a, INK_WIDTHS[0].v), (v) => set("width", v)),
        el("div", { class: "row" }, [P_.num(s.width, { min: 0.25, max: 40, step: 0.25, unit: "pt", label: "Espessura", onChange: (v) => set("width", v) })]),
      ]),
      P_.sec(null, [P_.check("Traço translúcido", s.soft, (v) => set("soft", v), "Como um marcador: o que está embaixo continua aparecendo.")]),
      P_.sec(null, [P_.hint("Segure <kbd>Shift</kbd> para fazer uma linha reta.")]),
    ];
  },
  hover(e, at) { setCursor(at && at.inside ? "pen" : ""); },
  down(e, at) {
    if (!at.inside) return null;
    const i = at.page, st = Style.ink, pts = [[at.x, at.y]];
    const color = rgbCss(st.color), op = st.soft ? 0.45 : 1;
    const draw = (list) => ovSet(i, "tool", `<polyline points="${list.map((p) => p[0] + "," + p[1]).join(" ")}" fill="none" stroke="${color}" stroke-opacity="${op}" stroke-width="${st.width}" stroke-linecap="round" stroke-linejoin="round"/>`);
    let straight = false;
    draw(pts);
    return {
      move(ev) {
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
        for (const ce of (evs.length ? evs : [ev])) pts.push(ptOn(i, ce));
        straight = ev.shiftKey;
        draw(straight ? [pts[0], pts[pts.length - 1]] : pts);
      },
      up(ev, moved) {
        const tol = Math.max(0.15, 0.5 / View.S());
        let list = straight ? [pts[0], pts[pts.length - 1]] : simplify(pts, tol);
        list = list.map((p) => [r2(p[0]), r2(p[1])]);
        objAdd(i, { kind: "ink", strokes: [list], color: st.color, width: st.width, opacity: st.soft ? 0.45 : 1 }, "desenho").then(() => ovSet(i, "tool", ""));
      },
      cancel() { ovSet(i, "tool", ""); },
    };
  },
};

// ------------------------------------------------------------------ marca-texto

/** Junta as palavras de cada linha num retângulo só. */
function lineQuads(c, idxs) {
  const out = [];
  let run = null;
  for (const n of [...idxs].sort((a, b) => a - b)) {
    const w = c.words[n];
    if (run && run.l === w.l && n === run.last + 1) { run.q[2] = w.q[2]; run.q[3] = w.q[3]; run.q[6] = w.q[6]; run.q[7] = w.q[7]; run.last = n; }
    else { if (run) out.push(run.q); run = { l: w.l, last: n, q: w.q.slice() }; }
  }
  if (run) out.push(run.q);
  return out;
}

Tools.highlight = {
  id: "highlight", label: "Marca-texto", icon: "highlight", key: "H", cursor: "text",
  panel() {
    const s = Style.hl;
    return [
      P_.sec(null, [P_.hint("Arraste por cima das palavras. Fora do texto, arraste um retângulo para destacar uma área do desenho.")]),
      P_.sec("Cor", [P_.swatches(HL_PALETTE, s.color, (c) => { s.color = c; saveStyle(); renderPanel(); })]),
    ];
  },
  hover(e, at) {
    if (!e || !at || !at.inside) { ovClear("hover"); return; }
    const n = Words.at(at.page, at.x, at.y, 1.5);
    setCursor(n >= 0 ? "text" : "cross");
  },
  down(e, at) {
    if (!at.inside) return null;
    const i = at.page;
    return wordSweep(i, at, {
      cls: "m-hit",
      done: (sel, rect, moved) => {
        const c = Words.get(i);
        let quads = null;
        if (sel.length && c) quads = lineQuads(c, sel);
        else if (rect && rect[2] - rect[0] > 2 && rect[3] - rect[1] > 2) quads = [rectQuad(rect)];
        if (!quads) return;
        objAdd(i, { kind: "highlight", quads, color: Style.hl.color }, "marca-texto");
      },
    });
  },
};
