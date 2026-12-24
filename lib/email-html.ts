// Shows an email the way its sender designed it (logos, images, tables, buttons, links),
// safely. prepareEmail runs in the browser. Two layers protect the app:
//   1. everything active is removed here (scripts, forms, frames, event handlers, unsafe links);
//   2. the result is shown in a sandboxed frame that cannot run scripts, with a strict
//      content policy (see components/EmailBody.tsx).

export const cleanCid = (s: string | null | undefined) => {
  let v = (s || '').trim().replace(/^cid:/i, '');
  try { v = decodeURIComponent(v); } catch { /* keep as written */ }
  return v.replace(/^<|>$/g, '').trim();
};

// Links people may follow from an email. Anything else (javascript:, data:, file: ...) is dropped.
export function safeLink(href: string | null | undefined): string | null {
  const v = (href || '').replace(/[\u0000-\u0020\u00a0]+/g, ' ').trim();
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  if (/^\/\/[^/]/.test(v)) return 'https:' + v;
  if (/^www\.[^\s]+\.[^\s]+/i.test(v)) return 'https://' + v;
  return null;
}

// Images: secure web images, images inside the email (cid:) and embedded data images.
export function safeImage(src: string | null | undefined, cidUrl: (cid: string) => string): string | null {
  const v = (src || '').trim();
  if (/^cid:/i.test(v)) return cidUrl(cleanCid(v));
  if (/^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml)[;,]/i.test(v)) return v;
  if (/^\/\/[^/]/.test(v)) return 'https:' + v;
  if (/^https?:\/\//i.test(v)) return v.replace(/^http:/i, 'https:');
  return null;
}

export const usedCids = (html: string | null | undefined): string[] =>
  Array.from(new Set(Array.from((html || '').matchAll(/cid:([^"'\s)>&]+)/gi)).map(m => cleanCid(m[1])).filter(Boolean)));

// Plain-text emails: split into text and links.
export type Piece = { text: string; href?: string };
export function linkify(text: string | null | undefined): Piece[] {
  const src = text || '', out: Piece[] = [];
  const re = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+\.[^\s<>"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
  let at = 0;
  for (const m of src.matchAll(re)) {
    let hit = m[0].replace(/[.,;:!?'\]]+$/, '');
    while (hit.endsWith(')') && (hit.match(/\)/g) || []).length > (hit.match(/\(/g) || []).length) hit = hit.slice(0, -1).replace(/[.,;:!?'\]]+$/, '');
    const i = m.index!;
    if (i > at) out.push({ text: src.slice(at, i) });
    out.push({ text: hit, href: /^https?:/i.test(hit) ? hit : /^www\./i.test(hit) ? 'https://' + hit : 'mailto:' + hit });
    at = i + hit.length;
  }
  if (at < src.length) out.push({ text: src.slice(at) });
  return out;
}

const DROP = 'script,noscript,iframe,frame,frameset,object,embed,applet,meta,base,link,title,audio,video,source,track,template,dialog,portal';
const UNWRAP = 'form,fieldset';
const CONTROLS = 'input,textarea,select,button';
const OWN = `
html,body{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important}
html{background:#fff;overflow:hidden!important}
body{margin:0;padding:0;color:#1f2937;font:15px/1.6 Arial,Helvetica,sans-serif;word-wrap:break-word;overflow-wrap:break-word}
#kb-fit{display:flow-root;padding:16px 18px;box-sizing:border-box}
#kb-fit pre{white-space:pre-wrap}
a{color:#1d4ed8}
.kb-quoted{display:none!important}`;

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export type Prepared = { srcDoc: string; quoted: boolean };
export function prepareEmail(html: string, o: { origin: string; cidUrl: (cid: string) => string; collapse: boolean; showQuoted: boolean }): Prepared {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll(DROP).forEach(e => e.remove());
  doc.querySelectorAll(UNWRAP).forEach(e => e.replaceWith(...Array.from(e.childNodes)));
  doc.querySelectorAll(CONTROLS).forEach(e => { if (e.tagName === 'BUTTON') e.replaceWith(...Array.from(e.childNodes)); else e.remove(); });

  const fixCss = (css: string) => css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (_, _q, u) => {
    const s = safeImage(u, o.cidUrl);
    return s ? `url("${s.replace(/["\\\n]/g, '')}")` : 'none';
  });
  doc.querySelectorAll('style').forEach(e => { e.textContent = fixCss(e.textContent || '').replace(/</g, ''); });   // CSS never needs "<"; it could end the style early

  doc.querySelectorAll('*').forEach(e => {
    for (const a of Array.from(e.attributes)) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || ['srcdoc', 'formaction', 'action', 'ping', 'srcset', 'imagesrcset', 'autofocus', 'contenteditable', 'target', 'download'].includes(n)) e.removeAttribute(a.name);
      else if (n === 'style') e.setAttribute('style', fixCss(a.value));
      else if (n === 'background') { const s = safeImage(a.value, o.cidUrl); if (s) e.setAttribute('background', s); else e.removeAttribute(a.name); }
      else if (n === 'href' || n === 'xlink:href') {
        const s = /^(a|area)$/i.test(e.tagName) ? safeLink(a.value) : null;
        if (s) e.setAttribute(a.name, s); else e.removeAttribute(a.name);
      }
      else if (n === 'src' && !/^img$/i.test(e.tagName)) e.removeAttribute(a.name);
    }
    if (/^(a|area)$/i.test(e.tagName) && e.hasAttribute('href')) { e.setAttribute('target', '_blank'); e.setAttribute('rel', 'noopener noreferrer'); }
  });

  doc.querySelectorAll('img').forEach(e => {
    const w = parseFloat(e.getAttribute('width') || e.style.width || ''), h = parseFloat(e.getAttribute('height') || e.style.height || '');
    if (w <= 1 && h <= 1) { e.remove(); return; }   // invisible "was it opened?" pixels
    const s = safeImage(e.getAttribute('src'), o.cidUrl);
    if (s) e.setAttribute('src', s); else e.removeAttribute('src');
    e.setAttribute('referrerpolicy', 'no-referrer');
  });

  const quoted = o.collapse && markQuoted(doc, !o.showQuoted);
  const css = Array.from(doc.head.querySelectorAll('style')).map(e => e.outerHTML).join('');
  const attrs = Array.from(doc.body.attributes).map(a => ` ${a.name}="${escapeAttr(a.value)}"`).join('');
  const policy = `default-src 'none'; img-src https: data: ${o.origin}; style-src 'unsafe-inline'; font-src https: data:; form-action 'none'; base-uri 'none'`;
  return {
    quoted,
    srcDoc: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>${OWN}</style>${css}</head><body${attrs}><div id="kb-fit">${doc.body.innerHTML}</div></body></html>`
  };
}

// Earlier emails repeated at the end of a reply. Only when there is a reply above them and
// nothing below, and never for a forwarded email (there the quoted part is the content).
function markQuoted(doc: Document, hide: boolean): boolean {
  const words = (s: string | null | undefined) => (s || '').replace(/[\s\u00a0\u200b]+/g, ' ').trim();
  let start: Element | null = doc.querySelector('.gmail_quote_container,.gmail_quote,#appendonsend,#divRplyFwdMsg,.yahoo_quoted,blockquote[type="cite"],.moz-cite-prefix');
  if (!start) {   // Outlook for Windows: a line, then From / Sent / To / Subject
    start = Array.from(doc.querySelectorAll('div[style*="border-top"]')).find(e => /^From:.{1,300}(Sent|Date):/i.test(words(e.textContent).slice(0, 400))) || null;
  }
  if (!start || /^[-\s]*(Forwarded message|Begin forwarded message|Original Message)/i.test(words(start.textContent))) return false;
  const range = doc.createRange();
  range.setStart(doc.body, 0); range.setEndBefore(start);
  const before = range.cloneContents();
  if (!words(before.textContent) && !before.querySelector('img')) return false;

  // The quote and everything after it, at each level up to the body.
  const outlook = !start.matches('.gmail_quote_container,.gmail_quote,.yahoo_quoted,blockquote');
  const parts: Element[] = [start];
  if (outlook) {
    for (let level: Element | null = start; level && level !== doc.body; level = level.parentElement) {
      for (let n = level.nextSibling; n;) {
        const next: ChildNode | null = n.nextSibling;
        if (n.nodeType === 3 && words(n.textContent)) { const s = doc.createElement('span'); n.replaceWith(s); s.append(n); parts.push(s); }
        else if (n.nodeType === 1) parts.push(n as Element);
        n = next;
      }
    }
  } else {
    range.setStartAfter(start); range.setEnd(doc.body, doc.body.childNodes.length);
    if (words(range.cloneContents().textContent)) return false;   // something written below: keep all of it visible
  }
  if (hide) parts.forEach(e => e.classList.add('kb-quoted'));
  return true;
}
