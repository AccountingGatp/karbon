import { createHash, randomUUID } from 'crypto';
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
  // Version 1: saved before the live-sync update (still resumes). Version 2: current.
  if (![1, 2].includes(state.version) || !Array.isArray(state.pending)) throw new Error('Unsupported mailbox synchronization state.');
  return state;
}
export function saveSyncState(db: DB, mailboxId: string, state: SyncState) {
  return writeSetting(db, stateKey(mailboxId), JSON.stringify(state));
}

// A lease is an atomic compare-and-swap in Postgres on one app_settings row.
// If a server crashes, its lease simply expires.
export async function acquireLease(db: DB, key: string, ms: number): Promise<string | null> {
  const { error: seedError } = await db.from('app_settings')
    .upsert({ key, value: '{}' }, { onConflict: 'key', ignoreDuplicates: true });
  if (seedError) throw seedError;
  const old = await readSetting(db, key);
  if (old === null) throw new Error('Missing synchronization lock.');
  const current = JSON.parse(old || '{}');
  if (Number(current.expiresAt || 0) > Date.now()) return null;
  const value = JSON.stringify({ token: randomUUID(), expiresAt: Date.now() + ms });
  const { data, error } = await db.from('app_settings').update({ value }).eq('key', key)
    .eq('value', old).select('key').maybeSingle();
  if (error) throw error;
  return data ? value : null;
}
export async function releaseLease(db: DB, key: string, value: string) {
  const { error } = await db.from('app_settings').update({ value: '{}' }).eq('key', key).eq('value', value);
  if (error) throw error;
}

// One global lease serializes cron and manual ticks, including scheduled sending.
export const acquireSyncLease = (db: DB) => acquireLease(db, LOCK_KEY, LEASE_MS);
export const releaseSyncLease = (db: DB, value: string) => releaseLease(db, LOCK_KEY, value);

// One lease per mailbox: the one-minute run, a Triage check and a Gmail push never
// work on the same mailbox at the same time (each would overwrite the other's progress).
export const MAILBOX_LEASE_MS = 90_000;
export const mailboxLockKey = (id: string) => `gmail_sync:lock:${id}`;
export const acquireMailboxLease = (db: DB, id: string) => acquireLease(db, mailboxLockKey(id), MAILBOX_LEASE_MS);
export const releaseMailboxLease = (db: DB, id: string, value: string) => releaseLease(db, mailboxLockKey(id), value);

// The same email can reach two connected mailboxes (a client writes to both). They sync
// independently, so "is it already shown?" and "save it" must happen as one step per email.
// A fixed number of lock rows, picked by the email's Message-ID.
const MESSAGE_LOCKS = 64;
const MESSAGE_LOCK_MS = 20_000;
export async function lockMessage(db: DB, rfcId: string, waitMs = 6_000): Promise<() => Promise<void>> {
  const key = `gmail_sync:message_lock:${createHash('sha256').update(rfcId).digest()[0] % MESSAGE_LOCKS}`;
  const until = Date.now() + waitMs;
  for (let tries = 0; ; tries++) {
    const lease = await acquireLease(db, key, MESSAGE_LOCK_MS);
    if (lease) {
      let open = true;
      return async () => {
        if (!open) return;
        open = false;
        try { await releaseLease(db, key, lease); }
        catch (e: any) { console.error('Could not release message lock (it will expire)', e?.message); }
      };
    }
    // Counts as a temporary problem: the email is simply tried again on a later run.
    if (Date.now() >= until || tries > 200) throw Object.assign(new Error('Timeout waiting for another mailbox to save the same email.'), { code: 'ETIMEDOUT' });
    await new Promise(r => setTimeout(r, 40 + Math.random() * 80));
  }
}

// Emails Kaarbon looked at and deliberately did not save (already shown from another
// mailbox, a copy of our own email). Remembered so they are not downloaded on every run.
// Forgotten when a mailbox is switched on or off, because that changes what is shown.
const MAX_SKIPPED = 2_000;
const skippedKey = (id: string) => `gmail_sync:skipped:${id}`;
export async function loadSkipped(db: DB, mailboxId: string, boxes: string): Promise<Set<string>> {
  try {
    const saved = JSON.parse(await readSetting(db, skippedKey(mailboxId)) || '{}');
    return new Set(saved.boxes === boxes && Array.isArray(saved.ids) ? saved.ids : []);
  } catch { return new Set(); }   // only a shortcut: without it the emails are looked at again
}
export function saveSkipped(db: DB, mailboxId: string, boxes: string, ids: Set<string>) {
  return writeSetting(db, skippedKey(mailboxId), JSON.stringify({ boxes, ids: Array.from(ids).slice(-MAX_SKIPPED) }));
}

// Firm-wide mail choices (Settings → Mail). Defaults match Karbon.
export type MailPrefs = { automated: 'triage' | 'low'; sentFromGmail: 'triage' | 'sent' };
let prefsCache: { at: number; value: MailPrefs } | null = null;
export function defaultPrefs(): MailPrefs {
  const env = (process.env.AUTO_LOW_PRIORITY || '').toLowerCase();
  return { automated: env === 'true' ? 'low' : 'triage', sentFromGmail: 'triage' };
}
export async function mailPrefs(db: DB, fresh = false): Promise<MailPrefs> {
  if (!fresh && prefsCache && Date.now() - prefsCache.at < 60_000) return prefsCache.value;
  const value = defaultPrefs();
  try {
    const [a, s] = await Promise.all([readSetting(db, 'mail:automated'), readSetting(db, 'mail:sent_from_gmail')]);
    if (a === 'triage' || a === 'low') value.automated = a;
    if (s === 'triage' || s === 'sent') value.sentFromGmail = s;
  } catch { /* defaults */ }
  prefsCache = { at: Date.now(), value };
  return value;
}
export function forgetMailPrefs() { prefsCache = null; }
