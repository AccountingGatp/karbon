// Gmail snippets contain HTML entities such as &#39; and &amp;.
export function decodeEntities(s: string | null | undefined): string {
  return (s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

// Notification-style mail (newsletters, alerts, no-reply senders) gets the FYI label.
export function looksAutomated(fromEmail: string, headers: { listUnsubscribe?: string; precedence?: string; autoSubmitted?: string }) {
  const local = (fromEmail || '').split('@')[0];
  return Boolean(headers.listUnsubscribe) ||
    /^(bulk|list|junk)$/i.test(headers.precedence || '') ||
    (!!headers.autoSubmitted && !/^no$/i.test(headers.autoSubmitted)) ||
    /^(no-?reply|do-?not-?reply|notifications?|alerts?|mailer-daemon|bounces?|news(letter)?|updates?|marketing)([+._-]|$)/i.test(local);
}
