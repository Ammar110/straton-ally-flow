import { cn } from '@/lib/utils';
import { accountName, initials, tint } from '../format';
import type { MailAccount } from '../types';

/** A mailbox's tinted initial. The same colour in the sidebar, the combined inbox and From. */
export function AccountTile({ account, className }: { account: Pick<MailAccount, 'id' | 'label' | 'email'>; className?: string }) {
  return (
    <span aria-hidden className={cn('inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-semibold leading-none', tint(account.id), className)}>
      {initials(accountName(account))[0]}
    </span>
  );
}

/** A sender's tinted initials, as in chat. */
export function SenderAvatar({ name, address, className }: { name: string; address: string; className?: string }) {
  return (
    <span aria-hidden className={cn('inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[11px] font-medium', tint(address.toLowerCase() || name), className)}>
      {initials(name || address)}
    </span>
  );
}
