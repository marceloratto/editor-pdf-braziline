/*
 * Ligação com o motor de PDF (que roda num worker, fora da tela principal).
 */

const ENGINE_FILES = ["mupdf.js", "mupdf-wasm.js", "mupdf-wasm.wasm"];
const ENGINE_CACHE = "brz-pdf-engine-" + MUPDF_VERSION;
const WASM_APPROX_BYTES = 10.4e6;

const Engine = {
  worker: null,
  seq: 1,
  pending: new Map(),
  ready: false,
  docId: 0,            // aba ativa: os comandos vão para o PDF dela

  /** Baixa (ou lê da cópia local) os arquivos do motor e inicia o worker. */
  async boot(onProgress) {
    const files = await this.loadFiles(onProgress);
    onProgress && onProgress("Iniciando o motor de PDF", 1);
    const src = $("engine-src").textContent;
    const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    this.worker = new Worker(url, { type: "module" });
    await new Promise((resolve, reject) => {
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.t === "ready") { this.ready = true; this.worker.onmessage = (ev) => this.onMessage(ev.data); resolve(); }
        else if (m.t === "fatal") reject(new Error(m.e));
      };
      this.worker.onerror = (e) => reject(new Error(e.message || "falha ao iniciar o motor"));
      this.worker.postMessage({ t: "init", mupdfJs: files["mupdf.js"], wasmJs: files["mupdf-wasm.js"], wasm: files["mupdf-wasm.wasm"] }, [files["mupdf-wasm.wasm"]]);
    });
    this.worker.onerror = (e) => { console.error("worker:", e.message); toast("O motor de PDF parou de responder. Recarregue a página.", { kind: "warn", ms: 15000 }); };
  },

  async loadFiles(onProgress) {
    let cache = null;
    try {
      cache = await caches.open(ENGINE_CACHE);
      for (const k of await caches.keys()) if (k.startsWith("brz-pdf-engine-") && k !== ENGINE_CACHE) caches.delete(k);
    } catch (e) { cache = null; }
    const out = {};
    for (const name of ENGINE_FILES) {
      let resp = null, fromNet = false;
      if (cache) { try { resp = await cache.match(name); } catch (e) { resp = null; } }
      if (!resp) {
        fromNet = true;
        resp = await fetch(name);
        if (!resp.ok) throw new Error("não foi possível baixar " + name + " (" + resp.status + ")");
        if (cache) { try { cache.put(name, resp.clone()); } catch (e) { /* segue sem guardar */ } }
      }
      if (name.endsWith(".wasm")) {
        const label = fromNet ? "Baixando o motor de PDF (só na primeira vez)" : "Carregando o motor de PDF";
        out[name] = await this.readAll(resp, (n) => onProgress && onProgress(label, clamp(n / WASM_APPROX_BYTES, 0, 0.98)));
      } else out[name] = await resp.text();
    }
    return out;
  },

  async readAll(resp, onChunk) {
    if (!resp.body || !resp.body.getReader) return resp.arrayBuffer();
    const reader = resp.body.getReader(), chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); n += value.length; onChunk(n);
    }
    const all = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    return all.buffer;
  },

  onMessage(m) {
    if (m.t === "res") {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.canceled) p.resolve(null);
      else if (m.e !== undefined) { const err = new Error(m.e); err.user = m.user; p.reject(err); }
      else p.resolve(m.r);
    } else if (m.t === "log") {
      if (m.level === "error") console.debug("[mupdf]", m.msg);
    }
  },

  send(msg, transfer) {
    const id = this.seq++;
    msg.id = id;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.worker.postMessage(msg, transfer || []);
    return { id, promise };
  },

  /** Chama um comando do motor. */
  call(m, ...a) { return this.send({ t: "call", m, a, d: this.docId }).promise; },
  /** Chama um comando no PDF de uma aba específica. */
  callOn(d, m, ...a) { return this.send({ t: "call", m, a, d }).promise; },
  /** Chama um comando entregando buffers ao worker (sem copiar). */
  callT(m, a, transfer) { return this.send({ t: "call", m, a, d: this.docId }, transfer).promise; },
  /** Pede um desenho; devolve { id, promise }. Quanto menor `pri`, mais cedo é atendido. */
  render(kind, a, pri) { return this.send({ t: "render", kind, a, pri: pri || 0, d: this.docId }); },
  cancel(ids) { if (ids.length) this.worker.postMessage({ t: "cancel", ids }); },
};
