import { NextResponse } from 'next/server';
import { quickSync } from '@/lib/sync';
import { pushedEmail, tokenMatches } from '@/lib/gmail-push';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// Google Pub/Sub push endpoint: https://<your-site>/api/gmail/push?token=<GMAIL_PUSH_TOKEN>
// Gmail says a mailbox changed; check it now. Always answer 2xx for a valid token so
// Pub/Sub does not pile up retries (the one-minute run is the safety net).
export async function POST(req: Request) {
  if (!tokenMatches(new URL(req.url).searchParams.get('token'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const email = pushedEmail(await req.json().catch(() => null));
  if (!email) return new NextResponse(null, { status: 204 });
  try { await quickSync({ emails: [email], seconds: 25, minGapMs: 10_000 }); }
  catch (e: any) { console.error('push sync failed', e?.message); }
  return new NextResponse(null, { status: 204 });
}
