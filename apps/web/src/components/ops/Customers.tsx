'use client';

import { useState } from 'react';
import { TransferRow } from '@/components/customer/Dashboard';
import { useReauth } from '@/components/providers/ReauthProvider';
import { useSession } from '@/components/providers/SessionContext';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { QueryState } from '@/components/ui/QueryState';
import { btnDanger, btnSecondary, Table } from '@/components/ui/Table';
import { inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { can } from '@/lib/auth/roles';
import { ApiError, bff } from '@/lib/bff';
import { formatMoney } from '@/lib/format';
import { useData } from '@/lib/queries';
import type { Transfer, Wallet } from '@/lib/types';

interface Row {
  id: string;
  name: string;
  email: string;
  kyc_status: string;
  risk_tier: string;
  open_alerts: number;
}
interface Detail {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  kyc_status: string;
  risk_tier: string;
  city: string | null;
  wallets: Wallet[];
  recentTransfers: Transfer[];
}

export function CustomerSearch() {
  const { role } = useSession();
  const reauth = useReauth();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useData<Row[]>(`ops/customers?q=${encodeURIComponent(term)}`);
  const detail = useData<Detail>(selected ? `ops/customers/${selected}` : null);

  async function toggleFreeze(w: Wallet) {
    const reason = window.prompt(`Reason to ${w.status === 'frozen' ? 'unfreeze' : 'freeze'} ${w.accountNumber}?`);
    if (!reason) return;
    setError(null);
    try {
      await reauth(() => bff(`ops/wallets/${w.id}/${w.status === 'frozen' ? 'unfreeze' : 'freeze'}`, { method: 'POST', body: { reason } }));
      await detail.refetch();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'REAUTH_CANCELLED')) setError(err instanceof ApiError ? err.message : 'Failed.');
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
      <div>
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setTerm(q);
          }}
          className="mb-3 flex gap-2"
        >
          <label htmlFor="customer-q" className="sr-only">
            Search customers
          </label>
          <input id="customer-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" className={inputClassName} />
          <button type="submit" className={btnSecondary}>
            Search
          </button>
        </form>
        <QueryState isLoading={list.isLoading} error={list.error}>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {list.data?.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setSelected(c.id)}
                  aria-pressed={selected === c.id}
                  className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50"
                >
                  <span className="font-medium">{c.name}</span> <span className="text-slate-500">{c.email}</span>
                  {c.open_alerts > 0 && <Badge tone="red">{c.open_alerts} alerts</Badge>}
                </button>
              </li>
            ))}
          </ul>
        </QueryState>
      </div>
      <div>
        {!selected ? (
          <p className="text-sm text-slate-500">Select a customer to see their wallets and recent transfers.</p>
        ) : (
          <QueryState isLoading={detail.isLoading} error={detail.error}>
            {detail.data && (
              <>
                <Card title={detail.data.name}>
                  <p className="text-sm">
                    {detail.data.email} · {detail.data.phone ?? 'no phone'} · {detail.data.city ?? '—'}
                  </p>
                  <p className="mt-1 text-sm">
                    KYC <Badge>{detail.data.kyc_status}</Badge> Risk tier <Badge>{detail.data.risk_tier}</Badge>
                  </p>
                </Card>
                <FormAlert message={error} />
                <h2 className="mb-2 mt-6 font-semibold">Wallets</h2>
                <Table caption="Customer wallets" head={['Account', 'Balance', 'Available', 'Status', '']}>
                  {detail.data.wallets.map((w) => (
                    <tr key={w.id}>
                      <td className="px-3 py-2">
                        {w.accountNumber} · {w.name}
                      </td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(w.balance)}</td>
                      <td className="px-3 py-2 tabular-nums">{formatMoney(w.available)}</td>
                      <td className="px-3 py-2">
                        <Badge tone={w.status === 'active' ? 'green' : 'red'}>{w.status}</Badge>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {can(role, 'accounts:freeze') && (
                          <button type="button" className={btnDanger} onClick={() => toggleFreeze(w)}>
                            {w.status === 'frozen' ? 'Unfreeze' : 'Freeze'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </Table>
                <h2 className="mb-2 mt-6 font-semibold">Recent transfers</h2>
                <Table caption="Recent transfers" head={['Date', 'Party', 'Amount', 'Status']}>
                  {detail.data.recentTransfers.map((t) => (
                    <TransferRow key={t.id} t={t} />
                  ))}
                </Table>
              </>
            )}
          </QueryState>
        )}
      </div>
    </div>
  );
}
