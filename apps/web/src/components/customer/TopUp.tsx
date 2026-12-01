'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadMore, Table } from '@/components/ui/Table';
import { bff, newIdempotencyKey } from '@/lib/bff';
import { applyServerErrors } from '@/lib/form-errors';
import { formatDateTime, formatMoney, PAYMENT_STATUS } from '@/lib/format';
import { useData, usePayments, useWallets } from '@/lib/queries';
import type { PaymentIntent } from '@/lib/types';
import { topUpSchema } from '@/lib/validation/schemas';

type Values = z.infer<typeof topUpSchema>;

/** Card top-up in test mode. The wallet is credited only when the provider's signed webhook arrives, so the screen polls until then. */
export function TopUp() {
  const qc = useQueryClient();
  const wallets = useWallets();
  const payments = usePayments();
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const form = useForm<Values>({
    resolver: zodResolver(topUpSchema),
    defaultValues: { walletId: '', amount: '', testCard: '4242424242424242' },
  });
  const status = useData<PaymentIntent>(current ? `payment-intents/${current}` : null, { refetchInterval: 1000 });
  const done = status.data && ['succeeded', 'failed', 'canceled'].includes(status.data.status);

  useEffect(() => {
    if (wallets.data?.[0] && !form.getValues('walletId')) form.setValue('walletId', wallets.data[0].id);
  }, [wallets.data, form]);
  useEffect(() => {
    if (done) {
      void qc.invalidateQueries({ queryKey: ['wallets'] });
      void qc.invalidateQueries({ queryKey: ['payment-intents', 'paged'] });
    }
  }, [done, qc]);

  async function onSubmit(values: Values) {
    setError(null);
    try {
      const created = await bff<{ data: PaymentIntent }>('payment-intents', {
        method: 'POST',
        body: { walletId: values.walletId, amount: values.amount },
        idempotencyKey: key.current,
      });
      await bff(`payment-intents/${created.data.id}/confirm`, { method: 'POST', body: { testCard: values.testCard } });
      key.current = newIdempotencyKey();
      setCurrent(created.data.id);
      form.reset({ ...values, amount: '' });
    } catch (err) {
      setError(applyServerErrors(err, values, form.setError));
    }
  }

  const items = payments.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
      <Card title="Add money by card (test mode)">
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-3" aria-label="Add money">
          <FormAlert message={error} />
          {status.data && (
            <div role="status" className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              Top-up of {formatMoney(status.data.amount)}:{' '}
              <Badge tone={PAYMENT_STATUS[status.data.status].tone}>{PAYMENT_STATUS[status.data.status].label}</Badge>
              {!done && <span className="ml-1 text-slate-500">waiting for the provider…</span>}
            </div>
          )}
          <Field id="walletId" label="Wallet" error={form.formState.errors.walletId?.message} required>
            {(p) => (
              <select {...p} {...form.register('walletId')} className={inputClassName}>
                {wallets.data?.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.currency})
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field id="topup-amount" label="Amount" error={form.formState.errors.amount?.message} required>
            {(p) => <input {...p} {...form.register('amount')} inputMode="decimal" placeholder="500.00" className={inputClassName} />}
          </Field>
          <Field id="testCard" label="Test card" hint="Only provider test cards are accepted. No real card data." required>
            {(p) => (
              <select {...p} {...form.register('testCard')} className={inputClassName}>
                <option value="4242424242424242">4242 4242 4242 4242 (succeeds)</option>
                <option value="4000000000000002">4000 0000 0000 0002 (declined)</option>
              </select>
            )}
          </Field>
          <SubmitButton pending={form.formState.isSubmitting} pendingLabel="Paying…">
            Pay with test card
          </SubmitButton>
        </form>
      </Card>
      <section aria-labelledby="topups">
        <h2 id="topups" className="mb-2 font-semibold">
          Your top-ups
        </h2>
        {items.length === 0 ? (
          <EmptyState title="No top-ups yet" description="Card top-ups will appear here." />
        ) : (
          <Table caption="Top-ups" head={['Date', 'Amount', 'Status', 'Refunded']}>
            {items.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2 text-slate-600">{formatDateTime(p.createdAt)}</td>
                <td className="px-3 py-2 tabular-nums">{formatMoney(p.amount)}</td>
                <td className="px-3 py-2">
                  <Badge tone={PAYMENT_STATUS[p.status].tone}>{PAYMENT_STATUS[p.status].label}</Badge>
                  {p.failureReason && <span className="ml-1 text-xs text-red-700">{p.failureReason}</span>}
                </td>
                <td className="px-3 py-2 tabular-nums">{p.refunded.amountMinor ? formatMoney(p.refunded) : '—'}</td>
              </tr>
            ))}
          </Table>
        )}
        <LoadMore hasNext={Boolean(payments.hasNextPage)} fetching={payments.isFetchingNextPage} onClick={() => payments.fetchNextPage()} />
      </section>
    </div>
  );
}
