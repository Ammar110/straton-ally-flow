// Turns what IMAP, SMTP, DNS and TLS report into one sentence a person can act
// on. Raw server replies are never passed on whole: they can echo the user name.

export class MailError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const TLS_CODES = new Set([
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_NOT_YET_VALID', 'ERR_SSL_WRONG_VERSION_NUMBER', 'EPROTO',
]);
const UNREACHABLE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE']);
const TIMEOUT = new Set(['ETIMEDOUT', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GreetingTimeout', 'SocketTimeout', 'ESOCKET_TIMEOUT']);

function serverText(error) {
  return [error?.responseText, error?.response, error?.message].filter((v) => typeof v === 'string').join(' ');
}

/**
 * side: 'imap' (receiving) or 'smtp' (sending). provider: the account's
 * provider, for the Gmail app password hint.
 */
export function explainMailError(error, { side = 'imap', provider } = {}) {
  if (error instanceof MailError) return error;
  if (error?.code === 'MAIL_BLOCKED_HOST') return new MailError(400, 'blocked_host', error.message);
  const what = side === 'smtp' ? 'outgoing (SMTP)' : 'incoming (IMAP)';
  const text = serverText(error);
  const code = error?.code;
  if (error?.serverResponseCode === 'NONEXISTENT' || /mailbox (doesn't|does not) exist|no such mailbox|unknown mailbox/i.test(text)) {
    return new MailError(404, 'folder_not_found', 'This folder no longer exists.');
  }
  if (error?.serverResponseCode === 'ALREADYEXISTS' || /already exists/i.test(text)) {
    return new MailError(409, 'folder_exists', 'A folder with this name already exists.');
  }

  const authFailed = error?.authenticationFailed === true || code === 'EAUTH' || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed|Username and Password not accepted|\b535\b/i.test(text);
  if (/Application-specific password required|\b5\.7\.9\b|app password/i.test(text) || (authFailed && provider === 'gmail')) {
    return new MailError(400, 'app_password_required', 'Gmail did not accept this password. Gmail needs an app password, not your Google password: turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.');
  }
  if (authFailed) {
    return new MailError(400, 'auth_failed', `The ${what} server did not accept the email address and password. Check them and try again.`);
  }
  if (/STARTTLS/i.test(text) && /not|unsupported|missing|failed/i.test(text)) {
    return new MailError(400, 'tls_required', `The ${what} server does not offer STARTTLS. Try SSL/TLS on the secure port instead.`);
  }
  if (TLS_CODES.has(code) || /certificate|wrong version number|ssl routines|tls/i.test(String(error?.message))) {
    return new MailError(400, 'tls_failed', `Could not open a secure connection to the ${what} server. Check the port and security setting; the server's certificate may also be invalid.`);
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new MailError(400, 'host_not_found', `The ${what} server name was not found. Check the spelling.`);
  }
  if (TIMEOUT.has(code) || /timed? ?out/i.test(String(error?.message))) {
    return new MailError(504, 'timeout', `The ${what} server did not answer in time. Check the server name and port, or try again later.`);
  }
  if (UNREACHABLE.has(code) || code === 'ESOCKET' || code === 'ECONNECTION' || code === 'NoConnection') {
    return new MailError(502, 'unreachable', `Could not reach the ${what} server. Check the server name and port.`);
  }
  if (code === 'EENVELOPE') {
    return new MailError(400, 'rejected_recipient', 'The mail server refused one of the recipients. Check the addresses.');
  }
  if (code === 'EMESSAGE' && /size|too large|\b552\b/i.test(text)) {
    return new MailError(413, 'too_large', 'The mail server refused the message because it is too large.');
  }
  return new MailError(502, 'mail_server_error', `The ${what} server refused the request. Try again in a moment.`);
}

/** A short line for the server log, without user names, passwords or message text. */
export function logLine(error) {
  return [error?.code, error?.serverResponseCode, error?.responseCode].filter(Boolean).join(' ') || error?.name || 'error';
}
