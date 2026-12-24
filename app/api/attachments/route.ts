import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { gmailFor, walk } from '@/lib/gmail';
import { cleanCid } from '@/lib/email-html';
import { addInlineImages, attachmentHeaders } from '@/lib/attachments';
import { errorStatus } from '@/lib/sync-engine';
import { supabaseAdmin } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

async function find(mid: string | null) {
  if (!mid || !/^[0-9a-f-]{36}$/i.test(mid)) return null;
  const { data } = await supabaseAdmin().from('messages')
    .select('id, gmail_message_id, attachments, from_email, to_emails, cc_emails, threads(mailbox_id)').eq('id', mid).maybeSingle();
  return data?.gmail_message_id ? (data as any) : null;
}

// The email is normally in its conversation's own mailbox. A reply that came to another
// connected mailbox is shown on the same conversation, so try those it was addressed to too.
async function fromGmail<T>(msg: any, work: (gmail: any) => Promise<T>): Promise<T> {
  const { data: boxes } = await supabaseAdmin().from('mailboxes').select('id, email');
  const people = new Set([msg.from_email, ...(msg.to_emails || []), ...(msg.cc_emails || [])].map((x: any) => String(x || '').toLowerCase()));
  const own = msg.threads?.mailbox_id;
  const ids = [own, ...(boxes || []).filter((b: any) => b.id !== own && people.has(String(b.email).toLowerCase())).map((b: any) => b.id)].filter(Boolean);
  let last: any = new Error('Not found');
  for (const id of ids) {
    try { return await work(await gmailFor(id)); }
    catch (e: any) { last = e; if (![400, 404].includes(errorStatus(e))) throw e; }
  }
  throw last;
}

// GET /api/attachments?m=<message row id>&a=<gmail attachment id>   a file
// GET /api/attachments?m=<message row id>&cid=<content id>          an image inside the email
export async function GET(req: Request) {
  if (!(await requireMember())) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const u = new URL(req.url);
  const aid = u.searchParams.get('a'), cid = u.searchParams.get('cid');
  const msg = await find(u.searchParams.get('m'));
  const meta = (msg?.attachments || []).find((x: any) => (aid ? x.id === aid : cid && x.cid && cleanCid(x.cid) === cid));
  if (!msg || !meta) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  try {
    const r = await fromGmail(msg, g => g.users.messages.attachments.get({ userId: 'me', messageId: msg.gmail_message_id, id: meta.id }));
    const buf = Buffer.from(((r as any).data.data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    return new NextResponse(buf, { headers: attachmentHeaders(meta) });
  } catch (e: any) {
    console.error('attachment failed', e?.message);
    return NextResponse.json({ error: 'Could not get this file from Gmail. Please try again.' }, { status: 502 });
  }
}

// POST /api/attachments?m=<message row id>: find the images inside an email that was imported
// before Kaarbon kept track of them, and remember them. One Gmail request per email, once.
export async function POST(req: Request) {
  if (!(await requireMember())) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const msg = await find(new URL(req.url).searchParams.get('m'));
  if (!msg) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if ((msg.attachments || []).some((a: any) => a.cid)) return NextResponse.json({ ok: true });
  try {
    const r = await fromGmail(msg, g => g.users.messages.get({ userId: 'me', id: msg.gmail_message_id, format: 'full' }));
    const next = addInlineImages(msg.attachments || [], walk((r as any).data.payload).att);
    if (next.some((a: any) => a.cid)) {
      const { error } = await supabaseAdmin().from('messages').update({ attachments: next }).eq('id', msg.id);
      if (error) throw error;
    }
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    console.error('inline images failed', e?.message);
    return NextResponse.json({ error: 'Could not load the images in this email.' }, { status: 502 });
  }
}
