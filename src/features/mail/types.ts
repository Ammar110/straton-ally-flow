export type ProviderId = 'hostinger' | 'godaddy' | 'gmail' | 'other';
export type Security = 'tls' | 'starttls' | 'none';

export interface ServerSettings {
  host: string;
  port: number;
  security: Security;
}

export interface Provider {
  id: ProviderId;
  name: string;
  imap: ServerSettings | null;
  smtp: ServerSettings | null;
  passwordLabel: string;
  help: string;
}

/** What the server tells the browser about a mailbox. Never the password. */
export interface MailAccount {
  id: string;
  provider: ProviderId;
  label: string;
  email: string;
  display_name: string;
  username: string;
  imap_host: string;
  imap_port: number;
  imap_security: Security;
  smtp_host: string;
  smtp_port: number;
  smtp_security: Security;
  save_sent: boolean;
  position: number;
}

export type FolderRole = 'inbox' | 'drafts' | 'sent' | 'archive' | 'spam' | 'trash' | null;

export interface MailFolder {
  path: string;
  name: string;
  delimiter: string;
  role: FolderRole;
  unread: number;
  total: number;
  uidNext: number | null;
}

export interface AccountOverview {
  id: string;
  folders: MailFolder[] | null;
  error: { code: string; message: string } | null;
}

export interface Address {
  name: string;
  address: string;
}

export interface MessageSummary {
  uid: number;
  /** Set by Flow when the person pinned, labelled or flagged this message. */
  pinned?: boolean;
  categories?: string[];
  followUpAt?: string | null;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  draft: boolean;
  from: Address | null;
  to: Address[];
  cc: Address[];
  subject: string;
  date: string | null;
  size: number;
  attachments: boolean;
  messageId: string | null;
  threadId: string | null;
  /** Set in the combined inbox and in threads. */
  accountId?: string;
  folder?: string;
}

export interface Attachment {
  part: string;
  filename: string;
  type: string;
  size: number;
}

export interface FullMessage extends Omit<MessageSummary, 'attachments'> {
  bcc: Address[];
  replyTo: Address[];
  inReplyTo: string | null;
  references: string[];
  html: string | null;
  text: string | null;
  /** The text was too large to show. */
  tooLarge: boolean;
  attachments: Attachment[];
  folder: string;
}

export interface MessagePage {
  messages: MessageSummary[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface UnifiedPage {
  messages: (MessageSummary & { accountId: string; folder: string })[];
  total: number;
  hasMore: boolean;
  limit: number;
  failed: { id: string; message: string }[];
}

export type ListFilter = 'all' | 'unread' | 'starred';

export type Importance = 'high' | 'normal' | 'low';
export type Sensitivity = 'normal' | 'personal' | 'private' | 'confidential';

export type MailSort = 'newest' | 'oldest' | 'unread' | 'sender' | 'subject';

/** The advanced search fields, kept in the address so Back keeps them. */
export interface ListSearch {
  query: string;
  from: string;
  to: string;
  subject: string;
  since: string;
  before: string;
}

export type CategoryColor = 'slate' | 'red' | 'amber' | 'green' | 'blue' | 'indigo' | 'violet' | 'rose' | 'teal';

export interface MailCategory {
  id: string;
  user_id: string;
  name: string;
  color: CategoryColor;
  position: number;
  created_at: string;
}

export interface MailSignature {
  id: string;
  user_id: string;
  name: string;
  html: string;
  is_default: boolean;
  /** Added to a new message by itself. */
  auto_new: boolean;
  /** Added to replies and forwards by itself. */
  auto_reply: boolean;
  auto_forward: boolean;
  created_at: string;
  updated_at: string;
}

export interface MailTemplate {
  id: string;
  user_id: string;
  name: string;
  subject: string;
  html: string;
  created_at: string;
  updated_at: string;
}

export interface MailContact {
  id: string;
  user_id: string;
  name: string;
  email: string;
  company: string;
  title: string;
  phone: string;
  created_at: string;
  updated_at: string;
}

export interface MailContactGroup {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  contactIds: string[];
}

export type RuleRole = 'inbox' | 'archive' | 'spam' | 'trash';

export interface MailRule {
  id: string;
  user_id: string;
  /** null: every mailbox. */
  account_id: string | null;
  name: string;
  enabled: boolean;
  position: number;
  match_from: string;
  match_subject: string;
  match_to: string;
  has_attachment: boolean;
  action_move_role: RuleRole | null;
  action_move_path: string | null;
  action_mark_read: boolean;
  action_star: boolean;
  action_category: string | null;
  action_delete: boolean;
  created_at: string;
  updated_at: string;
}

export interface ScheduledMail {
  id: string;
  user_id: string;
  account_id: string;
  send_at: string;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  error: string | null;
  created_at: string;
  sent_at: string | null;
  /** The subject and recipients, without the files, for the Later list. */
  subject?: string | null;
  to?: string | null;
}

export interface BlockedSender {
  id: string;
  user_id: string;
  address: string;
  created_at: string;
}

export interface RecentRecipient {
  id: string;
  user_id: string;
  name: string;
  address: string;
  last_used_at: string;
}

/** Where a message lives. */
export interface MessageRef {
  accountId: string;
  folder: string;
  uid: number;
}
