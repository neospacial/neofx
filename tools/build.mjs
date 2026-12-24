// Build: inline all sources into one standalone HTML file (plan R-1, R-6). From neomosh tools/build.mjs.
//   dist/neofx-v<version>.html       the app, readable (the comments and the layout of the sources)
//   dist/neofx-v<version>.min.html   the same app, minified (terser; CSS, HTML and shader comments out)
//   index.html                       a copy of the minified app, for GitHub Pages (the repository root)
// Usage: node tools/build.mjs
//
// HTML templates use these markers:
//   <!--@css:path-->      inline a stylesheet (path from the template)
//   <!--@js:path-->       inline a classic script (path from the template)
//   <!--@modules:a,b-->   inline ES modules (paths from src/), bundled into one classic script
//   "@WORKER:a.js,b.js"   the source of a Blob URL worker with these modules (in a module only)
//   "@GLSL:path"          a JSON string with a shader file (path from src/). Also in modules.
//   @VERSION@             the version from package.json
//
// Each module is in the page once: the bundle holds a table of the modules (__M), one function each,
// which the page calls for its own modules. A worker's source is made from the same functions when
// the page starts (__W: their source text), so a module used by the page and by workers (the codec,
// the GPU engine) is not repeated in the file. The WebAssembly of the codec is stored compressed
// (deflate-raw, "Z:" + base64); the page inflates it before it compiles it (mosh/codec/wasm.js).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(root, 'src');
export const VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

const IMPORT_RE = /^import\s[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm;
const EXPORT_RE = /^export\s+((?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z0-9_$]+))/gm;
const GLSL_RE = /(["'])@GLSL:([^"']+)\1/g;
const WORKER_RE = /(["'])@WORKER:([^"']+)\1/g;

// Shader source without comments and indentation (the minified build).
function packGlsl(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n') + '\n';
}

// "@GLSL:path" -> the shader source as a JS string literal.
export function inlineGlsl(code, src = SRC, min = false) {
  return code.replace(GLSL_RE, (m, q, f) => {
    const s = fs.readFileSync(path.join(src, f.trim()), 'utf8');
    return JSON.stringify(min ? packGlsl(s) : s);
  });
}

// The codec's WebAssembly (base64 in wasm-bytes.js) -> "Z:" + base64 of the deflate-raw bytes.
function packWasm(code) {
  return code.replace(/(KERNELS_WASM\s*=\s*)'([A-Za-z0-9+/=]{1000,})'/, (m, head, b64) => {
    const z = zlib.deflateRawSync(Buffer.from(b64, 'base64'), { level: 9 });
    return `${head}'Z:${z.toString('base64')}'`;
  });
}

const moduleList = (list) => list.split(',').map((s) => s.trim()).filter(Boolean);

// One module: its code without imports and exports, and the names it exports.
function readModule(f, src, min) {
  let code = packWasm(inlineGlsl(fs.readFileSync(path.join(src, f), 'utf8'), src, min));
  // One name for each export: "export const a = 1, b = 2;" would export only a.
  const multi = code.match(/^export\s+(?:const|let|var)\s+[A-Za-z0-9_$]+\s*=[^;\n]*,\s*[A-Za-z0-9_$]+\s*=.*$/m);
  if (multi && !/[([{]/.test(multi[0].split('=')[1].split(',')[0])) throw new Error(`${f}: one export for each declaration: ${multi[0]}`);
  code = code.replace(IMPORT_RE, '');
  const names = [];
  code = code.replace(EXPORT_RE, (m, decl, name) => {
    names.push(name);
    return decl;
  });
  // export { a, b }; (a module copied from another app: src/ascii/neoascii.js)
  code = code.replace(/^export\s*\{([^}]*)\};?[ \t]*$/gm, (m, list) => {
    for (const n of list.split(',').map((x) => x.trim()).filter(Boolean)) names.push(n);
    return '';
  });
  if (/^export\s/m.test(code)) throw new Error(`${f}: unsupported export form`);
  return { code, names };
}

// Bundle ES modules into one classic script. Each module is a function in the table __M; the page
// calls its own modules in order, and their exports become top-level constants, which the next
// modules use in place of their imports. The modules must be in dependency order. Modules that only
// workers use ("@WORKER:" lists) are in the table too, not called by the page.
export function bundle(files, src = SRC, min = false) {
  const mods = new Map();
  const add = (f) => {
    if (!mods.has(f)) mods.set(f, readModule(f, src, min));
    return mods.get(f);
  };
  for (const f of files) add(f);
  // The workers' modules (their lists are in the page's modules).
  for (const f of files) {
    for (const m of mods.get(f).code.matchAll(WORKER_RE)) for (const w of moduleList(m[2])) add(w);
  }
  const call = (f) => `const { ${mods.get(f).names.join(', ')} } = __M[${JSON.stringify(f)}]();`;
  const table = [...mods].map(([f, m]) => {
    const code = m.code.replace(WORKER_RE, (x, q, list) => `__W(${JSON.stringify(moduleList(list).map((w) => [w, mods.get(w).names.join(', ')]))})`);
    return `// ---- ${f}\n${JSON.stringify(f)}: () => {\n${code}\nreturn { ${m.names.join(', ')} };\n},\n`;
  });
  // app/boot.js (the start screen) runs at once; the modules after it run in a second script after
  // the first frame is painted, so the start screen moves while the app loads. (Top-level constants of
  // classic scripts are shared: the modules above see the ones of the second script.)
  const cut = files.indexOf('app/boot.js') + 1;
  const now = cut ? files.slice(0, cut) : files, later = cut ? files.slice(cut) : [];
  const deferred = later.length ? [
    `const __REST = ${JSON.stringify(later.map(call).join('\n'))};\n`,
    'new Promise((r) => { requestAnimationFrame(() => setTimeout(r, 0)); setTimeout(r, 100); }).then(() => {\n',
    '  if (window.__restRun) return;\n',
    '  window.__restRun = true;\n',
    '  const s = document.createElement("script");\n',
    '  s.text = __REST;\n',
    '  document.body.appendChild(s);\n',
    '});\n',
  ] : [];
  return [
    'const __M = {\n',
    ...table,
    '};\n',
    '// The source of a worker: its modules, from the functions above (their source text).\n',
    'const __W = (list) => list.map(([f, names]) => `const { ${names} } = (${__M[f]})();\\n`).join("\\n");\n',
    ...now.map(call).join('\n'),
    '\n',
    ...deferred,
  ].join('');
}

const safeScript = (s) => s.replace(/<\/script/gi, '<\\/script');

// The stylesheet without comments, indentation and the spaces around braces and semicolons.
// Quoted strings stay as they are.
function packCss(s) {
  const flat = s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return flat.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => (i % 2 ? part
    : part.replace(/\s+/g, ' ').replace(/\s*([{};,>])\s*/g, '$1').replace(/:\s+/g, ':'))).join('').replace(/;}/g, '}');
}

// The page. min: minified (terser for the scripts), else readable.
export async function buildPage(template, src = SRC, min = false) {
  const dir = path.join(src, path.dirname(template));
  let html = fs.readFileSync(path.join(src, template), 'utf8');
  const scripts = [];
  // The scripts wait in a list (terser is asynchronous); a marker keeps their place.
  const script = (code) => `<script>\n@@SCRIPT${scripts.push(code) - 1}@@</script>`;
  html = html.replace(/<!--@css:([^>]+?)-->/g, (m, f) => {
    const css = fs.readFileSync(path.join(dir, f), 'utf8');
    return `<style>\n${min ? packCss(css) + '\n' : css}</style>`;
  });
  html = html.replace(/<!--@js:([^>]+?)-->/g, (m, f) => script(inlineGlsl(fs.readFileSync(path.join(dir, f), 'utf8'), src, min)));
  html = html.replace(/<!--@modules:([^>]+?)-->/g, (m, list) => script(`'use strict';\n${bundle(moduleList(list), src, min)}`));
  for (let i = 0; i < scripts.length; i++) scripts[i] = scripts[i].replace(/@VERSION@/g, VERSION);
  if (/"@WORKER:/.test(html)) throw new Error(`${template}: "@WORKER:" is for modules only`);
  html = inlineGlsl(html, src, min).replace(/@VERSION@/g, VERSION);
  if (min) {
    const { minify } = await import('terser');
    for (let i = 0; i < scripts.length; i++) {
      const r = await minify(scripts[i], { ecma: 2020, compress: { passes: 2 }, mangle: { toplevel: false }, format: { comments: false } });
      scripts[i] = r.code + '\n';
    }
    // HTML: no comments, no indentation (the line breaks stay: they are the spaces between tags).
    html = html.replace(/<!--[\s\S]*?-->/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n') + '\n';
  }
  return html.replace(/@@SCRIPT(\d+)@@/g, (m, i) => safeScript(scripts[Number(i)]));
}

export const PAGES = [
  ['app/index.html', `neofx-v${VERSION}.html`, `neofx-v${VERSION}.min.html`],
];
// The page the browser tests open: the minified one (the published copy), or the readable one with
// NEOFX_PAGE=full.
export const TEST_PAGE = process.env.NEOFX_PAGE === 'full' ? PAGES[0][1] : PAGES[0][2];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  for (const [tpl, out, outMin] of PAGES) {
    const html = await buildPage(tpl);
    fs.writeFileSync(path.join(dist, out), html);
    console.log(`dist/${out} (${(html.length / 1024).toFixed(0)} KB)`);
    const mini = await buildPage(tpl, SRC, true);
    fs.writeFileSync(path.join(dist, outMin), mini);
    console.log(`dist/${outMin} (${(mini.length / 1024).toFixed(0)} KB)`);
    if (tpl === PAGES[0][0]) {
      fs.writeFileSync(path.join(root, 'index.html'), mini);
      console.log('index.html (the same as the minified app)');
    }
  }
}
