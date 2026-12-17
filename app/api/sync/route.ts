import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { runTick } from '@/lib/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// "Sync now" button in Settings.
export async function POST() {
  if (!(await requireMember())) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try { return NextResponse.json(await runTick()); }
  catch (e: any) { return NextResponse.json({ error: e?.message || 'Sync failed' }, { status: 500 }); }
}
