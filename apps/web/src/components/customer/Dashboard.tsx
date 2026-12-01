'use client';

import Link from 'next/link';
import { PageHeader } from '@/components/layout/PageHeader';
import { Badge, SimulatedBadge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { useSession } from '@/components/providers/SessionContext';
import { formatDateTime, formatMoney, TRANSFER_STATUS } from '@/lib/format';
import { useTransfers, useWallets } from '@/lib/queries';
import type { Transfer } from '@/lib/types';

export function TransferRow({ t, showParty = true }: { t: Transfer; showParty?: boolean }) {
  const s = TRANSFER_STATUS[t.status];
  const sign = t.direction === 'incoming' ? '+' : '−';
  return (
    <tr>
      <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDateTime(t.createdAt)}</td>
      {showParty && (
        <td className="px-3 py-2">
          {t.direction === 'incoming' ? `From ${t.from.accountNumber}` : `To ${t.to.nickname ?? t.to.accountNumber}`}
        </td>
      )}
      <td className={`px-3 py-2 text-right font-medium tabular-nums ${t.direction === 'incoming' ? 'text-green-700' : ''}`}>
        {sign}
        {formatMoney(t.amount)}
        {t.fee.amountMinor > 0 && t.direction === 'outgoing' && (
          <span className="block text-xs font-normal text-slate-500">fee {formatMoney(t.fee)}</span>
        )}
      </td>
      <td className="px-3 py-2">
        <Badge tone={s.tone}>{s.label}</Badge>
        {t.failureCode && <span className="ml-1 text-xs text-red-700">{t.failureCode.replace(/_/g, ' ').toLowerCase()}</span>}
      </td>
    </tr>
  );
}

export function CustomerDashboard() {
  const session = useSession();
  const wallets = useWallets();
  const transfers = useTransfers();
  const recent = transfers.data?.pages[0]?.data.slice(0, 6) ?? [];
  return (
    <>
      <PageHeader
        title={`Hello, ${session.name.split(' ')[0]}`}
        description="Your wallets and recent activity. All balances are simulated."
        actions={
          <Link href="/app/transfers" className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white">
            Send money
          </Link>
        }
      />
      <QueryState isLoading={wallets.isLoading} error={wallets.error}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {wallets.data?.map((w) => (
            <Link
              key={w.id}
              href={`/app/wallets/${w.id}`}
              className="block rounded-xl border border-slate-200 bg-white p-5 shadow-sm hover:border-indigo-300"
              aria-label={`${w.name} wallet ${w.accountNumber}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium">{w.name}</span>
                {w.status !== 'active' ? <Badge tone="red">{w.status}</Badge> : <SimulatedBadge />}
              </div>
              <p className="mt-1 text-xs text-slate-500">{w.accountNumber}</p>
              <p className="mt-4 text-2xl font-semibold tabular-nums" data-testid={`balance-${w.accountNumber}`}>
                {formatMoney(w.balance)}
              </p>
              <p className="text-sm text-slate-600">
                Available {formatMoney(w.available)}
                {w.held.amountMinor > 0 && <span> · held {formatMoney(w.held)}</span>}
              </p>
            </Link>
          ))}
        </div>
      </QueryState>
      <Card title="Recent transfers" className="mt-6">
        <QueryState isLoading={transfers.isLoading} error={transfers.error}>
          {recent.length === 0 ? (
            <EmptyState title="No transfers yet" description="Money you send or receive will show up here." />
          ) : (
            <table className="w-full text-sm">
              <caption className="sr-only">Recent transfers</caption>
              <tbody className="divide-y divide-slate-100">
                {recent.map((t) => (
                  <TransferRow key={t.id} t={t} />
                ))}
              </tbody>
            </table>
          )}
        </QueryState>
      </Card>
    </>
  );
}
