/*
 * Utilidades da interface: DOM, ícones, diálogos, menus, avisos e armazenamento local.
 */

window.__eqpStarted = true;   // o vigia da página (no HTML) usa isto para saber que o programa começou

/**
 * Arquivos entregues pelo sistema ("Abrir com", duplo clique num PDF). O navegador entrega logo que a página
 * carrega, então a escuta é ligada aqui, antes de tudo; quem abre os arquivos decide depois (ver 75_windows.js).
 */
const Launch = { pending: [], listeners: [], seen: false };
if ("launchQueue" in window) {
  try {
    window.launchQueue.setConsumer((params) => {
      Launch.seen = true;
      const files = [...((params && params.files) || [])];
      if (files.length) Launch.pending.push(...files);
      for (const fn of Launch.listeners.slice()) fn();
    });
  } catch (e) { /* navegador sem o recurso */ }
}
function launchTake() { const l = Launch.pending; Launch.pending = []; return l; }

const $ = (id) => document.getElementById(id);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ptToMm = (pt) => pt * 25.4 / 72;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Cria um elemento: el("div", { class: "x", onclick: fn }, [filhos ou texto]). */
function el(tag, attrs, children) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "html") e.innerHTML = v;
      else if (k === "text") e.textContent = v;
      else if (k === "style" && typeof v === "object") Object.assign(e.style, v);
      else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, "");
      else e.setAttribute(k, v);
    }
  }
  if (children != null) {
    for (const c of Array.isArray(children) ? children : [children]) {
      if (c == null || c === false) continue;
      e.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
  }
  return e;
}

function debounce(fn, ms) {
  let t = 0;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

/** Barramento de eventos simples entre as partes da interface. */
const bus = {
  map: new Map(),
  on(ev, fn) { if (!this.map.has(ev)) this.map.set(ev, []); this.map.get(ev).push(fn); },
  emit(ev, data) { for (const fn of this.map.get(ev) || []) { try { fn(data); } catch (e) { console.error(e); } } },
};

// ------------------------------------------------------------------ ícones (traço arredondado, grade 24)

const ICONS = {
  open: '<path d="M3 7.5a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l.8 1a2 2 0 0 0 1.5.7H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  save: '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.8.5-1.2 1-1.2 1.9"/><path d="M12 17h.01"/>',
  install: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M12 7v6"/><path d="m9.5 10.5 2.5 2.5 2.5-2.5"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M18 7l-.8 12a1 1 0 0 1-1 1H7.8a1 1 0 0 1-1-1L6 7"/><path d="M10 11v5M14 11v5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  up: '<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>',
  down: '<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>',
  panelLeft: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>',
  panelRight: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
  cursor: '<path d="M5 3.5 11 20l2.2-6.8L20 11z"/>',
  eraser: '<path d="m7 20-3.6-3.6a1.5 1.5 0 0 1 0-2.1l9.3-9.3a1.5 1.5 0 0 1 2.1 0l4.7 4.7a1.5 1.5 0 0 1 0 2.1L11.5 20"/><path d="M21 20H7"/><path d="m6.5 11.5 6.5 6.5"/>',
  replace: '<path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/><path d="M17.6 3.6a2 2 0 0 1 2.8 2.8L12 14.8l-3.5.7.7-3.5z"/>',
  text: '<path d="M5 7V5h14v2"/><path d="M12 5v14"/><path d="M9 19h6"/>',
  note: '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8l-6 6H6a2 2 0 0 1-2-2z"/><path d="M14 20v-4a2 2 0 0 1 2-2h4"/><path d="M8 9h8M8 13h4"/>',
  cloud: '<path d="M6.5 8.5a3 3 0 0 1 5.5-1.2 3 3 0 0 1 5.5 1.2 2.8 2.8 0 0 1 1 5 3 3 0 0 1-4 4 3 3 0 0 1-5.5 0 3 3 0 0 1-3.5-4 2.8 2.8 0 0 1 1-5z"/>',
  arrow: '<path d="M5 19 18.5 5.5"/><path d="M9.5 5H19v9.5"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="2"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 21v-5h-5"/>',
  pen: '<path d="M4 20c2.5 0 3.5-1.6 4.6-3.6C10 13.8 11.4 12 14 12c1.8 0 2.6 1.2 2.6 2.4 0 1.6-1.3 2.6-2.8 2.6"/><path d="m15.5 4.5 4 4L13 15l-4.5.5.5-4.5z"/>',
  highlight: '<path d="m9 11-5.5 5.5V20H7l5.5-5.5"/><path d="m9 11 6.3-6.3a1.5 1.5 0 0 1 2.1 0l1.9 1.9a1.5 1.5 0 0 1 0 2.1L13 15z"/><path d="M14 20h6"/>',
  stamp: '<path d="M9 5a3 3 0 0 1 6 0c0 1.8-1 2.4-1 4.2V12h3.5a2 2 0 0 1 2 2v2.5h-15V14a2 2 0 0 1 2-2H10V9.2C10 7.4 9 6.8 9 5z"/><path d="M5 20.5h14"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="m21 15-4.8-4.8L7 19"/>',
  sign: '<path d="M3 17c2.5-5.5 4.5-9 6-9s1 4 2 6 2.2 1.6 3-.5 1.6-3.5 2.6-3.5S18 12 21 14"/><path d="M3 20.5h18"/>',
  space: '<path d="m8.5 7 3.5-3.5L15.5 7"/><path d="m8.5 17 3.5 3.5 3.5-3.5"/><path d="M4 12h16"/>',
  pages: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  rotL: '<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5"/><path d="M4 4v4.5h4.5"/>',
  rotR: '<path d="M20 12a8 8 0 1 1-2.5-5.8L20 8.5"/><path d="M20 4v4.5h-4.5"/>',
  blank: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 12v5M9.5 14.5h5"/>',
  merge: '<path d="M3 7.5a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l.8 1a2 2 0 0 0 1.5.7H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
  cut: '<circle cx="6" cy="6.5" r="2.7"/><circle cx="6" cy="17.5" r="2.7"/><path d="M20 4.5 8.2 15.6M8.2 8.4 20 19.5"/>',
  alignL: '<path d="M4 4v16"/><path d="M8 8h11M8 12h7M8 16h9"/>',
  alignR: '<path d="M20 4v16"/><path d="M5 8h11M9 12h7M7 16h9"/>',
  bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M10 5h7M7 19h7M14 5l-4 14"/>',
  upload: '<path d="M12 16V5"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/><path d="M5 20h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14.5 7.5 3 3"/>',
  caseSens: '<path d="m3 17 4-10 4 10"/><path d="M4.5 13.5h5"/><circle cx="17" cy="14" r="3"/><path d="M20 11v6"/>',
};

function icon(name, size) {
  size = size || 20;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}
/** Elemento <span> com um ícone. */
function ic(name, size) { return el("span", { class: "ic", html: icon(name, size) }); }
/** Troca os marcadores <span data-ic="nome"> pelo ícone. */
function hydrateIcons(root) {
  for (const s of $$("[data-ic]", root)) { s.classList.add("ic"); s.innerHTML = icon(s.dataset.ic, +s.dataset.size || 20); s.removeAttribute("data-ic"); }
}

const LOGO_IMG = (size) => `<img class="mark" src="brand/mark.png" width="${size}" height="${size}" alt="">`;

// ------------------------------------------------------------------ cores e formatos

const rgbCss = (c) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;
const sameColor = (a, b) => a && b && Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 0.02;
const PALETTE = [
  { name: "Vermelho", c: [0.84, 0.1, 0.12] },
  { name: "Azul", c: [0.1, 0.4, 0.86] },
  { name: "Verde", c: [0.07, 0.53, 0.26] },
  { name: "Laranja", c: [0.93, 0.47, 0.05] },
  { name: "Preto", c: [0, 0, 0] },
];
const HL_PALETTE = [
  { name: "Amarelo", c: [1, 0.9, 0.2] },
  { name: "Verde", c: [0.55, 0.95, 0.5] },
  { name: "Azul", c: [0.5, 0.82, 1] },
  { name: "Rosa", c: [1, 0.66, 0.8] },
];

const SHEETS = [["A0", 841, 1189], ["A1", 594, 841], ["A2", 420, 594], ["A3", 297, 420], ["A4", 210, 297], ["A5", 148, 210], ["Carta", 215.9, 279.4], ["Ofício", 215.9, 355.6]];
/** Nome do formato da folha (A1 paisagem…) e medidas em mm. */
function sheetFormat(wPt, hPt) {
  const w = ptToMm(wPt), h = ptToMm(hPt), a = Math.min(w, h), b = Math.max(w, h);
  let name = "";
  for (const [n, x, y] of SHEETS) if (Math.abs(a - x) < 2.5 && Math.abs(b - y) < 2.5) { name = n; break; }
  const dims = `${Math.round(w)} × ${Math.round(h)} mm`;
  if (!name) return dims;
  return `${name} ${w > h + 1 ? "paisagem" : "retrato"} · ${dims}`;
}
const fmtBytes = (n) => n >= 1048576 ? (n / 1048576).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";

// ------------------------------------------------------------------ preferências e banco local

const prefs = {
  get(key, dflt) { try { const v = localStorage.getItem("brz." + key); return v == null ? dflt : JSON.parse(v); } catch (e) { return dflt; } },
  set(key, val) { try { localStorage.setItem("brz." + key, JSON.stringify(val)); } catch (e) { /* sem armazenamento: segue sem lembrar */ } },
};

/** Banco local (IndexedDB) para os carimbos/imagens guardados e os arquivos recentes. */
const idb = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      let rq;
      try { rq = indexedDB.open("braziline-editor-pdf", 1); } catch (e) { rej(e); return; }
      rq.onupgradeneeded = () => {
        const d = rq.result;
        if (!d.objectStoreNames.contains("stamps")) d.createObjectStore("stamps", { keyPath: "id" });
        if (!d.objectStoreNames.contains("recents")) d.createObjectStore("recents", { keyPath: "id" });
      };
      rq.onsuccess = () => { this.db = rq.result; res(this.db); };
      rq.onerror = () => rej(rq.error);
    });
  },
  async tx(store, mode, fn) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      let out;
      const r = fn(s);
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  async all(store) { try { return (await this.tx(store, "readonly", (s) => s.getAll())) || []; } catch (e) { return []; } },
  async put(store, obj) { try { await this.tx(store, "readwrite", (s) => s.put(obj)); return true; } catch (e) { return false; } },
  async del(store, id) { try { await this.tx(store, "readwrite", (s) => s.delete(id)); } catch (e) { /* segue */ } },
  async clear(store) { try { await this.tx(store, "readwrite", (s) => s.clear()); } catch (e) { /* segue */ } },
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ------------------------------------------------------------------ avisos, diálogos e menus

function toast(msg, opt) {
  opt = opt || {};
  const t = el("div", { class: "toast" + (opt.kind ? " " + opt.kind : "") }, [el("span", { text: msg })]);
  if (opt.action) t.append(el("button", { text: opt.action.label, onclick: () => { t.remove(); opt.action.fn(); } }));
  $("toasts").append(t);
  while ($("toasts").children.length > 3) $("toasts").firstChild.remove();
  setTimeout(() => t.remove(), opt.ms || (opt.action ? 7000 : 3600));
  return t;
}

function setStatus(msg) { $("lgMsg").textContent = msg; }

/**
 * Abre um diálogo e devolve uma promessa com o valor do botão escolhido (ou null se cancelado).
 * actions: [{ label, value, kind: "primary" | "danger" }]. O 1º "primary" responde ao Enter.
 */
function dialog(opt) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const body = el("div", { class: "dialog-body" });
    if (typeof opt.body === "string") body.innerHTML = opt.body; else if (opt.body) body.append(opt.body);
    const actions = el("div", { class: "dialog-actions" });
    const box = el("div", { class: "dialog" + (opt.wide ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-label": opt.title }, [
      el("div", { class: "dialog-head" }, [el("h2", { text: opt.title })]),
      opt.tabs || null, body, actions,
    ]);
    const scrim = el("div", { class: "scrim" }, [box]);
    let primary = null;
    const done = (v) => {
      document.removeEventListener("keydown", onKey, true);
      scrim.remove();
      if (prev && prev.focus) { try { prev.focus(); } catch (e) { /* idem */ } }
      resolve(v);
    };
    for (const a of opt.actions || [{ label: "Fechar", value: null, kind: "primary" }]) {
      const b = el("button", { class: "btn" + (a.kind === "primary" ? " primary" : a.kind === "danger" ? " primary" : ""), text: a.label, onclick: () => done(typeof a.value === "function" ? a.value(body) : a.value) });
      if ((a.kind === "primary" || a.kind === "danger") && !primary) primary = b;
      actions.append(b);
    }
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === "Enter" && primary && e.target.tagName !== "TEXTAREA" && e.target.tagName !== "BUTTON") { e.preventDefault(); e.stopPropagation(); primary.click(); }
      else if (e.key !== "Tab") e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    scrim.addEventListener("mousedown", (e) => { if (e.target === scrim) done(null); });
    $("dialogs").append(scrim);
    hydrateIcons(box);
    if (opt.onMount) opt.onMount(body, done);
    const first = body.querySelector("input:not([type=checkbox]),textarea,select");
    (first || primary || box).focus();
    if (first && first.select) first.select();
  });
}

function confirmDialog(title, text, okLabel, danger) {
  return dialog({
    title, body: el("p", { text }),
    actions: [{ label: "Cancelar", value: false }, { label: okLabel || "Confirmar", value: true, kind: danger ? "danger" : "primary" }],
  }).then((v) => !!v);
}

function promptText(opt) {
  const input = opt.multiline
    ? el("textarea", { class: "field", rows: opt.rows || 3, placeholder: opt.placeholder || "" })
    : el("input", { class: "field", type: opt.type || "text", placeholder: opt.placeholder || "" });
  input.value = opt.value || "";
  const body = el("div", null, [opt.text ? el("p", { text: opt.text }) : null, opt.label ? el("label", { class: "lbl", text: opt.label }) : null, input]);
  return dialog({
    title: opt.title, body,
    actions: [{ label: "Cancelar", value: null }, { label: opt.okLabel || "OK", value: () => input.value, kind: "primary" }],
  });
}

let openMenu = null;
function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; document.removeEventListener("mousedown", menuOutside, true); document.removeEventListener("keydown", menuKey, true); } }
function menuOutside(e) { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }
function menuKey(e) { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); } }
/** Menu suspenso junto de um botão. items: { label, icon, key, onClick, disabled } | { sep } | { check: { label, sub, checked, onChange } } */
function showMenu(anchor, items, alignRight) {
  closeMenu();
  const m = el("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { m.append(el("div", { class: "menu-sep" })); continue; }
    if (it.check) {
      const cb = el("input", { type: "checkbox" });
      cb.checked = !!it.check.checked;
      cb.addEventListener("change", () => it.check.onChange(cb.checked));
      m.append(el("label", { class: "menu-check" }, [cb, el("span", null, [it.check.label, it.check.sub ? el("small", { text: it.check.sub }) : null])]));
      continue;
    }
    const b = el("button", { class: "menu-item", role: "menuitem", disabled: !!it.disabled, onclick: () => { closeMenu(); it.onClick(); } }, [
      it.icon ? ic(it.icon, 18) : null, el("span", { text: it.label }), it.key ? el("span", { class: "k", text: it.key }) : null,
    ]);
    m.append(b);
  }
  $("menus").append(m);
  const r = anchor.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
  let left = alignRight ? r.right - mw : r.left;
  left = clamp(left, 8, innerWidth - mw - 8);
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  m.style.left = left + "px"; m.style.top = top + "px";
  openMenu = m;
  setTimeout(() => { document.addEventListener("mousedown", menuOutside, true); document.addEventListener("keydown", menuKey, true); }, 0);
  return m;
}

/** Cobre a área do documento com uma barra de progresso. fraction: 0..1 ou null (indeterminado). */
function busy(msg, fraction) {
  $("busy").hidden = false;
  $("busyMsg").textContent = msg;
  const bar = $("busyBar").parentElement;
  if (fraction == null) { bar.classList.add("indet"); $("busyBar").style.width = ""; }
  else { bar.classList.remove("indet"); $("busyBar").style.width = Math.round(clamp(fraction, 0, 1) * 100) + "%"; }
}
function busyDone() { $("busy").hidden = true; }

/** Registro do que foi feito na sessão (aparece no rodapé). */
const sessionLog = [];
function logAction(text) {
  sessionLog.unshift({ time: new Date(), text });
  $("lgLog").hidden = false;
  $("lgLogN").textContent = sessionLog.length;
  setStatus(text);
}

/** Salva bytes como download comum (quando não há acesso direto a arquivos). */
function downloadBytes(bytes, name, type) {
  const a = el("a", { href: URL.createObjectURL(new Blob([bytes], { type: type || "application/pdf" })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
