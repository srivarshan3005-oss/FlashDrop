// Pure-logic tests for six-digit pairing codes (no Workers runtime needed). Run: npm run test:codes
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CODE_TTL_MS, CodeBook, FAIL_WINDOW_MS, MAX_ACTIVE_CODES, MAX_FAILS_GLOBAL, MAX_FAILS_PER_IP, normalizeCode, randomBelow } from '../src/codes.ts';

const LOBBY = 'L'.repeat(43), TOKEN = 'T'.repeat(22), FP = 'F'.repeat(43);
const entry = (id = LOBBY) => ({ lobbyId: id, joinToken: TOKEN, fp: FP, direct: false });
let seed = 1;
const prng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };

test('codes are exactly six digits, with leading zeros kept', () => {
  const b = new CodeBook(() => 7); // randomBelow(1e6) of 7 -> "000007"
  const r = b.create(entry(), 0);
  assert.equal(r.ok && r.code, '000007');
});

test('randomBelow is uniform enough and unbiased at the boundary', () => {
  let n = 0;
  assert.equal(randomBelow(10, () => (n++ === 0 ? 0xffffffff : 3)), 3); // a value in the biased tail is rejected, not folded
  assert.throws(() => randomBelow(10, () => 0xffffffff), /random source failed/);
  const counts = new Array(10).fill(0);
  for (let i = 0; i < 20000; i++) counts[randomBelow(10, prng)]++;
  for (const c of counts) assert.ok(c > 1700 && c < 2300, `bucket ${c}`);
});

test('redeem works once and returns the join details', () => {
  const b = new CodeBook(prng);
  const c = b.create(entry(), 1000);
  assert.ok(c.ok);
  const r = b.redeem(c.code, 'ip1', 2000);
  assert.deepEqual(r, { ok: true, lobbyId: LOBBY, joinToken: TOKEN, fp: FP, direct: false });
  assert.deepEqual(b.redeem(c.code, 'ip1', 2001), { ok: false, error: 'not-found' }); // single use
});

test('expired, unknown, malformed and used codes look identical', () => {
  const b = new CodeBook(prng);
  const c = b.create(entry(), 0);
  assert.ok(c.ok);
  const expired = b.redeem(c.code, 'a', CODE_TTL_MS + 1);
  const unknown = b.redeem('999999', 'b', 10);
  const bad = b.redeem('12ab56', 'c', 10);
  assert.deepEqual(expired, { ok: false, error: 'not-found' });
  assert.deepEqual(unknown, expired);
  assert.deepEqual(bad, expired);
});

test('TTL is capped at five minutes even if a longer one is asked for', () => {
  const b = new CodeBook(prng);
  const c = b.create(entry(), 0, 3_600_000);
  assert.ok(c.ok && c.expiresAt === CODE_TTL_MS);
});

test('one active code per lobby: a new code invalidates the old one', () => {
  const b = new CodeBook(prng);
  const a = b.create(entry(), 0); const n = b.create(entry(), 1);
  assert.ok(a.ok && n.ok);
  assert.equal(b.redeem(a.code, 'x', 2).ok, false);
  assert.equal(b.redeem(n.code, 'x', 3).ok, true);
});

test('a client is locked out after too many wrong guesses, even if the next guess is right', () => {
  const b = new CodeBook(prng);
  const c = b.create(entry(), 0); assert.ok(c.ok);
  for (let i = 0; i < MAX_FAILS_PER_IP; i++) assert.equal(b.redeem('000000'.slice(0, 5) + String(i % 10), 'mallory', 10 + i).ok, false);
  const r = b.redeem(c.code, 'mallory', 100);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'rate-limited');
  assert.ok(r.retryAfter > 0);
  assert.equal(b.redeem(c.code, 'alice', 101).ok, true); // other clients are not affected
});

test('the lockout lifts after the window', () => {
  const b = new CodeBook(prng);
  for (let i = 0; i < MAX_FAILS_PER_IP; i++) b.redeem('111111', 'm', i);
  assert.equal(b.redeem('111111', 'm', 100).error, 'rate-limited');
  assert.equal(b.redeem('111111', 'm', FAIL_WINDOW_MS + 100).error, 'not-found');
});

test('a distributed guesser hits the global breaker, which fails closed for everyone', () => {
  const b = new CodeBook(prng);
  const c = b.create(entry(), 0); assert.ok(c.ok);
  for (let i = 0; i < MAX_FAILS_GLOBAL; i++) b.redeem('000001', `bot${i}`, i);
  const r = b.redeem(c.code, 'alice', 1000);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'busy');
});

test('creation is refused when too many codes are active (keeps the guess probability low)', () => {
  const b = new CodeBook(prng);
  for (let i = 0; i < MAX_ACTIVE_CODES; i++) assert.ok(b.create(entry(`lobby${i}`), 0).ok);
  assert.deepEqual(b.create(entry('another'), 1), { ok: false, error: 'busy' });
  assert.ok(b.create(entry('another'), CODE_TTL_MS + 1).ok); // expired ones free the space
});

test('codes never collide with an active code', () => {
  const b = new CodeBook(() => 5); // a stuck random source can only produce one value
  assert.ok(b.create(entry('a'), 0).ok);
  assert.deepEqual(b.create(entry('b'), 0), { ok: false, error: 'busy' });
});

test('state survives snapshot/restore and ignores hostile stored data', () => {
  const b = new CodeBook(prng);
  const c = b.create(entry(), 0); assert.ok(c.ok);
  b.redeem('222222', 'ip', 1);
  const s = JSON.parse(JSON.stringify(b.snapshot()));
  const b2 = new CodeBook(prng); b2.restore(s);
  assert.equal(b2.redeem(c.code, 'ip2', 5).ok, true);
  const b3 = new CodeBook(prng);
  b3.restore({ codes: [{ code: 'abc', lobbyId: 1, expiresAt: 'x' }, null], globalFails: ['x', 5] });
  assert.equal(b3.activeCount, 0);
});

test('people can type spaces or hyphens', () => {
  assert.equal(normalizeCode('123 456'), '123456');
  assert.equal(normalizeCode(' 123-456 '), '123456');
  assert.equal(normalizeCode('12345'), null);
  assert.equal(normalizeCode('1234567'), null);
  assert.equal(normalizeCode('12a456'), null);
});
