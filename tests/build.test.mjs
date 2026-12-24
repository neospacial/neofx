// Phase 1: the build makes one standalone page (R-1, R-6).

import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { buildPage, bundle, PAGES, VERSION } from '../tools/build.mjs';
import { assert, OUT_DIR } from './lib/util.mjs';

export const tests = [
  {
    name: 'version 0.1.0 and the output file names have the version (R-6)',
    fn() {
      assert(VERSION === '0.1.0', `version ${VERSION}`);
      assert(PAGES[0][1] === `neofx-v${VERSION}.html` && PAGES[0][2] === `neofx-v${VERSION}.min.html`, PAGES[0].join());
    },
  },
  {
    name: 'dist (readable and minified) and index.html (GitHub Pages: the minified app) are the same as a new build',
    timeout: 120000,
    async fn() {
      const full = await buildPage(PAGES[0][0]);
      const min = await buildPage(PAGES[0][0], undefined, true);
      const root = new URL('..', import.meta.url);
      for (const [f, html] of [[`dist/${PAGES[0][1]}`, full], [`dist/${PAGES[0][2]}`, min], ['index.html', min]]) {
        assert(fs.readFileSync(new URL(f, root), 'utf8') === html, `${f} is not the current build: run node tools/build.mjs`);
      }
      assert(min.length < full.length * 0.7, `the minified page is smaller: ${min.length} / ${full.length}`);
    },
  },
  {
    name: 'both pages build, with no external URLs and no network APIs (R-1); each module is in the page once; the WebAssembly is compressed',
    timeout: 120000,
    async fn() {
      for (const [tpl] of PAGES) {
        for (const min of [false, true]) {
          const html = await buildPage(tpl, undefined, min);
          const name = `${tpl}${min ? ' (min)' : ''}`;
          assert(!/@(VERSION|WORKER|GLSL|css|js|modules)/.test(html.replace(/@media/g, '')), `${name}: marker left`);
          assert(!/https?:\/\//i.test(html), `${name}: contains a URL`);
          assert(!/\b(fetch|XMLHttpRequest|importScripts|WebSocket|EventSource)\s*\(/.test(html), `${name}: network API`);
          assert(!/<(script|link|img)[^>]+(src|href)=/i.test(html), `${name}: external resource`);
          for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(m[1], { filename: name });
          const z = html.match(/['"]Z:([A-Za-z0-9+/=]{20000,})['"]/);
          assert(z && z[1].length < 80000 && !/['"]AGFzbQ/.test(html), `${name}: the WebAssembly is compressed (${z && z[1].length})`);
          if (!min) {
            for (const f of ['mosh/codec/decoder.js', 'gpu/engine.js', 'io/demux.js']) {
              const n = html.split(`// ---- ${f}\n`).length - 1;
              assert(n === 1, `${name}: ${f} is in the page ${n} times`);
            }
          }
        }
      }
    },
  },
  {
    name: 'markers: @GLSL in modules and pages, @WORKER (from the module table, also a worker-only module), @js, @css; the same minified',
    timeout: 60000,
    async fn() {
      const src = path.join(OUT_DIR, 'build_src');
      fs.mkdirSync(path.join(src, 'gpu/glsl'), { recursive: true });
      fs.mkdirSync(path.join(src, 'p'), { recursive: true });
      const frag = '#version 300 es\nprecision highp float;\nout vec4 o;\nvoid main() { o = vec4(1.0, 0.5, 0.0, 1.0); } // "quote" </script>\n';
      fs.writeFileSync(path.join(src, 'gpu/glsl/t.frag'), frag);
      fs.writeFileSync(path.join(src, 'gpu/a.js'), "export const FRAG = \"@GLSL:gpu/glsl/t.frag\";\nexport function twice(x) { return 2 * x; }\n");
      fs.writeFileSync(path.join(src, 'gpu/b.js'), "import { twice, FRAG } from './a.js';\nexport const out = [twice(21), FRAG];\n");
      fs.writeFileSync(path.join(src, 'gpu/only.js'), "import { out } from './b.js';\nexport const inWorker = out[0] + 1;\n");
      fs.writeFileSync(path.join(src, 'gpu/w.js'), 'export const W = "@WORKER:gpu/a.js,gpu/b.js,gpu/only.js";\n');
      fs.writeFileSync(path.join(src, 'p/s.css'), '/* a comment */\nbody {\n  color: red;\n}\n');
      fs.writeFileSync(path.join(src, 'p/c.js'), "var SHADER = '@GLSL:gpu/glsl/t.frag';");
      fs.writeFileSync(path.join(src, 'p/page.html'), '<!--@css:s.css--><!--@js:c.js--><!--@modules:gpu/a.js,gpu/b.js,gpu/w.js-->@VERSION@');
      const ctx = {};
      vm.runInNewContext(bundle(['gpu/a.js', 'gpu/b.js'], src) + '\nresult = out;', ctx);
      assert(ctx.result[0] === 42 && ctx.result[1] === frag, 'bundle with GLSL');
      for (const min of [false, true]) {
        const html = await buildPage('p/page.html', src, min);
        assert(html.includes(min ? 'body{color:red}' : '/* a comment */') && html.trim().endsWith(VERSION), `css or version (min ${min})`);
        const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
        assert(scripts.length === 2, `${scripts.length} scripts`);
        const c2 = {};
        vm.runInNewContext(scripts.join('\n;\n') + '\nr = [SHADER, W, out, typeof inWorker];', c2);
        const glsl = min ? '#version 300 es\nprecision highp float;\nout vec4 o;\nvoid main() { o = vec4(1.0, 0.5, 0.0, 1.0); }\n' : frag;
        assert(c2.r[0] === glsl && c2.r[2][1] === glsl, `GLSL in classic script and modules (min ${min})`);
        assert(c2.r[3] === 'undefined', 'a worker-only module does not run in the page');
        const c3 = {};
        vm.runInNewContext(c2.r[1] + '\nr = [out[0], inWorker];', c3);
        assert(c3.r[0] === 42 && c3.r[1] === 43, `worker source runs (min ${min})`);
      }
    },
  },
];
