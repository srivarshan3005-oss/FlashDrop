// Offline stand-in for '@noble/hashes/sha2.js' (sha256 only), backed by node:crypto. NOT shipped as an app dependency.
import { createHash } from 'node:crypto';
function wrap(h) {
  return {
    update(d) { h.update(d); return this; },
    digest() { return new Uint8Array(h.copy().digest()); },
    clone() { return wrap(h.copy()); },
    destroy() {},
  };
}
export const sha256 = Object.assign((d) => new Uint8Array(createHash('sha256').update(d).digest()), { create: () => wrap(createHash('sha256')) });
