import type { ShareStatus } from '../types.ts';

interface StatusBadgeProps {
  status: ShareStatus | 'Link active';
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const isError = status === 'Expired' || status === 'Revoked';
  const isExpiring = status === 'Expiring';

  const dotClass = isError
    ? 'bg-light-error dark:bg-dark-error'
    : isExpiring
      ? 'bg-light-primary dark:bg-dark-primary'
      : 'bg-light-success dark:bg-dark-success';

  const textClass = isError
    ? 'text-light-error dark:text-dark-error'
    : 'text-light-on-surface dark:text-dark-on-surface';

  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-sm border border-light-border dark:border-dark-border bg-light-surface-secondary dark:bg-dark-surface-secondary ${textClass} whitespace-nowrap shrink-0`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} aria-hidden="true" />
      <span className="font-label text-label-sm">{status}</span>
    </span>
  );
}
