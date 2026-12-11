/** App-level helpers for resumable receiving: which storage path to use, startup cleanup, and record actions. */
import { RecoveryStore, type RecoveryRecord } from '../core/recovery';
import { deleteAllRecoveryData, deleteRecordData, loadCompletedRecord, purgeOpfsLeftovers, supportsOpfs, type OpfsDir, type ReceivedFile } from '../core/sink';
import type { Settings } from '../core/store';

export type RecoveryMode = Settings['recovery'];

const kv = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};
export const recoveryStore = () => new RecoveryStore(kv());
/** Keep partial files so a transfer can continue later. */
export const recoveryOn = (s: Pick<Settings, 'recovery'>) => s.recovery !== 'off' && supportsOpfs();
/** Receive into private storage even where the browser could save straight to a chosen file. */
export const forceStorage = (s: Pick<Settings, 'recovery'>) => s.recovery === 'always' && supportsOpfs();

const root = async () => (await navigator.storage.getDirectory()) as unknown as OpfsDir;

/** At app start: delete expired data, or everything when recovery is off. Returns the records that can still be resumed. */
export async function startupCleanup(s: Pick<Settings, 'recovery'>): Promise<RecoveryRecord[]> {
  if (!supportsOpfs()) return [];
  const store = recoveryStore();
  if (s.recovery === 'off') {
    await deleteAllRecoveryData(store);
    return [];
  }
  await purgeOpfsLeftovers(undefined, Date.now(), store);
  return store.list().filter((r) => r.state === 'partial');
}

export const deleteRecord = async (rec: RecoveryRecord) => deleteRecordData(await root(), rec, recoveryStore());
export const deleteEverything = async () => deleteAllRecoveryData(recoveryStore());
export const openCompleted = async (rec: RecoveryRecord): Promise<ReceivedFile> => loadCompletedRecord(await root(), rec, recoveryStore());
