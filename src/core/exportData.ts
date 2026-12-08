import type { HistoryEntry } from './store';

/** History export. Only what FlashDrop already stores (names, sizes, times, measured speeds), never file contents. */
const csvCell = (v: unknown): string => {
  let s = v === undefined || v === null ? '' : String(v);
  // neutralise spreadsheet formula injection from file or device names
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function historyToCsv(list: HistoryEntry[]): string {
  const head = ['time_iso', 'direction', 'status', 'device', 'files', 'total_bytes', 'duration_ms', 'avg_bytes_per_sec', 'error'];
  const rows = list.map((e) => [new Date(e.at).toISOString(), e.direction, e.status, e.peer, e.files.length, e.total, e.durationMs, e.avgRate, e.error].map(csvCell).join(','));
  return [head.join(','), ...rows].join('\r\n') + '\r\n';
}

export function historyToJson(list: HistoryEntry[]): string {
  return JSON.stringify({ app: 'FlashDrop', exportedAt: new Date().toISOString(), note: 'Measured on the devices that took part. Speeds are averages over the whole transfer.', entries: list }, null, 2);
}
