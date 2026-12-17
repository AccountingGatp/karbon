import { supabaseAdmin, supabaseServer } from './supabase/server';

// Returns the signed-in team member, or null.
export async function requireMember() {
  const { data: { user } } = await supabaseServer().auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabaseAdmin().from('profiles').select('*').eq('id', user.id).maybeSingle();
  return profile ? { user, profile } : null;
}

export const isAdmin = (p: any) => p && (p.role === 'admin' || p.role === 'partner');
