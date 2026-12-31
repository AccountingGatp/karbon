import { NextResponse } from 'next/server';
import { runTick } from '@/lib/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Called every minute by Vercel Cron (or Supabase pg_cron). Vercel adds the
// "Authorization: Bearer <CRON_SECRET>" header automatically when CRON_SECRET is set.
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const result = await runTick({ idlePolling: true });
  // Safe operational signal: useful for confirming cron runs without logging
  // mailbox addresses, Gmail message IDs, subjects, or credentials.
  const boxes = Object.values(result.mailboxes || {}) as any[];
  console.info('mail sync tick', JSON.stringify({
    busy: result.busy, mailboxes: boxes.length, remaining: result.remaining,
    imported: boxes.reduce((sum, box) => sum + (box.imported || 0), 0),
    statuses: boxes.map(box => box.status), authErrors: boxes.filter(box => /invalid_grant/i.test(box.message || '')).length, push: typeof result.push === 'string' ? result.push : 'checked'
  }));
  return NextResponse.json(result);
}
