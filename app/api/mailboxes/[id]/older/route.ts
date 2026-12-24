import { NextResponse } from 'next/server';
import { requireMember, isAdmin } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Compatibility for a tab that was opened before manual older-mail imports
// were removed. Never enqueue a job the current engine no longer processes.
export async function POST(req: Request) {
  const member = await requireMember();
  if (!member) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!isAdmin(member.profile)) return NextResponse.json({ error: 'Only admins can manage mailbox imports.' }, { status: 403 });
  const { range } = await req.json().catch(() => ({}));
  if (range === 'cancel') return NextResponse.json({ ok: true, message: 'Older mail import is stopped. Existing mail is kept.' });
  return NextResponse.json({ error: 'Manual older-mail imports are no longer available. Recent mail continues to sync automatically; existing mail is kept.' }, { status: 410 });
}
