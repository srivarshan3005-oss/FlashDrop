import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from './format';

/** Streaming SHA-256 of a file (4 MiB slices, bounded memory). Used by the Verify tool. */
export async function hashBlob(file: Blob, onProgress?: (done: number, total: number) => void, signal?: { aborted: boolean }): Promise<string> {
  const h = sha256.create();
  const SLICE = 4 * 1024 * 1024;
  for (let off = 0; off < file.size; off += SLICE) {
    if (signal?.aborted) throw new Error('cancelled');
    h.update(new Uint8Array(await file.slice(off, Math.min(off + SLICE, file.size)).arrayBuffer()));
    onProgress?.(Math.min(off + SLICE, file.size), file.size);
  }
  return toHex(h.digest());
}

/** Compare a computed hash with text the user pasted (tolerates spaces, colons and upper case). */
export function sameHash(computed: string, pasted: string): boolean {
  const norm = pasted.trim().toLowerCase().replace(/[\s:]/g, '');
  return /^[0-9a-f]{64}$/.test(norm) && norm === computed.toLowerCase();
}
