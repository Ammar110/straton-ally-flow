import { describe, expect, it } from 'vitest';
import { forwardSubject, initials, plainBody, quote, replySubject } from './format';
import { mailHref } from './location';
import type { FullMessage } from './types';

describe('mail helpers', () => {
  it('builds reply and forward subjects without piling up prefixes', () => {
    expect(replySubject('Re: RE: Lease renewal')).toBe('Re: Lease renewal');
    expect(replySubject('Lease renewal')).toBe('Re: Lease renewal');
    expect(forwardSubject('Fwd: FW: Payroll')).toBe('Fwd: Payroll');
  });

  it('quotes the original under a reply', () => {
    const message = { from: { name: 'Mona Iqbal', address: 'mona@example.com' }, date: '2026-12-02T09:15:00.000Z', text: 'Line one\nLine two', html: null } as unknown as FullMessage;
    expect(quote(message)).toMatch(/Mona Iqbal wrote:\n> Line one\n> Line two$/);
  });

  it('reads plain text out of HTML for quoting, without styles', () => {
    expect(plainBody({ text: null, html: '<style>p{color:red}</style><p>Hello</p><p>World</p>' })).toBe('Hello\nWorld');
  });

  it('makes initials from names and addresses', () => {
    expect(initials('Mona Iqbal')).toBe('MI');
    expect(initials('carla.mendes@example.com')).toBe('CM');
  });

  it('keeps the view in the address', () => {
    expect(mailHref({ accountId: null, folder: 'INBOX', open: { accountId: '89742b22-6652-43bf-ba4f-2819ff4356c8', folder: 'INBOX', uid: 5 } }))
      .toBe('/mail?open=89742b22-6652-43bf-ba4f-2819ff4356c8%3A5');
    expect(mailHref({ accountId: 'a1', folder: 'Sent Items', query: 'invoice', filter: 'unread', open: { accountId: 'a1', folder: 'Sent Items', uid: 9 } }))
      .toBe('/mail/a1?folder=Sent+Items&q=invoice&filter=unread&open=9');
  });
});
