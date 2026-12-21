import { NextResponse } from 'next/server';
import { requireMember, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase/server';
import { withMailboxLease } from '@/lib/sync';
import { loadSyncState, saveSyncState } from '@/lib/sync-store';
import { freshState, olderJob } from '@/lib/sync-engine';

export const dynamic = 'force-dynamic';

const RANGES: Record<string, [number, string]> = { '3m': [92, 'last 3 months'], '1y': [366, 'last year'], 'all': [0, 'everything'] };

// Import older mail for a mailbox, in the background. body: { range: '3m' | '1y' | 'all' | 'cancel' }
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!isAdmin(m.profile)) return NextResponse.json({ error: 'Only admins can import older mail.' }, { status: 403 });
  const { range } = await req.json().catch(() => ({}));
  const db = supabaseAdmin();
  const { data: mb } = await db.from('mailboxes').select('*').eq('id', params.id).maybeSingle();
  if (!mb) return NextResponse.json({ error: 'Mailbox not found.' }, { status: 404 });

  let job: any = null;
  if (range !== 'cancel') {
    const r = RANGES[range];
    if (!r) return NextResponse.json({ error: 'Pick 3 months, 1 year or everything.' }, { status: 400 });
    // Up to the oldest email already imported (one day of overlap; nothing is imported twice).
    const { data: oldest } = await db.from('messages').select('sent_at, threads!inner(mailbox_id)')
      .eq('threads.mailbox_id', mb.id).order('sent_at', { ascending: true }).limit(1);
    const before = oldest?.[0]?.sent_at ? Date.parse(oldest[0].sent_at) + 86_400_000 : Date.now();
    const from = r[0] ? Date.now() - r[0] * 86_400_000 : 0;
    if (from >= before - 86_400_000) return NextResponse.json({ ok: true, message: `Mail from the ${r[1]} is already imported.` });
    job = olderJob(from, before, r[1]);
  }
  const done = await withMailboxLease(mb.id, async () => {
    const state = (await loadSyncState(db, mb.id)) || freshState(mb);
    state.older = job;
    if (job && state.mode === 'history') state.imported = 0;
    await saveSyncState(db, mb.id, state);
    return true;
  });
  if (!done) return NextResponse.json({ error: 'Kaarbon is syncing this mailbox right now. Try again in a minute.' }, { status: 409 });
  await db.from('mailboxes').update({ sync_note: job ? `Importing older mail (${job.label}) · starting` : null }).eq('id', mb.id);
  return NextResponse.json({ ok: true, message: job ? `Importing older mail (${job.label}). It runs in the background; Triage stays live.` : 'Older mail import stopped.' });
}
