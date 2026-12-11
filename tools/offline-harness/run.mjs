// Usage: node tools/offline-harness/run.mjs tests/unit/protocol.test.ts [...]
// Each test file is bundled with esbuild (aliasing 'vitest' and '@noble/hashes/sha2.js' to the local stand-ins in this
// folder) and executed in its own Node process. This is NOT Vitest; see README.md in this folder.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
const esbuild = require(process.env.ESBUILD_PATH ?? '/opt/npm-tools/node_modules/esbuild');
const here = path.dirname(new URL(import.meta.url).pathname);
const tmp = mkdtempSync(path.join(tmpdir(), 'fd-offline-'));
const T = { pass: 0, fail: 0, skip: 0, blockedFiles: 0, files: 0 };
const verbose = process.env.VERBOSE === '1';
for (const file of process.argv.slice(2)) {
  T.files++;
  const abs = path.resolve(file);
  const entry = path.join(tmp, 'entry-' + T.files + '.ts');
  const out = path.join(tmp, 'out-' + T.files + '.mjs');
  writeFileSync(entry, `import ${JSON.stringify(abs)};\nimport { runAll } from ${JSON.stringify(path.join(here, 'minivitest.mjs'))};\nconst r = await runAll();\nconsole.log('@@RESULT@@' + JSON.stringify(r));\nprocess.exit(0);\n`);
  try {
    await esbuild.build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent', absWorkingDir: process.cwd(),
      define: { 'import.meta.env.VITE_SIGNALING_URL': '""', 'import.meta.env.DEV': 'false', 'import.meta.env.BASE_URL': '"/FlashDrop/"', 'import.meta.env.MODE': '"test"' },
      alias: { vitest: path.join(here, 'minivitest.mjs'), '@noble/hashes/sha2.js': path.join(here, 'sha2-shim.mjs') },
      banner: { js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);" } });
  } catch (e) { T.blockedFiles++; console.log(`BLOCKED  ${file}  (${String(e.errors?.[0]?.text ?? e.message).slice(0, 110)})`); continue; }
  const p = spawnSync(process.execPath, [out], { encoding: 'utf8', timeout: 240000, maxBuffer: 64 << 20 });
  const line = (p.stdout ?? '').split('\n').find((l) => l.startsWith('@@RESULT@@'));
  if (!line) { T.blockedFiles++; console.log(`BLOCKED  ${file}  (runtime: ${(p.stderr || p.stdout || 'no output').trim().split('\n').slice(-1)[0].slice(0, 120)})`); continue; }
  const r = JSON.parse(line.slice(10));
  T.pass += r.pass; T.fail += r.fail; T.skip += r.skip;
  console.log(`${r.fail ? 'FAIL    ' : 'ok      '}${file}  pass=${r.pass} fail=${r.fail} skip=${r.skip}`);
  if (r.fail || verbose) r.failures.forEach((f) => console.log('    - ' + f.slice(0, 300)));
}
rmSync(tmp, { recursive: true, force: true });
console.log(`TOTAL files=${T.files} blocked=${T.blockedFiles} pass=${T.pass} fail=${T.fail} skip=${T.skip}`);
process.exit(T.fail ? 1 : 0);
