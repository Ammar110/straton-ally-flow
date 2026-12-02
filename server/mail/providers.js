// Server settings for the mail providers Flow offers. Checked against each
// provider's own help pages on 2 December 2026:
//   Hostinger: hostinger.com/support/1575756 (IMAP 993 SSL, SMTP 465 SSL, 587 STARTTLS as fallback)
//   GoDaddy Professional Email: godaddy.com/help/32204 (IMAP 993 SSL, SMTP 465 SSL)
//   Gmail: support.google.com/mail/answer/7126229 (IMAP 993 SSL, SMTP 465 SSL; needs an app password)
// Microsoft 365 bought through GoDaddy is not offered: Exchange Online turned
// off password sign-in for IMAP in 2022, so it needs Microsoft sign-in (OAuth).

export const PROVIDERS = Object.freeze({
  hostinger: Object.freeze({
    id: 'hostinger',
    name: 'Hostinger',
    imap: Object.freeze({ host: 'imap.hostinger.com', port: 993, security: 'tls' }),
    smtp: Object.freeze({ host: 'smtp.hostinger.com', port: 465, security: 'tls' }),
    // Hostinger does not copy SMTP mail into Sent, so Flow does.
    saveSent: true,
    passwordLabel: 'Password',
    help: 'Use the password of the mailbox, as set in hPanel under Emails.',
  }),
  godaddy: Object.freeze({
    id: 'godaddy',
    name: 'GoDaddy',
    imap: Object.freeze({ host: 'imap.secureserver.net', port: 993, security: 'tls' }),
    smtp: Object.freeze({ host: 'smtpout.secureserver.net', port: 465, security: 'tls' }),
    saveSent: true,
    passwordLabel: 'Password',
    help: 'For GoDaddy Professional Email. Microsoft 365 from GoDaddy is not supported yet.',
  }),
  gmail: Object.freeze({
    id: 'gmail',
    name: 'Gmail',
    imap: Object.freeze({ host: 'imap.gmail.com', port: 993, security: 'tls' }),
    smtp: Object.freeze({ host: 'smtp.gmail.com', port: 465, security: 'tls' }),
    // Gmail files everything sent through its SMTP server in Sent by itself.
    saveSent: false,
    passwordLabel: 'App password',
    help: 'Gmail needs a 16-character app password. Turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.',
  }),
  other: Object.freeze({
    id: 'other',
    name: 'Other',
    imap: null,
    smtp: null,
    saveSent: true,
    passwordLabel: 'Password',
    help: 'Your provider lists these settings under IMAP and SMTP.',
  }),
});

export const PROVIDER_IDS = Object.keys(PROVIDERS);
export const SECURITY = ['tls', 'starttls'];
export const IMAP_PORTS = [993, 143];
export const SMTP_PORTS = [465, 587, 25, 2525];

/** What the browser may see about the providers. */
export function publicProviders() {
  return PROVIDER_IDS.map((id) => {
    const { name, imap, smtp, passwordLabel, help } = PROVIDERS[id];
    return { id, name, imap, smtp, passwordLabel, help };
  });
}

/**
 * The servers to use for an account: the preset for a known provider, or what
 * the person typed for Other. Throws a message they can act on.
 */
export function resolveServers(provider, input = {}, { allowPlain = false } = {}) {
  const preset = PROVIDERS[provider];
  if (!preset) throw new Error('Choose a mail provider.');
  if (preset.imap && preset.smtp) return { imap: { ...preset.imap }, smtp: { ...preset.smtp } };
  return {
    imap: checkServer('Incoming (IMAP)', input.imap, IMAP_PORTS, allowPlain),
    smtp: checkServer('Outgoing (SMTP)', input.smtp, SMTP_PORTS, allowPlain),
  };
}

const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;

function checkServer(label, server, ports, allowPlain) {
  const host = String(server?.host ?? '').trim().toLowerCase().replace(/\.$/, '');
  const port = Number(server?.port);
  const security = String(server?.security ?? '');
  if (!host) throw new Error(`${label} server is missing.`);
  if (!HOSTNAME.test(host) && !(allowPlain && /^[\d.]+$/.test(host))) throw new Error(`${label} server should be a name like mail.example.com.`);
  if (!Number.isInteger(port) || !(ports.includes(port) || allowPlain)) {
    throw new Error(`${label} port should be ${ports.join(', ')}.`);
  }
  const securities = allowPlain ? [...SECURITY, 'none'] : SECURITY;
  if (!securities.includes(security)) throw new Error(`${label} security should be SSL/TLS or STARTTLS.`);
  return { host, port, security };
}
