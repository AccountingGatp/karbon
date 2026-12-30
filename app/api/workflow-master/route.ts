import { NextResponse } from 'next/server';
import { requireMember, isAdmin } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase/server';
import { fetchMasterSnapshot } from '@/lib/workflow-master';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
async function sync() {
  const token = process.env.KAARBON_MASTER_SYNC_TOKEN;
  if (!token) return NextResponse.json({error:'Workflow integration is not configured'}, {status:503});
  try {
    const snapshot = await fetchMasterSnapshot(token);
    const { data, error } = await supabaseAdmin().rpc('sync_workflow_master', {snapshot});
    if (error) { console.error('Workflow master sync database error',error.code,error.message); throw new Error('Sync transaction failed'); }
    return NextResponse.json(data);
  } catch (e) {
    console.error('Workflow master sync failed',e instanceof Error?e.message:'Unknown error');
    return NextResponse.json({error:'Workflow sync failed; existing work has been preserved.'},{status:502});
  }
}
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== 'Bearer '+process.env.CRON_SECRET) return NextResponse.json({error:'Unauthorized'},{status:401});
  return sync();
}
export async function POST() {
  const member=await requireMember();
  if (!member || !isAdmin(member.profile)) return NextResponse.json({error:'Forbidden'},{status:403});
  return sync();
}
