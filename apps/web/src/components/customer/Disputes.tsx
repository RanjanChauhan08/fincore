'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { Table } from '@/components/ui/Table';
import { bff } from '@/lib/bff';
import { applyServerErrors } from '@/lib/form-errors';
import { DISPUTE_STATUS, formatDateTime, formatMoney } from '@/lib/format';
import { useDisputes, useTransfers } from '@/lib/queries';
import { disputeSchema } from '@/lib/validation/schemas';

type Values = z.infer<typeof disputeSchema>;
const REASONS = {
  unauthorized: 'I did not make this payment',
  wrong_amount: 'Wrong amount',
  not_received: 'Recipient did not receive it',
  duplicate: 'Charged twice',
  other: 'Something else',
};

export function CustomerDisputes() {
  const qc = useQueryClient();
  const disputes = useDisputes();
  const transfers = useTransfers('completed');
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const form = useForm<Values>({
    resolver: zodResolver(disputeSchema),
    defaultValues: { transferId: '', reason: 'unauthorized', description: '' },
  });
  const outgoing = (transfers.data?.pages.flatMap((p) => p.data) ?? []).filter((t) => t.direction === 'outgoing');
  const items = disputes.data?.pages.flatMap((p) => p.data) ?? [];

  async function onSubmit(values: Values) {
    setError(null);
    setOk(false);
    try {
      await bff('disputes', { method: 'POST', body: values });
      setOk(true);
      form.reset();
      await qc.invalidateQueries({ queryKey: ['disputes', 'paged'] });
    } catch (err) {
      setError(applyServerErrors(err, values, form.setError));
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
      <QueryState isLoading={disputes.isLoading} error={disputes.error}>
        {items.length === 0 ? (
          <EmptyState title="No disputes" description="If a transfer looks wrong, open a dispute and our team will review it." />
        ) : (
          <Table caption="Your disputes" head={['Opened', 'Reason', 'Status', 'Outcome']}>
            {items.map((d) => (
              <tr key={d.id}>
                <td className="px-3 py-2 text-slate-600">{formatDateTime(d.createdAt)}</td>
                <td className="px-3 py-2">{REASONS[d.reason as keyof typeof REASONS] ?? d.reason}</td>
                <td className="px-3 py-2">
                  <Badge tone={DISPUTE_STATUS[d.status].tone}>{DISPUTE_STATUS[d.status].label}</Badge>
                </td>
                <td className="px-3 py-2 text-slate-600">{d.resolutionNote ?? '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </QueryState>
      <Card title="Open a dispute">
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-3" aria-label="Open a dispute">
          <FormAlert message={error} />
          {ok && (
            <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
              Dispute opened. We will be in touch.
            </p>
          )}
          <Field id="transferId" label="Transfer" error={form.formState.errors.transferId?.message} required>
            {(p) => (
              <select {...p} {...form.register('transferId')} className={inputClassName}>
                <option value="">Choose a completed transfer…</option>
                {outgoing.map((t) => (
                  <option key={t.id} value={t.id}>
                    {formatDateTime(t.createdAt)} · {formatMoney(t.amount)} to {t.to.nickname ?? t.to.accountNumber}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field id="reason" label="Reason" required>
            {(p) => (
              <select {...p} {...form.register('reason')} className={inputClassName}>
                {Object.entries(REASONS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field id="description" label="What happened?" error={form.formState.errors.description?.message} required>
            {(p) => <textarea {...p} {...form.register('description')} rows={4} className={inputClassName} />}
          </Field>
          <SubmitButton pending={form.formState.isSubmitting} pendingLabel="Submitting…">
            Open dispute
          </SubmitButton>
        </form>
      </Card>
    </div>
  );
}
