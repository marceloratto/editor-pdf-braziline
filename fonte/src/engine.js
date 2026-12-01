/*
 * Editor de PDF · Braziline — motor
 *
 * Este arquivo roda dentro de um Web Worker (fora da tela principal) e usa o MuPDF
 * (WebAssembly) para ler, desenhar e alterar o PDF. Nada aqui acessa a rede.
 *
 * Convenção de coordenadas: tudo o que entra e sai daqui está em pontos (1/72 pol),
 * no espaço da página como ela é exibida — origem no canto superior esquerdo,
 * y para baixo, já considerando a rotação da página.
 *
 * Objetos criados pelo editor (texto, imagem, carimbo, marcações) são anotações PDF
 * marcadas com a chave privada /EQP. Enquanto o documento está aberto elas continuam
 * editáveis; ao salvar, por padrão, são incorporadas ao conteúdo da página.
 */
"use strict";

function createEngine(mupdf, options) {
  options = options || {};
  const emit = options.emit || function () {};

  const PDFPage = mupdf.PDFPage;
  const RGB = mupdf.ColorSpace.DeviceRGB;
  const IDENT = mupdf.Matrix.identity;
  const MARK = "EQP";
  const ENGINE_VERSION = "2.0";

  let pdf = null;           // PDFDocument aberto
  let docName = "";
  let redoBlocked = false;  // depois de uma operação que falhou, o "refazer" fica bloqueado
  let wasEncrypted = false;

  const openPages = new Map();   // índice -> PDFPage (nunca sobrevive a uma alteração)
  const listCache = new Map();   // índice -> DisplayList do conteúdo (sem anotações)
  const LIST_MAX = 3;
  const wordCache = new Map();   // índice -> { words, fonts, lines }
  const fontCache = new Map();   // nome -> { font, adv: Map }
  const apChecked = new Set();   // páginas cujas aparências de anotações já foram conferidas

  // ------------------------------------------------------------------ utilidades

  function fail(msg) { const e = new Error(msg); e.userMessage = msg; throw e; }
  function need() { if (!pdf) fail("Nenhum PDF aberto."); }

  const normRect = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
  const rectOfQuad = (q) => [
    Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]),
    Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7]),
  ];
  const quadOfRect = (r) => [r[0], r[1], r[2], r[1], r[0], r[3], r[2], r[3]];
  const quadCenter = (q) => [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];

  /** Ângulo da linha de base de um quad de texto, em graus, anti-horário como visto na tela. */
  function quadAngle(q) { return Math.atan2(-(q[3] - q[1]), q[2] - q[0]) * 180 / Math.PI; }
  function isAxisAligned(q) { const a = ((quadAngle(q) % 90) + 90) % 90; return a < 0.5 || a > 89.5; }

  /** Coordenadas (s, t) de um ponto dentro do quad: 0..1 ao longo da base e 0..1 na altura. */
  function quadLocal(x, y, q) {
    const ux = q[2] - q[0], uy = q[3] - q[1], vx = q[4] - q[0], vy = q[5] - q[1];
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-9) return null;
    const px = x - q[0], py = y - q[1];
    return [(px * vy - py * vx) / det, (ux * py - uy * px) / det];
  }
  function pointInQuad(x, y, q, tol) {
    const st = quadLocal(x, y, q); tol = tol || 0;
    return !!st && st[0] >= -tol && st[0] <= 1 + tol && st[1] >= -tol && st[1] <= 1 + tol;
  }
  /** Faixa central do quad: mantém a fração `keep` da altura e recua `inset` pt em cada ponta. */
  function bandOfQuad(q, keep, inset) {
    const ux = q[2] - q[0], uy = q[3] - q[1], vx = q[4] - q[0], vy = q[5] - q[1];
    const ul = Math.hypot(ux, uy) || 1;
    const a = Math.min(0.45, inset / ul), t = (1 - keep) / 2;
    const pt = (s, v) => [q[0] + ux * s + vx * v, q[1] + uy * s + vy * v];
    const p1 = pt(a, t), p2 = pt(1 - a, t), p3 = pt(a, 1 - t), p4 = pt(1 - a, 1 - t);
    return [p1[0], p1[1], p2[0], p2[1], p3[0], p3[1], p4[0], p4[1]];
  }

  /** Matriz da aparência que mantém um objeto "em pé" numa página girada. */
  function uprightMatrix(rot) {
    const th = rot * Math.PI / 180;
    const c = Math.round(Math.cos(th)), s = Math.round(Math.sin(th));
    return [c, s, -s, c, 0, 0];
  }

  function pageRotation(pg) {
    const r = pg.getObject().getInheritable("Rotate");
    return r && r.isNumber() ? (((r.asNumber() % 360) + 360) % 360) : 0;
  }

  // ------------------------------------------------------------------ páginas abertas e caches

  function P(i) {
    let pg = openPages.get(i);
    if (!pg) {
      if (i < 0 || i >= pdf.countPages()) fail("Página inexistente.");
      pg = pdf.loadPage(i);
      openPages.set(i, pg);
    }
    return pg;
  }

  /**
   * Fecha todas as páginas abertas e descarta os caches das páginas alteradas.
   * `changed` é "all" ou uma lista de índices. Precisa ser chamado em toda alteração:
   * uma página mantida aberta guardaria a lista antiga de anotações.
   */
  function invalidate(changed) {
    for (const pg of openPages.values()) { try { pg.destroy(); } catch (e) { /* já liberada */ } }
    openPages.clear();
    if (changed === "all") {
      for (const l of listCache.values()) { try { l.destroy(); } catch (e) { /* idem */ } }
      listCache.clear(); wordCache.clear(); apChecked.clear();
    } else if (changed) {
      for (const i of changed) {
        const l = listCache.get(i);
        if (l) { try { l.destroy(); } catch (e) { /* idem */ } listCache.delete(i); }
        wordCache.delete(i); apChecked.delete(i);
      }
    }
  }

  function getList(i) {
    let l = listCache.get(i);
    if (l) { listCache.delete(i); listCache.set(i, l); return l; }
    const pg = P(i);
    l = new mupdf.DisplayList(pg.getBounds());
    const dev = new mupdf.DisplayListDevice(l);
    try {
      pg.runPageContents(dev, IDENT);
      pg.runPageWidgets(dev, IDENT);
      dev.close();
    } finally { dev.destroy(); }
    listCache.set(i, l);
    while (listCache.size > LIST_MAX) {
      const k = listCache.keys().next().value;
      try { listCache.get(k).destroy(); } catch (e) { /* idem */ }
      listCache.delete(k);
    }
    return l;
  }

  // ------------------------------------------------------------------ histórico (desfazer/refazer)

  function journalState() {
    if (!pdf) return { canUndo: false, canRedo: false, undoName: null, redoName: null, position: 0, count: 0 };
    const j = pdf.getJournal();
    const canRedo = pdf.canRedo() && !redoBlocked;
    return {
      canUndo: pdf.canUndo(), canRedo,
      undoName: j.steps[j.position - 1] || null,
      redoName: canRedo ? (j.steps[j.position] || null) : null,
      position: j.position, count: j.steps.length,
    };
  }

  /**
   * Executa `fn` como uma única etapa do histórico. Se `fn` falhar, a etapa é desfeita.
   * `changed` ("all" ou lista de índices) diz quais páginas precisam ser redesenhadas.
   */
  function op(name, changed, fn) {
    need();
    invalidate(null);
    const before = pdf.getJournal().position;
    pdf.beginOperation(name);
    let ok = false, result;
    try { result = fn(); ok = true; }
    finally {
      invalidate(changed);
      try { pdf.endOperation(); } catch (e) { /* nada a encerrar */ }
      const after = pdf.getJournal().position;
      if (!ok) {
        if (after > before) { try { pdf.undo(); } catch (e) { /* segue */ } redoBlocked = true; }
        invalidate("all");
      } else if (after > before) {
        redoBlocked = false;
      }
    }
    return result;
  }

  function undo() {
    need();
    if (!pdf.canUndo()) return info();
    invalidate("all"); pdf.undo(); invalidate("all");
    return info();
  }
  function redo() {
    need();
    if (!pdf.canRedo() || redoBlocked) return info();
    invalidate("all"); pdf.redo(); invalidate("all");
    return info();
  }

  // ------------------------------------------------------------------ abrir, fechar, informações

  function close() {
    if (!pdf) return;
    invalidate("all");
    try { pdf.destroy(); } catch (e) { /* idem */ }
    pdf = null; docName = ""; redoBlocked = false; wasEncrypted = false;
  }

  let locked = null;        // PDF com senha aguardando a senha: { bytes, name }

  /** Tenta de novo, com a senha, o último PDF que pediu senha. */
  function unlock(password) {
    if (!locked) fail("Nenhum PDF aguardando senha.");
    return open(locked.bytes, locked.name, password);
  }

  /** Abre um PDF. Devolve { needsPassword: true } quando é preciso informar a senha. */
  function open(bytes, name, password) {
    close();
    let d;
    try { d = mupdf.Document.openDocument(bytes, "application/pdf"); }
    catch (e) { fail("Não foi possível abrir este arquivo. Ele pode estar danificado ou não ser um PDF."); }
    let p = null;
    try { p = d.asPDF(); } catch (e) { p = null; }
    if (!p) { try { d.destroy(); } catch (e) { /* idem */ } fail("Este arquivo não é um PDF."); }
    let encrypted = false;
    if (p.needsPassword()) {
      encrypted = true;
      if (password == null) { p.destroy(); locked = { bytes, name }; return { needsPassword: true }; }
      if (!p.authenticatePassword(String(password))) { p.destroy(); locked = { bytes, name }; return { needsPassword: true, wrong: true }; }
    }
    locked = null;
    pdf = p; docName = name || "documento.pdf"; wasEncrypted = encrypted; redoBlocked = false;
    pdf.enableJournal();
    const r = info();
    r.encrypted = encrypted;
    try { r.repaired = pdf.wasRepaired(); } catch (e) { r.repaired = false; }
    return r;
  }

  function info() {
    need();
    const n = pdf.countPages(), pages = [];
    for (let i = 0; i < n; i++) {
      const pg = pdf.loadPage(i);
      try {
        const b = pg.getBounds();
        pages.push({ w: b[2] - b[0], h: b[3] - b[1], rot: pageRotation(pg) });
      } finally { pg.destroy(); }
    }
    return { name: docName, count: n, pages, journal: journalState() };
  }

  // ------------------------------------------------------------------ desenho

  /**
   * Desenha uma região da página. `k` = pixels por ponto; x, y, w, h em pixels.
   * Sem `annots`, desenha só o conteúdo da página (os objetos são desenhados à parte).
   */
  function renderRegion(a) {
    need();
    const x = Math.floor(a.x), y = Math.floor(a.y), w = Math.max(1, Math.ceil(a.w)), h = Math.max(1, Math.ceil(a.h));
    if (w * h > 48e6) fail("Região grande demais para desenhar.");
    const pix = new mupdf.Pixmap(RGB, [x, y, x + w, y + h], true);
    try {
      pix.clear(255);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.scale(a.k, a.k), pix);
      try {
        if (a.annots) P(a.page).run(dev, IDENT);
        else getList(a.page).run(dev, IDENT);
        dev.close();
      } finally { dev.destroy(); }
      const px = pix.getPixels();
      const out = new Uint8ClampedArray(px.length);
      out.set(px);
      return { page: a.page, k: a.k, x, y, w: pix.getWidth(), h: pix.getHeight(), pixels: out };
    } finally { pix.destroy(); }
  }

  function findAnnot(pg, id) {
    const list = pg.getAnnotations();
    for (let i = 0; i < list.length; i++) {
      const num = list[i].getObject().asIndirect();
      if ((num || -(i + 1)) === id) return list[i];
    }
    return null;
  }

  /** Desenha um objeto (anotação) sozinho, com fundo transparente. */
  function renderObject(a) {
    need();
    const an = findAnnot(P(a.page), a.id);
    if (!an) return null;
    const b = an.getBounds(), bw = b[2] - b[0], bh = b[3] - b[1];
    if (!(bw > 0.01 && bh > 0.01)) return null;
    const maxPx = a.maxPixels || 4e6;
    let k = a.k;
    if (bw * bh * k * k > maxPx) k = Math.sqrt(maxPx / (bw * bh));
    const pix = an.toPixmap(mupdf.Matrix.scale(k, k), RGB, true);
    try {
      const px = pix.getPixels();
      const out = new Uint8ClampedArray(px.length);
      // O MuPDF entrega cores pré-multiplicadas pelo alfa; o canvas espera cores "puras".
      for (let i = 0; i < px.length; i += 4) {
        const al = px[i + 3];
        if (al === 255) { out[i] = px[i]; out[i + 1] = px[i + 1]; out[i + 2] = px[i + 2]; out[i + 3] = 255; }
        else if (al !== 0) {
          const f = 255 / al;
          out[i] = px[i] * f; out[i + 1] = px[i + 1] * f; out[i + 2] = px[i + 2] * f; out[i + 3] = al;
        }
      }
      return { page: a.page, id: a.id, k, x: pix.getX(), y: pix.getY(), w: pix.getWidth(), h: pix.getHeight(), bounds: b, pixels: out };
    } finally { pix.destroy(); }
  }

  // ------------------------------------------------------------------ texto da página

  const isSpace = (c) => c === " " || c === " " || c === "\t" || c === "\n" || c === "\r";

  /**
   * Lê o texto da página uma vez e guarda: as palavras (com posição, fonte, tamanho e cor)
   * e as linhas (texto corrido + quad de cada caractere, usadas na busca).
   */
  function pageText(i) {
    need();
    let c = wordCache.get(i);
    if (c) return c;
    const pg = P(i);
    const st = pg.toStructuredText("preserve-whitespace");
    const fontIds = new Map(), fonts = [], out = [], lines = [];
    let cur = null, line = -1, lt = null, lq = null, lo = null, lf = null, ls = null, lc = null;
    const flush = () => { if (cur) { out.push(cur); cur = null; } };
    const fontId = (font) => {
      let fid = fontIds.get(font.pointer);
      if (fid === undefined) {
        fid = fonts.length; fontIds.set(font.pointer, fid);
        fonts.push({ name: font.getName(), bold: font.isBold(), italic: font.isItalic(), serif: font.isSerif(), mono: font.isMono() });
      }
      return fid;
    };
    const c8 = (v) => Math.max(0, Math.min(255, Math.round((v || 0) * 255)));
    try {
      st.walk({
        beginLine() { flush(); line++; lt = []; lq = []; lo = []; lf = []; ls = []; lc = []; },
        endLine() {
          flush();
          if (lt && lt.length) lines.push({ t: lt.join(""), q: Float32Array.from(lq), o: Float32Array.from(lo), f: Int32Array.from(lf), s: Float32Array.from(ls), c: Uint32Array.from(lc) });
          lt = lq = lo = lf = ls = lc = null;
        },
        onChar(ch, origin, font, size, quad, color) {
          const fid = fontId(font);
          if (lt) {
            lt.push(ch); for (let k = 0; k < 8; k++) lq.push(quad[k]);
            lo.push(origin[0], origin[1]); lf.push(fid); ls.push(size);
            lc.push(c8(color[0]) * 65536 + c8(color[1]) * 256 + c8(color[2]));
          }
          if (isSpace(ch)) { flush(); return; }
          if (!cur) {
            cur = { t: ch, q: [quad[0], quad[1], quad[2], quad[3], quad[4], quad[5], quad[6], quad[7]], o: [origin[0], origin[1]], l: line, f: fid, s: size, c: [color[0] || 0, color[1] || 0, color[2] || 0] };
          } else {
            cur.t += ch;
            cur.q[2] = quad[2]; cur.q[3] = quad[3]; cur.q[6] = quad[6]; cur.q[7] = quad[7];
          }
        },
      });
      flush();
    } finally { st.destroy(); }
    c = { words: out, fonts, lines };
    wordCache.set(i, c);
    return c;
  }

  function words(i) { const c = pageText(i); return { words: c.words, fonts: c.fonts }; }

  /** Caracteres (não brancos) da página: quad e centro. Usado para apagar com precisão. */
  function pageChars(pg) {
    const st = pg.toStructuredText("preserve-whitespace");
    const out = [];
    try {
      st.walk({
        onChar(ch, origin, font, size, quad) {
          if (isSpace(ch)) return;
          out.push({ q: quad, cx: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, cy: (quad[1] + quad[3] + quad[5] + quad[7]) / 4, s: size });
        },
      });
    } finally { st.destroy(); }
    return out;
  }

  // ---- busca

  const foldCache = new Map();
  /** Tira acentos (e, se pedido, iguala maiúsculas/minúsculas), sempre devolvendo um caractere. */
  function foldChar(ch, keepCase) {
    const key = keepCase ? "C" + ch : ch;
    let f = foldCache.get(key);
    if (f !== undefined) return f;
    f = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (!keepCase) f = f.toLowerCase();
    f = f.length >= 1 ? f[0] : ch;
    if (isSpace(f)) f = " ";
    foldCache.set(key, f);
    return f;
  }
  /** Versão "dobrada" de uma linha, com espaços repetidos unidos, e o índice original de cada caractere. */
  function foldLine(text, keepCase) {
    const out = [], map = [];
    let lastSpace = true;
    for (let k = 0; k < text.length; k++) {
      const f = foldChar(text[k], keepCase);
      if (f === " ") { if (lastSpace) continue; lastSpace = true; } else lastSpace = false;
      out.push(f); map.push(k);
    }
    return { s: out.join(""), map };
  }

  /**
   * Busca em um intervalo de páginas [from, to). Não diferencia acentos; por padrão também
   * não diferencia maiúsculas de minúsculas. Devolve os trechos encontrados.
   */
  function searchPages(a) {
    need();
    const keepCase = !!a.caseSensitive;
    const needle = foldLine(String(a.query || "").trim(), keepCase).s.trim();
    const n = pdf.countPages(), from = Math.max(0, a.from || 0), to = Math.min(n, a.to == null ? n : a.to);
    const hits = [];
    if (!needle) return { hits, from, to };
    for (let i = from; i < to; i++) {
      const cached = wordCache.has(i);
      const lines = pageText(i).lines;
      let found = 0;
      for (const ln of lines) {
        const key = keepCase ? "_fc" : "_f";
        const fl = ln[key] || (ln[key] = foldLine(ln.t, keepCase));
        let at = -1;
        while ((at = fl.s.indexOf(needle, at + 1)) >= 0) {
          const i0 = fl.map[at] * 8, i1 = fl.map[at + needle.length - 1] * 8, q = ln.q;
          const quad = [q[i0], q[i0 + 1], q[i1 + 2], q[i1 + 3], q[i0 + 4], q[i0 + 5], q[i1 + 6], q[i1 + 7]];
          hits.push({ page: i, quads: [quad], rect: rectOfQuad(quad) });
          found++;
        }
      }
      // frase que continua na linha seguinte: deixa o MuPDF procurar
      if (!found && needle.includes(" ")) {
        const res = P(i).search(String(a.query).trim(), keepCase ? "" : "ignore-case,ignore-diacritics");
        for (const quads of res) hits.push({ page: i, quads, rect: rectOfQuad(quads.length === 1 ? quads[0] : unionQuads(quads)) });
      }
      // em documentos longos, não acumula o texto de todas as páginas na memória
      if (!cached && to - from > 8) { wordCache.delete(i); const pg = openPages.get(i); if (pg) { pg.destroy(); openPages.delete(i); } }
    }
    return { hits, from, to };
  }
  function unionQuads(quads) {
    let r = rectOfQuad(quads[0]);
    for (let i = 1; i < quads.length; i++) {
      const b = rectOfQuad(quads[i]);
      r = [Math.min(r[0], b[0]), Math.min(r[1], b[1]), Math.max(r[2], b[2]), Math.max(r[3], b[3])];
    }
    return quadOfRect(r);
  }

  /** Palavras cujo centro cai dentro das áreas indicadas (para conferir o que foi apagado). */
  function textInAreas(a) {
    need();
    const out = [];
    for (const m of a.areas) {
      const ws = words(m.page).words, found = [];
      for (const w of ws) {
        const c = quadCenter(w.q);
        const inside = m.quad ? pointInQuad(c[0], c[1], m.quad, 0.02)
          : (c[0] >= m.rect[0] && c[0] <= m.rect[2] && c[1] >= m.rect[1] && c[1] <= m.rect[3]);
        if (inside) found.push(w.t);
      }
      if (found.length) out.push({ page: m.page, text: found.join(" ") });
    }
    return out;
  }

  // ------------------------------------------------------------------ fontes e composição de texto

  const FAMILIES = {
    sans: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
    serif: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
    mono: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
  };
  function fontRec(name) {
    let r = fontCache.get(name);
    if (!r) { r = { font: new mupdf.Font(name), adv: new Map() }; fontCache.set(name, r); }
    return r;
  }
  function fontFor(family, bold, italic) {
    const fam = FAMILIES[family] || FAMILIES.sans;
    return fontRec(fam[(bold ? 1 : 0) + (italic ? 2 : 0)]);
  }
  /** Fonte e avanço de um caractere; cai para a fonte Symbol (letras gregas, sinais) e depois para "?". */
  function glyphOf(rec, ch) {
    let g = rec.adv.get(ch);
    if (g) return g;
    let font = rec.font, gid = font.encodeCharacter(ch);
    if (!gid) {
      const sym = fontRec("Symbol");
      const sg = sym.font.encodeCharacter(ch);
      if (sg) { font = sym.font; gid = sg; }
    }
    let out = ch;
    if (!gid) { out = "?"; font = rec.font; gid = font.encodeCharacter("?"); }
    g = { font, ch: out, adv: font.advanceGlyph(gid, 0) };
    rec.adv.set(ch, g);
    return g;
  }
  function measure(rec, str, size, hs) {
    let w = 0;
    for (const ch of str) w += glyphOf(rec, ch).adv;
    return w * size * (hs || 1);
  }

  /** Quebra o texto em linhas (por parágrafo e, se houver largura fixa, por palavras). */
  function breakLines(rec, text, size, hs, wrap) {
    const paras = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
    if (!wrap) return paras;
    const lines = [];
    for (const para of paras) {
      const tokens = para.split(/(\s+)/);
      let cur = "";
      for (let tk of tokens) {
        if (!tk) continue;
        if (measure(rec, cur + tk, size, hs) <= wrap) { cur += tk; continue; }
        if (cur.trim()) { lines.push(cur.replace(/\s+$/, "")); cur = ""; }
        tk = tk.replace(/^\s+/, "");
        // palavra mais larga que a caixa: quebra por caracteres
        while (tk && measure(rec, tk, size, hs) > wrap) {
          let n = 1;
          const chars = Array.from(tk);
          while (n < chars.length && measure(rec, chars.slice(0, n + 1).join(""), size, hs) <= wrap) n++;
          lines.push(chars.slice(0, n).join(""));
          tk = chars.slice(n).join("");
        }
        cur = tk;
      }
      lines.push(cur.replace(/\s+$/, ""));
    }
    return lines;
  }

  function roundRectPath(x0, y0, x1, y1, r) {
    r = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
    const k = 0.5523 * r, p = new mupdf.Path();
    if (r === 0) { p.rect(x0, y0, x1, y1); return p; }
    p.moveTo(x0 + r, y0); p.lineTo(x1 - r, y0); p.curveTo(x1 - r + k, y0, x1, y0 + r - k, x1, y0 + r);
    p.lineTo(x1, y1 - r); p.curveTo(x1, y1 - r + k, x1 - r + k, y1, x1 - r, y1);
    p.lineTo(x0 + r, y1); p.curveTo(x0 + r - k, y1, x0, y1 - r + k, x0, y1 - r);
    p.lineTo(x0, y0 + r); p.curveTo(x0, y0 + r - k, x0 + r - k, y0, x0 + r, y0);
    p.closePath();
    return p;
  }
  function strokeOf(width) {
    return new mupdf.StrokeState({ lineCap: "Round", lineJoin: "Round", lineWidth: width, miterLimit: 10 });
  }

  /** Escreve uma linha de texto (com troca de fonte quando falta o caractere). Devolve a largura. */
  function showLine(dev, ctm, rec, str, size, hs, x, y, color) {
    const text = new mupdf.Text();
    let m = [size * hs, 0, 0, -size, x, y], run = "", runFont = null, any = false;
    const flush = () => { if (run) { m = text.showString(runFont, m, run); any = true; run = ""; } };
    for (const ch of str) {
      const g = glyphOf(rec, ch);
      if (g.font !== runFont) { flush(); runFont = g.font; }
      run += g.ch;
    }
    flush();
    if (any) dev.fillText(text, ctm, RGB, color, 1);
    text.destroy();
  }

  /**
   * Monta a aparência de um objeto de texto (kinds "text" e "note").
   * Devolve a lista de desenho, o tamanho da caixa e onde ficou a origem da 1ª linha.
   */
  function buildText(p) {
    const size = Math.max(1, +p.size || 10), hs = +p.hs || 1;
    const rec = fontFor(p.font || "sans", !!p.bold, !!p.italic);
    const asc = size * 1.0, desc = size * 0.3, lead = size * (+p.lh || 1.2);
    const pad = p.pad != null ? +p.pad : (p.k === "note" ? size * 0.55 : size * 0.12);
    const wrap = p.wrap ? Math.max(size, +p.wrap - 2 * pad) : 0;
    const lines = breakLines(rec, p.text, size, hs, wrap);
    const widths = lines.map((l) => measure(rec, l, size, hs));
    const inner = wrap || Math.max(size * 0.3, ...widths);
    const w = inner + 2 * pad, h = 2 * pad + asc + desc + lead * (lines.length - 1);

    // rotação própria do texto (texto vertical ou inclinado em desenhos)
    const ang = (+p.angle || 0) * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    let T = [ca, -sa, sa, ca, 0, 0];
    const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => [x * T[0] + y * T[2], x * T[1] + y * T[3]]);
    const minX = Math.min(...corners.map((c) => c[0])), minY = Math.min(...corners.map((c) => c[1]));
    const maxX = Math.max(...corners.map((c) => c[0])), maxY = Math.max(...corners.map((c) => c[1]));
    T = [T[0], T[1], T[2], T[3], -minX, -minY];
    const bw = maxX - minX, bh = maxY - minY;

    const list = new mupdf.DisplayList([0, 0, bw, bh]);
    const dev = new mupdf.DisplayListDevice(list);
    try {
      if (p.fill || p.border) {
        const bwid = p.border ? (+p.bw || 0.75) : 0;
        const path = roundRectPath(bwid / 2, bwid / 2, w - bwid / 2, h - bwid / 2, Math.min(3, size * 0.3));
        if (p.fill) dev.fillPath(path, false, T, RGB, p.fill, 1);
        if (p.border) { const st = strokeOf(bwid); dev.strokePath(path, st, T, RGB, p.border, 1); st.destroy(); }
        path.destroy();
      }
      const color = p.color || [0, 0, 0];
      for (let i = 0; i < lines.length; i++) {
        let x = pad;
        if (p.align === "center") x = pad + (inner - widths[i]) / 2;
        else if (p.align === "right") x = pad + (inner - widths[i]);
        showLine(dev, T, rec, lines[i], size, hs, x, pad + asc + i * lead, color);
      }
      dev.close();
    } finally { dev.destroy(); }

    const tp = (x, y) => [x * T[0] + y * T[2] + T[4], x * T[1] + y * T[3] + T[5]];
    let x0 = pad;
    if (p.align === "center") x0 = pad + (inner - widths[0]) / 2; else if (p.align === "right") x0 = pad + (inner - widths[0]);
    return {
      list, w: bw, h: bh,
      originL: tp(x0, pad + asc),                 // início da linha de base da 1ª linha
      originR: tp(x0 + widths[0], pad + asc),     // fim da linha de base da 1ª linha
      topLeft: tp(0, 0),
    };
  }

  /** Aparência de um carimbo de texto (borda dupla arredondada). */
  function buildStamp(p) {
    const color = p.color || [0.84, 0.1, 0.12];
    const hasSub = !!(p.sub && String(p.sub).trim());
    const main = fontFor("sans", true, false), subf = fontFor("sans", false, false);
    const size = 18, ssize = 8, padX = 14;
    const tw = measure(main, p.text || "", size, 1), sw = hasSub ? measure(subf, p.sub, ssize, 1) : 0;
    const w = Math.max(tw, sw) + 2 * padX, h = hasSub ? 50 : 38;
    const list = new mupdf.DisplayList([0, 0, w, h]);
    const dev = new mupdf.DisplayListDevice(list);
    try {
      const outer = roundRectPath(1.25, 1.25, w - 1.25, h - 1.25, 7), so = strokeOf(2.5);
      dev.strokePath(outer, so, IDENT, RGB, color, 1);
      const inner = roundRectPath(4.6, 4.6, w - 4.6, h - 4.6, 4.2), si = strokeOf(0.7);
      dev.strokePath(inner, si, IDENT, RGB, color, 1);
      outer.destroy(); inner.destroy(); so.destroy(); si.destroy();
      showLine(dev, IDENT, main, p.text || "", size, 1, (w - tw) / 2, hasSub ? 24.5 : 25.5, color);
      if (hasSub) showLine(dev, IDENT, subf, p.sub, ssize, 1, (w - sw) / 2, 38.5, color);
      dev.close();
    } finally { dev.destroy(); }
    return { list, w, h };
  }

  function buildImage(image, w, h) {
    const list = new mupdf.DisplayList([0, 0, w, h]);
    const dev = new mupdf.DisplayListDevice(list);
    try { dev.fillImage(image, [w, 0, 0, h, 0, 0], 1); dev.close(); } finally { dev.destroy(); }
    return list;
  }

  // ------------------------------------------------------------------ objetos (anotações)

  function readMark(an) {
    const m = an.getObject().get(MARK);
    if (m && m.isString()) { try { return JSON.parse(m.asString()); } catch (e) { return null; } }
    return null;
  }
  function writeMark(an, data) { an.getObject().put(MARK, pdf.newString(JSON.stringify(data))); }

  /** Grava o /Rect direto no dicionário (não dispara a recriação da aparência pelo MuPDF). */
  function putRectDirect(pg, an, rect) {
    const r = normRect(mupdf.Rect.transform(rect, mupdf.Matrix.invert(pg.getTransform())));
    const arr = pdf.newArray();
    for (const v of r) arr.push(pdf.newReal(v));
    an.getObject().put("Rect", arr);
  }

  const safe = (fn, dflt) => { try { return fn(); } catch (e) { return dflt; } };
  const SKIP_TYPES = { Link: 1, Popup: 1, Widget: 1 };

  function describe(an, idx) {
    const type = an.getType();
    if (SKIP_TYPES[type]) return null;
    const num = an.getObject().asIndirect();
    const data = readMark(an);
    const d = { id: num || -(idx + 1), type, kind: data ? data.k : "other", ours: !!data, bounds: an.getBounds() };
    if (an.hasRect()) d.rect = safe(() => an.getRect(), d.bounds); else d.rect = d.bounds;
    if (type === "Line" && an.hasLine()) d.line = safe(() => an.getLine(), null);
    if (an.hasQuadPoints()) d.quads = safe(() => an.getQuadPoints(), null);
    if (type === "Ink") d.strokes = safe(() => an.getInkList(), null);
    if (data) {
      d.props = data;
      if (data.k === "rect" || data.k === "cloud" || data.k === "arrow" || data.k === "highlight" || data.k === "ink") {
        d.props = Object.assign({}, data, {
          color: safe(() => an.getColor(), [0, 0, 0]),
          width: an.hasBorder() ? safe(() => an.getBorderWidth(), 1) : 0,
          opacity: safe(() => an.getOpacity(), 1),
        });
      }
    } else {
      d.contents = safe(() => an.getContents(), "");
    }
    return d;
  }

  /** Cria aparências que faltam em anotações vindas de outros programas (uma vez por página). */
  function ensureAppearances(i) {
    if (apChecked.has(i)) return;
    apChecked.add(i);
    const pg = P(i);
    if (!pg.getAnnotations().length) return;
    try { pdf.beginImplicitOperation(); pg.update(); pdf.endOperation(); }
    catch (e) { try { pdf.endOperation(); } catch (e2) { /* segue */ } }
  }

  function objects(i) {
    need();
    ensureAppearances(i);
    const list = P(i).getAnnotations(), out = [];
    for (let k = 0; k < list.length; k++) { const d = describe(list[k], k); if (d) out.push(d); }
    return out;
  }

  // ---- formas nativas (aparência feita pelo MuPDF)

  function styleShape(an, s) {
    if (s.color) an.setColor(s.color);
    if (s.width != null && an.hasBorder()) an.setBorderWidth(s.width);
    if (s.fill !== undefined && an.hasInteriorColor()) an.setInteriorColor(s.fill || []);
    if (s.opacity != null) an.setOpacity(s.opacity);
  }

  function createShape(pg, s) {
    let an;
    if (s.kind === "rect" || s.kind === "cloud") {
      an = pg.createAnnotation("Square");
      an.setRect(normRect(s.rect));
      styleShape(an, { color: s.color || [0.84, 0.1, 0.12], width: s.width != null ? s.width : 1.5, fill: s.fill, opacity: s.opacity });
      if (s.kind === "cloud") { an.setBorderEffect("Cloudy"); an.setBorderEffectIntensity(s.intensity || 1.6); }
    } else if (s.kind === "arrow") {
      an = pg.createAnnotation("Line");
      an.setLine(s.a, s.b);
      an.setLineEndingStyles("None", "ClosedArrow");
      const c = s.color || [0.84, 0.1, 0.12];
      an.setColor(c); an.setInteriorColor(c);
      an.setBorderWidth(s.width != null ? s.width : 1.8);
      if (s.opacity != null) an.setOpacity(s.opacity);
    } else if (s.kind === "ink") {
      const strokes = (s.strokes || []).filter((st) => st && st.length);
      if (!strokes.length) fail("Desenho vazio.");
      an = pg.createAnnotation("Ink");
      an.setInkList(strokes.map((st) => st.length === 1 ? [st[0], [st[0][0] + 0.01, st[0][1]]] : st));
      an.setColor(s.color || [0.1, 0.4, 0.86]);
      an.setBorderWidth(s.width != null ? s.width : 2);
      if (s.opacity != null) an.setOpacity(s.opacity);
    } else if (s.kind === "highlight") {
      an = pg.createAnnotation("Highlight");
      an.setQuadPoints(s.quads);
      an.setColor(s.color || [1, 0.9, 0.2]);
      if (s.opacity != null) an.setOpacity(s.opacity);
    } else {
      fail("Tipo de objeto desconhecido.");
    }
    writeMark(an, { k: s.kind });
    an.update();
    return an;
  }

  // ---- objetos com aparência própria (texto, nota, imagem, carimbo)

  function setCustom(pg, an, rect, list) {
    an.setRect(normRect(rect));
    return list; // a aparência é aplicada por último, em applyCustom
  }
  function applyCustom(pg, an, list) {
    an.setAppearanceFromDisplayList(null, null, uprightMatrix(pageRotation(pg)), list);
    an.update();
    list.destroy();
  }

  /** Posiciona e desenha um objeto de texto a partir das suas propriedades (inclui a âncora). */
  function placeText(pg, an, props) {
    const b = buildText(props);
    const anchor = props.anchor || "tl";
    const ref = anchor === "bl" ? b.originL : anchor === "br" ? b.originR : [0, 0];
    const x = props.px - ref[0], y = props.py - ref[1];
    setCustom(pg, an, [x, y, x + b.w, y + b.h], b.list);
    writeMark(an, props);
    applyCustom(pg, an, b.list);
  }

  const TEXT_DEFAULTS = { font: "sans", bold: false, italic: false, size: 11, color: [0, 0, 0], hs: 1, angle: 0, align: "left", wrap: 0, anchor: "tl" };
  const NOTE_DEFAULTS = { size: 10, wrap: 170, fill: [1, 0.96, 0.72], border: [0.86, 0.7, 0.15], bw: 0.75 };

  function cleanTextProps(s, kind) {
    const p = Object.assign({}, TEXT_DEFAULTS, kind === "note" ? NOTE_DEFAULTS : {}, s, { k: kind });
    delete p.kind; delete p.page; delete p.id;
    p.text = String(p.text == null ? "" : p.text);
    return p;
  }

  function addObject(i, s) {
    need();
    const names = { ink: "Desenho", rect: "Retângulo", cloud: "Nuvem de revisão", arrow: "Seta", highlight: "Marca-texto", text: "Texto", note: "Nota", image: "Imagem", stamp: "Carimbo" };
    return op("Inserir " + (names[s.kind] || "objeto").toLowerCase(), [i], () => {
      const pg = P(i);
      let an;
      if (s.kind === "text" || s.kind === "note") {
        an = pg.createAnnotation("FreeText");
        placeText(pg, an, cleanTextProps(s, s.kind));
      } else if (s.kind === "image") {
        if (!s.data) fail("Imagem vazia.");
        let img;
        try { img = new mupdf.Image(s.data); } catch (e) { fail("Formato de imagem não reconhecido."); }
        an = pg.createAnnotation("Stamp");
        const list = buildImage(img, s.w, s.h);
        setCustom(pg, an, [s.x, s.y, s.x + s.w, s.y + s.h], list);
        writeMark(an, { k: "image", name: s.name || "" });
        applyCustom(pg, an, list);
        img.destroy();
      } else if (s.kind === "stamp") {
        an = pg.createAnnotation("Stamp");
        const props = { k: "stamp", text: String(s.text || ""), sub: s.sub ? String(s.sub) : "", color: s.color || [0.84, 0.1, 0.12] };
        const b = buildStamp(props);
        const scale = s.h ? s.h / b.h : (s.scale || 1);
        setCustom(pg, an, [s.x, s.y, s.x + b.w * scale, s.y + b.h * scale], b.list);
        writeMark(an, props);
        applyCustom(pg, an, b.list);
      } else {
        an = createShape(pg, s);
      }
      const id = an.getObject().asIndirect();
      return { id, object: describe(an, 0) };
    });
  }

  function shiftQuads(quads, dx, dy) { return quads.map((q) => q.map((v, j) => v + (j % 2 === 0 ? dx : dy))); }

  /**
   * Altera um objeto. O `patch` pode trazer:
   *  - move: [dx, dy]            desloca
   *  - rect: [x0, y0, x1, y1]    novo retângulo (formas, imagem, carimbo; em texto, redimensiona)
   *  - scale: n                  em texto, multiplica o tamanho da fonte (usado ao arrastar o canto)
   *  - a, b                      pontas da seta
   *  - demais chaves             propriedades (cor, espessura, texto, fonte…)
   */
  function updateObject(i, id, patch) {
    need();
    return op("Alterar objeto", [i], () => {
      const pg = P(i), an = findAnnot(pg, id);
      if (!an) fail("Objeto não encontrado.");
      const data = readMark(an);
      if (!data) fail("Este objeto veio de outro programa e não pode ser alterado aqui.");
      const k = data.k;
      const mv = patch.move || null;

      if (k === "text" || k === "note") {
        const props = Object.assign({}, data);
        for (const key of Object.keys(patch)) if (key !== "move" && key !== "rect" && key !== "scale") props[key] = patch[key];
        if (patch.scale && patch.scale > 0) {
          props.size = Math.max(2, props.size * patch.scale);
          if (props.wrap) props.wrap *= patch.scale;
        }
        if (mv) { props.px += mv[0]; props.py += mv[1]; }
        if (patch.rect) {
          // reposiciona pelo canto superior esquerdo do novo retângulo
          const r = normRect(patch.rect), b = buildText(props);
          const ref = props.anchor === "bl" ? b.originL : props.anchor === "br" ? b.originR : [0, 0];
          props.px = r[0] + ref[0]; props.py = r[1] + ref[1];
          b.list.destroy();
        }
        const onlyMove = mv && Object.keys(patch).length === 1;
        if (onlyMove) {
          const r = an.getRect();
          putRectDirect(pg, an, [r[0] + mv[0], r[1] + mv[1], r[2] + mv[0], r[3] + mv[1]]);
          writeMark(an, props);
        } else {
          placeText(pg, an, props);
        }
      } else if (k === "image" || k === "stamp") {
        let r = an.getRect();
        if (mv) r = [r[0] + mv[0], r[1] + mv[1], r[2] + mv[0], r[3] + mv[1]];
        if (patch.rect) r = normRect(patch.rect);
        if (k === "stamp" && (patch.text !== undefined || patch.sub !== undefined || patch.color !== undefined)) {
          const props = Object.assign({}, data);
          for (const key of ["text", "sub", "color"]) if (patch[key] !== undefined) props[key] = patch[key];
          const b = buildStamp(props);
          const hgt = r[3] - r[1], wid = b.w * (hgt / b.h);
          setCustom(pg, an, [r[0], r[1], r[0] + wid, r[1] + hgt], b.list);
          writeMark(an, props);
          applyCustom(pg, an, b.list);
        } else {
          putRectDirect(pg, an, r);
        }
      } else if (k === "rect" || k === "cloud") {
        let r = an.getRect();
        if (mv) r = [r[0] + mv[0], r[1] + mv[1], r[2] + mv[0], r[3] + mv[1]];
        if (patch.rect) r = normRect(patch.rect);
        an.setRect(r);
        styleShape(an, patch);
        if (k === "cloud" && patch.intensity) an.setBorderEffectIntensity(patch.intensity);
        an.update();
      } else if (k === "arrow") {
        let l = an.getLine();
        let a = l[0], b = l[1];
        if (mv) { a = [a[0] + mv[0], a[1] + mv[1]]; b = [b[0] + mv[0], b[1] + mv[1]]; }
        if (patch.a) a = patch.a;
        if (patch.b) b = patch.b;
        an.setLine(a, b);
        if (patch.color) { an.setColor(patch.color); an.setInteriorColor(patch.color); }
        if (patch.width != null) an.setBorderWidth(patch.width);
        if (patch.opacity != null) an.setOpacity(patch.opacity);
        an.update();
      } else if (k === "ink") {
        let strokes = an.getInkList();
        if (mv) strokes = strokes.map((st) => st.map((p) => [p[0] + mv[0], p[1] + mv[1]]));
        if (patch.rect) {
          // estica os traços do retângulo atual (dos pontos) para o novo
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const st of strokes) for (const p of st) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
          const b = an.getBounds(), padX = (x0 - b[0]), padY = (y0 - b[1]);
          const r = normRect(patch.rect), nx0 = r[0] + padX, ny0 = r[1] + padY, nx1 = r[2] - padX, ny1 = r[3] - padY;
          const sx = x1 > x0 ? (nx1 - nx0) / (x1 - x0) : 1, sy = y1 > y0 ? (ny1 - ny0) / (y1 - y0) : 1;
          strokes = strokes.map((st) => st.map((p) => [nx0 + (p[0] - x0) * sx, ny0 + (p[1] - y0) * sy]));
        }
        if (mv || patch.rect) { an.clearInkList(); an.setInkList(strokes); }
        if (patch.color) an.setColor(patch.color);
        if (patch.width != null) an.setBorderWidth(patch.width);
        if (patch.opacity != null) an.setOpacity(patch.opacity);
        an.update();
      } else if (k === "highlight") {
        if (mv) an.setQuadPoints(shiftQuads(an.getQuadPoints(), mv[0], mv[1]));
        if (patch.color) an.setColor(patch.color);
        if (patch.opacity != null) an.setOpacity(patch.opacity);
        an.update();
      }
      return { id, object: describe(an, 0) };
    });
  }

  function deleteObjects(i, ids) {
    need();
    return op(ids.length > 1 ? "Excluir objetos" : "Excluir objeto", [i], () => {
      const pg = P(i);
      let n = 0;
      for (const id of ids) {
        const an = findAnnot(pg, id);
        if (an) { pg.deleteAnnotation(an); n++; }
      }
      return { deleted: n };
    });
  }

  /** Copia um objeto do editor, deslocado. */
  function duplicateObject(i, id, dx, dy) {
    need();
    return op("Duplicar objeto", [i], () => {
      const pg = P(i), src = findAnnot(pg, id);
      if (!src) fail("Objeto não encontrado.");
      const data = readMark(src);
      if (!data) fail("Este objeto veio de outro programa e não pode ser duplicado aqui.");
      let an;
      if (data.k === "text" || data.k === "note") {
        an = pg.createAnnotation("FreeText");
        placeText(pg, an, Object.assign({}, data, { px: data.px + dx, py: data.py + dy }));
      } else if (data.k === "image" || data.k === "stamp") {
        const r = src.getRect();
        an = pg.createAnnotation("Stamp");
        an.setRect([r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy]);
        an.update();
        an.getObject().put("AP", src.getObject().get("AP"));   // a mesma aparência (imagem) serve às duas
        writeMark(an, data);
      } else if (data.k === "arrow") {
        const l = src.getLine();
        an = createShape(pg, { kind: "arrow", a: [l[0][0] + dx, l[0][1] + dy], b: [l[1][0] + dx, l[1][1] + dy], color: src.getColor(), width: src.getBorderWidth() });
      } else if (data.k === "ink") {
        an = createShape(pg, { kind: "ink", strokes: src.getInkList().map((st) => st.map((p) => [p[0] + dx, p[1] + dy])), color: src.getColor(), width: src.getBorderWidth(), opacity: src.getOpacity() });
      } else if (data.k === "highlight") {
        an = createShape(pg, { kind: "highlight", quads: shiftQuads(src.getQuadPoints(), dx, dy), color: src.getColor() });
      } else {
        const r = src.getRect();
        an = createShape(pg, { kind: data.k, rect: [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy], color: src.getColor(), width: src.getBorderWidth() });
      }
      return { id: an.getObject().asIndirect(), object: describe(an, 0) };
    });
  }

  // ------------------------------------------------------------------ apagar

  function addRedact(pg, rect) { pg.createAnnotation("Redact").setRect(normRect(rect)); }

  /** Retângulos que removem só os caracteres de um trecho de texto, sem tocar nos vizinhos. */
  function preciseTextRects(pg, quad, chars) {
    const h = Math.hypot(quad[4] - quad[0], quad[5] - quad[1]);
    if (isAxisAligned(quad)) return [rectOfQuad(bandOfQuad(quad, 0.5, Math.min(0.5, h * 0.05)))];
    // texto inclinado: um quadradinho no centro de cada caractere
    const out = [], list = chars.get();
    for (const c of list) {
      if (!pointInQuad(c.cx, c.cy, quad, 0.02)) continue;
      const e = Math.max(0.15, c.s * 0.03);
      out.push([c.cx - e, c.cy - e, c.cx + e, c.cy + e]);
    }
    return out;
  }

  function redactPage(pg, marks, blackBoxes, textOnly) {
    const chars = { list: null, get() { return this.list || (this.list = pageChars(pg)); } };
    const precise = [], full = [];
    for (const m of marks) {
      if (m.kind === "area") { const r = normRect(m.rect); precise.push(r); full.push(r); }
      else {
        const quads = m.quads || [m.quad];
        for (const q of quads) { for (const r of preciseTextRects(pg, q, chars)) precise.push(r); full.push(rectOfQuad(q)); }
      }
    }
    // 1ª passada: remove o texto com precisão
    for (const r of precise) addRedact(pg, r);
    pg.applyRedactions(false, PDFPage.REDACT_IMAGE_NONE, PDFPage.REDACT_LINE_ART_NONE, PDFPage.REDACT_TEXT_REMOVE);
    if (textOnly) return;
    // 2ª passada: apaga imagem e traços sob a área (sem tocar em texto vizinho) e põe a tarja
    for (const r of full) addRedact(pg, r);
    pg.applyRedactions(!!blackBoxes, PDFPage.REDACT_IMAGE_PIXELS, PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, PDFPage.REDACT_TEXT_NONE);
  }

  /**
   * Apaga definitivamente. marks: [{ page, kind: "word", quads: [[8]…] } | { page, kind: "area", rect }]
   */
  function erase(a) {
    need();
    const byPage = new Map();
    for (const m of a.marks) { if (!byPage.has(m.page)) byPage.set(m.page, []); byPage.get(m.page).push(m); }
    const pagesChanged = [...byPage.keys()];
    op("Apagar", pagesChanged, () => {
      for (const [i, ms] of byPage) redactPage(P(i), ms, a.blackBoxes, false);
    });
    // conferência: nada de texto pode ter sobrado dentro das áreas apagadas
    const areas = [];
    for (const m of a.marks) {
      if (m.kind === "area") areas.push({ page: m.page, rect: normRect(m.rect) });
      else for (const q of (m.quads || [m.quad])) areas.push({ page: m.page, quad: bandOfQuad(q, 0.5, 0.2) });
    }
    return { pages: pagesChanged, count: a.marks.length, leftovers: textInAreas({ areas }), journal: journalState() };
  }

  // ------------------------------------------------------------------ substituir texto

  function baseFamily(f) {
    const n = String(f.name || "").toLowerCase();
    const bold = f.bold || /bold|black|heavy|semibold|demi/.test(n);
    const italic = f.italic || /italic|oblique/.test(n);
    const mono = f.mono || /courier|mono|consol/.test(n);
    const serif = !mono && !/sans/.test(n) && (f.serif || /times|serif|georgia|garamond|cambria|roman|minion|book/.test(n));
    return { font: mono ? "mono" : serif ? "serif" : "sans", bold: !!bold, italic: !!italic };
  }

  /**
   * Troca um trecho de texto por outro, em uma etapa.
   *  a.quads    quads das palavras escolhidas (mesma linha)
   *  a.origin   início da linha de base da 1ª palavra
   *  a.oldText  texto original (para ajustar a largura da fonte substituta)
   *  a.fontInfo { name, bold, italic, serif, mono }, a.size, a.color
   *  a.align    "left" ou "right" (qual ponta fica fixa)
   */
  function replaceText(a) {
    need();
    const quads = a.quads;
    if (!quads || !quads.length) fail("Nenhum texto escolhido.");
    const props = replacementProps(a);
    return op("Substituir texto", [a.page], () => {
      const pg = P(a.page);
      redactPage(pg, [{ kind: "word", quads }], false, true);
      if (!String(a.newText).trim()) return { id: 0, object: null };
      const an = pg.createAnnotation("FreeText");
      placeText(pg, an, props);
      return { id: an.getObject().asIndirect(), object: describe(an, 0) };
    });
  }

  /** Propriedades do texto novo que ocupa o lugar do antigo (fonte parecida, mesma largura de letra). */
  function replacementProps(a) {
    const quads = a.quads;
    const first = quads[0], last = quads[quads.length - 1];
    const ang = quadAngle(first), rad = ang * Math.PI / 180;
    const dir = [Math.cos(rad), -Math.sin(rad)];
    // largura original ao longo da linha de base
    const origW = (last[2] - first[0]) * dir[0] + (last[3] - first[1]) * dir[1];
    const fam = baseFamily(a.fontInfo || {});
    const rec = fontFor(fam.font, fam.bold, fam.italic);
    const size = a.size || 10;
    let hs = 1;
    const natural = measure(rec, a.oldText || "", size, 1);
    if (natural > 0 && origW > 0) { hs = origW / natural; if (Math.abs(hs - 1) < 0.03) hs = 1; hs = Math.max(0.7, Math.min(1.35, hs)); }
    const props = cleanTextProps({
      text: a.newText, font: fam.font, bold: fam.bold, italic: fam.italic, size, color: a.color || [0, 0, 0],
      hs, angle: Math.abs(ang) < 0.3 ? 0 : ang, pad: size * 0.12, repl: 1,
    }, "text");
    if (a.align === "right") {
      props.anchor = "br"; props.align = "left";
      props.px = a.origin[0] + dir[0] * origW; props.py = a.origin[1] + dir[1] * origW;
    } else {
      props.anchor = "bl"; props.px = a.origin[0]; props.py = a.origin[1];
    }
    return props;
  }

  /**
   * Busca e substitui todas as ocorrências (dentro de uma linha) em uma etapa só.
   * a: { query, newText, caseSensitive, pages? }  →  { count, pages, skipped }
   */
  function replaceAll(a) {
    need();
    const keepCase = !!a.caseSensitive;
    const needle = foldLine(String(a.query || "").trim(), keepCase).s.trim();
    if (!needle) fail("Digite o texto a procurar.");
    const n = pdf.countPages(), list = a.pages || Array.from({ length: n }, (_, k) => k);
    const byPage = new Map();
    let count = 0;
    for (const i of list) {
      if (i < 0 || i >= n) continue;
      const c = pageText(i), found = [];
      for (const ln of c.lines) {
        const key = keepCase ? "_fc" : "_f";
        const fl = ln[key] || (ln[key] = foldLine(ln.t, keepCase));
        let at = -1;
        while ((at = fl.s.indexOf(needle, at + 1)) >= 0) {
          const k0 = fl.map[at], k1 = fl.map[at + needle.length - 1], q = ln.q;
          const quad = [q[k0 * 8], q[k0 * 8 + 1], q[k1 * 8 + 2], q[k1 * 8 + 3], q[k0 * 8 + 4], q[k0 * 8 + 5], q[k1 * 8 + 6], q[k1 * 8 + 7]];
          const col = ln.c[k0];
          found.push({
            quads: [quad], origin: [ln.o[k0 * 2], ln.o[k0 * 2 + 1]], oldText: ln.t.slice(k0, k1 + 1),
            fontInfo: c.fonts[ln.f[k0]] || {}, size: ln.s[k0], color: [(col >> 16 & 255) / 255, (col >> 8 & 255) / 255, (col & 255) / 255],
            newText: String(a.newText == null ? "" : a.newText),
          });
          at += needle.length - 1;
        }
      }
      if (found.length) { byPage.set(i, found); count += found.length; }
    }
    if (!count) return { count: 0, pages: [] };
    if (count > 3000) fail("São " + count + " ocorrências. Restrinja a busca (no máximo 3000 de uma vez).");
    const pages = [...byPage.keys()];
    const prepared = new Map();
    for (const [i, hits] of byPage) prepared.set(i, hits.map((h) => replacementProps(h)));
    op("Substituir todos", pages, () => {
      for (const [i, hits] of byPage) {
        const pg = P(i);
        redactPage(pg, hits.map((h) => ({ kind: "word", quads: h.quads })), false, true);
        if (!String(a.newText || "").trim()) continue;
        for (const props of prepared.get(i)) placeText(pg, pg.createAnnotation("FreeText"), props);
      }
    });
    return { count, pages };
  }

  // ------------------------------------------------------------------ linhas em branco

  function pageContentString(obj) {
    const c = obj.get("Contents"), parts = [];
    if (c.isArray()) { for (let k = 0; k < c.length; k++) parts.push(c.get(k).readStream().asString()); }
    else if (c.isStream()) parts.push(c.readStream().asString());
    return parts.join("\n");
  }

  /**
   * Acompanha o deslocamento do conteúdo: anotações com centro acima de A ficam onde estão,
   * as que têm centro entre A e B (faixa removida) são excluídas e as demais descem `dy` pt.
   */
  function shiftAnnots(pg, A, B, dy) {
    const list = pg.getAnnotations(), remove = [];
    for (const an of list) {
      const b = an.getBounds(), cy = (b[1] + b[3]) / 2;
      if (cy < A) continue;
      if (cy < B) { remove.push(an); continue; }
      const o = an.getObject();
      // no espaço do PDF (y para cima) o deslocamento é -dy; só páginas sem rotação chegam aqui
      const bump = (arr, odd) => { for (let k = 0; k < arr.length; k++) if ((k % 2 === 1) === odd) arr.put(k, pdf.newReal(arr.get(k).asNumber() - dy)); };
      for (const key of ["Rect", "QuadPoints", "L", "Vertices", "CL"]) { const arr = o.get(key); if (arr && arr.isArray()) bump(arr, true); }
      const ink = o.get("InkList");
      if (ink && ink.isArray()) for (let k = 0; k < ink.length; k++) { const s = ink.get(k); if (s.isArray()) bump(s, true); }
      const data = readMark(an);
      if (data && data.py != null) { data.py += dy; writeMark(an, data); }
    }
    for (const an of remove) pg.deleteAnnotation(an);
  }

  /**
   * Insere ou remove uma faixa horizontal.
   *  mode "insert": abre `height` pt em branco a partir de y = at (o que está abaixo desce)
   *  mode "remove": apaga a faixa [at, at + height] e sobe o que está abaixo
   *  resize: ajusta a altura da página
   */
  function shiftContent(a) {
    need();
    const i = a.page, insert = a.mode === "insert", hgt = Math.abs(a.height);
    if (!(hgt >= 0.5)) fail("Altura inválida.");
    return op(insert ? "Inserir linha em branco" : "Remover linhas", "all", () => {
      const page = P(i), obj = page.getObject();
      if (pageRotation(page) !== 0) fail("Esta ferramenta não funciona em página girada. Gire a página para 0°, edite e gire de volta.");
      let bx = obj.getInheritable("CropBox");
      if (!bx || !bx.isArray()) bx = obj.getInheritable("MediaBox");
      const v = [0, 1, 2, 3].map((k) => bx.get(k).asNumber());
      const box = [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
      const top = box[3], W = box[2] - box[0], H = box[3] - box[1];
      const A = Math.max(0, Math.min(H, a.at)), B = insert ? A : Math.max(A, Math.min(H, a.at + hgt));

      // Cada caractere fica inteiro de um lado do corte, decidido pelo seu centro:
      // acima de A fica na parte de cima; de B para baixo, na parte de baixo; entre A e B é removido.
      // CT e CB são os limites reais das duas partes (uma linha de texto nunca é cortada ao meio).
      const chars = pageChars(page);
      let CT = A, CB = B;
      for (const c of chars) {
        const r = rectOfQuad(c.q); c.top = r[1]; c.bot = r[3];
        if (c.cy < A) { if (c.bot > CT) CT = c.bot; }
        else if (c.cy >= B) { if (c.top < CB) CB = c.top; }
      }
      // deslocamento da parte de baixo (pt, para baixo): inserir desce `hgt`; remover sobe até encostar
      const delta = insert ? hgt : -Math.max(0, CB - CT);
      const removedText = insert ? 0 : chars.filter((c) => c.cy >= A && c.cy < B).length;

      const tiny = (c) => { const e = Math.max(0.15, c.s * 0.03); return [c.cx - e, c.cy - e, c.cx + e, c.cy + e]; };
      const cutCopy = (pg, textRects, areaRect) => {
        for (const r of textRects) addRedact(pg, r);
        pg.applyRedactions(false, PDFPage.REDACT_IMAGE_NONE, PDFPage.REDACT_LINE_ART_NONE, PDFPage.REDACT_TEXT_REMOVE);
        addRedact(pg, areaRect);
        pg.applyRedactions(false, PDFPage.REDACT_IMAGE_PIXELS, PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED, PDFPage.REDACT_TEXT_NONE);
      };
      // parte de cima: sai tudo cujo centro está de A para baixo
      const topRects = [[-5, CT + 0.05, W + 5, H + 5]];
      for (const c of chars) if (c.cy >= A && c.bot - 0.1 * (c.bot - c.top) < CT + 0.4) topRects.push(tiny(c));
      // parte de baixo: sai tudo cujo centro está acima de B
      const botRects = [[-5, -5, W + 5, CB - 0.05]];
      for (const c of chars) if (c.cy < B && c.top + 0.1 * (c.bot - c.top) > CB - 0.4) botRects.push(tiny(c));

      const n0 = pdf.countPages();
      pdf.graftPage(-1, pdf, i); pdf.graftPage(-1, pdf, i);
      const c1 = pdf.loadPage(n0), c2 = pdf.loadPage(n0 + 1);
      let f1, f2;
      try {
        cutCopy(c1, topRects, [-5, CT, W + 5, H + 5]);
        cutCopy(c2, botRects, [-5, -5, W + 5, CB]);
        const form = (pg) => {
          const o = pg.getObject();
          return pdf.addStream(pageContentString(o), { Type: "XObject", Subtype: "Form", BBox: box, Resources: o.getInheritable("Resources") });
        };
        f1 = form(c1); f2 = form(c2);
      } finally { c1.destroy(); c2.destroy(); }
      pdf.deletePage(n0 + 1); pdf.deletePage(n0);

      // Nova página: a parte de cima recortada em CT e a de baixo deslocada, recortada onde passa a começar.
      // Os recortes ("re W n") estão nas coordenadas finais da página (o PDF usa y para cima).
      const res = pdf.newDictionary(), xo = pdf.newDictionary();
      xo.put("Fm0", f1); xo.put("Fm1", f2); res.put("XObject", xo);
      const f = (x) => x.toFixed(3);
      const low = box[1] - Math.max(0, delta) - 1, upper = top - CB - delta;
      const stream =
        `q ${f(box[0])} ${f(top - CT)} ${f(W)} ${f(CT + 1)} re W n /Fm0 Do Q\n` +
        `q ${f(box[0])} ${f(low)} ${f(W)} ${f(upper - low)} re W n 1 0 0 1 0 ${f(-delta)} cm /Fm1 Do Q\n`;
      shiftAnnots(page, A, B, delta);
      obj.put("Resources", res);
      obj.put("Contents", pdf.addStream(stream, {}));
      if (a.resize) {
        const arr = pdf.newArray();
        for (const x of [box[0], box[1] - delta, box[2], box[3]]) arr.push(pdf.newReal(x));
        obj.put("MediaBox", arr); obj.put("CropBox", arr);
      }
      return { page: i, delta, removedText };
    });
  }

  // ------------------------------------------------------------------ páginas

  function pageOp(a) {
    need();
    const n = pdf.countPages();
    const list = (a.pages || []).filter((i) => i >= 0 && i < n);
    switch (a.op) {
      case "rotate":
        return op(list.length > 1 ? "Girar páginas" : "Girar página", "all", () => {
          for (const i of list) {
            const o = pdf.findPage(i), r = o.getInheritable("Rotate"), cur = r && r.isNumber() ? r.asNumber() : 0;
            o.put("Rotate", pdf.newInteger((((cur + a.angle) % 360) + 360) % 360));
          }
        });
      case "delete":
        if (list.length >= n) fail("O PDF precisa ficar com ao menos uma página.");
        return op(list.length > 1 ? "Excluir páginas" : "Excluir página", "all", () => {
          for (const i of [...list].sort((x, y) => y - x)) pdf.deletePage(i);
        });
      case "duplicate":
        return op("Duplicar página", "all", () => { pdf.graftPage(list[0] + 1, pdf, list[0]); });
      case "reorder":
        if (!a.order || a.order.length !== n) fail("Ordem de páginas inválida.");
        return op("Reordenar páginas", "all", () => { pdf.rearrangePages(a.order); });
      case "blank":
        return op("Inserir página em branco", "all", () => {
          const at = Math.max(0, Math.min(n, a.at));
          const ref = pdf.loadPage(Math.max(0, Math.min(n - 1, at - 1)));
          let w, h;
          try { const b = ref.getBounds(); w = b[2] - b[0]; h = b[3] - b[1]; } finally { ref.destroy(); }
          pdf.insertPage(at, pdf.addPage([0, 0, w, h], 0, pdf.newDictionary(), ""));
        });
      default:
        fail("Operação de página desconhecida.");
    }
  }

  /** Insere as páginas de outro PDF a partir da posição `at` (-1 = no fim). */
  function merge(a) {
    need();
    let other;
    try { other = mupdf.Document.openDocument(a.bytes, "application/pdf").asPDF(); } catch (e) { other = null; }
    if (!other) fail("O arquivo escolhido não é um PDF válido.");
    if (other.needsPassword()) { other.destroy(); fail("O PDF escolhido é protegido por senha. Abra-o sozinho primeiro e salve uma cópia."); }
    try {
      const m = other.countPages(), n = pdf.countPages();
      const at = a.at == null || a.at < 0 ? n : Math.min(n, a.at);
      op("Juntar PDF", "all", () => {
        const map = pdf.newGraftMap();
        for (let k = 0; k < m; k++) map.graftPage(at + k, other, k);
      });
      return { added: m, at };
    } finally { other.destroy(); }
  }

  /** Copia as páginas indicadas para um PDF novo e devolve os bytes. */
  function extract(a) {
    need();
    invalidate(null);
    const out = new mupdf.PDFDocument();
    try {
      const map = out.newGraftMap();
      for (const i of a.pages) map.graftPage(-1, pdf, i);
      const buf = out.saveToBuffer("garbage=deduplicate,compress");
      const bytes = buf.asUint8Array().slice();
      buf.destroy();
      return { bytes, count: a.pages.length };
    } finally { out.destroy(); }
  }

  // ------------------------------------------------------------------ salvar

  /** Incorpora ao conteúdo das páginas só os objetos criados pelo editor; o resto fica intacto. */
  function bakeOurs(doc) {
    const n = doc.countPages(), restore = [];
    let ours = 0;
    for (let i = 0; i < n; i++) {
      const po = doc.findPage(i), an = po.get("Annots");
      if (!an || !an.isArray() || an.length === 0) continue;
      const mine = doc.newArray(), others = [];
      for (let j = 0; j < an.length; j++) {
        const o = an.get(j), mk = o.get(MARK);
        if (mk && !mk.isNull()) { mine.push(o); ours++; } else others.push(o);
      }
      po.put("Annots", mine);
      restore.push([i, others]);
    }
    if (ours) doc.bake(true, false);
    for (const [i, others] of restore) {
      if (!others.length) continue;
      const po = doc.findPage(i);
      let an = po.get("Annots");
      if (!an || !an.isArray()) { po.put("Annots", doc.newArray()); an = po.get("Annots"); }
      for (const o of others) an.push(o);
    }
    return ours;
  }

  function countOurs() {
    let n = 0;
    for (let i = 0; i < pdf.countPages(); i++) {
      const an = pdf.findPage(i).get("Annots");
      if (!an || !an.isArray()) continue;
      for (let j = 0; j < an.length; j++) { const mk = an.get(j).get(MARK); if (mk && !mk.isNull()) n++; }
    }
    return n;
  }

  /**
   * Gera o PDF final. flatten: incorpora os objetos do editor; cleanMeta: limpa autor, título etc.
   * Trabalha numa cópia, então o documento aberto (e o histórico) não mudam.
   */
  function exportDoc(a) {
    need();
    a = a || {};
    invalidate(null);
    const rawBuf = pdf.saveToBuffer(wasEncrypted ? "encrypt=none" : "");
    let copy;
    try { copy = new mupdf.PDFDocument(rawBuf.asUint8Array().slice()); } finally { rawBuf.destroy(); }
    try {
      let baked = 0;
      if (a.flatten !== false) baked = bakeOurs(copy);
      if (a.cleanMeta) {
        for (const k of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"]) { try { copy.setMetaData("info:" + k, ""); } catch (e) { /* segue */ } }
        try { copy.getTrailer().get("Root").delete("Metadata"); } catch (e) { /* segue */ }
      }
      try { copy.subsetFonts(); } catch (e) { /* segue sem reduzir as fontes */ }
      const buf = copy.saveToBuffer("garbage=deduplicate,compress");
      const bytes = buf.asUint8Array().slice();
      buf.destroy();
      return { bytes, baked, pages: copy.countPages() };
    } finally { copy.destroy(); }
  }

  // ------------------------------------------------------------------ interface

  return {
    version: ENGINE_VERSION,
    open, unlock, close, info, undo, redo, journal: journalState,
    renderRegion, renderObject,
    words, searchPages, textInAreas,
    objects, addObject, updateObject, deleteObjects, duplicateObject, countOurs,
    erase, replaceText, replaceAll, shiftContent,
    pageOp, merge, extract, exportDoc,
    isOpen: () => !!pdf,
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { createEngine };
