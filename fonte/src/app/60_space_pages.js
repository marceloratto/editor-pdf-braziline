/*
 * Espaço (inserir linhas em branco / remover uma faixa) e Páginas (girar, excluir, reordenar,
 * juntar e extrair).
 */

const mmToPt = (mm) => mm * 72 / 25.4;
const Space = { mode: prefs.get("spaceMode", "insert"), mm: prefs.get("spaceMm", 8), resize: prefs.get("spaceResize", false) };

async function spaceDo(i, mode, at, height) {
  if (Doc.pages[i].rot) { toast("Esta ferramenta não funciona em folha girada. Gire a folha para a posição normal, edite e gire de volta.", { kind: "warn", ms: 7000 }); return; }
  busy(mode === "insert" ? "Abrindo espaço…" : "Removendo a faixa…", null);
  const r = await run(() => Engine.call("shiftContent", { page: i, mode, at, height, resize: Space.resize }));
  busyDone();
  if (!r) return;
  if (Space.resize) await structChanged(); else await pagesChanged([i]);
  const mm = fmtNum(ptToMm(height));
  logAction(mode === "insert" ? `Espaço de ${mm} mm inserido na folha ${i + 1}` : `Faixa de ${mm} mm removida da folha ${i + 1}`);
  const extra = mode === "remove" && r.removedText ? ` (saíram ${r.removedText} caracteres de texto)` : "";
  toast((mode === "insert" ? "Espaço inserido." : "Faixa removida" + extra + "."), { action: { label: "Desfazer", fn: () => historyStep("undo") } });
}

function spaceBand(i, y, h, cls) {
  const w = Doc.pages[i].w;
  return `<rect class="${cls}" x="0" y="${y}" width="${w}" height="${Math.max(0.2, h)}"/><line class="m-line" x1="0" y1="${y}" x2="${w}" y2="${y}"/>`;
}

Tools.space = {
  id: "space", label: "Linhas em branco", short: "Espaço", icon: "space", key: "L", cursor: "row",
  panel() {
    const ins = Space.mode === "insert";
    return [
      P_.sec(null, [
        P_.seg([{ v: "insert", label: "Inserir espaço" }, { v: "remove", label: "Remover faixa" }], Space.mode, (v) => { Space.mode = v; prefs.set("spaceMode", v); ovClear("hover"); renderPanel(); }),
        P_.hint(ins
          ? "Clique na altura em que o espaço deve abrir. O que está abaixo desce, junto com textos e marcações."
          : "Arraste de cima para baixo sobre a faixa que deve sair. O que está abaixo sobe para fechar o vão."),
      ]),
      ins ? P_.sec("Altura do espaço", [
        P_.num(Space.mm, { min: 1, max: 300, step: 0.5, unit: "mm", label: "Altura", onChange: (v) => { Space.mm = v; prefs.set("spaceMm", v); } }),
        el("div", { class: "row" }, [5, 10, 20, 40].map((mm) => P_.btn(mm + " mm", null, () => { Space.mm = mm; prefs.set("spaceMm", mm); renderPanel(); }, "grow" + (Space.mm === mm ? " on" : "")))),
      ]) : null,
      P_.sec(null, [
        P_.check("Ajustar a altura da folha", Space.resize, (v) => { Space.resize = v; prefs.set("spaceResize", v); },
          ins ? "Sem esta opção a folha mantém o tamanho e o que passar da borda de baixo deixa de aparecer." : "Sem esta opção a folha mantém o tamanho e sobra espaço em branco embaixo."),
      ]),
      P_.sec(null, [P_.hint("Uma linha de texto nunca é cortada ao meio: cada letra fica inteira de um lado. Não funciona em folha girada.")]),
    ];
  },
  hover(e, at) {
    ovClear("hover");
    if (!e || !at || !at.inside) return;
    if (Space.mode === "insert") ovSet(at.page, "hover", spaceBand(at.page, at.y, mmToPt(Space.mm), "m-band"));
    else ovSet(at.page, "hover", `<line class="m-line" x1="0" y1="${at.y}" x2="${Doc.pages[at.page].w}" y2="${at.y}"/>`);
  },
  down(e, at) {
    if (!at.inside) return null;
    const i = at.page, y0 = at.y;
    ovClear("hover");
    if (Space.mode === "insert") return { up: (ev, moved) => { if (!moved) spaceDo(i, "insert", y0, mmToPt(Space.mm)); } };
    let y1 = y0;
    return {
      move(ev) { y1 = ptOn(i, ev)[1]; ovSet(i, "tool", spaceBand(i, Math.min(y0, y1), Math.abs(y1 - y0), "m-band del")); },
      up(ev, moved) {
        ovSet(i, "tool", "");
        const h = Math.abs(y1 - y0);
        if (!moved || h < 1) { toast("Arraste sobre a faixa que deve sair."); return; }
        spaceDo(i, "remove", Math.min(y0, y1), h);
      },
      cancel() { ovSet(i, "tool", ""); },
    };
  },
};

// ------------------------------------------------------------------ páginas

/** Folhas escolhidas: as marcadas nas miniaturas ou, se nenhuma, a atual. */
function chosenPages() {
  const s = [...Thumbs.sel].filter((i) => i < Doc.count).sort((a, b) => a - b);
  return s.length ? s : [View.page];
}
const pagesLabel = (list) => list.length === 1 ? "folha " + (list[0] + 1) : list.length + " folhas";

async function pagesRotate(list, angle) {
  if (!(await runOk(() => Engine.call("pageOp", { op: "rotate", pages: list, angle })))) return;
  await structChanged();
  logAction(`Girada${list.length > 1 ? "s" : ""} ${pagesLabel(list)}`);
}
async function pagesDelete(list) {
  if (list.length >= Doc.count) { toast("O PDF precisa ficar com ao menos uma folha."); return; }
  if (!(await confirmDialog(list.length > 1 ? `Excluir ${list.length} folhas?` : `Excluir a folha ${list[0] + 1}?`, "Dá para desfazer com Ctrl+Z enquanto o arquivo estiver aberto.", "Excluir", true))) return;
  if (!(await runOk(() => Engine.call("pageOp", { op: "delete", pages: list })))) return;
  Thumbs.sel.clear();
  await structChanged();
  logAction(`Excluída${list.length > 1 ? "s" : ""} ${pagesLabel(list)}`);
}
async function pagesDuplicate(i) {
  if (!(await runOk(() => Engine.call("pageOp", { op: "duplicate", pages: [i] })))) return;
  await structChanged();
  goToPage(i + 1);
  logAction(`Duplicada a folha ${i + 1}`);
}
async function pagesBlank(at) {
  if (!(await runOk(() => Engine.call("pageOp", { op: "blank", at })))) return;
  await structChanged();
  goToPage(at);
  logAction(`Folha em branco inserida na posição ${at + 1}`);
}
/** Move as folhas escolhidas para antes da posição `to` (índice na ordem atual). */
async function pagesMoveTo(list, to) {
  const n = Doc.count, set = new Set(list), rest = [];
  for (let i = 0; i < n; i++) if (!set.has(i)) rest.push(i);
  const before = rest.filter((i) => i < to).length;
  const order = [...rest.slice(0, before), ...list, ...rest.slice(before)];
  if (order.every((v, k) => v === k)) return;
  if (!(await runOk(() => Engine.call("pageOp", { op: "reorder", order })))) return;
  Thumbs.sel = new Set(list.map((_, k) => before + k));
  await structChanged();
  goToPage(before);
  logAction(`Movida${list.length > 1 ? "s" : ""} ${pagesLabel(list)}`);
}
function pagesShift(list, d) {
  if (d < 0) { if (list[0] === 0) return; pagesMoveTo(list, list[0] - 1); }
  else { const last = list[list.length - 1]; if (last >= Doc.count - 1) return; pagesMoveTo(list, last + 2); }
}

async function pagesExtract(list) {
  const r = await run(() => Engine.call("extract", { pages: list }));
  if (!r) return;
  const base = Doc.name.replace(/\.pdf$/i, "");
  const label = list.length === 1 ? "folha_" + (list[0] + 1) : "folhas_" + (list[0] + 1) + "-" + (list[list.length - 1] + 1);
  await saveBytesAs(r.bytes, `${base}_${label}.pdf`);
}

let mergeAt = -1;
function pagesMergeAsk(at) { mergeAt = at; $("mergeInput").click(); }
async function pagesMergeFiles(files, at) {
  let pos = at < 0 ? Doc.count : at, added = 0;
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    busy("Juntando " + f.name + "…", null);
    const r = await run(() => Engine.callT("merge", [{ bytes, at: pos }], [bytes.buffer]));
    busyDone();
    if (!r) break;
    pos += r.added; added += r.added;
    logAction(`Juntado ${f.name} (${r.added} ${r.added === 1 ? "folha" : "folhas"})`);
  }
  if (added) { await structChanged(); goToPage(pos - added); toast(`${added} ${added === 1 ? "folha juntada" : "folhas juntadas"}.`); }
}
$("mergeInput").addEventListener("change", async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = "";
  if (files.length) await pagesMergeFiles(files, mergeAt);
});

Tools.pages = {
  id: "pages", label: "Páginas", icon: "pages", key: "P", cursor: "",
  enter() { if (document.body.classList.contains("thumbs-off")) thumbsShow(true); },
  panel() {
    const list = chosenPages(), one = list.length === 1;
    const title = one ? `Folha ${list[0] + 1} de ${Doc.count}` : `${list.length} folhas escolhidas`;
    const b = (label, iconName, fn, extra) => P_.btn(label, iconName, fn, extra && extra.cls, extra && extra.attrs);
    return [
      P_.sec(title, [
        P_.hint(one ? "Para agir em várias folhas, use <kbd>Ctrl</kbd>+clique ou <kbd>Shift</kbd>+clique nas miniaturas." : "<button class=\"link\" id=\"pgClearSel\">Voltar só para a folha atual</button>"),
        el("div", { class: "grid2" }, [
          b("À esquerda", "rotL", () => pagesRotate(list, -90)),
          b("À direita", "rotR", () => pagesRotate(list, 90)),
          b("Subir", "up", () => pagesShift(list, -1), { attrs: { disabled: list[0] === 0 } }),
          b("Descer", "down", () => pagesShift(list, 1), { attrs: { disabled: list[list.length - 1] >= Doc.count - 1 } }),
          b("Duplicar", "copy", () => pagesDuplicate(list[0]), { attrs: { disabled: !one } }),
          b("Em branco", "blank", () => pagesBlank(list[list.length - 1] + 1), { attrs: { title: "Inserir uma folha em branco depois desta" } }),
          b("Extrair", "cut", () => pagesExtract(list), { attrs: { title: "Salvar estas folhas num PDF separado" } }),
          b("Excluir", "trash", () => pagesDelete(list), { cls: "danger", attrs: { disabled: list.length >= Doc.count } }),
        ]),
        P_.hint("Arraste as miniaturas para mudar a ordem."),
      ]),
      P_.sec("Juntar outro PDF", [
        P_.btn("Inserir depois desta folha", "merge", () => pagesMergeAsk(list[list.length - 1] + 1), "full"),
        P_.btn("Inserir no fim", "merge", () => pagesMergeAsk(-1), "full"),
        P_.hint("Você também pode soltar um PDF sobre a janela."),
      ]),
    ];
  },
  hover(e, at) { setCursor(""); },
  down(e) { return startPan(e); },
};
bus.on("view:page", () => { if (Tool === Tools.pages && !Thumbs.sel.size) renderPanel(); });
document.addEventListener("click", (e) => { if (e.target && e.target.id === "pgClearSel") { Thumbs.sel.clear(); thumbsMarkSel(); renderPanel(); } });
