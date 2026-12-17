import { randomUUID } from 'crypto';
import type { supabaseAdmin } from './supabase/server';
import type { SyncState } from './sync-engine';

type DB = ReturnType<typeof supabaseAdmin>;
const LOCK_KEY = 'gmail_sync:global_lock';
const LEASE_MS = 120_000;
const stateKey = (id: string) => `gmail_sync:mailbox:${id}`;

// app_settings is already protected by RLS with no browser policies.
export async function readSetting(db: DB, key: string): Promise<string | null> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
  if (error) throw error;
  return data?.value ?? null;
}
export async function writeSetting(db: DB, key: string, value: string) {
  const { error } = await db.from('app_settings').upsert({ key, value }, { onConflict: 'key' });
  if (error) throw error;
}

export async function loadSyncState(db: DB, mailboxId: string): Promise<SyncState | null> {
  const value = await readSetting(db, stateKey(mailboxId));
  if (!value) return null;
  const state: SyncState = JSON.parse(value);
  if (state.version !== 1 || !Array.isArray(state.pending)) throw new Error('Unsupported mailbox synchronization state.');
  return state;
}
export function saveSyncState(db: DB, mailboxId: string, state: SyncState) {
  return writeSetting(db, stateKey(mailboxId), JSON.stringify(state));
}

// One global lease serializes cron and manual ticks, including scheduled sending.
// The conditional update is an atomic compare-and-swap in Postgres. If a server
// crashes, its lease expires after the function's maximum runtime.
export async function acquireSyncLease(db: DB): Promise<string | null> {
  const { error: seedError } = await db.from('app_settings')
    .upsert({ key: LOCK_KEY, value: '{}' }, { onConflict: 'key', ignoreDuplicates: true });
  if (seedError) throw seedError;
  const old = await readSetting(db, LOCK_KEY);
  if (old === null) throw new Error('Missing synchronization lock.');
  const current = JSON.parse(old);
  if (Number(current.expiresAt || 0) > Date.now()) return null;
  const value = JSON.stringify({ token: randomUUID(), expiresAt: Date.now() + LEASE_MS });
  const { data, error } = await db.from('app_settings').update({ value }).eq('key', LOCK_KEY)
    .eq('value', old).select('key').maybeSingle();
  if (error) throw error;
  return data ? value : null;
}
export async function releaseSyncLease(db: DB, value: string) {
  const { error } = await db.from('app_settings').update({ value: '{}' }).eq('key', LOCK_KEY).eq('value', value);
  if (error) throw error;
}
