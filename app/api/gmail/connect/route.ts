import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { requireMember, isAdmin } from '@/lib/auth';
import { GMAIL_SCOPES, oauthClient } from '@/lib/gmail';
import { mailboxDomains } from '@/lib/domains';

export const dynamic = 'force-dynamic';

// Starts Google consent for connecting a Gmail mailbox (admins and partners only).
export async function GET() {
  const m = await requireMember();
  if (!m) return NextResponse.redirect(`${process.env.APP_URL}/login`);
  if (!isAdmin(m.profile)) return NextResponse.redirect(`${process.env.APP_URL}/settings?error=not_allowed`);
  const state = randomUUID();
  const url = oauthClient().generateAuthUrl({
    access_type: 'offline', prompt: 'consent', scope: GMAIL_SCOPES, state, include_granted_scopes: true,
    // Limit Google's account picker to the firm's domain unless other mailbox domains are allowed.
    ...(mailboxDomains().length <= 1 && process.env.ALLOWED_DOMAIN ? { hd: process.env.ALLOWED_DOMAIN } : {})
  });
  const res = NextResponse.redirect(url);
  res.cookies.set('g_state', state, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600, path: '/' });
  return res;
}
