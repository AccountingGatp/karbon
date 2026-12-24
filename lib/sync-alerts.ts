// Optional email to an admin when a mailbox stops syncing (for example because its Google
// access was removed). Turn on by setting SYNC_ALERT_EMAIL. Sent from another connected
// mailbox that still works; it cannot report that the background job itself has stopped.
import { gmailFor } from './gmail';
import { readSetting, writeSetting } from './sync-store';

export const ALERT_HEADER = 'X-Kaarbon-Alert';
const UNREACHED_MS = 10 * 60_000;       // no contact with Gmail for this long counts as a problem
const ALERT_AFTER_MS = 20 * 60_000;     // ...and it must last this long before anyone is emailed
const REPEAT_MS = 24 * 3_600_000;       // then at most one email a day

export const alertRecipients = () => (process.env.SYNC_ALERT_EMAIL || '').split(',').map(x => x.trim())
  .filter(x => /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(x));

const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ');

export async function checkMailboxes(db: any, now = Date.now()) {
  const to = alertRecipients();
  if (!to.length) return 'off';
  const { data, error } = await db.from('mailboxes').select('*');
  if (error) throw error;
  const boxes = (data || []).filter((m: any) => m.sync_enabled !== false && m.last_checked_at !== undefined);
  const reached = (m: any) => now - (Date.parse(m.last_checked_at || '') || 0) < UNREACHED_MS;
  const healthy = boxes.filter(reached);
  const out: Record<string, string> = {};
  for (const mb of boxes) {
    const key = `gmail_sync:alert:${mb.id}`;
    const saved = JSON.parse(await readSetting(db, key) || '{}');
    if (reached(mb)) {
      if (saved.since) await writeSetting(db, key, '{}');
      continue;
    }
    if (!saved.since) { await writeSetting(db, key, JSON.stringify({ since: now })); continue; }
    if (now - saved.since < ALERT_AFTER_MS || now - (saved.sentAt || 0) < REPEAT_MS) continue;
    if (!healthy.length) { out[mb.email] = 'no working mailbox to send from'; continue; }
    // Saved first, so a failure here can never turn into an email every minute.
    await writeSetting(db, key, JSON.stringify({ ...saved, sentAt: now }));
    const text = [
      `Kaarbon has not been able to check ${mb.email} for new email.`,
      '',
      `Last successful check: ${mb.last_checked_at ? new Date(mb.last_checked_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' (India time)' : 'never'}`,
      `Reason: ${mb.last_error || 'not known'}`,
      '',
      'New emails to this address are safe in Gmail but do not show in Kaarbon yet.',
      `Open Settings > Mailboxes to see the problem, and connect the mailbox again if asked: ${process.env.APP_URL || ''}/settings`
    ].join('\r\n');
    const raw = Buffer.from([
      `From: Kaarbon <${healthy[0].email}>`, `To: ${to.join(', ')}`,
      `Subject: ${oneLine(`Kaarbon: ${mb.email} has stopped syncing`)}`,
      `${ALERT_HEADER}: 1`, 'Auto-Submitted: auto-generated', 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '',
      Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n')
    ].join('\r\n')).toString('base64url');
    try {
      const gmail = await gmailFor(healthy[0].id);
      await gmail.users.messages.send({ userId: 'me', requestBody: { raw } }, { timeout: 8000, retry: false });
      out[mb.email] = 'sent';
    } catch (e: any) {
      await writeSetting(db, key, JSON.stringify({ ...saved, sentAt: now - REPEAT_MS + 3_600_000 }));   // try again in an hour
      out[mb.email] = 'failed'; console.error('sync alert email failed', e?.message);
    }
  }
  return out;
}
