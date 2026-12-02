import { readDraft } from './compose.js';
import { explainMailError } from './errors.js';
import { deliverMessage } from './send.js';

// Sends mail people scheduled for later. Runs in the Node server, since only it
// can open the sealed password and reach SMTP. A scheduled message that fails is
// kept with its error so the person can see what happened in Mail.

const draftRef = (value) => (value && typeof value === 'object' && typeof value.folder === 'string' && Number.isInteger(value.uid) ? { folder: value.folder, uid: value.uid } : null);

const serversOf = (account) => ({
  imap: { host: account.imap_host, port: account.imap_port, security: account.imap_security },
  smtp: { host: account.smtp_host, port: account.smtp_port, security: account.smtp_security },
});

export function startMailScheduler({
  env = process.env, prefs, store, sealer, connector, pool, allowPrivate = false, log = console, intervalMs = 30_000,
}) {
  if (env.NODE_ENV === 'test' || String(env.MAIL_SCHEDULER ?? '').toLowerCase() === 'off') return () => {};
  const netOptions = { allowPrivate };
  let running = false;

  const send = async (row) => {
    const { account, sealed } = await store.get(row.user_id, row.account_id);
    if (!sealed) throw new Error('The mailbox password is missing.');
    const login = { user: account.username, pass: sealer.unseal(account.id, sealed).password };
    const draft = readDraft(row.mail);
    const withImap = (target, fn) => pool.use({
      ...target,
      open: () => connector.createImapClient(serversOf(target).imap, login, netOptions),
    }, fn);
    await deliverMessage({
      account: { ...account, login },
      draft,
      replacing: draftRef(row.mail?.draft),
      answering: draftRef(row.mail?.answering),
      connector,
      netOptions,
      withImap,
      log,
    });
  };

  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (const row of await prefs.scheduled.due()) {
        try {
          await send(row);
          await prefs.scheduled.update(row.user_id, row.id, { status: 'sent', sent_at: new Date().toISOString() });
          log.log('Mail: sent a scheduled message.');
        } catch (error) {
          const message = error instanceof Error ? explainMailError(error).message : String(error);
          await prefs.scheduled.update(row.user_id, row.id, { status: 'failed', error: message.slice(0, 500) }).catch(() => {});
          log.warn(`Mail: a scheduled message could not be sent (${message})`);
        }
      }
    } catch (error) {
      log.warn(`Mail: scheduled sending is not available (${error?.message ?? error})`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  void run();
  return () => clearInterval(timer);
}
