// Monta a pasta dist/ (o que vai para o GitHub Pages).
// Uso: node build.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, "src");
const STATIC = path.join(ROOT, "static");
const DIST = path.join(ROOT, "dist");
const MUPDF = path.join(ROOT, "node_modules", "mupdf");

const VERSION = "1.0";
// carimbo da montagem (horário de Brasília): é por ele que o programa sabe que há versão nova
const BUILD = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
const MUPDF_VERSION = JSON.parse(fs.readFileSync(path.join(MUPDF, "package.json"), "utf8")).version;
const read = (p) => fs.readFileSync(p, "utf8");
const safeScript = (s) => s.replace(/<\/script/gi, "<\\/script");

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 1) index.html: estilo, motor (para o worker) e aplicação num arquivo só
const css = read(path.join(SRC, "styles.css"));
const engine = read(path.join(SRC, "engine.js")) + "\n" + read(path.join(SRC, "worker.js"));
const appDir = path.join(SRC, "app");
const app = fs.readdirSync(appDir).filter((f) => f.endsWith(".js")).sort()
  .map((f) => `// ===== ${f} =====\n` + read(path.join(appDir, f))).join("\n\n");
let html = read(path.join(SRC, "index.template.html"));
const put = (mark, value) => {
  if (!html.includes(mark)) throw new Error("marcador ausente no modelo: " + mark);
  html = html.split(mark).join(value);
};
put("/*__CSS__*/", css);
put("__ENGINE__", safeScript(engine));
put("/*__APP__*/", safeScript(app));
put("__VERSION__", VERSION);
put("__BUILD__", BUILD);
put("__MUPDF_VERSION__", MUPDF_VERSION);
fs.writeFileSync(path.join(DIST, "index.html"), html);
fs.writeFileSync(path.join(DIST, "version.json"), JSON.stringify({ version: VERSION, build: BUILD, mupdf: MUPDF_VERSION }) + "\n");

// 2) arquivos estáticos
const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
};
copyDir(STATIC, DIST);
fs.rmSync(path.join(DIST, "logo.svg"), { force: true });

// 3) motor de PDF (MuPDF, compilado para WebAssembly)
for (const f of ["mupdf.js", "mupdf-wasm.js", "mupdf-wasm.wasm"]) fs.copyFileSync(path.join(MUPDF, "dist", f), path.join(DIST, f));
fs.copyFileSync(path.join(MUPDF, "LICENSE"), path.join(DIST, "LICENSE.txt"));

// 4) código-fonte junto (a licença AGPL do MuPDF pede o código disponível)
const fonte = path.join(DIST, "fonte");
copyDir(SRC, path.join(fonte, "src"));
fs.copyFileSync(path.join(ROOT, "build.mjs"), path.join(fonte, "build.mjs"));
fs.copyFileSync(path.join(ROOT, "README.md"), path.join(DIST, "README.md"));
fs.writeFileSync(path.join(DIST, ".nojekyll"), "");

const size = (p) => (fs.statSync(p).size / 1024).toFixed(0) + " KB";
console.log(`dist/ pronto — index.html ${size(path.join(DIST, "index.html"))}, motor ${size(path.join(DIST, "mupdf-wasm.wasm"))} (MuPDF ${MUPDF_VERSION})`);
