/*
 * Editor de PDF · Braziline — ligação do motor com a tela
 *
 * Recebe pedidos da página por mensagens e responde quando terminam.
 * Pedidos de desenho entram numa fila com prioridade (o que está visível primeiro);
 * os demais comandos são atendidos assim que chegam, entre um desenho e outro.
 */
(function () {
  "use strict";
  if (typeof self === "undefined" || typeof self.postMessage !== "function" || typeof createEngine !== "function") return;

  let mupdfLib = null, version = "";
  const engines = new Map();   // um motor (um PDF) por aba
  const engineFor = (d, create) => {
    let e = engines.get(d);
    if (!e && create) { e = createEngine(mupdfLib, { emit: (ev, data) => self.postMessage({ t: "event", ev, data, d }) }); engines.set(d, e); }
    return e;
  };
  const queue = [];          // pedidos de desenho pendentes
  let pumping = false;

  function transfers(r) {
    const list = [];
    if (r && r.pixels && r.pixels.buffer) list.push(r.pixels.buffer);
    if (r && r.bytes && r.bytes.buffer) list.push(r.bytes.buffer);
    return list;
  }
  function reply(id, r) { self.postMessage({ t: "res", id, r }, transfers(r)); }
  function replyError(id, err) {
    self.postMessage({ t: "res", id, e: String((err && err.message) || err), user: !!(err && err.userMessage) });
  }

  function pump() {
    pumping = false;
    if (!queue.length) return;
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].pri < queue[best].pri) best = i;
    const job = queue.splice(best, 1)[0];
    const engine = engineFor(job.d, false);
    if (!engine) { self.postMessage({ t: "res", id: job.id, canceled: true }); schedule(); return; }
    try {
      const r = job.kind === "object" ? engine.renderObject(job.a) : engine.renderRegion(job.a);
      reply(job.id, r);
    } catch (err) { replyError(job.id, err); }
    schedule();
  }
  function schedule() { if (!pumping && queue.length) { pumping = true; setTimeout(pump, 0); } }

  async function init(m) {
    // O MuPDF é carregado a partir do texto recebido da página (que já o guardou para uso sem internet).
    self.$libmupdf_wasm_Module = { wasmBinary: m.wasm, locateFile: (n) => "https://local.invalid/" + n };
    const wasmUrl = URL.createObjectURL(new Blob([m.wasmJs], { type: "text/javascript" }));
    const src = m.mupdfJs.replace(/from\s*"\.\/mupdf-wasm\.js"/, 'from "' + wasmUrl + '"');
    const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    const mupdf = await import(url);
    mupdf.setLog({
      error: (msg) => self.postMessage({ t: "log", level: "error", msg }),
      warning: (msg) => self.postMessage({ t: "log", level: "warn", msg }),
    });
    mupdfLib = mupdf;
    version = createEngine(mupdf, {}).version;
    self.postMessage({ t: "ready", version });
  }

  self.onmessage = (e) => {
    const m = e.data;
    if (m.t === "init") { init(m).catch((err) => self.postMessage({ t: "fatal", e: String((err && err.message) || err) })); return; }
    if (!mupdfLib) { replyError(m.id, new Error("O motor de PDF ainda não foi carregado.")); return; }
    if (m.t === "render") { queue.push(m); schedule(); return; }
    if (m.t === "cancel") {
      const drop = new Set(m.ids);
      for (let i = queue.length - 1; i >= 0; i--) {
        if (drop.has(queue[i].id)) { self.postMessage({ t: "res", id: queue[i].id, canceled: true }); queue.splice(i, 1); }
      }
      return;
    }
    if (m.t === "call") {
      try {
        const engine = engineFor(m.d, m.m === "open");
        if (!engine) {
          // aba já fechada: nada a fazer
          if (m.m === "close") { reply(m.id, undefined); return; }
          throw new Error("Este arquivo já foi fechado.");
        }
        const fn = engine[m.m];
        if (typeof fn !== "function") throw new Error("Comando desconhecido: " + m.m);
        const r = fn.apply(engine, m.a || []);
        if (m.m === "close") engines.delete(m.d);
        reply(m.id, r);
      } catch (err) {
        // um PDF que não abriu não deixa motor sobrando
        if (m.m === "open") { const e = engines.get(m.d); if (e && !e.isOpen()) engines.delete(m.d); }
        replyError(m.id, err);
      }
    }
  };
})();
