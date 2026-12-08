import type { SendItem } from './transfer';

const key = (i: SendItem) => `${i.path.join('/')}\u0000${i.file.size}\u0000${(i.file as File).lastModified ?? 0}`;

/** Drop items that are already selected (same relative path, size and modification time). */
export function mergeSelection(existing: SendItem[], incoming: SendItem[]): { merged: SendItem[]; skipped: number } {
  const seen = new Set(existing.map(key));
  const merged = existing.slice();
  let skipped = 0;
  for (const it of incoming) {
    const k = key(it);
    if (seen.has(k)) skipped++;
    else {
      seen.add(k);
      merged.push(it);
    }
  }
  return { merged, skipped };
}

/** Name for an image or file pasted from the clipboard that has no useful name. */
export function pastedName(type: string, name: string, at = new Date()): string {
  if (name && !/^image\.(png|jpe?g|gif|webp)$/i.test(name)) return name;
  const ext = type === 'image/jpeg' ? 'jpg' : type.startsWith('image/') ? type.slice(6).replace(/[^a-z0-9]/gi, '') || 'png' : 'bin';
  const p = (n: number) => String(n).padStart(2, '0');
  return `pasted-${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}.${ext}`;
}
