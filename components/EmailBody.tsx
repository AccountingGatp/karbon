'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cleanCid, linkify, prepareEmail, usedCids } from '@/lib/email-html';

// One email, shown as its sender designed it. The frame has no scripts, forms or navigation:
// links open in a new tab. It grows to the email's height, and a design that is wider than
// the pane is scaled down to fit.
export default function EmailBody({ m, forwarded, plain }: { m: any; forwarded: boolean; plain: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const [showQuoted, setShowQuoted] = useState(false);
  const html: string = plain ? '' : m.body_html || '';

  // Images stored inside the email (often the logo or signature). Emails imported before
  // this version need one lookup in Gmail to find them.
  const cids = useMemo(() => usedCids(html), [html]);
  const known = cids.every(c => (m.attachments || []).some((a: any) => a.cid && cleanCid(a.cid) === c));
  const [ready, setReady] = useState(known);
  useEffect(() => {
    if (known) { setReady(true); return; }
    let alive = true;
    fetch(`/api/attachments?m=${m.id}`, { method: 'POST' }).catch(() => null).then(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, [known, m.id]);

  const mail = useMemo(() => {
    if (!html) return null;
    try {
      return prepareEmail(html, {
        origin: window.location.origin, collapse: !forwarded, showQuoted,
        // Until the lookup is done, a transparent pixel instead of a broken image.
        cidUrl: cid => (ready ? `${window.location.origin}/api/attachments?m=${m.id}&cid=${encodeURIComponent(cid)}` : 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==')
      });
    } catch { return null; }   // unreadable HTML: show the text instead
  }, [html, forwarded, showQuoted, ready, m.id]);

  const watch = useRef<ResizeObserver | null>(null);
  const timers = useRef<any[]>([]);
  const fit = useCallback(() => {
    const f = frame.current, box = f?.contentDocument?.getElementById('kb-fit');
    if (!f || !box) return;
    const room = f.clientWidth;
    if (!room) return;
    box.style.setProperty('zoom', '1');
    box.style.padding = '';
    // Large photos in ordinary emails: never wider than the pane.
    box.querySelectorAll('img').forEach((i: any) => {
      if (!i.closest('table') && i.getBoundingClientRect().width > room - 36) { i.style.maxWidth = '100%'; i.style.height = 'auto'; }
    });
    if (box.scrollWidth > room + 1) box.style.padding = '0';   // a full-width design: edge to edge
    const wide = box.scrollWidth;
    const zoom = wide > room + 1 ? Math.max(0.5, room / wide) : 1;
    box.style.setProperty('zoom', String(zoom));
    box.style.overflowX = wide * zoom > room + 2 ? 'auto' : '';
    setHeight(Math.max(40, Math.ceil(box.getBoundingClientRect().height)));
  }, []);
  const onLoad = useCallback(() => {
    fit();
    watch.current?.disconnect();
    timers.current.forEach(clearTimeout);
    const box = frame.current?.contentDocument?.getElementById('kb-fit');
    if (box && typeof ResizeObserver !== 'undefined') {
      let raf = 0, last = '';
      watch.current = new ResizeObserver(() => {   // images arriving, or the pane changing width
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const r = box.getBoundingClientRect(), now = `${frame.current?.clientWidth}:${Math.round(r.height)}`;
          if (now === last) return;
          fit();
          last = `${frame.current?.clientWidth}:${Math.round(box.getBoundingClientRect().height)}`;
        });
      });
      watch.current.observe(box);
      if (frame.current) watch.current.observe(frame.current);
    }
    timers.current = [400, 1500, 4000].map(ms => setTimeout(fit, ms));
  }, [fit]);
  useEffect(() => () => { watch.current?.disconnect(); timers.current.forEach(clearTimeout); }, []);

  if (!mail) {
    return <div className="mbd">{linkify(m.body_text).map((p, i) => (p.href ? <a key={i} href={p.href} target="_blank" rel="noopener noreferrer">{p.text}</a> : p.text))}</div>;
  }
  return (
    <div className="embody">
      <iframe ref={frame} className="emframe" title="Email" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer" srcDoc={mail.srcDoc} onLoad={onLoad} style={{ height }} />
      {mail.quoted && <button type="button" className="emquote" onClick={() => setShowQuoted(x => !x)} aria-expanded={showQuoted} title={showQuoted ? 'Hide earlier emails' : 'Show earlier emails'}>
        <span aria-hidden="true">•••</span>{showQuoted ? 'Hide earlier emails' : 'Show earlier emails'}</button>}
    </div>
  );
}
