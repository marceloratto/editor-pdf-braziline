/*
 * Início: tela inicial, tema, ajuda, atalhos de teclado e a carga do programa.
 */

// ------------------------------------------------------------------ tema

function themeApply() {
  const saved = prefs.get("theme", null);
  const dark = saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("themeBtn").innerHTML = icon(dark ? "sun" : "moon", 20);
  $("themeBtn").title = dark ? "Usar o tema claro" : "Usar o tema escuro";
}
function themeToggle() {
  prefs.set("theme", document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  themeApply();
}

// ------------------------------------------------------------------ tela inicial

const TILES = [
  { icon: "eraser", t: "Apagar de verdade", d: "Palavras ou áreas saem do arquivo, não ficam só cobertas.", tool: "erase" },
  { icon: "replace", t: "Trocar um texto", d: "Clique na palavra e digite. Letra, tamanho e cor são copiados.", tool: "replace" },
  { icon: "sign", t: "Assinar e carimbar", d: "Assinaturas, carimbos e imagens guardados para reusar.", tool: "library" },
  { icon: "cloud", t: "Revisar o desenho", d: "Desenho à mão, nuvem de revisão, seta, retângulo e nota.", tool: "draw" },
  { icon: "space", t: "Linhas em branco", d: "Abra espaço ou tire uma faixa, e o resto acompanha.", tool: "space" },
  { icon: "pages", t: "Organizar folhas", d: "Girar, excluir, mudar a ordem, juntar e extrair.", tool: "pages" },
];
let pendingTool = null;

function homeBuild() {
  const tiles = $("tiles");
  tiles.textContent = "";
  for (const t of TILES) {
    tiles.append(el("button", { class: "tile", onclick: async () => { pendingTool = t.tool; const ok = await pickAndOpen(); if (!ok) pendingTool = null; } }, [
      ic(t.icon, 26), el("b", { text: t.t }), el("span", { class: "d", text: t.d }),
    ]));
  }
}

// ------------------------------------------------------------------ ajuda e sobre

function helpDialog(tab) {
  const tabs = el("div", { class: "help-tabs", role: "tablist" });
  const body = el("div", { class: "help" });
  const show = (k) => {
    for (const b of tabs.children) b.classList.toggle("on", b.dataset.k === k);
    body.textContent = "";
    body.append(...HELP[k]());
    hydrateIcons(body);
  };
  for (const [k, label] of [["uso", "Como usar"], ["atalhos", "Atalhos"], ["sobre", "Sobre"]]) {
    tabs.append(el("button", { "data-k": k, role: "tab", text: label, onclick: () => show(k) }));
  }
  show(tab || "uso");
  dialog({ title: "Editor de PDF · Braziline", tabs, body, wide: true });
}

const li = (html) => el("li", { html });
const HELP = {
  uso: () => [
    el("h3", { text: "Abrir e salvar" }),
    el("ul", null, [
      li("Abra pelo botão <b>Abrir</b>, arrastando o PDF para a janela ou, com o programa instalado, por <b>Abrir com</b> no Windows. Dá para escolher vários de uma vez: cada PDF abre na sua <b>aba</b>, na barra de cima."),
      li("Selecionando vários PDFs no Windows e mandando abrir, cada um chega numa janela e elas se juntam sozinhas numa só, em abas (as outras se fecham em um instante). Um PDF aberto pelo Windows mais tarde, com o editor já parado em outro arquivo, abre numa janela nova."),
      li("Clique numa aba para trocar de arquivo; cada uma guarda o seu zoom, a página e o desfazer. O <b>×</b> (ou o botão do meio do mouse) fecha a aba; o botão direito dá a opção de fechar as outras."),
      li("<b>Salvar como…</b> cria uma cópia com <b>_editado</b> no nome. Depois disso, <kbd>Ctrl</kbd>+<kbd>S</kbd> grava de novo na mesma cópia."),
      li("Na seta ao lado de Salvar dá para <b>salvar por cima do original</b> e escolher se textos e marcações ficam editáveis."),
      li("Os arquivos são abertos e alterados neste computador. Nada é enviado para a internet."),
      li("Com o editor instalado e definido como padrão para PDF, os arquivos podem aparecer com uma folha em branco no Windows. Para mostrar o ícone da Braziline, <a href=\"ferramentas/Icone_PDF_Braziline.bat\" download>baixe este ajuste</a> e abra-o com dois cliques. Não precisa de administrador."),
    ]),
    el("h3", { text: "Apagar" }),
    el("ul", null, [
      li("Em <b>Apagar</b>, clique nas palavras ou arraste uma área; depois, <b>Apagar definitivamente</b>. O conteúdo sai do arquivo: não dá para recuperar copiando ou tirando um retângulo de cima."),
      li("Na <b>Busca</b>, <b>Marcar tudo para apagar</b> pega todas as ocorrências de uma vez (um nome, um CPF, um valor)."),
    ]),
    el("h3", { text: "Trocar texto" }),
    el("ul", null, [
      li("Em <b>Substituir</b>, clique na palavra e digite. A letra, o tamanho e a cor do lugar são copiados."),
      li("Para a mesma troca em todas as folhas, use a <b>Busca</b> e <b>Substituir todos</b>."),
    ]),
    el("h3", { text: "Inserir e revisar" }),
    el("ul", null, [
      li("<b>Texto</b> e <b>Nota</b>: clique e digite. <b>Desenhar</b>: segure e desenhe à mão livre, com cor e espessura à escolha (<kbd>Shift</kbd> faz linha reta). <b>Nuvem</b>, <b>Seta</b>, <b>Retângulo</b> e <b>Marca-texto</b>: arraste."),
      li("<b>Carimbos</b> guarda assinaturas (PNG ou JPG; o fundo branco pode sair sozinho) e carimbos de texto com nome e data."),
      li("Com <b>Selecionar</b>, mova, mude o tamanho pelos quadradinhos, troque a cor ou exclua. Duplo clique edita um texto."),
      li("Ao salvar, o que foi inserido passa a fazer parte da folha."),
    ]),
    el("h3", { text: "Linhas em branco e folhas" }),
    el("ul", null, [
      li("<b>Espaço</b> abre um espaço na altura clicada ou remove a faixa arrastada; o que está abaixo acompanha."),
      li("<b>Páginas</b> gira, exclui, duplica, muda a ordem (arraste as miniaturas), junta outro PDF e extrai folhas."),
    ]),
    el("h3", { text: "Pranchas grandes" }),
    el("ul", null, [li("A0 e A1 abrem leves: só a parte visível é desenhada em detalhe. Aproxime com <kbd>Ctrl</kbd> + rodinha até 6400%.")]),
  ],
  atalhos: () => {
    const rows = [
      ["Abrir · Salvar · Salvar como", "<kbd>Ctrl</kbd>+<kbd>O</kbd> · <kbd>Ctrl</kbd>+<kbd>S</kbd> · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd>"],
      ["Desfazer · Refazer", "<kbd>Ctrl</kbd>+<kbd>Z</kbd> · <kbd>Ctrl</kbd>+<kbd>Y</kbd>"],
      ["Buscar", "<kbd>Ctrl</kbd>+<kbd>F</kbd>, depois <kbd>Enter</kbd> e <kbd>Shift</kbd>+<kbd>Enter</kbd>"],
      ["Aproximar · Afastar", "<kbd>Ctrl</kbd> + rodinha, <kbd>+</kbd> e <kbd>−</kbd>"],
      ["Largura da folha · Folha inteira · 100%", "<kbd>Ctrl</kbd>+<kbd>0</kbd> · <kbd>Ctrl</kbd>+<kbd>9</kbd> · <kbd>Ctrl</kbd>+<kbd>1</kbd>"],
      ["Folha anterior · seguinte", "<kbd>PgUp</kbd> · <kbd>PgDn</kbd> (<kbd>Home</kbd> e <kbd>End</kbd> vão ao começo e ao fim)"],
      ["Andar pela folha", "<kbd>Espaço</kbd> + arrastar, ou o botão do meio do mouse"],
      ["Excluir · Duplicar · Empurrar", "<kbd>Delete</kbd> · <kbd>Ctrl</kbd>+<kbd>D</kbd> · setas (com <kbd>Shift</kbd>, 10×)"],
      ["Terminar um texto", "<kbd>Ctrl</kbd>+<kbd>Enter</kbd> ou clicar fora; <kbd>Esc</kbd> cancela"],
      ["Voltar para Selecionar", "<kbd>Esc</kbd>"],
      ["Trocar de aba", "<kbd>Ctrl</kbd>+<kbd>Tab</kbd> · <kbd>Ctrl</kbd>+<kbd>PgDn</kbd> / <kbd>PgUp</kbd>"],
      ["Ajuda", "<kbd>F1</kbd>"],
    ];
    const tools = TOOL_ORDER.filter((id) => id !== "|" && Tools[id].key && Tools[id].key.length === 1)
      .map((id) => [Tools[id].label, `<kbd>${Tools[id].key}</kbd>`]);
    const table = (list) => el("table", null, list.map(([a, b]) => el("tr", null, [el("td", { text: a }), el("td", { html: b })])));
    return [el("h3", { text: "Gerais" }), table(rows), el("h3", { text: "Ferramentas" }), table(tools)];
  },
  sobre: () => [
    el("div", { class: "about-block" }, [
      el("div", { class: "tb-cell tb-logo", html: '<img src="brand/logo.png" alt="Braziline" width="760" height="340">' }),
      el("div", { class: "tb-cell wide" }, [el("small", { text: "Programa" }), el("b", { text: "Editor de PDF" })]),
      el("div", { class: "tb-cell wide" }, [el("small", { text: "Empresa" }), el("b", { text: "Braziline" })]),
      el("div", { class: "tb-cell" }, [el("small", { text: "Uso" }), el("b", { text: "Interno" })]),
      el("div", { class: "tb-cell" }, [el("small", { text: "Versão" }), el("b", { text: APP_VERSION + " · " + fmtBuild(APP_BUILD) })]),
      el("div", { class: "tb-cell" }, [el("small", { text: "Motor" }), el("b", { text: "MuPDF " + MUPDF_VERSION })]),
    ]),
    el("p", { html: "<b>Programa para uso interno da Braziline.</b>" }),
    el("p", { text: "Os PDFs são abertos, alterados e salvos neste computador. Nenhum arquivo é enviado para a internet; a conexão só é usada para baixar o próprio programa e as atualizações." }),
    el("p", { html: "Usa o <b>MuPDF</b> (Artifex Software), sob a licença AGPL-3.0. O código-fonte deste editor acompanha o programa, na pasta <b>fonte</b> do endereço onde ele está publicado. Letras Figtree e Barlow, sob a licença SIL Open Font." }),
  ],
};

function logDialog() {
  const list = el("ul", { class: "loglist" }, sessionLog.map((x) => el("li", null, [
    el("time", { text: x.time.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) }), el("span", { text: x.text }),
  ])));
  dialog({ title: "O que foi feito nesta sessão", body: sessionLog.length ? list : el("p", { text: "Nada ainda." }), wide: true });
}

// ------------------------------------------------------------------ zoom e rodapé

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8, 16, 32, 64];
function zoomStep(d) {
  const z = View.zoom;
  let next = d > 0 ? ZOOMS.find((v) => v > z * 1.01) : [...ZOOMS].reverse().find((v) => v < z / 1.01);
  if (next == null) next = d > 0 ? MAX_ZOOM : MIN_ZOOM;
  setZoom(next);
}
function zoomMenu() {
  showMenu($("zoomVal"), [
    { label: "Largura da folha", icon: "fit", key: "Ctrl+0", onClick: () => zoomFit("width") },
    { label: "Folha inteira", icon: "fit", key: "Ctrl+9", onClick: () => zoomFit("page") },
    { sep: true },
    ...[0.5, 1, 2, 4, 8, 16, 32, 64].map((z) => ({ label: Math.round(z * 100) + "%", key: z === 1 ? "Ctrl+1" : "", onClick: () => setZoom(z) })),
  ]);
}
bus.on("view:zoom", () => {
  const t = Math.round(View.zoom * 100) + "%";
  $("zoomVal").textContent = t; $("lgZoom").textContent = t;
});
bus.on("view:page", (i) => {
  const p = Doc.pages[i];
  if (!p) return;
  $("lgPage").textContent = `${i + 1}/${Doc.count}`;
  $("lgFormat").textContent = sheetFormat(p.w, p.h);
});
bus.on("doc:struct", () => bus.emit("view:page", View.page));

// ------------------------------------------------------------------ teclado

function inField(e) {
  const t = e.target;
  return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

function keysInit() {
  document.addEventListener("keydown", (e) => {
    const ctrl = e.ctrlKey || e.metaKey, k = e.key, lower = k.length === 1 ? k.toLowerCase() : k;
    if (k === "F1") { e.preventDefault(); helpDialog(); return; }
    if (ctrl && lower === "o") { e.preventDefault(); pickAndOpen(); return; }
    if (!Doc.open) return;
    if (ctrl && k === "Tab") { e.preventDefault(); tabStep(e.shiftKey ? -1 : 1); return; }
    if (ctrl && (k === "PageDown" || k === "PageUp")) { e.preventDefault(); tabStep(k === "PageDown" ? 1 : -1); return; }
    if (ctrl && lower === "s") { e.preventDefault(); if (e.shiftKey) saveAs(); else save(); return; }
    if (ctrl && lower === "f") { e.preventDefault(); setTool("search", { showPanel: true }); if (document.body.classList.contains("side-off")) sideShow(true); return; }
    if (inField(e)) return;
    if (ctrl && lower === "z") { e.preventDefault(); historyStep(e.shiftKey ? "redo" : "undo"); return; }
    if (ctrl && lower === "y") { e.preventDefault(); historyStep("redo"); return; }
    if (ctrl && (k === "0" || k === ")")) { e.preventDefault(); zoomFit("width"); return; }
    if (ctrl && k === "9") { e.preventDefault(); zoomFit("page"); return; }
    if (ctrl && k === "1") { e.preventDefault(); setZoom(1); return; }
    if ((ctrl && (k === "=" || k === "+")) || (!ctrl && (k === "+" || k === "="))) { e.preventDefault(); zoomStep(1); return; }
    if ((ctrl && k === "-") || (!ctrl && k === "-")) { e.preventDefault(); zoomStep(-1); return; }
    if (k === "Escape") {
      e.preventDefault();
      if (cancelDrag()) return;
      closeMenu();
      if (Tool && Tool.escape && Tool.escape()) return;
      if (Tool && Tool.id !== "select") setTool("select");
      return;
    }
    if (Tool && Tool.keydown && Tool.keydown(e)) { e.preventDefault(); return; }
    if (k === "PageDown") { e.preventDefault(); goToPage(View.page + 1); return; }
    if (k === "PageUp") { e.preventDefault(); goToPage(View.page - 1); return; }
    if (k === "Home" && !ctrl) { e.preventDefault(); goToPage(0); return; }
    if (k === "End" && !ctrl) { e.preventDefault(); goToPage(Doc.count - 1); return; }
    if (k === " " && !e.repeat) { spaceDown = true; setCursor("grab"); e.preventDefault(); return; }
    if (!ctrl && !e.altKey && k.length === 1) {
      const id = TOOL_ORDER.find((t) => t !== "|" && Tools[t].key && Tools[t].key.toLowerCase() === lower);
      if (id) { e.preventDefault(); setTool(id); }
    }
  });
  document.addEventListener("keyup", (e) => {
    if (e.key === " " && spaceDown) { spaceDown = false; if (!Drag) setCursor((Tool && Tool.cursor) || ""); }
  });
  window.addEventListener("blur", () => { if (spaceDown) { spaceDown = false; setCursor((Tool && Tool.cursor) || ""); } });
}

// ------------------------------------------------------------------ carga

let bootResolve;
const bootReady = new Promise((r) => { bootResolve = r; });

async function boot() {
  hydrateIcons(document.body);
  themeApply();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (!prefs.get("theme", null)) themeApply(); });
  railBuild();
  viewInit();
  pointerInit();
  thumbsDndInit();
  keysInit();
  dndInit();
  pwaInit();
  homeBuild();
  saveLabel();
  updateChrome();

  if (prefs.get("thumbsOff", false)) { document.body.classList.add("thumbs-off"); $("thumbsOpen").hidden = false; }
  if (prefs.get("sideOff", false)) { document.body.classList.add("side-off"); $("sideOpen").hidden = false; }

  $("openBtn").addEventListener("click", pickAndOpen);
  $("homeOpen").addEventListener("click", pickAndOpen);
  $("saveBtn").addEventListener("click", save);
  $("saveMenuBtn").addEventListener("click", saveMenu);
  $("undoBtn").addEventListener("click", () => historyStep("undo"));
  $("redoBtn").addEventListener("click", () => historyStep("redo"));
  $("zoomIn").addEventListener("click", () => zoomStep(1));
  $("zoomOut").addEventListener("click", () => zoomStep(-1));
  $("zoomVal").addEventListener("click", zoomMenu);
  $("themeBtn").addEventListener("click", themeToggle);
  $("helpBtn").addEventListener("click", () => helpDialog());
  $("brand").addEventListener("click", () => helpDialog("sobre"));
  $("installBtn").addEventListener("click", pwaInstall);
  $("homeInstall").addEventListener("click", pwaInstall);
  $("lgLog").addEventListener("click", logDialog);
  $("thumbsClose").addEventListener("click", () => thumbsShow(false));
  $("thumbsOpen").addEventListener("click", () => thumbsShow(true));
  $("sideClose").addEventListener("click", () => sideShow(false));
  $("sideOpen").addEventListener("click", () => sideShow(true));

  setTool("select");
  // Vários PDFs abertos de uma vez pelo Windows chegam cada um numa janela: uma delas junta todos em abas.
  if ((await winStart()) === "closed") return;
  Launch.listeners.push(launchPump);
  launchPump();

  recentsLoad();
  libLoad();

  const bar = $("bootBar"), msg = $("bootMsg");
  try {
    await Engine.boot((m, f) => { msg.textContent = m; bar.style.width = Math.round(f * 100) + "%"; });
  } catch (e) {
    console.error(e);
    $("boot").classList.add("err");
    msg.textContent = "Não foi possível iniciar o editor";
    $("bootSub").textContent = location.protocol === "file:"
      ? "Aberto direto do arquivo, o navegador bloqueia o motor de PDF. Abra pelo endereço onde o editor foi publicado."
      : "Verifique a internet na primeira abertura (o motor de PDF é baixado uma vez) e recarregue a página. Detalhe: " + e.message;
    return;
  }
  $("boot").remove();
  setStatus("Pronto. Abra um PDF para começar.");
  bootResolve();
  pwaWatch();
}

bus.on("doc:open", () => {
  const t = pendingTool;
  pendingTool = null;
  setTool(t || (Tool ? Tool.id : "select"), { showPanel: !!t });
  bus.emit("view:page", View.page);
});
bus.on("doc:close", () => { setTool("select"); recentsRender(); });

// gancho para os testes automáticos (só com ?teste no endereço)
if (/[?&]teste\b/.test(location.search)) window.EQP = { openFile, openHandle, Win, Launch, Tabs, Doc, View, get PV() { return PV; }, setTool, Engine, Erase, Search, Words, Sel: () => Sel, selObj, saveAs, buildOutput, historyStep, eraseApply, eraseToggleWords, Thumbs, Lib, get Tool() { return Tool; } };

boot();
