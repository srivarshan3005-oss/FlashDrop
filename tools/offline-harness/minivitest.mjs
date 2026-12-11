// Minimal stand-in for the parts of Vitest used by FlashDrop's pure-logic tests. It is NOT Vitest and its results are
// not Vitest results. It exists only so some tests can run where the registry (and therefore Vitest) is unreachable.
import { isDeepStrictEqual } from 'node:util';
export const registry = { suites: [], cur: null, root: { name: '', tests: [], children: [], before: [], after: [] } };
registry.cur = registry.root;
export function describe(name, fn) {
  const s = { name, tests: [], children: [], before: [], after: [], parent: registry.cur };
  registry.cur.children.push(s); const prev = registry.cur; registry.cur = s; try { fn(); } finally { registry.cur = prev; }
}
const mkIt = (mode) => (name, fn, to) => registry.cur.tests.push({ name, fn, mode, to });
export const it = Object.assign(mkIt('run'), { skip: mkIt('skip'), only: mkIt('run'), each: (rows) => (name, fn) => rows.forEach((r, i) => registry.cur.tests.push({ name: `${name}[${i}]`, fn: () => fn(...(Array.isArray(r) ? r : [r])), mode: 'run' })) });
export const test = it;
export const beforeEach = (f) => registry.cur.before.push(f);
export const afterEach = (f) => registry.cur.after.push(f);
export const beforeAll = beforeEach, afterAll = afterEach; // approximation; unused by the files run here if absent
const fmt = (v) => { try { return typeof v === 'string' ? JSON.stringify(v) : (typeof v === 'bigint' ? String(v) : JSON.stringify(v) ?? String(v)); } catch { return String(v); } };
const OC = Symbol('oc');
function matchObj(a, b) { if (b && b[OC]) return matchObj(a, b.obj); if (b === null || typeof b !== 'object') return isDeepStrictEqual(a, b); if (a === null || typeof a !== 'object') return false; return Object.keys(b).every((k) => matchObj(a[k], b[k])); }
function mk(actual, neg = false, mode = null) {
  const ok = (pass, msg) => { if (neg ? pass : !pass) throw new Error((neg ? 'NOT ' : '') + msg); };
  const m = {
    toBe: (e) => ok(Object.is(actual, e), `expected ${fmt(actual)} to be ${fmt(e)}`),
    toEqual: (e) => ok(isDeepStrictEqual(JSON.parse(JSON.stringify(actual ?? null)), JSON.parse(JSON.stringify(e ?? null))) || isDeepStrictEqual(actual, e), `expected ${fmt(actual)} to equal ${fmt(e)}`),
    toBeNull: () => ok(actual === null, `expected ${fmt(actual)} to be null`),
    toBeUndefined: () => ok(actual === undefined, `expected ${fmt(actual)} undefined`),
    toBeDefined: () => ok(actual !== undefined, 'expected defined'),
    toBeTruthy: () => ok(!!actual, `expected ${fmt(actual)} truthy`),
    toBeFalsy: () => ok(!actual, `expected ${fmt(actual)} falsy`),
    toHaveLength: (n) => ok(actual?.length === n, `expected length ${actual?.length} to be ${n}`),
    toBeLessThan: (n) => ok(actual < n, `expected ${actual} < ${n}`),
    toBeLessThanOrEqual: (n) => ok(actual <= n, `expected ${actual} <= ${n}`),
    toBeGreaterThan: (n) => ok(actual > n, `expected ${actual} > ${n}`),
    toBeGreaterThanOrEqual: (n) => ok(actual >= n, `expected ${actual} >= ${n}`),
    toBeCloseTo: (n, d = 2) => ok(Math.abs(actual - n) < 10 ** -d / 2, `expected ${actual} close to ${n}`),
    toMatch: (r) => ok(typeof r === 'string' ? String(actual).includes(r) : r.test(String(actual)), `expected ${fmt(actual)} to match ${r}`),
    toContain: (x) => ok(actual?.includes?.(x), `expected ${fmt(actual)} to contain ${fmt(x)}`),
    toMatchObject: (e) => ok(matchObj(actual, e), `expected ${fmt(actual)} to match object ${fmt(e)}`),
    toHaveBeenCalled: () => ok(actual.mock.calls.length > 0, 'expected mock to have been called'),
    toHaveBeenCalledTimes: (n) => ok(actual.mock.calls.length === n, `expected ${actual.mock.calls.length} calls to be ${n}`),
    toHaveBeenCalledWith: (...a) => ok(actual.mock.calls.some((c) => c.length === a.length && a.every((x, i) => (x && x[OC] ? matchObj(c[i], x.obj) : isDeepStrictEqual(c[i], x)))), `expected a call with ${fmt(a)}`),
    toBeInstanceOf: (c) => ok(actual instanceof c, `expected instance of ${c?.name}`),
    toThrowError: (e) => m.toThrow(e),
    toThrow: (e) => {
      let threw = false, err; try { actual(); } catch (x) { threw = true; err = x; }
      const pass = threw && (e === undefined || (typeof e === 'string' ? String(err?.message).includes(e) : e instanceof RegExp ? e.test(String(err?.message)) : typeof e === 'function' ? err instanceof e : true));
      ok(pass, `expected function to throw ${e ?? ''} (threw=${threw}${err ? ': ' + err.message : ''})`);
    },
  };
  if (mode) {
    const wrapAsync = (fn) => async (...a) => { let v; try { v = await actual; } catch (x) { if (mode === 'rejects') return fn === 'toThrow' ? mk(() => { throw x; }, neg).toThrow(...a) : mk(x, neg)[fn](...a); throw x; } if (mode === 'rejects') throw new Error('expected promise to reject'); return mk(v, neg)[fn](...a); };
    return new Proxy({}, { get: (_, k) => (k === 'not' ? mk(actual, !neg, mode) : wrapAsync(k)) });
  }
  Object.defineProperty(m, 'not', { get: () => mk(actual, !neg) });
  return m;
}
expect.objectContaining = (obj) => ({ [OC]: true, obj });
export function expect(actual) {
  const base = mk(actual);
  Object.defineProperty(base, 'rejects', { get: () => mk(actual, false, 'rejects') });
  Object.defineProperty(base, 'resolves', { get: () => mk(actual, false, 'resolves') });
  return base;
}
export const vi = { setConfig() {}, fn: (impl) => { const f = (...a) => { f.mock.calls.push(a); return impl?.(...a); }; f.mock = { calls: [] }; return f; } };
export async function runAll() {
  const out = { pass: 0, fail: 0, skip: 0, failures: [] };
  const chain = (s) => { const c = []; for (let p = s; p; p = p.parent) c.unshift(p); return c; };
  async function walk(s) {
    for (const t of s.tests) {
      const full = chain(s).map((x) => x.name).filter(Boolean).concat(t.name).join(' > ');
      if (t.mode === 'skip') { out.skip++; continue; }
      try {
        for (const c of chain(s)) for (const b of c.before) await b();
        await Promise.race([t.fn(), new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), t.to ?? 60000))]);
        out.pass++;
      } catch (e) { out.fail++; out.failures.push(`${full}: ${e?.message ?? e}`); }
      finally { for (const c of chain(s).reverse()) for (const a of c.after) { try { await a(); } catch { /* ignore */ } } }
    }
    for (const c of s.children) await walk(c);
  }
  await walk(registry.root);
  return out;
}
