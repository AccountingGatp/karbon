// Optional instant sync: Gmail tells Kaarbon (through Google Pub/Sub) the moment a
// mailbox changes, and Kaarbon checks that mailbox straight away. Without it, the
// one-minute run and the "Triage is open" check still keep mail current.
// Turn on by setting GMAIL_PUBSUB_TOPIC and GMAIL_PUSH_TOKEN (see SETUP.md).
import { timingSafeEqual } from 'node:crypto';
import { gmailFor } from './gmail';
import { readSetting, writeSetting } from './sync-store';

type DB = any;
const RENEW_EVERY_MS = 60 * 60_000;     // look at watches at most once an hour
const DAILY_MS = 24 * 3_600_000;       // Google recommends renewing daily
const RENEW_BEFORE_MS = DAILY_MS;     // renew earlier if the watch expires sooner

export const pushEnabled = () => !!process.env.GMAIL_PUBSUB_TOPIC && !!process.env.GMAIL_PUSH_TOKEN;

export function tokenMatches(given: string | null) {
  const want = process.env.GMAIL_PUSH_TOKEN || '';
  if (!want || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

// { message: { data: base64('{"emailAddress":"x@y.com","historyId":"123"}') } } → email
export function pushedEmail(body: any): string | null {
  try {
    const raw = Buffer.from(String(body?.message?.data || ''), 'base64').toString('utf8');
    const email = JSON.parse(raw)?.emailAddress;
    return typeof email === 'string' && email.includes('@') ? email.toLowerCase() : null;
  } catch { return null; }
}

export async function renewWatches(db: DB, now = Date.now()) {
  if (!pushEnabled()) return 'off';
  const last = Number(await readSetting(db, 'gmail_push:last_renew') || 0);
  if (now - last < RENEW_EVERY_MS) return 'recent';
  await writeSetting(db, 'gmail_push:last_renew', String(now));
  const { data: mbs, error } = await db.from('mailboxes').select('id,email,sync_enabled,watch_expires_at');
  if (error) return 'needs-database-update';
  const done: Record<string, string> = {};
  for (const mb of mbs || []) {
    const exp = Date.parse(mb.watch_expires_at || '') || 0;
    try {
      if (mb.sync_enabled === false) {
        if (exp > now) {
          const g = await gmailFor(mb.id);
          await g.users.stop({ userId: 'me' }, { timeout: 8000, retry: false });
          await db.from('mailboxes').update({ watch_expires_at: null }).eq('id', mb.id);
          done[mb.email] = 'stopped';
        }
        continue;
      }
      const renewalKey = `gmail_push:renewed:${mb.id}`;
      const renewedAt = Number(await readSetting(db, renewalKey) || 0);
      if (now - renewedAt < DAILY_MS && exp - now > RENEW_BEFORE_MS) continue;
      const g = await gmailFor(mb.id);
      const r = await g.users.watch({ userId: 'me', requestBody: { topicName: process.env.GMAIL_PUBSUB_TOPIC } }, { timeout: 8000, retry: false });
      const until = Number(r.data.expiration) || now + 6 * 86_400_000;
      const { error: updateError } = await db.from('mailboxes').update({ watch_expires_at: new Date(until).toISOString() }).eq('id', mb.id);
      if (updateError) throw updateError;
      await writeSetting(db, renewalKey, String(now));
      done[mb.email] = 'watching';
    } catch (e: any) {
      done[mb.email] = 'failed: ' + String(e?.message || e).slice(0, 120);
    }
  }
  return done;
}
