'use client';

import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { Badge, SimulatedBadge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { LoadMore, Table, btnSecondary } from '@/components/ui/Table';
import { inputClassName } from '@/components/forms/Field';
import { daysAgo, formatDateTime, formatMoney, today } from '@/lib/format';
import { useData, usePaged } from '@/lib/queries';
import type { LedgerLine, Wallet } from '@/lib/types';

interface Statement {
  opening: string;
  credits: string;
  debits: string;
  closing: string;
  balanced: boolean;
  currency: string;
  lines: { entryId: string; date: string; description: string; direction: string; amount: string; runningBalance: string }[];
}

export function WalletDetail({ walletId }: { walletId: string }) {
  const wallet = useData<Wallet>(`wallets/${walletId}`);
  const lines = usePaged<LedgerLine>(`wallets/${walletId}/transactions`);
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(today());
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const toExclusive = (d: string) => new Date(new Date(d).getTime() + 86_400_000).toISOString().slice(0, 10);
  const statement = useData<Statement>(range ? `wallets/${walletId}/statement?from=${range.from}&to=${toExclusive(range.to)}` : null);
  const items = lines.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <QueryState isLoading={wallet.isLoading} error={wallet.error}>
      {wallet.data && (
        <>
          <PageHeader
            title={`${wallet.data.name} · ${wallet.data.accountNumber}`}
            description={`${wallet.data.currency} wallet`}
            actions={<SimulatedBadge />}
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Card title="Balance">
              <p className="text-2xl font-semibold tabular-nums">{formatMoney(wallet.data.balance)}</p>
            </Card>
            <Card title="Available">
              <p className="text-2xl font-semibold tabular-nums">{formatMoney(wallet.data.available)}</p>
            </Card>
            <Card title="Held for pending transfers">
              <p className="text-2xl font-semibold tabular-nums">{formatMoney(wallet.data.held)}</p>
            </Card>
          </div>

          <h2 className="mb-2 mt-8 font-semibold">Transaction history</h2>
          <QueryState isLoading={lines.isLoading} error={lines.error}>
            {items.length === 0 ? (
              <EmptyState title="No transactions" description="Top-ups and transfers will appear here." />
            ) : (
              <Table caption="Ledger entries" head={['Date', 'Description', 'Type', 'Amount']}>
                {items.map((l) => (
                  <tr key={l.id}>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDateTime(l.createdAt)}</td>
                    <td className="px-3 py-2">{l.description}</td>
                    <td className="px-3 py-2">
                      <Badge>{l.type}</Badge>
                    </td>
                    <td className={`px-3 py-2 text-right tabular-nums ${l.direction === 'credit' ? 'text-green-700' : ''}`}>
                      {l.direction === 'credit' ? '+' : '−'}
                      {formatMoney({ amount: l.amount, currency: l.currency })}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            <LoadMore hasNext={Boolean(lines.hasNextPage)} fetching={lines.isFetchingNextPage} onClick={() => lines.fetchNextPage()} />
          </QueryState>

          <Card title="Statement" className="mt-8">
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                setRange({ from, to });
              }}
            >
              <label className="text-sm">
                From
                <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={inputClassName} />
              </label>
              <label className="text-sm">
                To
                <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={inputClassName} />
              </label>
              <button type="submit" className={btnSecondary}>
                View statement
              </button>
              <a className={btnSecondary} href={`/api/bff/wallets/${walletId}/statement?from=${from}&to=${toExclusive(to)}&format=csv`}>
                Download CSV
              </a>
            </form>
            {statement.data && (
              <div className="mt-4 text-sm" data-testid="statement">
                <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(['opening', 'credits', 'debits', 'closing'] as const).map((k) => (
                    <div key={k}>
                      <dt className="text-slate-500 capitalize">{k}</dt>
                      <dd className="font-medium tabular-nums">
                        {formatMoney({ amount: statement.data![k], currency: statement.data!.currency })}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2">
                  {statement.data.balanced ? (
                    <Badge tone="green">Opening + credits − debits = closing</Badge>
                  ) : (
                    <Badge tone="red">Statement does not balance</Badge>
                  )}
                </p>
                <p className="mt-1 text-slate-500">{statement.data.lines.length} entries in this period.</p>
              </div>
            )}
          </Card>
        </>
      )}
    </QueryState>
  );
}
