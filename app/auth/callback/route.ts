import { NextResponse } from 'next/server';
import { supabaseAdmin, supabaseServer } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// Supabase sends people here after "Sign in with Google".
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  if (!code) return NextResponse.redirect(`${url.origin}/login?error=missing_code`);
  const sb = supabaseServer();
  const { error } = await sb.auth.exchangeCodeForSession(code);
  if (error) return NextResponse.redirect(`${url.origin}/login?error=sign_in_failed`);
  const { data: { user } } = await sb.auth.getUser();
  const { data: p } = await supabaseAdmin().from('profiles').select('id').eq('id', user?.id).maybeSingle();
  if (!p) {
    await sb.auth.signOut();
    return NextResponse.redirect(`${url.origin}/login?error=not_in_team`);
  }
  return NextResponse.redirect(`${url.origin}/triage`);
}
