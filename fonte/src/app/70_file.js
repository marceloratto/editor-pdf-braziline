/*
 * Arquivos: abrir (seletor, arrastar e soltar, "Abrir com"), recentes e salvar
 * (salvar como, salvar de novo no mesmo arquivo, salvar por cima do original).
 */

const FS = { open: typeof window.showOpenFilePicker === "function", save: typeof window.showSaveFilePicker === "function" };
const PDF_TYPES = [{ description: "Documento PDF", accept: { "application/pdf": [".pdf"] } }];
const SaveOpt = { keepEditable: prefs.get("keepEditable", false), cleanMeta: prefs.get("cleanMeta", false) };

function looksLikePdf(bytes) {
  const n = Math.min(bytes.length, 1024);
  for (let k = 0; k < n - 4; k++) if (bytes[k] === 0x25 && bytes[k + 1] === 0x50 && bytes[k + 2] === 0x44 && bytes[k + 3] === 0x46) return true; // %PDF
  return false;
}

/** Escolher um ou vários PDFs; cada um abre na sua aba. */
async function pickAndOpen() {
  if (FS.open) {
    let hs;
    try { hs = await window.showOpenFilePicker({ types: PDF_TYPES, id: "brz-abrir", multiple: true }); }
    catch (e) { if (e && e.name === "AbortError") return false; hs = null; }
    if (hs && hs.length) return (await Promise.all(hs.map((h) => openHandle(h)))).some(Boolean);
  }
  return new Promise((resolve) => {
    const input = $("fileInput");
    const onChange = async () => {
      input.removeEventListener("change", onChange);
      const files = [...(input.files || [])];
      input.value = "";
      resolve((await Promise.all(files.map((f) => openFile(f, null)))).some(Boolean));
    };
    input.addEventListener("change", onChange);
    input.click();
  });
}

function openHandle(h, opt) {
  return enqueueOpen(h.name || "arquivo", async () => {
    let f;
    try {
      if (h.queryPermission && (await h.queryPermission({ mode: "read" })) !== "granted" && (await h.requestPermission({ mode: "read" })) !== "granted") {
        toast(`Sem permissão para ler “${h.name}”.`, { kind: "warn" }); return false;
      }
      f = await h.getFile();
    } catch (e) { toast(`“${h.name}” não foi encontrado. Ele pode ter sido movido ou apagado.`, { kind: "warn" }); return false; }
    return openFileNow(f, h, opt);
  });
}

/**
 * Fila de aberturas: um arquivo de cada vez, na ordem em que foram pedidos, venha de onde vier (Abrir,
 * arrastar, "Abrir com" do Windows, recentes). Sem a fila, vários pedidos chegando juntos se atropelavam
 * e alguns arquivos não abriam.
 */
const OpenQ = { chain: Promise.resolve(), pending: 0, total: 0, failed: [] };
function openFile(file, handle, opt) { return enqueueOpen(file.name, () => openFileNow(file, handle, opt)); }
function enqueueOpen(name, fn) {
  OpenQ.pending++; OpenQ.total++;
  const job = OpenQ.chain.then(() => bootReady).then(async () => {
    try {
      if (OpenQ.total > 1) setStatus(`Abrindo ${OpenQ.total - OpenQ.pending + 1} de ${OpenQ.total}: ${name}`);
      const ok = await fn();
      if (!ok) OpenQ.failed.push(name);
      return ok;
    } catch (e) {
      console.error(e);
      OpenQ.failed.push(name);
      return false;
    } finally {
      OpenQ.pending--;
      if (!OpenQ.pending) {
        if (OpenQ.total > 1 && OpenQ.failed.length) toast(`Abertos ${OpenQ.total - OpenQ.failed.length} de ${OpenQ.total}. Não abriram: ${OpenQ.failed.join(", ")}.`, { kind: "warn", ms: 10000 });
        else if (OpenQ.total > 1) setStatus(`${OpenQ.total} arquivos abertos.`);
        OpenQ.total = 0; OpenQ.failed = [];
      }
    }
  });
  OpenQ.chain = job.catch(() => {});
  return job;
}
async function openFileNow(file, handle, opt) {
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); }
  catch (e) { toast(`Não foi possível ler “${file.name}”. Ele pode estar aberto em outro programa ou ter sido movido.`, { kind: "warn", ms: 8000 }); return false; }
  if (!looksLikePdf(bytes)) { toast(`“${file.name}” não é um PDF.`, { kind: "warn" }); return false; }
  const ok = await openPdfBytes(bytes, file.name, handle, opt);
  if (ok) { saveLabel(); recentAdd(file, handle); }
  return ok;
}

// ------------------------------------------------------------------ recentes

const Recents = { list: [], curId: null };

async function recentsLoad() {
  Recents.list = (await idb.all("recents")).sort((a, b) => b.when - a.when);
  recentsRender();
}
async function recentAdd(file, handle) {
  Recents.curId = null;
  if (!handle) return;
  let found = null;
  for (const r of Recents.list) { try { if (r.handle && (await r.handle.isSameEntry(handle))) { found = r; break; } } catch (e) { /* segue */ } }
  const rec = found || { id: uid(), thumb: null };
  Object.assign(rec, { name: file.name, size: file.size, when: Date.now(), handle, pages: Doc.count, format: Doc.pages[0] ? sheetFormat(Doc.pages[0].w, Doc.pages[0].h) : "" });
  Recents.curId = rec.id;
  Recents.list = [rec, ...Recents.list.filter((r) => r !== rec)];
  for (const old of Recents.list.slice(8)) idb.del("recents", old.id);
  Recents.list = Recents.list.slice(0, 8);
  await idb.put("recents", rec);
  recentsRender();
}
bus.on("thumb:first", (canvas) => {
  const rec = Recents.list.find((r) => r.id === Recents.curId);
  if (!rec || rec.thumbDone) return;
  try {
    const c = el("canvas"), w = 68, h = Math.round(canvas.height / canvas.width * w);
    c.width = w; c.height = Math.max(1, h);
    c.getContext("2d").drawImage(canvas, 0, 0, w, c.height);
    rec.thumb = c.toDataURL("image/jpeg", 0.8);
    rec.thumbDone = true;
    idb.put("recents", rec);
    recentsRender();
  } catch (e) { /* sem miniatura */ }
});

function fmtWhen(t) {
  const d = new Date(t), now = new Date();
  const same = d.toDateString() === now.toDateString();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  const hm = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (same) return "hoje, " + hm;
  if (d.toDateString() === y.toDateString()) return "ontem, " + hm;
  return d.toLocaleDateString("pt-BR");
}

function recentsRender() {
  const box = $("recents"), list = $("recentList");
  box.hidden = false;
  list.textContent = "";
  $("recentsClear").hidden = !Recents.list.length;
  if (!Recents.list.length) list.append(el("p", { class: "recents-empty", text: "Os PDFs que você abrir aparecem aqui, para reabrir com um clique." }));
  for (const r of Recents.list) {
    const b = el("button", { class: "recent", title: "Abrir " + r.name }, [
      el("span", { class: "rt" }, [r.thumb ? el("img", { src: r.thumb, alt: "" }) : ic("pages", 18)]),
      el("span", { class: "rn" }, [el("b", { text: r.name }), el("small", { text: [fmtWhen(r.when), r.pages ? r.pages + (r.pages === 1 ? " folha" : " folhas") : "", fmtBytes(r.size || 0)].filter(Boolean).join(" · ") })]),
    ]);
    b.addEventListener("click", async () => {
      const ok = await openHandle(r.handle);
      if (!ok && !(await recentStillThere(r))) {
        Recents.list = Recents.list.filter((x) => x !== r);
        idb.del("recents", r.id);
        recentsRender();
      }
    });
    list.append(b);
  }
}
async function recentStillThere(r) { try { await r.handle.getFile(); return true; } catch (e) { return false; } }
$("recentsClear").addEventListener("click", async () => { await idb.clear("recents"); Recents.list = []; recentsRender(); });

// ------------------------------------------------------------------ salvar

const baseName = () => Doc.name.replace(/\.pdf$/i, "");
function editedName() { const b = baseName(); return (/_editado$/i.test(b) ? b : b + "_editado") + ".pdf"; }

async function buildOutput() {
  commitEditor();
  busy("Preparando o PDF…", null);
  try {
    return await Engine.call("exportDoc", { flatten: !SaveOpt.keepEditable, cleanMeta: SaveOpt.cleanMeta });
  } finally { busyDone(); }
}

async function writeHandle(h, bytes) {
  try {
    if (h.queryPermission && (await h.queryPermission({ mode: "readwrite" })) !== "granted" && (await h.requestPermission({ mode: "readwrite" })) !== "granted") {
      toast("Sem permissão para gravar o arquivo.", { kind: "warn" }); return false;
    }
    const w = await h.createWritable();
    await w.write(bytes);
    await w.close();
    return true;
  } catch (e) {
    console.error(e);
    toast(e && e.name === "NoModificationAllowedError" ? "O arquivo está aberto em outro programa ou é só de leitura. Feche-o e tente de novo." : "Não foi possível gravar o arquivo: " + (e && e.message), { kind: "warn", ms: 8000 });
    return false;
  }
}

/** Salva bytes num arquivo escolhido pela pessoa (ou baixa, se o navegador não deixar escolher). */
async function saveBytesAs(bytes, name) {
  if (FS.save) {
    let h = null;
    try { h = await window.showSaveFilePicker({ suggestedName: name, types: PDF_TYPES, id: "brz-salvar" }); }
    catch (e) { if (e && e.name === "AbortError") return null; h = null; }
    if (h) return (await writeHandle(h, bytes)) ? h : null;
  }
  downloadBytes(bytes, name);
  return { name, download: true };
}

function markSaved(name, out) {
  Doc.savedChangeId = Doc.changeId;
  updateChrome(); saveLabel();
  const extra = out.baked && !SaveOpt.keepEditable ? ` (${out.baked} ${out.baked === 1 ? "objeto incorporado" : "objetos incorporados"} à folha)` : "";
  logAction(`Salvo ${name}${extra}`);
  toast(`Salvo: ${name}`);
}

async function saveAs() {
  if (!Doc.open) return false;
  const out = await run(buildOutput);
  if (!out) return false;
  const h = await saveBytesAs(out.bytes, editedName());
  if (!h) return false;
  if (!h.download) { Doc.saveHandle = h; Doc.saveName = h.name; }
  markSaved(h.name, out);
  return true;
}

/** Ctrl+S: grava de novo no arquivo escolhido antes; na primeira vez, pergunta onde. */
async function save() {
  if (!Doc.open) return false;
  if (!Doc.saveHandle) return saveAs();
  const out = await run(buildOutput);
  if (!out) return false;
  if (!(await writeHandle(Doc.saveHandle, out.bytes))) return false;
  markSaved(Doc.saveName, out);
  return true;
}

async function saveOverOriginal() {
  if (!Doc.open || !Doc.handle) return false;
  const ok = await confirmDialog("Salvar por cima do original?", `“${Doc.name}” será trocado pela versão editada. O que foi apagado não poderá ser recuperado a partir deste arquivo.`, "Salvar por cima", true);
  if (!ok) return false;
  const out = await run(buildOutput);
  if (!out) return false;
  if (!(await writeHandle(Doc.handle, out.bytes))) return false;
  Doc.saveHandle = Doc.handle; Doc.saveName = Doc.name;
  markSaved(Doc.name, out);
  return true;
}

function saveLabel() {
  const span = $("saveBtn").querySelector("span:last-child");
  span.textContent = Doc.saveHandle ? "Salvar" : "Salvar como…";
  $("saveBtn").title = Doc.saveHandle ? `Salvar em ${Doc.saveName} (Ctrl+S)` : "Salvar o PDF editado (Ctrl+S)";
}

function saveMenu() {
  showMenu($("saveMenuBtn"), [
    { label: Doc.saveHandle ? `Salvar em ${Doc.saveName}` : "Salvar", icon: "save", key: "Ctrl+S", onClick: save },
    { label: "Salvar como…", icon: "save", key: "Ctrl+Shift+S", onClick: saveAs },
    { label: "Salvar por cima do original", icon: "save", disabled: !Doc.handle, onClick: saveOverOriginal },
    { sep: true },
    { check: { label: "Manter textos e marcações editáveis", sub: "Ficam como anotações do PDF; este editor reabre e altera depois.", checked: SaveOpt.keepEditable, onChange: (v) => { SaveOpt.keepEditable = v; prefs.set("keepEditable", v); } } },
    { check: { label: "Limpar autor, título e outros dados", sub: "Tira as informações do arquivo que não aparecem na folha.", checked: SaveOpt.cleanMeta, onChange: (v) => { SaveOpt.cleanMeta = v; prefs.set("cleanMeta", v); } } },
    { sep: true },
    { label: "Extrair folhas…", icon: "cut", onClick: () => setTool("pages", { showPanel: true }) },
    { label: "Fechar o arquivo", icon: "x", onClick: closeDoc },
  ], true);
}

// ------------------------------------------------------------------ arrastar e soltar

async function dropFiles(dt) {
  // O navegador só entrega os arquivos soltos enquanto o evento acontece: tudo é pego de uma vez,
  // antes de qualquer espera (senão só o primeiro chegava).
  const items = [...(dt.items || [])].filter((it) => it.kind === "file");
  const files = items.map((it) => it.getAsFile());
  const handlesP = items.map((it) => (it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null)));
  const loose = [...(dt.files || [])];
  const handles = await Promise.all(handlesP);
  const entries = [];
  files.forEach((f, k) => { if (f) entries.push({ f, handle: handles[k] && handles[k].kind === "file" ? handles[k] : null }); });
  if (!entries.length) for (const f of loose) entries.push({ f, handle: null });
  const pdfs = entries.filter((x) => /\.pdf$/i.test(x.f.name) || x.f.type === "application/pdf");
  const imgs = entries.filter((x) => /^image\//.test(x.f.type));
  if (!pdfs.length) {
    if (imgs.length && Doc.open) { for (const x of imgs) await libImport(x.f); setTool("library", { showPanel: true }); return; }
    toast("Solte um arquivo PDF.");
    return;
  }
  const openAll = () => Promise.all(pdfs.map((x) => openFile(x.f, x.handle)));
  if (!Doc.open) { await openAll(); return; }
  const v = await dialog({
    title: pdfs.length > 1 ? `${pdfs.length} PDFs soltos` : `“${pdfs[0].f.name}”`,
    body: el("p", { text: "O que fazer com " + (pdfs.length > 1 ? "estes arquivos?" : "este arquivo?") }),
    actions: [
      { label: "Cancelar", value: null },
      { label: `Juntar no fim de “${Doc.name}”`, value: "merge" },
      { label: pdfs.length > 1 ? "Abrir em abas" : "Abrir em outra aba", value: "open", kind: "primary" },
    ],
  });
  if (v === "open") await openAll();
  else if (v === "merge") await pagesMergeFiles(pdfs.map((x) => x.f), -1);
}

function dndInit() {
  let depth = 0;
  const isFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  window.addEventListener("dragenter", (e) => { if (!isFiles(e)) return; depth++; $("sheet").classList.add("over"); });
  window.addEventListener("dragleave", (e) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) $("sheet").classList.remove("over"); });
  window.addEventListener("dragover", (e) => { if (!isFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
  window.addEventListener("drop", (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    depth = 0; $("sheet").classList.remove("over");
    dropFiles(e.dataTransfer);
  });
}

// "Abrir com" (programa instalado): abre o que o sistema entregou a esta janela
function launchPump() { for (const h of launchTake()) openHandle(h, { burst: winBurst() }); }

window.addEventListener("beforeunload", (e) => { if (anyDirty()) { e.preventDefault(); e.returnValue = ""; } });
bus.on("doc:close", () => { Doc.saveHandle = null; Doc.saveName = ""; saveLabel(); });
