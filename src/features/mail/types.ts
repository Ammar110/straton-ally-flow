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

/** Where a message lives. */
export interface MessageRef {
  accountId: string;
  folder: string;
  uid: number;
}
