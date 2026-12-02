import DOMPurify from 'dompurify';

// Email HTML comes from anyone. It is cleaned with DOMPurify, then shown in a
// sandboxed frame that cannot run scripts, with a Content-Security-Policy that
// lets nothing load except pictures carried inside the message, and remote
// pictures only after the person asks for them (they tell the sender the mail
// was opened, and from where).

const REMOTE = /^(https?:)?\/\//i;
const CSS_URL = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

export interface CleanMail {
  /** A full document for the frame's srcdoc. */
  document: string;
  /** Remote pictures held back. */
  blockedImages: number;
}

function cleanCss(css: string, allowRemote: boolean, count: () => void) {
  return css.replace(CSS_URL, (whole, _quote: string, url: string) => {
    if (/^data:image\//i.test(url) || (allowRemote && REMOTE.test(url))) return whole;
    if (REMOTE.test(url)) count();
    return 'none';
  });
}

/** Cleans an email's HTML and wraps it in a locked-down document. */
export function cleanMailHtml(html: string, { allowRemote = false } = {}): CleanMail {
  let blocked = 0;
  const count = () => {
    blocked += 1;
  };
  const purify = DOMPurify(window);
  purify.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'style') data.attrValue = cleanCss(data.attrValue, allowRemote, count);
    if (data.attrName === 'background') {
      if (REMOTE.test(data.attrValue)) count();
      data.keepAttr = false;
    }
    if (data.attrName === 'src' && node.tagName === 'IMG') {
      const src = data.attrValue.trim();
      if (REMOTE.test(src) && allowRemote) {
        data.attrValue = src.startsWith('//') ? `https:${src}` : src;
      } else if (!/^data:image\//i.test(src)) {
        if (REMOTE.test(src)) count();
        data.keepAttr = false;
      }
    }
  });
  purify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.getAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    }
    if (node.tagName === 'IMG') {
      if (!node.getAttribute('src')) node.setAttribute('data-blocked', '');
      node.removeAttribute('srcset');
    }
  });
  purify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'style' && node.textContent) node.textContent = cleanCss(node.textContent, allowRemote, count);
  });

  // Styles in <head> would be dropped with the head; keep them with the body.
  const withStyles = html.replace(/<head[\s\S]*?<\/head>/i, (head) => (head.match(/<style[\s\S]*?<\/style>/gi) ?? []).join(''));
  const body = purify.sanitize(withStyles, {
    WHOLE_DOCUMENT: false,
    FORCE_BODY: true,
    ADD_TAGS: ['style'],
    FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link', 'script', 'svg', 'math', 'video', 'audio', 'source', 'track'],
    FORBID_ATTR: ['action', 'formaction', 'srcset', 'ping'],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|data:image\/|#)/i,
  }) as string;

  const images = allowRemote ? 'data: https: http:' : 'data:';
  const policy = `default-src 'none'; img-src ${images}; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'`;
  const document = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>
html{color-scheme:light}
body{margin:0;padding:24px;background:#fff;color:#18181b;font:14px/1.55 Inter,system-ui,-apple-system,'Segoe UI',sans-serif;overflow-wrap:anywhere}
img{max-width:100%;height:auto}
img[data-blocked]{display:none}
table{max-width:100%}
pre{white-space:pre-wrap}
a{color:#4f46e5}
blockquote{margin:0 0 0 8px;padding-left:12px;border-left:2px solid #e4e4e7;color:#52525b}
</style></head><body>${body}</body></html>`;
  return { document, blockedImages: blocked };
}

const LINK = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

/** Splits plain text into text and link pieces, for rendering as React nodes. */
export function linkPieces(text: string): { text: string; href?: string }[] {
  const pieces: { text: string; href?: string }[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    const index = match.index ?? 0;
    if (index > last) pieces.push({ text: text.slice(last, index) });
    pieces.push({ text: match[0], href: match[0] });
    last = index + match[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last) });
  return pieces;
}
