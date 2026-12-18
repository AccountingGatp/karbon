import { NextResponse } from 'next/server';
import { requireMember } from '@/lib/auth';
import { composeEmail, createRequest, createSeries, errorReply } from '@/lib/outbox';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// New email, document request, or monthly repeating request.
// body: { kind: 'email'|'request'|'series', from, to, cc, subject, body | message, clientId, at?,
//         items, due, reminderMode, reminderEvery, reminderNote, maxReminders, stopOnReply, followUp,
//         groupId, day, time, dueDays, sendFirstNow }
export async function POST(req: Request) {
  const m = await requireMember();
  if (!m) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  let b: any;
  try { b = await req.json(); } catch { return NextResponse.json({ error: 'Bad request' }, { status: 400 }); }
  const at = b.at ? new Date(b.at) : null;
  const common = {
    userId: m.user.id, from: b.from, to: b.to, cc: b.cc || [], subject: String(b.subject || ''), clientId: b.clientId || null, at
  };
  try {
    if (b.kind === 'series') {
      const r = await createSeries({ ...common, body: '', at: null, message: String(b.message || ''), items: b.items || [],
        reminderMode: b.reminderMode, reminderEvery: b.reminderEvery, reminderNote: b.reminderNote, maxReminders: b.maxReminders,
        stopOnReply: b.stopOnReply, followUp: b.followUp || null, groupId: b.groupId || null, day: b.day, time: b.time, dueDays: b.dueDays,
        sendFirstNow: !!b.sendFirstNow, name: b.name });
      return NextResponse.json(r);
    }
    if (b.kind === 'request') {
      const r = await createRequest({ ...common, body: '', message: String(b.message || ''), items: b.items || [], due: b.due || null,
        reminderMode: b.reminderMode, reminderEvery: b.reminderEvery, reminderNote: b.reminderNote, maxReminders: b.maxReminders,
        stopOnReply: b.stopOnReply, followUp: b.followUp || null });
      return NextResponse.json(r);
    }
    return NextResponse.json(await composeEmail({ ...common, body: String(b.body || '') }));
  } catch (e) {
    const r = errorReply(e);
    if (r.status === 500) console.error('compose failed', (e as any)?.message);
    return NextResponse.json({ error: r.error }, { status: r.status });
  }
}
