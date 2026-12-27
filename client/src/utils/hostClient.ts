import type { SecretLockStatus } from '@/utils/lockedSecrets';
/** One invocation surface. Only this adapter selects a transport. */
import { subscribeBackendEvent } from '@/utils/backendEvent';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/utils/paths';
import { apiGet, apiPost, apiPut } from '@/utils/backendApi';

export function query<T>(command: string, path: string, args?: Record<string,unknown>): Promise<T> {
  return isTauri() ? (args ? invoke<T>(command, args) : invoke<T>(command)) : apiGet<T>(path);
}

export function command<T>(name: string, path: string, body?: Record<string, unknown>): Promise<T> {
  if (isTauri()) return body ? invoke<T>(name, body) : invoke<T>(name);
  return apiPost<T>(path, body ?? {});
}

type CommitReceipt = SecretLockStatus & { revision: number; notificationChannelSlots?: number[] };

export function commitConfig(body: Record<string, unknown>): Promise<CommitReceipt> {
  return isTauri() ? invoke('save_config', body) : apiPut('/config', body);
}

export async function importHostConfig(body: Record<string, unknown>): Promise<number> {
  return isTauri() ? invoke<number>('config_import', { payload: body }) : (await commitConfig(body)).revision;
}

/** What the host sends when something that it keeps was changed, whoever changed it (`CoreEvent`) */
const JOURNAL = [
  'fishing-stats-changed', 'harvest-stats-changed', 'redeem-codes-changed', 'fertilizer-timer-changed',
  'account-record-changed', 'records-written', 'integrity-changed',
] as const;
export type JournalEvent = (typeof JOURNAL)[number];

/** Who waits for each of them in a browser. The socket tells them (`services/wsService`), in the desktop app Tauri does */
export const journal: ReadonlyMap<string, Set<() => void>> = new Map(JOURNAL.map((event) => [event, new Set()]));

/** Hear of a change. What it is now, `refresh` asks for */
export function watchJournal(event: JournalEvent, refresh: () => void) {
  return subscribeBackendEvent(event, refresh, () => {
    const listener = () => refresh();
    journal.get(event)!.add(listener);
    return () => journal.get(event)!.delete(listener);
  });
}
