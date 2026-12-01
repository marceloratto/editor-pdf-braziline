/*
 * Várias janelas do editor ao mesmo tempo.
 *
 * Quando a pessoa seleciona vários PDFs no Windows e manda abrir, o sistema chama o programa uma vez POR
 * ARQUIVO, quase ao mesmo tempo, e cada chamada abre uma janela. Para ficar tudo numa janela só, em abas:
 *   - a primeira janela a chegar vira a "coletora" (um cadeado do navegador garante que seja uma só);
 *   - as outras guardam o seu arquivo numa caixa de entrada comum, esperam a coletora confirmar que pegou
 *     e então se fecham;
 *   - se a coletora não confirmar (fechou, travou, não conseguiu ler), a janela abre o arquivo ela mesma:
 *     nenhum arquivo se perde.
 * A coletora só recebe durante a "rajada" (alguns segundos depois de abrir ou do último arquivo recebido).
 * Passado esse tempo, um PDF aberto pelo Windows fica na janela nova, que é a que está na frente da pessoa.
 */

const Win = { id: uid(), t0: Date.now(), collector: false, release: null, last: Date.now(), timer: 0, draining: false, again: false, bc: null, QUIET: 6000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Identifica a "rajada" atual: arquivos do sistema que chegam com poucos segundos de diferença. */
function winBurst() {
  const now = Date.now();
  if (!Win.burstId || now - (Win.burstAt || 0) > Win.QUIET) Win.burstId = "r" + now;
  Win.burstAt = now;
  return Win.burstId;
}

// ---- caixa de entrada (um banco à parte, para não depender do banco dos carimbos e recentes)
const Inbox = {
  db: null,
  open() {
    if (this.db) return this.db;
    this.db = new Promise((resolve, reject) => {
      const q = indexedDB.open("brz-pdf-inbox", 1);
      q.onupgradeneeded = () => { q.result.createObjectStore("items", { keyPath: "id" }); };
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
      q.onblocked = () => reject(new Error("caixa de entrada bloqueada"));
    });
    this.db.catch(() => { this.db = null; });
    return this.db;
  },
  async tx(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const t = db.transaction("items", mode), st = t.objectStore("items");
      let out;
      t.oncomplete = () => resolve(out);
      t.onerror = t.onabort = () => reject(t.error || new Error("falha na caixa de entrada"));
      fn(st, (v) => { out = v; });
    });
  },
  put(items) { return this.tx("readwrite", (st) => { for (const it of items) st.put(it); }); },
  all() { return this.tx("readonly", (st, ret) => { const q = st.getAll(); q.onsuccess = () => ret(q.result); }); },
  /** Tira o item da caixa; devolve o item, ou null se outra janela já tirou. */
  take(id) { return this.tx("readwrite", (st, ret) => { const q = st.get(id); q.onsuccess = () => { if (q.result) { st.delete(id); ret(q.result); } else ret(null); }; }); },
  refuse(id) { return this.tx("readwrite", (st) => { const q = st.get(id); q.onsuccess = () => { if (q.result) { q.result.refused = true; st.put(q.result); } }; }); },
};

/** Tenta ser a janela coletora. Devolve true se conseguiu (ou se o navegador não tem o recurso). */
function winTryCollect() {
  if (Win.collector) return Promise.resolve(true);
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks.request("brz-coletora", { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      Win.collector = true; Win.last = Date.now();
      resolve(true);
      winCollectStart();
      return new Promise((rel) => { Win.release = rel; });
    }).catch(() => resolve(true));
  });
}

function winCollectStart() {
  if (Win.bc) Win.bc.onmessage = () => winDrain();
  clearInterval(Win.timer);
  Win.timer = setInterval(async () => {
    await winDrain();
    const idle = Date.now() - Win.last > Win.QUIET && !Win.draining && OpenQ.pending === 0;
    if (!idle) return;
    await winDrain();                                   // última olhada antes de parar de receber
    if (Date.now() - Win.last <= Win.QUIET) return;
    clearInterval(Win.timer);
    if (Win.bc) Win.bc.onmessage = null;
    Win.collector = false;
    if (Win.release) { Win.release(); Win.release = null; }
  }, 350);
  winDrain();
}

/** Pega o que as outras janelas deixaram na caixa de entrada e abre aqui, em abas. */
async function winDrain() {
  if (!Win.collector) return;
  if (Win.draining) { Win.again = true; return; }
  Win.draining = true;
  try {
    do {
      Win.again = false;
      let items;
      try { items = await Inbox.all(); } catch (e) { return; }
      const now = Date.now();
      items = items.filter((x) => x.from !== Win.id && !x.refused).sort((a, b) => a.when - b.when || a.seq - b.seq);
      for (const it of items) {
        if (now - it.when > 120000) { Inbox.take(it.id).catch(() => {}); continue; }   // sobra antiga de uma janela que morreu
        // lê o arquivo ANTES de confirmar: a janela de origem só se fecha depois, e a permissão dela vale até lá
        let f = null;
        try { f = await it.handle.getFile(); } catch (e) { f = null; }
        if (!f) { await Inbox.refuse(it.id).catch(() => {}); continue; }
        let mine = null;
        try { mine = await Inbox.take(it.id); } catch (e) { mine = null; }
        if (!mine) continue;                            // a janela de origem desistiu de esperar e abriu ela mesma
        Win.last = Date.now();
        openFile(f, it.handle, { burst: winBurst() });
      }
    } while (Win.again);
  } finally { Win.draining = false; }
}

/** Entrega os arquivos desta janela para a coletora. Devolve os que NÃO foram aceitos (para abrir aqui mesmo). */
async function winForward(handles) {
  const items = handles.map((h, k) => ({ id: uid() + k, from: Win.id, handle: h, name: h.name, when: Win.t0, seq: k }));
  try { await Inbox.put(items); } catch (e) { return handles; }
  const left = new Map(items.map((it) => [it.id, it])), back = [];
  const takeBack = async () => { for (const [id, it] of left) { let mine = null; try { mine = await Inbox.take(id); } catch (e) { mine = it; } if (mine) back.push(it.handle); } left.clear(); };
  const t0 = Date.now();
  for (let n = 0; left.size; n++) {
    if (Win.bc && n % 5 === 0) { try { Win.bc.postMessage({ t: "novo" }); } catch (e) { /* segue pela consulta periódica da coletora */ } }
    await sleep(100);
    let all;
    try { all = new Map((await Inbox.all()).map((x) => [x.id, x])); } catch (e) { await takeBack(); break; }
    for (const [id, it] of [...left]) {
      const cur = all.get(id);
      if (!cur) left.delete(id);                                       // a coletora pegou
      else if (cur.refused) { await Inbox.take(id).catch(() => {}); left.delete(id); back.push(it.handle); }
    }
    if (!left.size) break;
    // a coletora sumiu (ou parou de receber)? então esta janela assume o que sobrou
    if (await winTryCollect()) { await takeBack(); break; }
    if (Date.now() - t0 > 10000) { await takeBack(); break; }
  }
  return back;
}

/** Espera um instante pelos arquivos que o sistema entrega a esta janela. */
function winWaitLaunch(ms) {
  if (Launch.pending.length) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { const k = Launch.listeners.indexOf(done); if (k >= 0) Launch.listeners.splice(k, 1); resolve(); };
    Launch.listeners.push(done);
    setTimeout(done, ms);
  });
}

/**
 * Decide o papel desta janela ao abrir. Devolve "closed" se ela entregou tudo para a coletora e se fechou.
 */
async function winStart() {
  try { Win.bc = new BroadcastChannel("brz-caixa"); } catch (e) { Win.bc = null; }
  if (!("launchQueue" in window) || !window.indexedDB) return "normal";
  if (await winTryCollect()) return "normal";
  // Outra janela está juntando os arquivos agora. Se esta veio com arquivo, entrega para ela.
  if (!Launch.pending.length) await winWaitLaunch(1500);
  const handles = launchTake();
  if (!handles.length) return "normal";
  $("bootMsg").textContent = handles.length === 1 ? "Abrindo " + handles[0].name + "…" : "Abrindo " + handles.length + " arquivos…";
  const back = await winForward(handles);
  if (back.length) { Launch.pending.unshift(...back); return "normal"; }
  window.close();
  await sleep(600);
  return window.closed ? "closed" : "normal";       // se o navegador não deixou fechar, vira uma janela comum
}
