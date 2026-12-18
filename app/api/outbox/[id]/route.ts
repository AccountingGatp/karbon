import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { errorReply, isId, messageAction } from '@/lib/outbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// A scheduled or failed email. body: { action: 'cancel'|'send_now'|'retry'|'reschedule'|'edit', at?, to?, cc?, body?, subject?, confirm? }
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!isId(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const b = await req.json().catch(() => ({}));
  try { return NextResponse.json(await messageAction(params.id, String(b.action || ''), b, m.user.id)); }
  catch (e) { const r = errorReply(e); return NextResponse.json({ error: r.error }, { status: r.status }); }
}
