/** Best-effort storage estimate. Browsers report an origin quota, not literal free disk space, so treat it as a hint. */
export interface StorageHint {
  available: number | null;
  enough: boolean | null;
}

export async function storageHint(needBytes: number): Promise<StorageHint> {
  try {
    const e = await navigator.storage?.estimate?.();
    if (!e || typeof e.quota !== 'number') return { available: null, enough: null };
    const available = Math.max(0, e.quota - (e.usage ?? 0));
    return { available, enough: needBytes <= available };
  } catch {
    return { available: null, enough: null };
  }
}
