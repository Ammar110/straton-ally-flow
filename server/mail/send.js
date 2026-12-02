import { buildMessage, MAX_ATTACHMENT_BYTES } from './compose.js';
import { explainMailError, MailError } from './errors.js';
import * as box from './mailbox.js';

// One place that sends a message, whether it was sent now from the composer or
// later from the schedule runner: SMTP first, then filing a copy in Sent, marking
// the message it answers, and removing the draft it replaces.

const MAX_RAW_BYTES = 40 * 1024 * 1024;

const serversOf = (account) => ({
  imap: { host: account.imap_host, port: account.imap_port, security: account.imap_security },
  smtp: { host: account.smtp_host, port: account.smtp_port, security: account.smtp_security },
});

/** The files to attach: uploaded ones, ones already in a mailbox, whole messages. */
export async function attachmentsFor({ account, draft, withImap }) {
  const files = [...draft.uploads];
  if (draft.refs.length === 0) return files;
  let total = draft.uploadBytes;
  await withImap(account, async (client) => {
    for (const ref of draft.refs) {
      if (ref.raw) {
        const content = await box.readRawMessage(client, ref.folder, ref.uid, MAX_RAW_BYTES - total);
        total += content.length;
        files.push({ filename: ref.filename || 'message.eml', content, contentType: 'message/rfc822' });
        continue;
      }
      const file = await box.readAttachment(client, ref.folder, ref.uid, ref.part, MAX_ATTACHMENT_BYTES - total);
      total += file.content.length;
      files.push(file);
    }
  });
  return files;
}

/**
 * Sends one message. Returns the warnings to tell the person about; a failure
 * to send throws, a failure to tidy up after sending only warns.
 */
export async function deliverMessage({
  account, draft, replacing = null, answering = null, connector, netOptions, withImap, log = console,
}) {
  const attachments = await attachmentsFor({ account, draft, withImap });
  const built = await buildMessage(account, draft, attachments);

  let transport;
  try {
    transport = await connector.createSmtpTransport(serversOf(account).smtp, account.login, netOptions);
    await transport.sendMail({ envelope: built.envelope, raw: built.raw });
  } catch (error) {
    log.warn(`Mail: sending failed (${error?.code ?? error?.message ?? error})`);
    throw explainMailError(error, { side: 'smtp', provider: account.provider });
  } finally {
    transport?.close();
  }

  const warnings = [];
  await withImap(account, async (client) => {
    if (account.save_sent) {
      try {
        await box.appendMessage(client, await box.roleFolder(client, 'sent'), built.copy, ['\\Seen']);
      } catch (error) {
        log.warn(`Mail: could not file a sent message (${error?.code ?? error?.message ?? error})`);
        warnings.push('Sent, but a copy could not be saved in Sent.');
      }
    }
    if (replacing) await box.expungeMessage(client, replacing.folder, replacing.uid).catch(() => {});
    if (answering) {
      await client.getMailboxLock(answering.folder).then(async (lock) => {
        try { await client.messageFlagsAdd(String(answering.uid), ['\\Answered'], { uid: true }); } finally { lock.release(); }
      }).catch(() => {});
    }
  }).catch(() => warnings.push('Sent, but the mailbox could not be updated.'));

  return { warnings, messageId: built.messageId };
}

/** Explains any error the way the composer shows it. */
export function explainedFor(error) {
  return error instanceof MailError ? error : explainMailError(error);
}
