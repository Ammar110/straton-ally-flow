import express from 'express';
import { MailError } from './errors.js';

// The settings people keep beside a mailbox: signatures, templates, categories,
// contacts and groups, rules, and scheduled mail. Mounted under /api/mail behind
// the same signed-in, rate-limited check as the mailbox routes; nothing here
// touches IMAP except the stored account id it checks first.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLORS = new Set(['slate', 'red', 'amber', 'green', 'blue', 'indigo', 'violet', 'rose', 'teal']);
const MOVE_ROLES = new Set(['inbox', 'archive', 'spam', 'trash']);

const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function text(value, max, label, { required = false } = {}) {
  const clean = String(value ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  if (required && !clean) throw new MailError(400, 'missing', `${label} is missing.`);
  if (clean.length > max) throw new MailError(400, 'too_long', `${label} is too long.`);
  return clean;
}

function bodyText(value, max, label) {
  const clean = String(value ?? '').replace(/\0/g, '');
  if (clean.length > max) throw new MailError(413, 'too_large', `${label} is too long.`);
  return clean;
}

function idOf(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new MailError(404, 'not_found', 'That is no longer here.');
  return value;
}

function idList(value, max = 200) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === 'string' && UUID.test(id)))].slice(0, max);
}

function accountOf(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw new MailError(404, 'not_found', 'This mail account was not found.');
  return value;
}

function addressOf(value) {
  const email = text(value, 254, 'Email address', { required: true }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new MailError(400, 'bad_email', 'Enter a full email address.');
  return email;
}

function signatureFields(body, partial) {
  const patch = {};
  if (!partial || body.name !== undefined) patch.name = text(body.name, 60, 'Signature name', { required: true });
  if (!partial || body.html !== undefined) patch.html = bodyText(body.html, 20000, 'Signature');
  for (const key of ['is_default', 'auto_new', 'auto_reply', 'auto_forward']) {
    if (body[key] !== undefined) patch[key] = body[key] === true;
  }
  return patch;
}

function templateFields(body, partial) {
  const patch = {};
  if (!partial || body.name !== undefined) patch.name = text(body.name, 80, 'Template name', { required: true });
  if (!partial || body.subject !== undefined) patch.subject = text(body.subject, 900, 'Subject');
  if (!partial || body.html !== undefined) patch.html = bodyText(body.html, 20000, 'Template');
  return patch;
}

function contactFields(body, partial) {
  const patch = {};
  if (!partial || body.email !== undefined) patch.email = addressOf(body.email);
  if (!partial || body.name !== undefined) patch.name = text(body.name, 120, 'Name');
  for (const [key, max, label] of [['company', 120, 'Company'], ['title', 120, 'Job title'], ['phone', 60, 'Phone']]) {
    if (!partial || body[key] !== undefined) patch[key] = text(body[key], max, label);
  }
  return patch;
}

function ruleFields(body, partial) {
  const patch = {};
  if (!partial || body.name !== undefined) patch.name = text(body.name, 80, 'Rule name', { required: true });
  if (body.enabled !== undefined) patch.enabled = body.enabled === true;
  if (body.account_id !== undefined) patch.account_id = accountOf(body.account_id);
  for (const [key, max, label] of [['match_from', 254, 'From'], ['match_subject', 200, 'Subject'], ['match_to', 254, 'To']]) {
    if (!partial || body[key] !== undefined) patch[key] = text(body[key], max, label);
  }
  if (body.has_attachment !== undefined) patch.has_attachment = body.has_attachment === true;
  if (body.action_move_role !== undefined) {
    patch.action_move_role = MOVE_ROLES.has(body.action_move_role) ? body.action_move_role : null;
  }
  if (body.action_move_path !== undefined) patch.action_move_path = body.action_move_path ? text(body.action_move_path, 500, 'Folder') : null;
  if (body.action_mark_read !== undefined) patch.action_mark_read = body.action_mark_read === true;
  if (body.action_star !== undefined) patch.action_star = body.action_star === true;
  if (body.action_category !== undefined) patch.action_category = body.action_category ? text(body.action_category, 40, 'Category') : null;
  if (body.action_delete !== undefined) patch.action_delete = body.action_delete === true;
  return patch;
}

export function createPrefsRouter({ prefs }) {
  const router = express.Router();

  // ---- Signatures ----

  router.get('/signatures', wrap(async (req, res) => {
    res.json({ signatures: await prefs.signatures.list(req.userId) });
  }));

  router.post('/signatures', wrap(async (req, res) => {
    const body = req.body ?? {};
    res.status(201).json({ signature: await prefs.signatures.insert(req.userId, signatureFields(body, false)) });
  }));

  router.patch('/signatures/:signatureId', wrap(async (req, res) => {
    res.json({ signature: await prefs.signatures.update(req.userId, idOf(req.params.signatureId), signatureFields(req.body ?? {}, true)) });
  }));

  router.delete('/signatures/:signatureId', wrap(async (req, res) => {
    await prefs.signatures.remove(req.userId, idOf(req.params.signatureId));
    res.json({ ok: true });
  }));

  // ---- Templates ----

  router.get('/templates', wrap(async (req, res) => {
    res.json({ templates: await prefs.templates.list(req.userId) });
  }));

  router.post('/templates', wrap(async (req, res) => {
    res.status(201).json({ template: await prefs.templates.insert(req.userId, templateFields(req.body ?? {}, false)) });
  }));

  router.patch('/templates/:templateId', wrap(async (req, res) => {
    res.json({ template: await prefs.templates.update(req.userId, idOf(req.params.templateId), templateFields(req.body ?? {}, true)) });
  }));

  router.delete('/templates/:templateId', wrap(async (req, res) => {
    await prefs.templates.remove(req.userId, idOf(req.params.templateId));
    res.json({ ok: true });
  }));

  // ---- Categories ----

  router.get('/categories', wrap(async (req, res) => {
    res.json({ categories: await prefs.categories.list(req.userId) });
  }));

  router.post('/categories', wrap(async (req, res) => {
    const body = req.body ?? {};
    const color = COLORS.has(body.color) ? body.color : 'slate';
    res.status(201).json({ category: await prefs.categories.insert(req.userId, { name: text(body.name, 40, 'Category name', { required: true }), color }) });
  }));

  router.patch('/categories/:categoryId', wrap(async (req, res) => {
    const body = req.body ?? {};
    const patch = {};
    if (body.name !== undefined) patch.name = text(body.name, 40, 'Category name', { required: true });
    if (body.color !== undefined) {
      if (!COLORS.has(body.color)) throw new MailError(400, 'bad_color', 'Choose a colour.');
      patch.color = body.color;
    }
    res.json({ category: await prefs.categories.update(req.userId, idOf(req.params.categoryId), patch) });
  }));

  router.delete('/categories/:categoryId', wrap(async (req, res) => {
    await prefs.categories.remove(req.userId, idOf(req.params.categoryId));
    res.json({ ok: true });
  }));

  // ---- Contacts and groups ----

  router.get('/contacts', wrap(async (req, res) => {
    const [contacts, groups] = await Promise.all([prefs.contacts.list(req.userId, req.query.q), prefs.groups.list(req.userId)]);
    res.json({ contacts, groups });
  }));

  router.post('/contacts', wrap(async (req, res) => {
    res.status(201).json({ contact: await prefs.contacts.insert(req.userId, contactFields(req.body ?? {}, false)) });
  }));

  router.patch('/contacts/:contactId', wrap(async (req, res) => {
    res.json({ contact: await prefs.contacts.update(req.userId, idOf(req.params.contactId), contactFields(req.body ?? {}, true)) });
  }));

  router.delete('/contacts/:contactId', wrap(async (req, res) => {
    await prefs.contacts.remove(req.userId, idOf(req.params.contactId));
    res.json({ ok: true });
  }));

  router.post('/contacts/import', wrap(async (req, res) => {
    const list = Array.isArray(req.body?.contacts) ? req.body.contacts.slice(0, 2000) : [];
    res.json({ added: await prefs.contacts.importMany(req.userId, list) });
  }));

  router.get('/contact-groups', wrap(async (req, res) => {
    res.json({ groups: await prefs.groups.list(req.userId) });
  }));

  router.post('/contact-groups', wrap(async (req, res) => {
    const group = await prefs.groups.insert(req.userId, text(req.body?.name, 80, 'Group name', { required: true }));
    const members = idList(req.body?.contactIds);
    res.status(201).json({ group: await prefs.groups.setMembers(req.userId, group.id, members) });
  }));

  router.put('/contact-groups/:groupId', wrap(async (req, res) => {
    res.json({ group: await prefs.groups.setMembers(req.userId, idOf(req.params.groupId), idList(req.body?.contactIds)) });
  }));

  router.delete('/contact-groups/:groupId', wrap(async (req, res) => {
    await prefs.groups.remove(req.userId, idOf(req.params.groupId));
    res.json({ ok: true });
  }));

  router.get('/recent', wrap(async (req, res) => {
    res.json({ recipients: await prefs.recent.list(req.userId, 20) });
  }));

  // ---- Blocked senders ----

  router.get('/blocks', wrap(async (req, res) => {
    res.json({ blocked: await prefs.blocks.list(req.userId) });
  }));

  router.delete('/blocks/:blockId', wrap(async (req, res) => {
    await prefs.blocks.remove(req.userId, idOf(req.params.blockId));
    res.json({ ok: true });
  }));

  // ---- Rules ----

  router.get('/rules', wrap(async (req, res) => {
    res.json({ rules: await prefs.rules.list(req.userId) });
  }));

  router.post('/rules', wrap(async (req, res) => {
    res.status(201).json({ rule: await prefs.rules.insert(req.userId, ruleFields(req.body ?? {}, false)) });
  }));

  router.patch('/rules/:ruleId', wrap(async (req, res) => {
    res.json({ rule: await prefs.rules.update(req.userId, idOf(req.params.ruleId), ruleFields(req.body ?? {}, true)) });
  }));

  router.delete('/rules/:ruleId', wrap(async (req, res) => {
    await prefs.rules.remove(req.userId, idOf(req.params.ruleId));
    res.json({ ok: true });
  }));

  // ---- Scheduled mail ----

  router.get('/scheduled', wrap(async (req, res) => {
    res.json({ scheduled: await prefs.scheduled.list(req.userId) });
  }));

  router.delete('/scheduled/:scheduledId', wrap(async (req, res) => {
    await prefs.scheduled.update(req.userId, idOf(req.params.scheduledId), { status: 'cancelled' });
    res.json({ ok: true });
  }));

  return router;
}
