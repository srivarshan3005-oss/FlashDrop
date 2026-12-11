/** Remembers an unfinished send (names and sizes only) so it can be reselected after a restart.
 *  Content is verified by the transfer protocol: the sender hashes the receiver's stored prefix before skipping it. */
const KEY = 'flashdrop.sendjournal.v1';
const TTL = 24 * 60 * 60 * 1000;
export interface Entry { path: string; size: number; modified: number }
type Items = { file: { size: number; name?: string }; path?: string[] }[];
const entries = (items: Items): Entry[] =>
  items.slice(0, 200).map((i) => ({ path: i.path?.join('/') || i.file.name || 'file', size: i.file.size, modified: (i.file as { lastModified?: number }).lastModified ?? 0 }));

export function saveJournal(items: Items, now = Date.now()) {
  try { localStorage.setItem(KEY, JSON.stringify({ at: now, files: entries(items) })); } catch { /* storage unavailable */ }
}
export function clearJournal() {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}
export function loadJournal(now = Date.now()): Entry[] {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { at: number; files: Entry[] } | null;
    if (j && now - j.at < TTL && Array.isArray(j.files)) return j.files.filter((f) => typeof f?.path === 'string');
    if (j) clearJournal();
  } catch { /* damaged or unavailable */ }
  return [];
}
/** Paths from the interrupted send that are missing from, or look different in, the current selection. */
export function mismatches(journal: Entry[], items: Items): string[] {
  const now = new Map(entries(items).map((e) => [e.path, e]));
  return journal.filter((j) => { const e = now.get(j.path); return !e || e.size !== j.size || e.modified !== j.modified; }).map((j) => j.path);
}
