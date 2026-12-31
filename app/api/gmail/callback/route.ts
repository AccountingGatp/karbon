import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { requireMember, isAdmin } from '@/lib/auth';
import { oauthClient, readMailboxCredential, validateMailboxRefreshToken } from '@/lib/gmail';
import { safeGoogleAuthCode } from '@/lib/sync-engine';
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

  const fail = (stage: 'oauth_exchange_failed' | 'refresh_validation_failed', e: unknown) => {
    const code = safeGoogleAuthCode(e);
    console.warn('gmail reconnect failed', JSON.stringify({ stage, code }));
    const response = NextResponse.redirect(`${app}/settings?error=${stage}&google_error=${encodeURIComponent(code)}`);
    response.cookies.delete('g_state');
    return response;
  };
  const o = oauthClient();
  let tokens;
  try { ({ tokens } = await o.getToken(code)); }
  catch (e) { return fail('oauth_exchange_failed', e); }
  if (!tokens.refresh_token) return NextResponse.redirect(`${app}/settings?error=no_refresh_token`);

  // Do not replace any saved credential unless refreshing the new one really
  // works and Gmail identifies the mailbox. Existing messages remain untouched.
  let email: string;
  try { email = await validateMailboxRefreshToken(tokens.refresh_token); }
  catch (e) { return fail('refresh_validation_failed', e); }
  if (!mailboxAllowed(email)) return NextResponse.redirect(`${app}/settings?error=wrong_domain`);

  const db = supabaseAdmin();
  const { data: existing, error: lookupError } = await db.from('mailboxes').select('id').eq('email', email).maybeSingle();
  if (lookupError) return NextResponse.redirect(`${app}/settings?error=save_failed`);
  let mb = existing;
  if (!mb) {
    const { data, error } = await db.from('mailboxes')
      .upsert({ email, display_name: email, connected_by: m.user.id }, { onConflict: 'email', ignoreDuplicates: false })
      .select('id').single();
    if (error || !data) return NextResponse.redirect(`${app}/settings?error=save_failed`);
    mb = data;
  }
  const { error: tokenError } = await db.from('mailbox_tokens').upsert({
    mailbox_id: mb.id, refresh_token: tokens.refresh_token, updated_at: new Date().toISOString()
  }, { onConflict: 'mailbox_id' });
  if (tokenError) return NextResponse.redirect(`${app}/settings?error=save_failed`);

  // Confirm the token that was refreshed successfully is exactly what the
  // background worker will read. Do not print either credential.
  let saved;
  try { saved = await readMailboxCredential(mb.id, db); }
  catch { return NextResponse.redirect(`${app}/settings?error=save_failed`); }
  if (!saved || saved.refresh_token !== tokens.refresh_token) {
    console.warn('gmail reconnect save verification failed');
    return NextResponse.redirect(`${app}/settings?error=save_failed`);
  }
  // The next leased sync notices the new token revision, clears only stale
  // backoff and continues its existing history and pending jobs.
  console.info('gmail reconnect verified', JSON.stringify({ refresh: 'ok', revision: saved.updated_at }));

  const res = NextResponse.redirect(`${app}/settings?connected=${encodeURIComponent(email)}`);
  res.cookies.delete('g_state');
  return res;
}
