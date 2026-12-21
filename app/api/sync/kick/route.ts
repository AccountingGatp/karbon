import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { quickSync } from '@/lib/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// Triage is open: check Gmail for new mail now. Shared by the whole team: each mailbox
// is checked at most once every 30 seconds, and never while another run is on it.
export async function POST() {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try { return NextResponse.json({ mailboxes: await quickSync({ seconds: 22, minGapMs: 30_000 }) }); }
  catch (e: any) { return NextResponse.json({ error: String(e?.message || e) }, { status: 500 }); }
}
