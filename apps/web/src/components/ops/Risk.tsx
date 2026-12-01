'use client';

import { useState } from 'react';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { btn, btnSecondary, Table } from '@/components/ui/Table';
import { FormAlert } from '@/components/forms/FormAlert';
import { can } from '@/lib/auth/roles';
import { ApiError, bff } from '@/lib/bff';
import { formatDateTime } from '@/lib/format';
import { useData } from '@/lib/queries';

interface Alert {
  id: string;
  rule: string;
  severity: 'low' | 'medium' | 'high';
  score: number;
  reason: string;
  status: string;
  customer_name: string | null;
  created_at: string;
  review_note: string | null;
}

export function RiskAlerts() {
  const { role } = useSession();
  const [status, setStatus] = useState('open');
  const [error, setError] = useState<string | null>(null);
  const [scan, setScan] = useState<string | null>(null);
  const q = useData<{ alerts: Alert[]; disclaimer: string }>(`ops/risk/alerts${status ? `?status=${status}` : ''}`);

  async function runScan() {
    setError(null);
    try {
      const r = await bff<{ data: { evaluated: number; alertsCreated: number } }>('ops/risk/scan', { method: 'POST', body: { hours: 24 } });
      setScan(`Scanned ${r.data.evaluated} transactions from the last 24 hours; ${r.data.alertsCreated} new alerts.`);
      await q.refetch();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Scan failed.');
    }
  }
  async function review(a: Alert, next: 'acknowledged' | 'dismissed' | 'escalated') {
    const note = window.prompt(`Note for marking this alert ${next}:`);
    if (!note) return;
    try {
      await bff(`ops/risk/alerts/${a.id}`, { method: 'PATCH', body: { status: next, note } });
      await q.refetch();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Update failed.');
    }
  }

  return (
    <>
      <p role="note" className="mb-4 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
        Risk scores are <strong>decision support</strong> from rule-based analytics on synthetic data. They are not proof of fraud and never
        block a customer on their own; every alert needs a human review.
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {['open', 'acknowledged', 'escalated', 'dismissed', ''].map((s) => (
          <button
            key={s || 'all'}
            type="button"
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
            className={status === s ? btn : btnSecondary}
          >
            {s || 'All'}
          </button>
        ))}
        {can(role, 'risk:manage') && (
          <button type="button" className={`${btn} ml-auto`} onClick={runScan}>
            Run risk scan
          </button>
        )}
      </div>
      <FormAlert message={error} />
      {scan && (
        <p role="status" className="mb-3 text-sm text-slate-700">
          {scan}
        </p>
      )}
      <QueryState isLoading={q.isLoading} error={q.error}>
        {q.data?.alerts.length === 0 ? (
          <EmptyState title="No alerts" description="Nothing needs review in this view." />
        ) : (
          <Table caption="Risk alerts" head={['Raised', 'Customer', 'Rule', 'Severity', 'Why', 'Status', '']}>
            {q.data?.alerts.map((a) => (
              <tr key={a.id}>
                <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDateTime(a.created_at)}</td>
                <td className="px-3 py-2">{a.customer_name ?? 'Platform'}</td>
                <td className="px-3 py-2">
                  <code>{a.rule}</code>
                </td>
                <td className="px-3 py-2">
                  <Badge tone={a.severity === 'high' ? 'red' : a.severity === 'medium' ? 'amber' : 'gray'}>
                    {a.severity} · {a.score}
                  </Badge>
                </td>
                <td className="px-3 py-2 max-w-sm text-slate-700">
                  {a.reason}
                  {a.review_note && <span className="block text-xs text-slate-500">Note: {a.review_note}</span>}
                </td>
                <td className="px-3 py-2">{a.status}</td>
                <td className="space-x-1 px-3 py-2 whitespace-nowrap">
                  {can(role, 'risk:manage') && a.status === 'open' && (
                    <>
                      <button type="button" className={btnSecondary} onClick={() => review(a, 'acknowledged')}>
                        Acknowledge
                      </button>
                      <button type="button" className={btnSecondary} onClick={() => review(a, 'escalated')}>
                        Escalate
                      </button>
                      <button type="button" className={btnSecondary} onClick={() => review(a, 'dismissed')}>
                        Dismiss
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </QueryState>
    </>
  );
}
