import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { deliver, schedule } from '@/lib/send';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const list = (s: any) => String(s || '').split(/[,;]/).map(x => x.trim()).filter(Boolean);
const valid = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// body: { mode: 'reply'|'all'|'fwd', from?: mailbox id, to, cc, ccShared?, body, action: 'send'|'sendclr'|'sched', at }
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const b = await req.json();
  const to = list(b.to), cc = list(b.cc);
  const text = String(b.body || '').trim();
  if (!to.length || ![...to, ...cc].every(valid)) return NextResponse.json({ error: 'Check the email addresses' }, { status: 400 });
  if (!text) return NextResponse.json({ error: 'Message is empty' }, { status: 400 });
  const mode = ['reply', 'all', 'fwd'].includes(b.mode) ? b.mode : 'reply';
  const fromMailboxId = typeof b.from === 'string' && /^[0-9a-f-]{36}$/i.test(b.from) ? b.from : null;
  const ccShared = b.ccShared !== false;
  try {
    if (b.action === 'sched') {
      const at = new Date(b.at);
      if (isNaN(+at) || +at < Date.now()) return NextResponse.json({ error: 'Pick a time in the future' }, { status: 400 });
      await schedule(params.id, { to, cc, text, mode, userId: m.user.id, at: at.toISOString(), fromMailboxId, ccShared });
    } else {
      await deliver(params.id, { to, cc, text, mode, userId: m.user.id, fromMailboxId, ccShared });
      if (b.action === 'sendclr') await supabaseAdmin().from('threads').update({ folder: 'cleared' }).eq('id', params.id);
    }
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    const msg = String(e?.message || 'Sending failed');
    // A mailbox whose Google access was removed or never finished connecting.
    const friendly = /invalid_grant|No refresh token|not connected|mailbox_tokens/i.test(msg)
      ? 'This email ID needs to be reconnected in Settings → Mailboxes before you can send from it.' : msg;
    return NextResponse.json({ error: friendly }, { status: 500 });
  }
}
