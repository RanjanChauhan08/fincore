'use client';

import Link from 'next/link';
import { PageHeader } from '@/components/layout/PageHeader';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { can, ROLE_LABELS } from '@/lib/auth/roles';
import { formatMoney } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Money } from '@/lib/types';

interface Report {
  transfersByStatus: { status: string; count: number; volume: Money }[];
  walletLiabilities: { wallets: number; total: Money }[];
  feeRevenue: Money[];
  openAlerts: { severity: string; n: number }[];
  disputes: { status: string; n: number }[];
  ledger: { ok: boolean; balanced: boolean; negativeWallets: number; balanceDrift: unknown[] };
  last24h: { total?: number; hourly?: number[]; unavailable?: boolean };
}

export function OpsOverview() {
  const { role, name } = useSession();
  const report = useData<Report>(can(role, 'reports:read') ? 'ops/reports/summary' : null);
  return (
    <>
      <PageHeader
        title="Operations"
        description={`Signed in as ${name} (${ROLE_LABELS[role]}). Everything here uses synthetic data and simulated funds.`}
      />
      {!can(role, 'reports:read') ? (
        <Card title="Your work">
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>
              <Link className="text-indigo-700 underline" href="/ops/disputes">
                Dispute queue
              </Link>
            </li>
            <li>
              <Link className="text-indigo-700 underline" href="/ops/customers">
                Look up a customer
              </Link>
            </li>
            <li>
              <Link className="text-indigo-700 underline" href="/ops/risk">
                Risk alerts
              </Link>
            </li>
          </ul>
        </Card>
      ) : (
        <QueryState isLoading={report.isLoading} error={report.error}>
          {report.data && (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Card title="Ledger health">
                <p className="text-lg font-semibold" data-testid="ledger-health">
                  {report.data.ledger.ok ? <Badge tone="green">Balanced</Badge> : <Badge tone="red">Needs attention</Badge>}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Debits = credits; cached balances match entries; {report.data.ledger.negativeWallets} negative wallets.
                </p>
              </Card>
              <Card title="Customer money held">
                {report.data.walletLiabilities.map((l) => (
                  <p key={l.total.currency} className="tabular-nums">
                    {formatMoney(l.total)} <span className="text-xs text-slate-500">in {l.wallets} wallets</span>
                  </p>
                ))}
              </Card>
              <Card title="Fee revenue">
                {report.data.feeRevenue.map((f) => (
                  <p key={f.currency} className="tabular-nums">
                    {formatMoney(f)}
                  </p>
                ))}
              </Card>
              <Card title="Open risk alerts">
                {report.data.openAlerts.length === 0 ? (
                  <p className="text-sm text-slate-500">None</p>
                ) : (
                  report.data.openAlerts.map((a) => (
                    <p key={a.severity}>
                      <Badge tone={a.severity === 'high' ? 'red' : a.severity === 'medium' ? 'amber' : 'gray'}>{a.severity}</Badge> {a.n}
                    </p>
                  ))
                )}
              </Card>
              <Card title="Transfers by status" className="md:col-span-2">
                <ul className="text-sm">
                  {report.data.transfersByStatus.map((t) => (
                    <li key={`${t.status}-${t.volume.currency}`} className="flex justify-between">
                      <span>{t.status.replace(/_/g, ' ')}</span>
                      <span className="tabular-nums">
                        {t.count} · {formatMoney(t.volume)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title="Last 24 hours (finance engine)" className="md:col-span-2">
                {report.data.last24h.unavailable ? (
                  <p className="text-sm text-amber-700">Analytics service unavailable; core figures above are unaffected.</p>
                ) : (
                  <>
                    <p className="text-sm">{report.data.last24h.total} transactions</p>
                    <div className="mt-2 flex h-16 items-end gap-0.5" aria-label="Transactions per hour, last 24 hours" role="img">
                      {(report.data.last24h.hourly ?? []).map((n, i, all) => (
                        <div
                          key={i}
                          className="flex-1 rounded-t bg-indigo-400"
                          style={{ height: `${(n / Math.max(1, ...all)) * 100}%` }}
                          title={`${n}`}
                        />
                      ))}
                    </div>
                  </>
                )}
              </Card>
            </div>
          )}
        </QueryState>
      )}
    </>
  );
}
