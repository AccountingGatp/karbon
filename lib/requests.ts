// Scheduled emails and document requests: timing, wording and placeholders.
// Pure functions (no imports) so the rules can be tested exactly.

// The firm works in India time. India has no daylight saving, so a fixed offset is exact.
export const TZ_OFFSET_MIN = 330;
export const TZ_LABEL = 'IST';
export const REMINDER_HOUR = '10:00';     // reminders go out at 10:00 India time
export const MAX_REMINDERS = 5;
export const GENTLE_EVERY_DAYS = 3;       // gentle reminders without a due date
const DAY = 86_400_000;

export type ReminderMode = 'off' | 'gentle' | 'urgent' | 'custom';

// ---- India-time helpers ---------------------------------------------------
// Calendar date (YYYY-MM-DD) in India time.
export function localDate(d: Date): string {
  return new Date(d.getTime() + TZ_OFFSET_MIN * 60_000).toISOString().slice(0, 10);
}
// A Date for a calendar date and HH:MM in India time.
export function atLocal(date: string, time = REMINDER_HOUR): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - TZ_OFFSET_MIN * 60_000);
}
export const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function prettyDate(date: string | null | undefined): string {
  if (!date) return '';
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`;
}

// ---- Send later presets ------------------------------------------------------
export function sendLaterPresets(now: Date) {
  const today = localDate(now);
  const tomorrow = addDays(today, 1);
  const dow = new Date(today + 'T00:00:00Z').getUTCDay();          // 0 Sunday
  const monday = addDays(today, ((8 - dow) % 7) || 7);
  return [
    { label: 'Tomorrow morning', at: atLocal(tomorrow, '09:00') },
    { label: 'Tomorrow afternoon', at: atLocal(tomorrow, '14:00') },
    { label: 'Monday morning', at: atLocal(monday, '09:00') }
  ];
}

// When can a send-later time be accepted? Must be a little in the future and within a year.
export function checkSendAt(at: Date, now: Date): string | null {
  if (isNaN(at.getTime())) return 'Pick a valid date and time.';
  if (at.getTime() < now.getTime() + 60_000) return 'Pick a time at least a minute from now.';
  if (at.getTime() > now.getTime() + 366 * DAY) return 'Pick a time within the next year.';
  return null;
}

// ---- Reminders -------------------------------------------------------------
export type ReminderPlan = {
  mode: ReminderMode; every?: number | null; due?: string | null;
  sent: number; max: number; lastSentAt: Date;   // when the request or the last reminder went out
};

// Next reminder time, or null when no more reminders should go out.
//  gentle: 7 days before the due date, on the due date, then daily while overdue
//          (every 3 days when there is no due date)
//  urgent: every day          custom: every N days
// Never within 20 hours of the previous email, always at 10:00 India time.
export function nextReminder(p: ReminderPlan, now: Date): Date | null {
  if (p.mode === 'off' || p.sent >= p.max) return null;
  const earliest = new Date(Math.max(now.getTime(), p.lastSentAt.getTime() + 20 * 3_600_000));
  const lastDay = localDate(p.lastSentAt);
  const first = (dates: string[]) => {
    for (const d of dates) { const t = atLocal(d); if (t.getTime() >= earliest.getTime()) return t; }
    return null;
  };
  const stepping = (every: number) => {
    let d = addDays(lastDay, every);
    for (let i = 0; i < 400; i++, d = addDays(d, every)) { const t = atLocal(d); if (t.getTime() >= earliest.getTime()) return t; }
    return null;
  };
  if (p.mode === 'urgent') return stepping(1);
  if (p.mode === 'custom') return stepping(Math.min(30, Math.max(1, Math.round(p.every || 1))));
  if (!p.due) return stepping(GENTLE_EVERY_DAYS);
  const plan = [addDays(p.due, -7), p.due];
  for (let i = 1; i <= 60; i++) plan.push(addDays(p.due, i));
  return first(plan);
}

// ---- Placeholders ------------------------------------------------------------
export const PLACEHOLDERS: [string, string][] = [
  ['{client}', 'Client name'], ['{contact}', 'Contact first name'], ['{month}', 'This month'],
  ['{last_month}', 'Last month'], ['{year}', 'Year'], ['{due_date}', 'Due date']
];
export function fillPlaceholders(text: string, ctx: { client?: string | null; contact?: string | null; now: Date; due?: string | null }) {
  const today = localDate(ctx.now);
  const [y, m] = today.split('-').map(Number);
  const lm = m === 1 ? 12 : m - 1, ly = m === 1 ? y - 1 : y;
  const map: Record<string, string> = {
    '{client}': ctx.client || 'there',
    '{contact}': (ctx.contact || '').trim().split(/\s+/)[0] || 'Sir/Madam',
    '{month}': `${MONTHS[m - 1]} ${y}`,
    '{last_month}': `${MONTHS[lm - 1]} ${ly}`,
    '{year}': String(y),
    '{due_date}': prettyDate(ctx.due) || 'soon'
  };
  return text.replace(/\{(client|contact|month|last_month|year|due_date)\}/gi, k => map[k.toLowerCase()] ?? k);
}

// ---- Email text ---------------------------------------------------------------
export function requestEmail(message: string, items: string[], due?: string | null) {
  const list = items.filter(x => x.trim()).map((x, i) => `${i + 1}. ${x.trim()}`).join('\n');
  return [message.trim(), list && `Please send:\n${list}`, due && `Due by: ${prettyDate(due)}`,
    'You can simply reply to this email with the documents attached.'].filter(Boolean).join('\n\n');
}

export function reminderEmail(o: { n: number; max: number; outstanding: string[]; due?: string | null; note?: string | null; now: Date }) {
  const today = localDate(o.now);
  const late = o.due ? daysBetween(o.due, today) : 0;
  const when = !o.due ? '' : late > 0 ? `This was due on ${prettyDate(o.due)} (${late} day${late === 1 ? '' : 's'} ago).`
    : late === 0 ? 'This is due today.' : `This is due on ${prettyDate(o.due)}.`;
  const list = o.outstanding.map(x => `• ${x}`).join('\n');
  return [
    o.note?.trim() || 'Just a friendly reminder: we are still waiting for the following.',
    list, when,
    'You can simply reply to this email with the documents attached. If you have already sent them, please ignore this reminder.'
  ].filter(Boolean).join('\n\n');
}

// ---- Monthly repeat ------------------------------------------------------------
// Next run on `day` (1-28) of a month at `time` India time, strictly after `after`.
export function nextMonthlyRun(day: number, time: string, after: Date): Date {
  const d = Math.min(28, Math.max(1, Math.round(day)));
  const today = localDate(after);
  let [y, m] = today.split('-').map(Number);
  for (let i = 0; i < 14; i++) {
    const t = atLocal(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, time);
    if (t.getTime() > after.getTime()) return t;
    m++; if (m > 12) { m = 1; y++; }
  }
  throw new Error('no next run');
}

// ---- Addresses --------------------------------------------------------------
const ONE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
// "a@x.com, Name <b@y.com>; c@z.com" → { ok: [...], bad: [...] }
export function parseEmails(input: string | string[] | null | undefined) {
  const parts = (Array.isArray(input) ? input : String(input || '').split(/[,;\n]+/)).map(s => s.trim()).filter(Boolean);
  const ok: string[] = [], bad: string[] = [];
  for (const p of parts) {
    const e = (/<([^>]+)>/.exec(p)?.[1] || p).trim().toLowerCase();
    if (ONE.test(e)) { if (!ok.includes(e)) ok.push(e); } else bad.push(p);
  }
  return { ok, bad };
}

// ---- Ready-made requests ----------------------------------------------------------
export const REQUEST_TEMPLATES: Record<string, { name: string; subject: string; message: string; items: string[] }> = {
  gst: {
    name: 'GST monthly documents', subject: 'GST documents for {last_month} – {client}',
    message: 'Dear {contact},\n\nTo file the GST returns for {last_month}, please share the following documents.',
    items: ['Sales invoices / sales register', 'Purchase invoices / purchase register', 'Bank statement', 'Credit and debit notes (if any)']
  },
  bk: {
    name: 'Monthly bookkeeping', subject: 'Bookkeeping documents for {last_month} – {client}',
    message: 'Dear {contact},\n\nTo close the books for {last_month}, please share the following.',
    items: ['Bank statements (all accounts)', 'Sales and purchase bills', 'Expense bills and receipts', 'Cash book (if any)']
  },
  tds: {
    name: 'TDS quarterly', subject: 'TDS details for the quarter – {client}',
    message: 'Dear {contact},\n\nTo prepare this quarter\u2019s TDS return, please share the following.',
    items: ['TDS challans paid', 'Deductee details with PAN', 'Salary details (for 24Q)']
  },
  itr: {
    name: 'Income tax return', subject: 'Documents for your income tax return – {client}',
    message: 'Dear {contact},\n\nTo prepare your income tax return, please share the following documents.',
    items: ['Form 16 / salary certificate', 'Bank statements and interest certificates', 'Investment proofs (80C, 80D etc.)', 'Capital gains statements (if any)']
  },
  custom: { name: 'Blank request', subject: '', message: 'Dear {contact},\n\n', items: [''] }
};
