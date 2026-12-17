// Forwarded mail: when a teammate (nikhar@firm) forwards a client's email to a
// shared mailbox (accounting@firm), the real sender is the client inside the
// forwarded text, not the teammate. These helpers find that original sender.
// Kept free of imports so tests and the database backfill can share the rules.

const EMAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

export type Forwarded = { email: string; name: string };

// Does this message look like a forward (subject or body marker)?
export function looksForwarded(subject?: string | null, text?: string | null): boolean {
  if (/^\s*((re|aw):\s*)*(fwd?|fw|tr|wg):/i.test(subject || '')) return true;
  return /-{2,}\s*(forwarded message|original message)\s*-{2,}|^\s*begin forwarded message:/im.test(text || '');
}

// Splits a "From:" header value into name and address. Handles
// "Name <a@b.com>", "Name [mailto:a@b.com]", "\"Name\" a@b.com" and "a@b.com".
export function parseFromValue(v: string): Forwarded | null {
  const m = EMAIL.exec(v);
  if (!m) return null;
  const email = m[0].toLowerCase().replace(/[.'-]+$/, '');
  let name = v.replace(/<[^>]*>|\[mailto:[^\]]*\]|\(mailto:[^)]*\)/gi, ' ').replace(EMAIL, ' ')
    .replace(/[*"'<>\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name || /^(mailto:)?$/i.test(name)) name = email;
  return { email, name };
}

// The first quoted "From:" line whose address is outside the firm.
// internal: the firm's own domains (and mailbox domains), lower case.
export function forwardedSender(text: string | null | undefined, internal: string[]): Forwarded | null {
  if (!text) return null;
  const own = new Set(internal.map(d => d.toLowerCase().replace(/^@/, '')).filter(Boolean));
  const re = /^[ \t>*]*From:[ \t*]*(.+)$/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const f = parseFromValue(m[1]);
    if (!f) continue;
    const d = f.email.split('@')[1] || '';
    if (!own.has(d)) return f;
  }
  return null;
}

// Forwarded by a teammate? Then return the original sender, else null.
export function forwardedFromClient(o: { fromEmail?: string | null; subject?: string | null; text?: string | null; internal: string[] }): Forwarded | null {
  const d = (o.fromEmail || '').toLowerCase().split('@')[1] || '';
  const own = o.internal.map(x => x.toLowerCase().replace(/^@/, ''));
  if (!d || !own.includes(d)) return null;          // a client forwarding their own vendor's mail stays the client's
  if (!looksForwarded(o.subject, o.text)) return null;
  return forwardedSender(o.text, own);
}

// People we write back to when replying: the client of a forwarded email first.
export function replyTargets(last: { from_email?: string | null; from_name?: string | null; fwd_from_email?: string | null; fwd_from_name?: string | null } | null | undefined) {
  if (!last) return [] as { email: string; label: string; via?: boolean }[];
  const out: { email: string; label: string; via?: boolean }[] = [];
  if (last.fwd_from_email) out.push({ email: last.fwd_from_email, label: last.fwd_from_name || last.fwd_from_email });
  if (last.from_email) out.push({ email: last.from_email, label: last.from_name || last.from_email, via: !!last.fwd_from_email });
  return out;
}
