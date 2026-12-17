import { NextResponse } from 'next/server';
import { runTick } from '@/lib/sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Called every 5 minutes by Vercel Cron (or Supabase pg_cron). Vercel adds the
// "Authorization: Bearer <CRON_SECRET>" header automatically when CRON_SECRET is set.
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json(await runTick());
}
