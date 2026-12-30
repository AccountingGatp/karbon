import { NextResponse } from 'next/server';
import { requireMember, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase/server';
export async function DELETE(req: Request) {
  const member=await requireMember();
  if (!member || !isAdmin(member.profile)) return NextResponse.json({error:'Forbidden'},{status:403});
  const id = new URL(req.url).searchParams.get('id');
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({error:'Invalid project'},{status:400});
  const {error}=await supabaseAdmin().from('clients').update({work_project_hidden:true}).eq('id',id).select('id').single();
  if (error) return NextResponse.json({error:'Could not remove project'},{status:400});
  return NextResponse.json({ok:true});
}
