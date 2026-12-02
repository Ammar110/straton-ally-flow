import { describe, expect, it } from 'vitest';
import { cleanMailHtml, linkPieces } from './sanitize';

const bodyOf = (doc: string) => doc.slice(doc.indexOf('<body>'));

describe('cleanMailHtml', () => {
  it('removes scripts, handlers and javascript links', () => {
    const { document } = cleanMailHtml('<p onclick="steal()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a><img src=x onerror="alert(1)"><svg><script>alert(1)</script></svg>');
    const body = bodyOf(document);
    expect(body).not.toMatch(/<script|onclick|onerror|javascript:|<svg/i);
    expect(body).toContain('<p>Hi</p>');
  });

  it('removes forms, frames and base tags', () => {
    const body = bodyOf(cleanMailHtml('<form action="https://evil.example"><input name="password"></form><iframe src="https://evil.example"></iframe><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example">').document);
    expect(body).not.toMatch(/<form|<input|<iframe|<base|<meta/i);
  });

  it('holds back remote pictures until asked, and counts them', () => {
    const html = '<img src="https://tracker.example/open.gif"><img src="//cdn.example/a.png"><div style="background-image:url(https://tracker.example/bg.png)">x</div><table background="https://tracker.example/t.png"></table><img src="data:image/png;base64,iVBORw0KGgo=">';
    const blocked = cleanMailHtml(html);
    expect(blocked.blockedImages).toBe(4);
    expect(bodyOf(blocked.document)).not.toContain('tracker.example');
    expect(bodyOf(blocked.document)).toContain('data:image/png;base64');
    expect(blocked.document).toContain("img-src data:;");

    const allowed = cleanMailHtml(html, { allowRemote: true });
    expect(allowed.blockedImages).toBe(1); // the table background is never loaded
    expect(bodyOf(allowed.document)).toContain('https://tracker.example/open.gif');
    expect(allowed.document).toContain('img-src data: https: http:');
  });

  it('blocks remote urls inside style blocks', () => {
    const { document, blockedImages } = cleanMailHtml('<html><head><style>.a{background:url("https://tracker.example/x.png")}</style></head><body><p class="a">Hi</p></body></html>');
    expect(blockedImages).toBe(1);
    expect(document).not.toContain('tracker.example');
    expect(bodyOf(document)).toContain('<style>');
  });

  it('opens links outside Flow without a referrer', () => {
    const body = bodyOf(cleanMailHtml('<a href="https://example.com/page">Read</a>').document);
    expect(body).toContain('target="_blank"');
    expect(body).toContain('rel="noopener noreferrer nofollow"');
  });

  it('locks the frame down with a content security policy', () => {
    const { document } = cleanMailHtml('<p>Hi</p>');
    expect(document).toContain("default-src 'none'");
    expect(document).toContain("form-action 'none'");
    expect(document).toContain('name="referrer" content="no-referrer"');
  });
});

describe('linkPieces', () => {
  it('finds links in plain text without trailing punctuation', () => {
    expect(linkPieces('See https://example.com/a, then reply.')).toEqual([
      { text: 'See ' },
      { text: 'https://example.com/a', href: 'https://example.com/a' },
      { text: ', then reply.' },
    ]);
  });
});
