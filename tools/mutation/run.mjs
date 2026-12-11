// Hand-written mutation testing for critical protections. Each mutation disables one protection in a TEMP COPY of the
// project, runs the named test files through the offline stand-in harness, and expects at least one failure.
// KILLED = a test failed (good). SURVIVED = every test still passed (a gap in the tests). The real source is never edited.
// Usage: node tools/mutation/run.mjs [--only M3]
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const M = [
  ['M1 ACK window limit disabled', 'src/core/transfer.ts', 'this.ackSeen && this.sent - this.acked >= ACK_WINDOW', 'false && this.sent - this.acked >= ACK_WINDOW', ['transfer.ack']],
  ['M2 sender trusts ack beyond bytes sent', 'src/core/transfer.ts', 'Math.min(m.bytes, this.sent)', 'm.bytes', ['transfer.ack', 'transfer.mock', 'hardening']],
  ['M3 receiver skips whole-file SHA-256 comparison', 'src/core/transfer.ts', "if (this.curBytes !== meta.size || actual !== m.sha256) {", "if (this.curBytes !== meta.size) {", ['transfer.mock', 'transfer.ack', 'recovery']],
  ['M4 receiver skips size check at file end', 'src/core/transfer.ts', "if (this.curBytes !== meta.size || actual !== m.sha256) {", "if (actual !== m.sha256) {", ['transfer.mock', 'transfer.ack', 'recovery', 'hardening']],
  ['M5 receiver accepts more bytes than announced', 'src/core/transfer.ts', "if (this.curBytes + data.byteLength > meta.size) return this.fail('The sender sent more data than it announced.');", '', ['transfer.mock', 'transfer.ack', 'security.fuzz', 'recovery']],
  ['M6 sender does not verify stored prefix hash before skipping', 'src/core/transfer.ts', 'if (toHex(hasher.clone().digest()) === e.sha256) {', 'if (true) {', ['recovery']],
  ['M7 receiver accepts a hostile resume plan', 'src/core/transfer.ts', 'if (!c || f.offset !== c.offset) return this.fail', 'if (!c) return this.fail', ['recovery']],
  ['M8 offer size sum not checked', 'src/core/protocol.ts', "if (!Number.isSafeInteger(sum) || sum !== m.total) throw new ProtocolError('Size mismatch in offer');", '', ['protocol', 'security.fuzz']],
  ['M9 offer chunk-size bounds not checked', 'src/core/protocol.ts', "if (m.chunk < MIN_CHUNK || m.chunk > MAX_CHUNK) throw new ProtocolError('Invalid chunk size');", '', ['protocol', 'security.fuzz', 'maxmessage']],
  ['M10 path traversal segments not removed', 'src/core/sanitize.ts', "p !== '..'", 'true', ['sanitize', 'protocol', 'security.fuzz']],
  ['M11 stored record may claim more bytes than file size', 'src/core/recovery.ts', 'if (off > rec.size) return null;', '', ['recovery']],
  ['M12 expired recovery records not cleaned', 'src/core/sink.ts', 'for (const rec of store?.expired() ?? []) {', 'for (const rec of [] as RecoveryRecord[]) {', ['recovery']],
  ['M13 recovery data not deleted on delete', 'src/core/sink.ts', 'for (let k = 0; k < rec.segLens.length + extra; k++) await root.removeEntry(segName(rec.id, k)).catch(() => {});', '', ['recovery']],
  ['M14 data accepted before receiver approval', 'src/core/transfer.ts', "if (this.state !== 'transferring' && this.state !== 'paused') return this.fail('Unexpected data before approval.');", '', ['transfer.mock', 'transfer.ack', 'security.fuzz', 'recovery']],
  ['M15 receiver ignores out-of-order file-start', 'src/core/transfer.ts', "m.id !== this.cur + 1 || m.id >= this.offer.files.length || this.writer", 'false', ['transfer.mock', 'transfer.ack', 'security.fuzz', 'recovery', 'hardening']],
  ['M16 (new fix) file-result ids not range-checked (original behaviour: counted, then ignored)', 'src/core/transfer.ts', "if (!this.files[m.id]) break;\n        this.results.set(m.id, { ok: m.ok, reason: m.reason });\n        this.files[m.id].status = m.ok ? 'done' : 'failed';\n        this.files[m.id].error = m.reason;", "this.results.set(m.id, { ok: m.ok, reason: m.reason });\n        if (this.files[m.id]) {\n          this.files[m.id].status = m.ok ? 'done' : 'failed';\n          this.files[m.id].error = m.reason;\n        }", ['hardening']],
  ['M17 (new fix) receiver queue hard cap removed', 'src/core/transfer.ts', 'if (this.queued > RECEIVER_QUEUE_HARD && !this.isFinal()) {', 'if (false) {', ['hardening']],
  ['M18 (new fix) control text not counted in queue', 'src/core/transfer.ts', "typeof data === 'string' ? data.length :", "typeof data === 'string' ? 0 :", ['hardening']],
  ['M19 (new fix) storage error at file open not described', 'src/core/transfer.ts', 'this.fail(describeStorageError(e));\n      return null;', 'throw e;', ['hardening']],
  ['M20 (new fix) stop during picker ignored', 'src/core/screenshare.ts', 'if (epoch !== this.epoch) {', 'if (false) {', ['hardening']],
  ['M21 screen share does not stop tracks', 'src/core/screenshare.ts', 'this.stream?.getTracks().forEach((t) => t.stop());\n    this.stream = null;', 'this.stream = null;', ['screenshare', 'hardening']],
  ['M22 ping/hello control text length unbounded', 'src/core/protocol.ts', "if (raw.length > MAX_CONTROL_MESSAGE) throw new ProtocolError('Control message too large');", '', ['protocol', 'security.fuzz']],
  ['M23 (codes) code can be redeemed more than once', 'worker/src/codes.ts', "    this.codes.delete(entry.code);\n    if (this.byLobby.get(entry.lobbyId) === entry.code) this.byLobby.delete(entry.lobbyId);\n    return { ok: true", "    return { ok: true", ['worker:codes']],
  ['M24 (codes) per-client lockout disabled', 'worker/src/codes.ts', 'if (mine.length >= MAX_FAILS_PER_IP) return', 'if (false) return', ['worker:codes']],
  ['M25 (codes) global brute-force breaker disabled', 'worker/src/codes.ts', 'if (this.globalFails.length >= MAX_FAILS_GLOBAL) return', 'if (false) return', ['worker:codes']],
  ['M26 (codes) TTL cap removed', 'worker/src/codes.ts', 'Math.max(1000, Math.min(ttlMs, CODE_TTL_MS))', 'Math.max(1000, ttlMs)', ['worker:codes']],
  ['M27 (codes) active-code cap removed', 'worker/src/codes.ts', 'if (this.codes.size >= MAX_ACTIVE_CODES) return', 'if (false) return', ['worker:codes']],
  ['M28 (codes) expired codes still redeemable', 'worker/src/codes.ts', 'if (e.expiresAt <= now) {', 'if (false) {', ['worker:codes']],
  ['M29 (codes) wrong guesses not counted', 'worker/src/codes.ts', "      mine.push(now);\n      this.ipFails.set(ip, mine);\n      this.globalFails.push(now);", "", ['worker:codes']],
  ['M30 (codes) modulo bias (rejection sampling removed)', 'worker/src/codes.ts', 'if (v < limit) return v % max;', 'if (true) return v % max;', ['worker:codes']],
  ['M31 (client) malformed redeem answer accepted', 'src/core/lobby.ts', 'typeof b.fp === \'string\' && FP_RE.test(b.fp)', 'true', ['pairing-code']],
  ['M32 (client) non-six-digit input sent to the service', 'src/core/lobby.ts', "if (!CODE_RE.test(code)) throw new SignalError('Enter the six digits shown on the sending device.', 'not-found');", '', ['pairing-code']],
];
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
let killed = 0, survived = 0, invalid = 0;
const rows = [];
for (const [name, file, find, repl, tests] of M) {
  if (only && !name.startsWith(only + ' ')) continue;
  const tmp = mkdtempSync(path.join(tmpdir(), 'fd-mut-'));
  try {
    for (const d of ['src', 'tests', 'tools', 'worker']) cpSync(path.join(root, d), path.join(tmp, d), { recursive: true });
    const p = path.join(tmp, file);
    const s = readFileSync(p, 'utf8');
    const n = s.split(find).length - 1;
    if (n !== 1) { invalid++; rows.push(`INVALID   ${name} (pattern matched ${n} times)`); continue; }
    writeFileSync(p, s.replace(find, () => repl));
    const isWorker = tests[0] === 'worker:codes'; // node:test file for the Worker's pure code book
    const r = isWorker
      ? spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--test', 'worker/test/codes.test.mjs'], { cwd: tmp, encoding: 'utf8', timeout: 600000 })
      : spawnSync(process.execPath, [path.join('tools/offline-harness/run.mjs'), ...tests.map((t) => `tests/unit/${t}.test.ts`)], { cwd: tmp, encoding: 'utf8', timeout: 600000 });
    let out = r.stdout ?? '';
    if (isWorker) { const f = /^# fail (\d+)/m.exec(out); out = `TOTAL files=1 blocked=0 pass=0 fail=${f ? f[1] : 1} skip=0\n` + (r.status !== 0 ? 'FAIL    worker/test/codes.test.mjs\n' : ''); }
    const failedLine = out.split('\n').filter((l) => /^(FAIL|BLOCKED)/.test(l));
    const total = /TOTAL files=(\d+) blocked=(\d+) pass=(\d+) fail=(\d+)/.exec(out);
    const crashed = failedLine.some((l) => /^BLOCKED.*\(runtime:/.test(l)); // the mutant made the test process crash: detected
    const buildBroke = failedLine.some((l) => /^BLOCKED.*\((?!runtime)/.test(l)); // mutant does not compile: not a valid mutant
    if (buildBroke) { invalid++; rows.push(`INVALID   ${name} (mutant did not build)`); continue; }
    const failed = crashed || r.status !== 0 || (total && Number(total[4]) > 0);
    if (failed) { killed++; rows.push(`KILLED    ${name}  [${failedLine.map((l) => l.split(/\s+/)[1]?.replace('tests/unit/', '')).join(', ') || 'test failure'}]`); }
    else { survived++; rows.push(`SURVIVED  ${name}  (tests run: ${tests.join(', ')})`); }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
console.log(rows.join('\n'));
console.log(`\nMUTATIONS killed=${killed} survived=${survived} invalid=${invalid}`);
process.exit(survived || invalid ? 1 : 0);
