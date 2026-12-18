'use client';
import Link from 'next/link';
import { useApp } from '@/components/Shell';
import { Ic } from '@/components/icons';
import { APP_NAME } from '@/lib/brand';

// A plain-language guide anyone on the team can follow.
const TOPICS: { icon: string; title: string; steps: string[] }[] = [
  { icon: 'inbox', title: 'Read and sort mail', steps: [
    'Open Triage. New mail is at the top.',
    'Click an email to read it. The client it belongs to shows as a blue tag.',
    'Done with it? Click Clear (or press e). It moves out of Triage but is never deleted.',
    'Not now? Click the clock to snooze it, and it comes back later.'
  ] },
  { icon: 'reply', title: 'Reply to a client', steps: [
    'Open the email and click Reply (or press r).',
    'From: pick which email ID it goes out from, accounting@ or your own.',
    'Write your answer and click Send. Or click Send later and pick a time.',
    'If you reply from your own ID, accounting@ is copied in, so the client\u2019s answer comes back here.'
  ] },
  { icon: 'user', title: 'Give an email to a teammate', steps: [
    'Open the email and click the person icon at the top.',
    'Pick the teammate. They see it in Assigned to me and get a notice straight away.'
  ] },
  { icon: 'mail', title: 'Write a new email', steps: [
    'Click New email (top right) or press c.',
    'Pick the client: their email fills in by itself.',
    'Write the subject and message. Use + Client name and the other buttons to fill in details automatically.',
    'Click Send, or Send later and pick a time. It goes out by itself.'
  ] },
  { icon: 'check', title: 'Ask a client for documents', steps: [
    'Click Requests, then Ask a client for documents (or New request).',
    'Pick the client, tap a template (GST, TDS, ITR\u2026) or type the documents you need.',
    'Pick when you need them (In 1 week, for example) and click Send request.',
    'Kaarbon reminds the client for you and stops as soon as they reply.'
  ] },
  { icon: 'clip', title: 'When the client sends documents', steps: [
    'Their reply comes back into the same email in Triage, and it is given to you.',
    'Under their reply, tick the documents that arrived and click Mark as received.',
    'Everything ticked? The request is complete and reminders stop.',
    'Something still missing? Click Keep reminding them, and Kaarbon chases just the rest.'
  ] },
  { icon: 'cal', title: 'Every month (GST, bookkeeping\u2026)', steps: [
    'In Request documents, tick Send this every month and pick the day.',
    'Choose one client or Everyone in a client group.',
    'Each month Kaarbon sends it by itself, with the right month in the subject.',
    'Pause or delete it any time in Requests \u2192 Monthly.'
  ] },
  { icon: 'book', title: 'Save your own templates', steps: [
    'Write an email or request the way you like it.',
    'Click Save as template at the bottom of the window. The whole team can use it.',
    'Find, rename or delete templates in Requests \u2192 Templates.'
  ] },
  { icon: 'bell', title: 'If something goes wrong', steps: [
    'If an email could not be sent, it says Not sent with the reason. Nothing is sent twice.',
    'Look in Requests \u2192 Problems and click Try again.',
    'If it says an email ID needs reconnecting, ask your admin to reconnect it in Settings \u2192 Mailboxes.'
  ] }
];

const KEYS: [string, string][] = [['c', 'New email'], ['r', 'Reply'], ['e', 'Clear'], ['j / k', 'Next / previous email'], ['Ctrl K', 'Search'], ['Esc', 'Close a window']];

export default function Help() {
  const { compose } = useApp();
  return (
    <div className="help">
      <div className="help-head">
        <div>
          <h2>How to use {APP_NAME}</h2>
          <p className="mu">Short steps for everyday work. No training needed.</p>
        </div>
        <div className="rq-btns">
          <button onClick={() => compose({ kind: 'email' })}><Ic k="mail" />New email</button>
          <button className="pri" onClick={() => compose({ kind: 'request' })}><Ic k="check" />Ask for documents</button>
        </div>
      </div>
      <div className="help-grid">
        {TOPICS.map(t => (
          <section key={t.title} className="help-card">
            <h3><span className="hic"><Ic k={t.icon} /></span>{t.title}</h3>
            <ol>{t.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          </section>
        ))}
        <section className="help-card">
          <h3><span className="hic"><Ic k="spark" /></span>Keyboard shortcuts</h3>
          <dl className="keys">{KEYS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
        </section>
      </div>
      <p className="mu sm" style={{ marginTop: 18 }}>Still stuck? Ask your admin, or see <Link href="/settings">Settings</Link> for mailboxes and the team.</p>
    </div>
  );
}
