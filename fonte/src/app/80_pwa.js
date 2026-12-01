/*
 * Programa instalado: botão Instalar / Atualizar, funcionamento sem internet (service worker)
 * e conferência de versão nova publicada no site.
 */

const Pwa = { prompt: null, standalone: false, installed: false, remote: null, asked: false };

const fmtBuild = (b) => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})/.exec(b || "");
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : (b || "");
};
const verLabel = (v, b) => `versão ${v}${b ? " de " + fmtBuild(b) : ""}`;

async function pwaInit() {
  Pwa.standalone = matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: window-controls-overlay)").matches || navigator.standalone === true;
  document.body.classList.toggle("standalone", Pwa.standalone);
  if (Pwa.standalone) { prefs.set("installedVersion", APP_VERSION); prefs.set("installedBuild", APP_BUILD); prefs.set("installedSeen", true); }

  window.addEventListener("beforeinstallprompt", (e) => {
    // o navegador só oferece instalar quando o programa NÃO está instalado
    e.preventDefault();
    Pwa.prompt = e;
    Pwa.installed = false;
    prefs.set("installedSeen", false);
    pwaButtons();
  });
  window.addEventListener("appinstalled", () => {
    Pwa.prompt = null;
    Pwa.installed = true;
    prefs.set("installedSeen", true); prefs.set("installedVersion", APP_VERSION); prefs.set("installedBuild", APP_BUILD);
    pwaButtons();
    toast("Editor instalado. Ele aparece no menu Iniciar e pode ser fixado na barra de tarefas.", { ms: 8000 });
  });

  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("service worker:", e));
  }
  Pwa.installed = Pwa.standalone || (await pwaDetectInstalled());
  pwaButtons();
}

/** O programa está instalado neste computador? (Edge e Chrome respondem; nos outros, usa o que foi visto antes.) */
async function pwaDetectInstalled() {
  try {
    if (navigator.getInstalledRelatedApps) {
      const list = await navigator.getInstalledRelatedApps();
      if (list && list.length) { prefs.set("installedSeen", true); return true; }
    }
  } catch (e) { /* sem resposta */ }
  return !!prefs.get("installedSeen", false) && !Pwa.prompt;
}

/** Versão publicada no site (ou null, sem internet). */
async function pwaRemote() {
  if (!/^https?:$/.test(location.protocol)) return null;
  try {
    const r = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return null;
    const v = await r.json();
    return v && v.build ? v : null;
  } catch (e) { return null; }
}

/** Situação do botão: "install" | "update" | "installed" | "check" (programa instalado, aberto) | null (escondido). */
function pwaState() {
  if (Pwa.remote && Pwa.remote.build > APP_BUILD) return "update";
  if (Pwa.standalone) return "check";
  if (Pwa.installed) {
    const ib = prefs.get("installedBuild", "");
    return ib && ib < APP_BUILD ? "update" : "installed";
  }
  return Pwa.prompt ? "install" : null;
}

function pwaButtons() {
  const st = pwaState(), b = $("installBtn"), h = $("homeInstall");
  b.hidden = !st; h.hidden = st !== "install" && st !== "update";
  b.classList.toggle("has-update", st === "update");
  const labels = {
    install: ["Instalar", "Instalar o editor neste computador", "install"],
    update: ["Atualizar", "Há uma versão nova do editor", "install"],
    installed: ["Instalado", "O editor já está instalado neste computador", "install"],
    check: ["v" + APP_VERSION, `Versão ${APP_VERSION} de ${fmtBuild(APP_BUILD)} — clique para buscar atualização`, "refresh"],
  };
  b.classList.toggle("is-installed", st === "installed" || st === "check");
  if (st) {
    b.querySelector(".tb-label").textContent = labels[st][0];
    b.title = labels[st][1];
    const icn = b.querySelector("span:first-child");
    if (icn.dataset.icNow !== labels[st][2]) { icn.innerHTML = icon(labels[st][2], 20); icn.dataset.icNow = labels[st][2]; }
    h.querySelector("span:last-child").textContent = st === "update" ? "Atualizar o programa instalado" : "Instalar neste computador";
  }
}

/** Clique no botão da barra (ou da tela inicial). */
async function pwaInstall() {
  const st = pwaState();
  if (st === "install") {
    const e = Pwa.prompt;
    Pwa.prompt = null;
    try { await e.prompt(); await e.userChoice; } catch (err) { installHelp(); }
    pwaButtons();
    return;
  }
  if (st === "update") { await pwaAskUpdate(true); return; }
  if (st === "installed" || st === "check") {
    busy("Buscando atualização…", null);
    const r = await pwaRemote();
    busyDone();
    if (r) Pwa.remote = r;
    Pwa.lastCheck = Date.now();
    pwaButtons();
    if (pwaState() === "update") { await pwaAskUpdate(true); return; }
    const v = await dialog({
      title: r ? "O editor está em dia" : "Sem conexão com o site",
      body: el("div", { class: "help" }, [
        el("p", { text: r
          ? `Esta é a versão mais nova: ${verLabel(APP_VERSION, APP_BUILD)}.`
          : `Não foi possível consultar o site agora (sem internet?). Você está com a ${verLabel(APP_VERSION, APP_BUILD)}.` }),
        el("p", { text: "O editor também procura versões novas sozinho sempre que abre com internet." }),
      ]),
      actions: [{ label: "Atualizar mesmo assim", value: "force" }, { label: "Fechar", value: null, kind: "primary" }],
    });
    if (v === "force") await pwaUpdate();
    return;
  }
  installHelp();
}

/** Pergunta se é para atualizar. `manual`: a pessoa clicou no botão (sem `manual`, pergunta uma vez só por versão). */
async function pwaAskUpdate(manual) {
  const r = Pwa.remote;
  const newer = r && r.build > APP_BUILD;
  if (!manual) {
    if (!newer || Pwa.asked || prefs.get("updateLater", "") === r.build) return;
    Pwa.asked = true;
  }
  const from = !Pwa.standalone && Pwa.installed && !newer
    ? verLabel(prefs.get("installedVersion", "?"), prefs.get("installedBuild", ""))
    : verLabel(APP_VERSION, APP_BUILD);
  const to = newer ? verLabel(r.version, r.build) : verLabel(APP_VERSION, APP_BUILD);
  const body = el("div", { class: "help" }, [
    el("p", { text: `Você está com a ${from}. Já existe a ${to}.` }),
    Doc.dirty ? el("p", { html: "<b>Atenção:</b> há alterações não salvas no PDF aberto. Salve antes, ou elas serão perdidas." }) : null,
    el("p", { text: "A atualização leva poucos segundos e o editor abre de novo sozinho." }),
  ].filter(Boolean));
  const v = await dialog({
    title: "Há uma versão nova do editor",
    body,
    actions: [{ label: "Depois", value: "later" }, { label: "Atualizar agora", value: "go", kind: "primary" }],
  });
  if (v === "go") await pwaUpdate();
  else if (r) prefs.set("updateLater", r.build);
}

/** Baixa de novo o programa (página, ícones, motor se mudou) e reabre. */
async function pwaUpdate() {
  if (Doc.dirty && !(await confirmDialog("Atualizar agora?", "As alterações não salvas do PDF aberto serão perdidas.", "Atualizar mesmo assim", true))) return;
  busy("Atualizando o editor…", null);
  try {
    const reg = navigator.serviceWorker && (await navigator.serviceWorker.getRegistration());
    if (reg) {
      try { await reg.update(); } catch (e) { /* segue */ }
      const sw = navigator.serviceWorker.controller || reg.active;
      if (sw) {
        await new Promise((resolve) => {
          const done = (ev) => { if (ev.data && ev.data.t === "refreshed") { navigator.serviceWorker.removeEventListener("message", done); resolve(); } };
          navigator.serviceWorker.addEventListener("message", done);
          sw.postMessage({ t: "refresh" });
          setTimeout(resolve, 20000);
        });
      }
    }
    const r = Pwa.remote;
    prefs.set("installedVersion", r ? r.version : APP_VERSION);
    prefs.set("installedBuild", r ? r.build : APP_BUILD);
    prefs.set("updateLater", "");
    Doc.savedChangeId = Doc.changeId;   // já confirmado acima: não perguntar de novo ao recarregar
    location.reload();
  } catch (e) {
    busyDone();
    toast("Não foi possível atualizar agora: " + e.message, { kind: "warn", ms: 8000 });
  }
}

/** Confere a versão publicada e propõe atualizar quando a que está aberta for antiga. */
async function pwaCheck() {
  const r = await pwaRemote();
  if (!r) return;
  Pwa.remote = r;
  pwaButtons();
  if (r.build > APP_BUILD) pwaAskUpdate(false);
  else if (!Pwa.standalone && Pwa.installed && prefs.get("installedBuild", "") && prefs.get("installedBuild", "") < APP_BUILD) {
    // aberto no navegador: o programa instalado ficou para trás
    if (prefs.get("updateLater", "") !== APP_BUILD && !Pwa.asked) { Pwa.asked = true; Pwa.remote = r; pwaAskInstalledOld(); }
  }
}
async function pwaAskInstalledOld() {
  const v = await dialog({
    title: "O programa instalado está desatualizado",
    body: el("div", { class: "help" }, [
      el("p", { text: `Neste computador está instalada a ${verLabel(prefs.get("installedVersion", "?"), prefs.get("installedBuild", ""))}. Esta página já é a ${verLabel(APP_VERSION, APP_BUILD)}.` }),
      el("p", { text: "Atualizando, o programa do menu Iniciar passa a abrir já na versão nova." }),
    ]),
    actions: [{ label: "Depois", value: "later" }, { label: "Atualizar o programa", value: "go", kind: "primary" }],
  });
  if (v === "go") await pwaUpdate(); else prefs.set("updateLater", APP_BUILD);
}

function pwaWatch() {
  setTimeout(pwaCheck, 2500);
  setInterval(pwaCheck, 2 * 3600e3);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - (Pwa.lastCheck || 0) > 30 * 60e3) { Pwa.lastCheck = Date.now(); pwaCheck(); }
  });
  Pwa.lastCheck = Date.now();
}

function installHelp() {
  dialog({
    title: "Instalar o editor",
    body: el("div", { class: "help" }, [
      Pwa.standalone
        ? el("p", { text: "O editor já está instalado e aberto como programa." })
        : el("p", { html: "No <b>Edge</b> ou no <b>Chrome</b>, clique no ícone de instalar no fim da barra de endereço (um monitor com uma seta) ou abra o menu <b>⋯</b> e escolha <b>Aplicativos → Instalar este site como aplicativo</b>." }),
      el("h3", { text: "Depois de instalado" }),
      el("ul", null, [
        el("li", { text: "Ele abre em janela própria, pelo menu Iniciar, e pode ser fixado na barra de tarefas." }),
        el("li", { text: "Funciona sem internet: o motor de PDF fica guardado neste computador." }),
        el("li", { text: "Para abrir PDFs direto nele, clique com o botão direito num PDF → Abrir com → Editor de PDF · Braziline." }),
        el("li", { text: "Quando houver versão nova, ele avisa ao abrir e pergunta se é para atualizar." }),
      ]),
    ]),
  });
}
