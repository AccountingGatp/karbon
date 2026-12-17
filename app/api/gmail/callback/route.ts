import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { google } from 'googleapis';
import { requireMember, isAdmin } from '@/lib/auth';
import { oauthClient } from '@/lib/gmail';
import { supabaseAdmin } from '@/lib/supabase/server';
import { syncMailbox } from '@/lib/sync';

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
  const { tokens } = await o.getToken(code);
  if (!tokens.refresh_token) return NextResponse.redirect(`${app}/settings?error=no_refresh_token`);
  o.setCredentials(tokens);
  const profile = await google.gmail({ version: 'v1', auth: o }).users.getProfile({ userId: 'me' });
  const email = (profile.data.emailAddress || '').toLowerCase();
  const dom = (process.env.ALLOWED_DOMAIN || '').toLowerCase();
  if (dom && !email.endsWith('@' + dom)) return NextResponse.redirect(`${app}/settings?error=wrong_domain`);

  const db = supabaseAdmin();
  const { data: mb, error } = await db.from('mailboxes')
    .upsert({ email, display_name: email, connected_by: m.user.id }, { onConflict: 'email', ignoreDuplicates: false })
    .select().single();
  if (error || !mb) return NextResponse.redirect(`${app}/settings?error=save_failed`);
  await db.from('mailbox_tokens').upsert({ mailbox_id: mb.id, refresh_token: tokens.refresh_token, updated_at: new Date().toISOString() });

  try { await syncMailbox(mb); }
  catch (e: any) { await db.from('mailboxes').update({ last_error: String(e?.message || e).slice(0, 500) }).eq('id', mb.id); }

  const res = NextResponse.redirect(`${app}/settings?connected=${encodeURIComponent(email)}`);
  res.cookies.delete('g_state');
  return res;
}
