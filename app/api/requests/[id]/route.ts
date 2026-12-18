import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { errorReply, isId, requestAction } from '@/lib/outbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// body: { action: 'remind_now'|'stop'|'resume'|'complete'|'reopen'|'cancel', mode? }
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!isId(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const b = await req.json().catch(() => ({}));
  try { return NextResponse.json(await requestAction(params.id, String(b.action || ''), b)); }
  catch (e) { const r = errorReply(e); return NextResponse.json({ error: r.error }, { status: r.status }); }
}
