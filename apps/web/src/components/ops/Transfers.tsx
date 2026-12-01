'use client';

import { useState } from 'react';
import { useReauth } from '@/components/providers/ReauthProvider';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { QueryState } from '@/components/ui/QueryState';
import { btnDanger, LoadMore, Table } from '@/components/ui/Table';
import { FormAlert } from '@/components/forms/FormAlert';
import { inputClassName } from '@/components/forms/Field';
import { can } from '@/lib/auth/roles';
import { ApiError, bff } from '@/lib/bff';
import { formatDateTime, formatMoney, TRANSFER_STATUS } from '@/lib/format';
import { usePaged } from '@/lib/queries';
import type { Transfer, TransferStatus } from '@/lib/types';

export function OpsTransfers() {
  const { role } = useSession();
  const reauth = useReauth();
  const [status, setStatus] = useState<TransferStatus | ''>('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = usePaged<Transfer>(`ops/transfers${status ? `?status=${status}` : ''}`);
  const items = q.data?.pages.flatMap((p) => p.data) ?? [];

  async function reverse(t: Transfer) {
    const reason = window.prompt(`Reason for reversing ${formatMoney(t.amount)} from ${t.from.accountNumber}?`);
    if (!reason) return;
    setError(null);
    try {
      await reauth(() => bff(`transfers/${t.id}/reverse`, { method: 'POST', body: { reason } }));
      setMessage(`Transfer ${t.id.slice(0, 8)} reversed with a mirror journal; the original entries are unchanged.`);
      await q.refetch();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'REAUTH_CANCELLED'))
        setError(err instanceof ApiError ? err.message : 'Reversal failed.');
    }
  }

  return (
    <>
      <div className="mb-3 flex items-center gap-3">
        <label className="text-sm" htmlFor="ops-status">
          Status
        </label>
        <select
          id="ops-status"
          value={status}
          onChange={(e) => setStatus(e.target.value as TransferStatus | '')}
          className={`${inputClassName} max-w-xs`}
        >
          <option value="">All</option>
          {Object.entries(TRANSFER_STATUS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>
      </div>
      <FormAlert message={error} />
      {message && (
        <p role="status" className="mb-3 rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
          {message}
        </p>
      )}
      <QueryState isLoading={q.isLoading} error={q.error}>
        <Table caption="All transfers" head={['Date', 'From → To', 'Amount', 'Fee', 'Status', '']}>
          {items.map((t) => (
            <tr key={t.id}>
              <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDateTime(t.createdAt)}</td>
              <td className="px-3 py-2">
                {t.from.accountNumber} → {t.to.accountNumber}
              </td>
              <td className="px-3 py-2 tabular-nums">{formatMoney(t.amount)}</td>
              <td className="px-3 py-2 tabular-nums">{formatMoney(t.fee)}</td>
              <td className="px-3 py-2">
                <Badge tone={TRANSFER_STATUS[t.status].tone}>{TRANSFER_STATUS[t.status].label}</Badge>
                {t.failureCode && <span className="ml-1 text-xs text-red-700">{t.failureCode}</span>}
              </td>
              <td className="px-3 py-2 text-right">
                {can(role, 'money:reverse') && t.status === 'completed' && (
                  <button type="button" className={btnDanger} onClick={() => reverse(t)}>
                    Reverse
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
        <LoadMore hasNext={Boolean(q.hasNextPage)} fetching={q.isFetchingNextPage} onClick={() => q.fetchNextPage()} />
      </QueryState>
    </>
  );
}
