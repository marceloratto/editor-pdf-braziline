/*
 * Editor de PDF · Braziline — service worker
 *
 * Faz o programa abrir sem internet depois da primeira visita.
 *  - Página e arquivos pequenos: tenta a rede primeiro (para pegar a versão nova) e,
 *    sem rede, usa a cópia guardada.
 *  - Motor de PDF (arquivos grandes, que não mudam): usa a cópia guardada; quem guarda
 *    é a própria página, na primeira abertura.
 */
const SHELL = "brz-pdf-shell-v1";
const ENGINE_PREFIX = "brz-pdf-engine-";
const ENGINE_FILES = ["mupdf.js", "mupdf-wasm.js", "mupdf-wasm.wasm"];
const SHELL_FILES = [
  "./",
  "manifest.json",
  "brand/mark.png",
  "brand/logo-white.png",
  "brand/logo.png",
  "icons/favicon.ico",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "fonts/figtree-latin.woff2",
  "fonts/barlow-sc-500.woff2",
  "fonts/barlow-sc-600.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("brz-pdf-shell-") && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

function isEngineFile(url) {
  return ENGINE_FILES.some((f) => url.pathname.endsWith("/" + f));
}

async function fromEngineCache(request) {
  for (const key of await caches.keys()) {
    if (!key.startsWith(ENGINE_PREFIX)) continue;
    const hit = await (await caches.open(key)).match(request, { ignoreSearch: true });
    if (hit) return hit;
  }
  return fetch(request);
}

/** A página termina em </html>; se o fim não está lá, a resposta chegou cortada. */
function pageIsWhole(buf) {
  const tail = new TextDecoder().decode(new Uint8Array(buf, Math.max(0, buf.byteLength - 64)));
  return /<\/html>\s*$/i.test(tail);
}

/**
 * Rede primeiro, cópia guardada se a rede falhar. A resposta é lida INTEIRA antes de ser entregue ou guardada:
 * entregar enquanto ainda chega deixava a página cortada quando um carregamento atropelava o outro
 * (vários PDFs abertos de uma vez), e a página cortada ficava parada na tela de carga.
 */
async function networkFirst(request, isPage) {
  const cache = await caches.open(SHELL);
  const key = isPage ? "./" : request;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let fresh, buf;
    try {
      fresh = await fetch(request, { signal: ctrl.signal, cache: "no-cache" });
      // redirecionamentos e respostas sem corpo seguem como vieram
      if (fresh.type !== "basic" || fresh.status < 200 || [204, 205, 304].includes(fresh.status)) { clearTimeout(timer); return fresh; }
      buf = await fresh.arrayBuffer();
    } finally { clearTimeout(timer); }
    const headers = new Headers(fresh.headers);
    headers.delete("content-length"); headers.delete("content-encoding");   // o corpo já está lido e descompactado
    const init = { status: fresh.status, statusText: fresh.statusText, headers };
    if (!fresh.ok) return new Response(buf, init);
    if (isPage && !pageIsWhole(buf)) throw new Error("página incompleta");
    cache.put(key, new Response(buf.slice(0), init)).catch(() => {});
    return new Response(buf, init);
  } catch (err) {
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) {
      if (!isPage) return hit;
      const buf = await hit.arrayBuffer();
      if (pageIsWhole(buf)) return new Response(buf, { status: hit.status, statusText: hit.statusText, headers: hit.headers });
    }
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  if (isEngineFile(url)) { event.respondWith(fromEngineCache(req)); return; }
  const isPage = req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("/index.html");
  event.respondWith(networkFirst(req, isPage));
});

// A página pede para baixar de novo tudo o que fica guardado (botão Atualizar).
self.addEventListener("message", (event) => {
  if (!event.data || event.data.t !== "refresh") return;
  event.waitUntil((async () => {
    let ok = true;
    const cache = await caches.open(SHELL);
    for (const f of SHELL_FILES) {
      try {
        const r = await fetch(f, { cache: "reload" });
        if (r.ok) await cache.put(f === "./" ? "./" : f, r); else ok = false;
      } catch (e) { ok = false; }
    }
    if (event.source) event.source.postMessage({ t: "refreshed", ok });
  })());
});
