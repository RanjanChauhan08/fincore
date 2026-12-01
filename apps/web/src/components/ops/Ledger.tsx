'use client';

import { useState } from 'react';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btn, btnSecondary, Table } from '@/components/ui/Table';
import { FormAlert } from '@/components/forms/FormAlert';
import { can } from '@/lib/auth/roles';
import { ApiError, bff } from '@/lib/bff';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Money } from '@/lib/types';

interface Trial {
  accounts: { kind: string; type: string; accounts: number; balance: Money }[];
  invariants: {
    ok: boolean;
    balanced: boolean;
    byCurrency: { currency: string; debitsMinor: number; creditsMinor: number }[];
    balanceDrift: unknown[];
    negativeWallets: number;
  };
}
interface Settlement {
  id: string;
  status: 'pending' | 'settled' | 'failed';
  amount: Money;
  itemCount: number;
  failureReason: string | null;
  createdAt: string;
}
interface Run {
  id: string;
  clean: boolean;
  summary: Record<string, number>;
  created_at: string;
}
interface RunDetail {
  id: string;
  clean: boolean;
  providerTotal: Money;
  ledgerTotal: Money;
  items: { kind: string; ref: string; details: Record<string, unknown> }[];
}

export function LedgerView() {
  const { role } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const trial = useData<Trial>('ops/ledger/trial-balance');
  const settlements = useData<Settlement[]>('ops/settlements');
  const runs = useData<Run[]>(can(role, 'reconciliation:run') ? 'ops/reconciliation/runs' : null);
  const run = useData<RunDetail>(runId ? `ops/reconciliation/runs/${runId}` : null);

  async function settle(simulateFailure: boolean) {
    setError(null);
    try {
      await bff('ops/settlements', { method: 'POST', body: { currency: 'INR', simulateFailure } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Settlement failed.');
    }
    await Promise.all([settlements.refetch(), trial.refetch()]);
  }
  async function reconcile() {
    setError(null);
    try {
      const r = await bff<{ data: RunDetail }>('ops/reconciliation/runs', { method: 'POST', body: { currency: 'INR' } });
      setRunId(r.data.id);
      await runs.refetch();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Reconciliation failed.');
    }
  }

  return (
    <div className="space-y-8">
      <FormAlert message={error} />
      <QueryState isLoading={trial.isLoading} error={trial.error}>
        {trial.data && (
          <Card title="Trial balance">
            <p className="mb-3" data-testid="invariants">
              {trial.data.invariants.ok ? <Badge tone="green">Ledger balanced</Badge> : <Badge tone="red">Ledger invariant broken</Badge>}{' '}
              {trial.data.invariants.byCurrency.map((c) => (
                <span key={c.currency} className="ml-2 text-sm text-slate-600">
                  {c.currency}: debits {formatMoney({ amount: (c.debitsMinor / 100).toFixed(2), currency: c.currency })} = credits{' '}
                  {formatMoney({ amount: (c.creditsMinor / 100).toFixed(2), currency: c.currency })}
                </span>
              ))}
            </p>
            <Table caption="Balances by account kind" head={['Kind', 'Type', 'Accounts', 'Balance']}>
              {trial.data.accounts.map((a) => (
                <tr key={`${a.kind}-${a.balance.currency}`}>
                  <td className="px-3 py-2">{a.kind.replace(/_/g, ' ')}</td>
                  <td className="px-3 py-2">{a.type}</td>
                  <td className="px-3 py-2">{a.accounts}</td>
                  <td className="px-3 py-2 tabular-nums">{formatMoney(a.balance)}</td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </QueryState>

      <Card title="Provider settlement">
        {can(role, 'settlements:run') && (
          <div className="mb-3 flex gap-2">
            <button type="button" className={btn} onClick={() => settle(false)}>
              Run settlement (INR)
            </button>
            <button type="button" className={btnSecondary} onClick={() => settle(true)}>
              Simulate failed payout
            </button>
          </div>
        )}
        <QueryState isLoading={settlements.isLoading} error={settlements.error}>
          <Table caption="Settlements" head={['Date', 'Amount', 'Payments', 'Status', 'Reason']}>
            {settlements.data?.map((s) => (
              <tr key={s.id}>
                <td className="px-3 py-2 text-slate-600">{formatDateTime(s.createdAt)}</td>
                <td className="px-3 py-2 tabular-nums">{formatMoney(s.amount)}</td>
                <td className="px-3 py-2">{s.itemCount}</td>
                <td className="px-3 py-2">
                  <Badge tone={s.status === 'settled' ? 'green' : s.status === 'failed' ? 'red' : 'amber'}>{s.status}</Badge>
                </td>
                <td className="px-3 py-2 text-slate-600">{s.failureReason ?? '—'}</td>
              </tr>
            ))}
          </Table>
        </QueryState>
      </Card>

      {can(role, 'reconciliation:run') && (
        <Card title="Reconciliation (provider vs ledger)">
          <button type="button" className={btn} onClick={reconcile}>
            Run reconciliation
          </button>
          <ul className="mt-3 space-y-1 text-sm">
            {runs.data?.map((r) => (
              <li key={r.id}>
                <button type="button" className="text-indigo-700 underline" onClick={() => setRunId(r.id)}>
                  {formatDateTime(r.created_at)}
                </button>{' '}
                {r.clean ? <Badge tone="green">clean</Badge> : <Badge tone="red">exceptions</Badge>}{' '}
                <span className="text-slate-500">
                  {Object.entries(r.summary)
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(', ')}
                </span>
              </li>
            ))}
          </ul>
          {run.data && (
            <div className="mt-4">
              <p className="text-sm">
                Provider {formatMoney(run.data.providerTotal)} · Ledger {formatMoney(run.data.ledgerTotal)}
              </p>
              <Table caption="Reconciliation items" head={['Result', 'Provider reference', 'Details']}>
                {run.data.items
                  .filter((i) => i.kind !== 'matched')
                  .map((i) => (
                    <tr key={`${i.kind}-${i.ref}`}>
                      <td className="px-3 py-2">
                        <Badge tone="red">{i.kind.replace(/_/g, ' ')}</Badge>
                      </td>
                      <td className="px-3 py-2">
                        <code>{i.ref}</code>
                      </td>
                      <td className="px-3 py-2 text-slate-600">{JSON.stringify(i.details)}</td>
                    </tr>
                  ))}
              </Table>
              <p className="mt-1 text-xs text-slate-500">
                {run.data.items.filter((i) => i.kind === 'matched').length} matched items hidden.
              </p>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
