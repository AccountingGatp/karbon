import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  if (!await requireMember()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  const { data, error } = await supabaseAdmin().from('app_settings').select('value')
    .eq('key', 'work_templates:legacy_karbon_v1').maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not load archived templates' }, { status: 503, headers });
  try {
    const records: unknown = JSON.parse(data?.value || '[]');
    if (!Array.isArray(records)) throw new Error('Invalid template catalog');
    const templates = records.filter(t => t && typeof t.id === 'string' && /^[A-Za-z0-9_-]+$/.test(t.id)
      && typeof t.name === 'string' && t.name.trim())
      .map(t => ({ id: 'legacy:' + t.id, name: t.name, description: typeof t.description === 'string' ? t.description : '' }));
    return NextResponse.json({ templates }, { headers });
  } catch {
    return NextResponse.json({ error: 'Could not read archived templates' }, { status: 503, headers });
  }
}
