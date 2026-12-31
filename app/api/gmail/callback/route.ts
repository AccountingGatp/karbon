import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { google } from 'googleapis';
import { requireMember, isAdmin } from '@/lib/auth';
import { oauthClient } from '@/lib/gmail';
import { isInvalidGrant } from '@/lib/sync-engine';
import { mailboxAllowed } from '@/lib/domains';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  const app = process.env.APP_URL;
  const m = await requireMember();
  if (!m || !isAdmin(m.profile)) return NextResponse.redirect(`${app}/settings?error=not_allowed`);
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state || state !== cookies().get('g_state')?.value) return NextResponse.redirect(`${app}/settings?error=state`);

  const o = oauthClient();
  let tokens;
  try { ({ tokens } = await o.getToken(code)); }
  catch (e) {
    if (isInvalidGrant(e)) return NextResponse.redirect(`${app}/settings?error=invalid_grant`);
    throw e;
  }
  if (!tokens.refresh_token) return NextResponse.redirect(`${app}/settings?error=no_refresh_token`);
  o.setCredentials(tokens);
  const profile = await google.gmail({ version: 'v1', auth: o }).users.getProfile({ userId: 'me' });
  const email = (profile.data.emailAddress || '').toLowerCase();
  if (!mailboxAllowed(email)) return NextResponse.redirect(`${app}/settings?error=wrong_domain`);

  const db = supabaseAdmin();
  const { data: mb, error } = await db.from('mailboxes')
    .upsert({ email, display_name: email, connected_by: m.user.id }, { onConflict: 'email', ignoreDuplicates: false })
    .select().single();
  if (error || !mb) return NextResponse.redirect(`${app}/settings?error=save_failed`);
  const { error: tokenError } = await db.from('mailbox_tokens').upsert({
    mailbox_id: mb.id, refresh_token: tokens.refresh_token, updated_at: new Date().toISOString()
  });
  if (tokenError) return NextResponse.redirect(`${app}/settings?error=save_failed`);

  // The next scheduled or manually requested tick imports the mailbox. Do not
  // perform a second, unleased import inside the OAuth callback.

  const res = NextResponse.redirect(`${app}/settings?connected=${encodeURIComponent(email)}`);
  res.cookies.delete('g_state');
  return res;
}
