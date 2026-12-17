import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { gmailFor } from '@/lib/gmail';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

// GET /api/attachments?m=<message row id>&a=<gmail attachment id>
export async function GET(req: Request) {
  if (!(await requireMember())) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const u = new URL(req.url);
  const mid = u.searchParams.get('m'), aid = u.searchParams.get('a');
  const db = supabaseAdmin();
  const { data: msg } = await db.from('messages').select('gmail_message_id, attachments, threads(mailbox_id)').eq('id', mid).single();
  const meta = (msg?.attachments || []).find((x: any) => x.id === aid);
  if (!msg || !meta) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const gmail = await gmailFor((msg as any).threads.mailbox_id);
  const r = await gmail.users.messages.attachments.get({ userId: 'me', messageId: msg.gmail_message_id!, id: aid! });
  const buf = Buffer.from((r.data.data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return new NextResponse(buf, {
    headers: {
      'Content-Type': meta.type || 'application/octet-stream',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      'Cache-Control': 'private, max-age=3600'
    }
  });
}
