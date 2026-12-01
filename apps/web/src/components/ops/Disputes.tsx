'use client';

import { useState } from 'react';
import { useReauth } from '@/components/providers/ReauthProvider';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { btn, btnSecondary, LoadMore, Table } from '@/components/ui/Table';
import { FormAlert } from '@/components/forms/FormAlert';
import { can } from '@/lib/auth/roles';
import { ApiError, bff } from '@/lib/bff';
import { DISPUTE_STATUS, formatDateTime } from '@/lib/format';
import { useDisputes } from '@/lib/queries';
import type { Dispute } from '@/lib/types';

export function DisputeQueue() {
  const { role } = useSession();
  const reauth = useReauth();
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const q = useDisputes(status || undefined);
  const items = q.data?.pages.flatMap((p) => p.data) ?? [];

  async function act(d: Dispute, action: 'review' | 'customer' | 'rejected') {
    setError(null);
    try {
      if (action === 'review') await bff(`disputes/${d.id}/review`, { method: 'POST', body: { version: d.version } });
      else {
        const note = window.prompt(
          action === 'customer' ? 'Resolution note (the transfer will be reversed):' : 'Why is the dispute not upheld?',
        );
        if (!note) return;
        await reauth(() => bff(`disputes/${d.id}/resolve`, { method: 'POST', body: { version: d.version, outcome: action, note } }));
      }
      await q.refetch();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setError('Someone else updated this dispute just now. The list has been refreshed; please check it again.');
        await q.refetch();
      } else if (!(err instanceof ApiError && err.code === 'REAUTH_CANCELLED'))
        setError(err instanceof ApiError ? err.message : 'Action failed.');
    }
  }

  return (
    <>
      <div className="mb-3 flex gap-2" role="group" aria-label="Filter disputes">
        {['', 'open', 'under_review', 'resolved_customer', 'resolved_rejected'].map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
            className={status === s ? btn : btnSecondary}
          >
            {s ? DISPUTE_STATUS[s as Dispute['status']].label : 'All'}
          </button>
        ))}
      </div>
      <FormAlert message={error} />
      <QueryState isLoading={q.isLoading} error={q.error}>
        {items.length === 0 ? (
          <EmptyState title="Queue is empty" description="No disputes match this filter." />
        ) : (
          <Table caption="Disputes" head={['Opened', 'Customer', 'Reason', 'Details', 'Status', 'Actions']}>
            {items.map((d) => (
              <tr key={d.id}>
                <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDateTime(d.createdAt)}</td>
                <td className="px-3 py-2">{d.customer.name}</td>
                <td className="px-3 py-2">{d.reason.replace(/_/g, ' ')}</td>
                <td className="px-3 py-2 max-w-xs text-slate-600">
                  {d.description}
                  {d.assignedTo && <span className="block text-xs">Assigned: {d.assignedTo.name}</span>}
                </td>
                <td className="px-3 py-2">
                  <Badge tone={DISPUTE_STATUS[d.status].tone}>{DISPUTE_STATUS[d.status].label}</Badge>
                </td>
                <td className="space-x-1 px-3 py-2 whitespace-nowrap">
                  {d.status === 'open' && can(role, 'disputes:review') && (
                    <button type="button" className={btnSecondary} onClick={() => act(d, 'review')}>
                      Start review
                    </button>
                  )}
                  {d.status === 'under_review' && can(role, 'disputes:resolve') && (
                    <>
                      <button type="button" className={btn} onClick={() => act(d, 'customer')}>
                        Uphold
                      </button>
                      <button type="button" className={btnSecondary} onClick={() => act(d, 'rejected')}>
                        Reject
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
        <LoadMore hasNext={Boolean(q.hasNextPage)} fetching={q.isFetchingNextPage} onClick={() => q.fetchNextPage()} />
      </QueryState>
    </>
  );
}
