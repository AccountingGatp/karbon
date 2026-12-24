// In-memory stand-in for the Supabase admin client (just what sync/send use).
export const supabaseServer = () => { throw new Error('not in tests'); };
export const supabaseAdmin = () => db();
let n = 0;
const uid = () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0');
function db() {
  const T = globalThis.__tables;
  return { from: t => new Q(T, t) };
}
class Q {
  constructor(T, t) { this.T = T; this.t = t; this.f = []; this.op = 'select'; this.ord = []; this.lim = null; this.one = 0; this.sel = '*'; this.ret = false; }
  select(s = '*') { if (this.op === 'select') this.sel = s; else this.ret = true; return this; }
  eq(c, v) { this.f.push(r => this.get(r, c) === v); return this; }
  neq(c, v) { this.f.push(r => this.get(r, c) !== v); return this; }
  is(c, v) { this.f.push(r => (this.get(r, c) ?? null) === v); return this; }
  not(c, op, v) { this.f.push(r => (this.get(r, c) ?? null) !== v); return this; }
  ilike(c, v) { this.f.push(r => String(this.get(r, c) || '').toLowerCase() === String(v).toLowerCase()); return this; }
  in(c, vs) { this.f.push(r => vs.includes(this.get(r, c))); return this; }
  lte(c, v) { this.f.push(r => this.get(r, c) <= v); return this; }
  contains(c, vs) { this.f.push(r => vs.every(v => (r[c] || []).includes(v))); return this; }
  order(c, o) { this.ord.push([c, o?.ascending !== false]); return this; }
  limit(k) { this.lim = k; return this; }
  maybeSingle() { this.one = 1; return this; }
  single() { this.one = 2; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  upsert(row, o = {}) { this.op = 'upsert'; this.row = row; this.upsertOpts = o; return this; }
  update(p) { this.op = 'update'; this.patch = p; return this; }
  delete() { this.op = 'delete'; return this; }
  // "threads.mailbox_id" reads through the joined parent row
  get(r, c) { if (c.includes('.')) { const [a, b] = c.split('.'); return this.join(r, a)?.[b]; } return r[c]; }
  join(r, name) {
    if (name === 'threads') return this.T.threads.find(x => x.id === r.thread_id);
    if (name === 'mailboxes') return this.T.mailboxes.find(x => x.id === r.mailbox_id);
    return null;
  }
  shape(r) {
    const out = { ...r };
    for (const m of this.sel.matchAll(/(\w+)(?:!inner)?\([^)]*\)/g)) out[m[1]] = this.join(r, m[1]) ? { ...this.join(r, m[1]) } : null;
    return out;
  }
  then(res, rej) { return Promise.resolve().then(() => this.run()).then(res, rej); }
  run() {
    const T = this.T, rows = T[this.t] || (T[this.t] = []);
    const cols = new Set(globalThis.__columns?.[this.t] || []);
    const bad = o => Object.keys(o).find(k => cols.size && !cols.has(k));
    if (this.op === 'upsert') {
      const key = this.upsertOpts.onConflict || 'id';
      for (const r of (Array.isArray(this.row) ? this.row : [this.row])) {
        const hit = rows.find(x => x[key] === r[key]);
        if (hit) { if (!this.upsertOpts.ignoreDuplicates) Object.assign(hit, r); }
        else rows.push({ ...r });
      }
      return { data: null, error: null };
    }
    if (this.op === 'insert') {
      const defaults = { messages: { status: 'sent', is_outbound: false, cc_emails: [], to_emails: [], attachments: [] }, threads: { labels: [], draft: '', unread: true, folder: 'inbox' },
        client_requests: { status: 'scheduled', reminder_mode: 'gentle', max_reminders: 5, reminders_sent: 0, failures: 0, stop_on_reply: true, cc_emails: [], created_at: new Date().toISOString() },
        client_request_items: { done: false, position: 0 },
        request_series: { active: true, day_of_month: 1, send_time: '10:00', due_days: 7, reminder_mode: 'gentle', max_reminders: 5, stop_on_reply: true, cc_emails: [], to_emails: [], items: [] } }[this.t] || {};
      const list = (Array.isArray(this.row) ? this.row : [this.row]).map(r => ({ id: uid(), ...defaults, ...r }));
      for (const r of list) {
        if (this.t === 'messages' && globalThis.__oldStatuses && r.status && !['sent', 'scheduled', 'failed'].includes(r.status)) return { data: null, error: { code: '23514', message: 'violates check constraint "messages_status_check"' } };
        const b = bad(r); if (b) return { data: null, error: { code: 'PGRST204', message: `Could not find the '${b}' column` } };
        if (this.t === 'messages' && r.gmail_message_id && rows.some(x => x.gmail_message_id === r.gmail_message_id)) return { data: null, error: { code: '23505', message: 'duplicate' } };
        if (this.t === 'threads' && rows.some(x => x.mailbox_id === r.mailbox_id && x.gmail_thread_id === r.gmail_thread_id)) return { data: null, error: { code: '23505', message: 'duplicate thread' } };
      }
      rows.push(...list);
      return { data: this.one ? list[0] : list, error: null };
    }
    let hit = rows.filter(r => this.f.every(fn => fn(r)));
    if (this.op === 'delete') { for (const r of hit) rows.splice(rows.indexOf(r), 1); return { data: hit, error: null }; }
    if (this.op === 'update' && this.t === 'threads' && this.patch.gmail_thread_id && hit.some(h => rows.some(o => o !== h && o.mailbox_id === h.mailbox_id && o.gmail_thread_id === this.patch.gmail_thread_id))) return { data: null, error: { code: '23505', message: 'duplicate thread' } };
    if (this.op === 'update' && this.t === 'messages' && globalThis.__oldStatuses && this.patch.status && !['sent', 'scheduled', 'failed'].includes(this.patch.status)) return { data: null, error: { code: '23514', message: 'violates check constraint "messages_status_check"' } };
    if (this.op === 'update') { const b = bad(this.patch); if (b) return { data: null, error: { code: 'PGRST204', message: `Could not find the '${b}' column` } }; hit.forEach(r => Object.assign(r, this.patch));
      // like Supabase: one row or null, so a refused lock is seen as refused
      return { data: this.one ? hit[0] || null : hit, error: null }; }
    for (const [c, asc] of [...this.ord].reverse()) hit = [...hit].sort((a, b) => (a[c] === b[c] ? 0 : (a[c] > b[c] ? 1 : -1) * (asc ? 1 : -1)));
    if (this.lim != null) hit = hit.slice(0, this.lim);
    hit = hit.map(r => this.shape(r));
    if (this.one) return hit.length || this.one === 1 ? { data: hit[0] || null, error: null } : { data: null, error: { message: 'not found' } };
    return { data: hit, error: null };
  }
}
