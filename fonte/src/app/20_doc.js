/*
 * Estado do documento aberto e as operações que o alteram.
 */

const Doc = {
  open: false,
  name: "",
  handle: null,        // FileSystemFileHandle, quando o navegador deu acesso ao arquivo
  size: 0,
  count: 0,
  pages: [],           // [{ w, h, rot }] em pontos
  journal: { canUndo: false, canRedo: false, undoName: null, redoName: null, position: 0 },
  epoch: 0,            // muda quando a lista de páginas muda (a tela é remontada)
  rev: [],             // revisão do conteúdo de cada página (para descartar desenhos antigos)
  changeId: 0,
  savedChangeId: 0,
  encrypted: false,
  get dirty() { return this.open && this.changeId !== this.savedChangeId; },
};

function applyInfo(info) {
  Doc.count = info.count;
  Doc.pages = info.pages;
  Doc.journal = info.journal;
}

/** Roda uma ação do motor; em caso de erro avisa e mantém a tela coerente. */
async function run(fn) {
  try { return await fn(); }
  catch (e) {
    console.error(e);
    busyDone();
    toast(e.user ? e.message : "Não foi possível concluir: " + e.message, { kind: "warn", ms: 7000 });
    try { Doc.journal = await Engine.call("journal"); updateChrome(); } catch (e2) { /* motor indisponível */ }
    return undefined;
  }
}

/** Como `run`, mas devolve true/false (para comandos que não devolvem nada). */
async function runOk(fn) { return (await run(async () => { await fn(); return true; })) === true; }

/** Conteúdo ou objetos de algumas páginas mudaram. */
async function pagesChanged(pages) {
  for (const i of pages) Doc.rev[i] = (Doc.rev[i] || 0) + 1;
  Doc.journal = await Engine.call("journal");
  Doc.changeId++;
  bus.emit("doc:pages", pages);
  updateChrome();
}

/** A lista de páginas (ou o tamanho de alguma) mudou: remonta a tela. */
async function structChanged() {
  applyInfo(await Engine.call("info"));
  Doc.epoch++;
  Doc.rev = new Array(Doc.count).fill(0);
  Doc.changeId++;
  bus.emit("doc:struct");
  updateChrome();
}

async function historyStep(kind) {
  if (!Doc.open) return;
  if (kind === "undo" ? !Doc.journal.canUndo : !Doc.journal.canRedo) return;
  const name = kind === "undo" ? Doc.journal.undoName : Doc.journal.redoName;
  const before = JSON.stringify(Doc.pages);
  const info = await run(() => Engine.call(kind));
  if (!info) return;
  applyInfo(info);
  Doc.changeId++;
  if (JSON.stringify(info.pages) !== before) {
    Doc.epoch++; Doc.rev = new Array(Doc.count).fill(0);
    bus.emit("doc:struct");
  } else {
    const all = [];
    for (let i = 0; i < Doc.count; i++) { Doc.rev[i] = (Doc.rev[i] || 0) + 1; all.push(i); }
    bus.emit("doc:pages", all);
  }
  updateChrome();
  logAction((kind === "undo" ? "Desfeito: " : "Refeito: ") + (name || "última alteração"));
}

// ------------------------------------------------------------------ abas (vários PDFs abertos)

const Tabs = { list: [], active: 0, seq: 1, MAX: 30 };
const DOC_KEYS = ["open", "name", "handle", "saveHandle", "saveName", "size", "count", "pages", "journal", "rev", "changeId", "savedChangeId", "encrypted"];

function tabById(id) { return Tabs.list.find((t) => t.id === id) || null; }
function tabCur() { return tabById(Tabs.active); }
function anyDirty() { tabStash(); return Tabs.list.some((t) => t.state.open && t.state.changeId !== t.state.savedChangeId); }

/** Guarda o estado da aba ativa (documento, posição na tela, marcações para apagar). */
function tabStash() {
  const t = tabCur();
  if (!t || !Doc.open) return;
  t.state = {};
  for (const k of DOC_KEYS) t.state[k] = Doc[k];
  const v = $("viewer");
  t.view = { zoom: View.zoom, page: View.page, sl: v.scrollLeft, st: v.scrollTop };
  t.erase = Erase.marks.slice();
}

/** Mostra a aba `id` (sem perguntar nada). */
function tabShow(id, isNew) {
  const t = tabById(id);
  if (!t) return;
  Tabs.active = id;
  Engine.docId = id;
  for (const k of DOC_KEYS) Doc[k] = t.state[k];
  Doc.epoch++;
  Doc.restoreView = isNew ? null : t.view;
  document.body.classList.remove("no-doc");
  bus.emit("doc:open");
  Doc.restoreView = null;
  if (!isNew && t.erase && t.erase.length) { Erase.marks = t.erase.slice(); for (let i = 0; i < Doc.count; i++) eraseDraw(i); if (Tool === Tools.erase) { renderPanel(); eraseFloat(); } }
  if (typeof saveLabel === "function") saveLabel();
  updateChrome();
}

async function tabSwitch(id) {
  if (id === Tabs.active || !tabById(id)) return;
  commitEditor(); cancelDrag();
  tabStash();
  Engine.cancel([...View.reqs]); View.reqs.clear();
  tabShow(id, false);
}
function tabStep(d) {
  if (Tabs.list.length < 2) return;
  const k = Tabs.list.findIndex((t) => t.id === Tabs.active);
  tabSwitch(Tabs.list[(k + d + Tabs.list.length) % Tabs.list.length].id);
}

/** Já existe uma aba com este arquivo? */
async function tabFind(name, size, handle) {
  for (const t of Tabs.list) {
    const st = t.id === Tabs.active ? Doc : t.state;
    if (handle && st.handle) { try { if (await st.handle.isSameEntry(handle)) return t; } catch (e) { /* segue */ } }
    else if (!handle && !st.handle && st.name === name && st.size === size) return t;
  }
  return null;
}

/** Abre um PDF numa aba nova. `handle` (opcional) permite salvar por cima e lembrar nos recentes. */
const natCmp = (a, b) => a.localeCompare(b, "pt-BR", { numeric: true, sensitivity: "base" });

async function openPdfBytes(bytes, name, handle, opt) {
  const size = bytes.length;
  const dup = await tabFind(name, size, handle);
  if (dup) { await tabSwitch(dup.id); toast(`“${name}” já está aberto.`); return true; }
  if (Tabs.list.length >= Tabs.MAX) { toast(`No máximo ${Tabs.MAX} arquivos abertos ao mesmo tempo. Feche algum para abrir outro.`, { kind: "warn" }); return false; }
  const id = Tabs.seq++;
  busy("Abrindo " + name + "…", null);
  try {
    let r = await Engine.send({ t: "call", m: "open", a: [bytes, name], d: id }, [bytes.buffer]).promise;
    while (r && r.needsPassword) {
      busyDone();
      const pw = await promptText({
        title: "PDF protegido por senha", type: "password", okLabel: "Abrir", label: "Senha",
        text: (r.wrong ? "A senha não confere. Tente de novo." : "Digite a senha para abrir este arquivo.") + " (" + name + ")",
      });
      if (pw == null) { await Engine.callOn(id, "close").catch(() => {}); if (!Doc.open) setStatus("Abertura cancelada."); return false; }
      busy("Abrindo " + name + "…", null);
      r = await Engine.callOn(id, "unlock", pw);
    }
    commitEditor(); cancelDrag();
    tabStash();
    const tab = { id, state: {
      open: true, name, handle: handle || null, saveHandle: null, saveName: "", size, count: r.count, pages: r.pages, journal: r.journal,
      rev: new Array(r.count).fill(0), changeId: 0, savedChangeId: 0, encrypted: !!r.encrypted,
    }, view: null, erase: [] };
    if (opt && opt.burst) {
      // arquivos que chegam juntos do sistema ("Abrir com" em vários) ficam em ordem de nome entre si
      tab.burst = opt.burst;
      let k = Tabs.list.length;
      while (k > 0 && Tabs.list[k - 1].burst === opt.burst && natCmp(Tabs.list[k - 1].state.name, name) > 0) k--;
      Tabs.list.splice(k, 0, tab);
    } else Tabs.list.push(tab);
    tabShow(id, true);
    logAction(`Aberto ${name} — ${Doc.count} ${Doc.count === 1 ? "página" : "páginas"}, ${fmtBytes(size)}`);
    if (r.repaired) toast("O arquivo estava com a estrutura danificada e foi reparado ao abrir.");
    if (r.encrypted) toast("PDF protegido: a cópia que você salvar ficará sem senha.");
    return true;
  } catch (e) {
    console.error(e);
    Engine.callOn(id, "close").catch(() => {});
    toast(e.user ? e.message : `Não foi possível abrir “${name}”: ` + e.message, { kind: "warn", ms: 7000 });
    if (!Doc.open) document.body.classList.add("no-doc");
    return false;
  } finally { busyDone(); }
}

/** Fecha uma aba (a ativa, se `id` não vier). */
async function closeDoc(id) {
  if (id == null) id = Tabs.active;
  const t = tabById(id);
  if (!t) return;
  if (id !== Tabs.active) await tabSwitch(id);
  if (Doc.dirty && !(await confirmDialog("Fechar “" + Doc.name + "”?", "Há alterações que ainda não foram salvas. Elas serão perdidas.", "Fechar sem salvar", true))) return;
  commitEditor(); cancelDrag();
  await Engine.callOn(id, "close").catch(() => {});
  const k = Tabs.list.indexOf(t);
  Tabs.list.splice(k, 1);
  const next = Tabs.list[k] || Tabs.list[k - 1];
  if (next) { Engine.cancel([...View.reqs]); View.reqs.clear(); tabShow(next.id, false); return; }
  Tabs.active = 0; Engine.docId = 0;
  Doc.open = false; Doc.name = ""; Doc.handle = null; Doc.saveHandle = null; Doc.saveName = ""; Doc.count = 0; Doc.pages = []; Doc.changeId = Doc.savedChangeId = 0;
  document.body.classList.add("no-doc");
  bus.emit("doc:close");
  updateChrome();
  setStatus("Pronto.");
}

/** Fecha várias abas, perguntando uma vez só sobre as não salvas. */
async function closeTabs(ids) {
  tabStash();
  const dirty = ids.map(tabById).filter((t) => t && (t.id === Tabs.active ? Doc.dirty : t.state.changeId !== t.state.savedChangeId));
  if (dirty.length && !(await confirmDialog(dirty.length === 1 ? `Fechar sem salvar “${dirty[0].state.name}”?` : `${dirty.length} arquivos têm alterações não salvas`, "As alterações não salvas serão perdidas.", "Fechar sem salvar", true))) return;
  for (const id of ids) { const t = tabById(id); if (t) { if (t.id === Tabs.active) Doc.savedChangeId = Doc.changeId; else t.state.savedChangeId = t.state.changeId; await closeDoc(id); } }
}

function tabsRender() {
  const bar = $("tabs");
  tabStash();
  bar.textContent = "";
  for (const t of Tabs.list) {
    const st = t.id === Tabs.active ? Doc : t.state, on = t.id === Tabs.active;
    const dirty = st.changeId !== st.savedChangeId;
    const x = el("button", { class: "tab-x", title: "Fechar", "aria-label": "Fechar " + st.name }, [ic("x", 14)]);
    x.addEventListener("click", (e) => { e.stopPropagation(); closeDoc(t.id); });
    const tab = el("div", { class: "tab" + (on ? " on" : "") + (dirty ? " dirty" : ""), role: "tab", "aria-selected": String(on), tabindex: "0", title: st.name + (dirty ? " — alterações não salvas" : "") }, [
      el("span", { class: "tab-n", text: st.name.replace(/\.pdf$/i, "") }), el("span", { class: "tab-dot" }), x,
    ]);
    tab.addEventListener("click", () => tabSwitch(t.id));
    tab.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); closeDoc(t.id); } });
    tab.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tabSwitch(t.id); } });
    tab.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) };
      showMenu(anchor, [
        { label: "Fechar", icon: "x", onClick: () => closeDoc(t.id) },
        { label: "Fechar as outras", icon: "x", disabled: Tabs.list.length < 2, onClick: () => closeTabs(Tabs.list.filter((o) => o !== t).map((o) => o.id)) },
        { label: "Fechar todas", icon: "x", onClick: () => closeTabs(Tabs.list.map((o) => o.id)) },
      ]);
    });
    bar.append(tab);
  }
  const on = bar.querySelector(".tab.on");
  if (on) on.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Atualiza barra superior e legenda conforme o estado do documento. */
function updateChrome() {
  const o = Doc.open, j = Doc.journal;
  tabsRender();
  $("undoBtn").disabled = !o || !j.canUndo;
  $("redoBtn").disabled = !o || !j.canRedo;
  $("undoBtn").title = "Desfazer" + (j.undoName ? ": " + j.undoName.toLowerCase() : "") + " (Ctrl+Z)";
  $("redoBtn").title = "Refazer" + (j.redoName ? ": " + j.redoName.toLowerCase() : "") + " (Ctrl+Y)";
  $("saveBtn").disabled = !o; $("saveMenuBtn").disabled = !o;
  for (const id of ["lgPageCell", "lgFormatCell", "lgZoomCell"]) $(id).hidden = !o;
  document.title = (o ? (Doc.dirty ? "• " : "") + Doc.name + " — " : "") + "Editor de PDF · Braziline";
}
