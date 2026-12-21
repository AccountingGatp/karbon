import { NextResponse } from 'next/server';
import { requireMember, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase/server';
import { forgetMailPrefs, mailPrefs, writeSetting } from '@/lib/sync-store';

export const dynamic = 'force-dynamic';

// Firm-wide mail choices. GET: everyone. POST: admins.
// body: { automated?: 'triage'|'low', sentFromGmail?: 'triage'|'sent', action?: 'fyi_to_triage' }
export async function GET() {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  return NextResponse.json(await mailPrefs(supabaseAdmin(), true));
}

export async function POST(req: Request) {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!isAdmin(m.profile)) return NextResponse.json({ error: 'Only admins can change mail settings.' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const db = supabaseAdmin();
  if (b.action === 'fyi_to_triage') {
    // Automatic mail that was sent to Low priority comes back to Triage, keeping its FYI tag.
    const { data, error } = await db.from('threads').update({ folder: 'inbox' }).eq('folder', 'low').contains('labels', ['FYI']).select('id');
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ moved: data?.length || 0 });
  }
  if (b.automated && !['triage', 'low'].includes(b.automated)) return NextResponse.json({ error: 'Bad choice' }, { status: 400 });
  if (b.sentFromGmail && !['triage', 'sent'].includes(b.sentFromGmail)) return NextResponse.json({ error: 'Bad choice' }, { status: 400 });
  if (b.automated) await writeSetting(db, 'mail:automated', b.automated);
  if (b.sentFromGmail) await writeSetting(db, 'mail:sent_from_gmail', b.sentFromGmail);
  forgetMailPrefs();
  return NextResponse.json(await mailPrefs(db, true));
}
