'use client';

import { useState } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { LoadMore, Table } from '@/components/ui/Table';
import { inputClassName } from '@/components/forms/Field';
import { TRANSFER_STATUS } from '@/lib/format';
import { useTransfers } from '@/lib/queries';
import type { TransferStatus } from '@/lib/types';
import { TransferRow } from './Dashboard';

export function TransferHistory() {
  const [status, setStatus] = useState<TransferStatus | ''>('');
  const q = useTransfers(status || undefined);
  const items = q.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <section aria-labelledby="history" className="mt-8">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="history" className="font-semibold">
          Transfer history
        </h2>
        <label className="text-sm">
          <span className="sr-only">Filter by status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as TransferStatus | '')} className={inputClassName}>
            <option value="">All statuses</option>
            {Object.entries(TRANSFER_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <QueryState isLoading={q.isLoading} error={q.error}>
        {items.length === 0 ? (
          <EmptyState title="Nothing here" description="No transfers match this filter." />
        ) : (
          <Table caption="Transfers" head={['Date', 'Party', 'Amount', 'Status']}>
            {items.map((t) => (
              <TransferRow key={t.id} t={t} />
            ))}
          </Table>
        )}
        <LoadMore hasNext={Boolean(q.hasNextPage)} fetching={q.isFetchingNextPage} onClick={() => q.fetchNextPage()} />
      </QueryState>
    </section>
  );
}
