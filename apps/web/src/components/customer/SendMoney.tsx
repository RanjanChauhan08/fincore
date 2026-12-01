'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { ApiError, bff, newIdempotencyKey } from '@/lib/bff';
import { applyServerErrors } from '@/lib/form-errors';
import { formatMoney, TRANSFER_STATUS } from '@/lib/format';
import { useBeneficiaries, useWallets } from '@/lib/queries';
import type { MfaChallenge, Money, Transfer } from '@/lib/types';
import { otpSchema, transferSchema, AMOUNT } from '@/lib/validation/schemas';

type Values = z.infer<typeof transferSchema>;
interface Quote {
  fee: Money;
  total: Money;
  requiresConfirmation: boolean;
}

/**
 * Send money. One Idempotency-Key is created per transfer attempt and reused if the user presses the
 * button again (double click, network retry), so the API can never pay twice. A new key is made only
 * after the attempt finishes.
 */
export function SendMoney() {
  const qc = useQueryClient();
  const wallets = useWallets();
  const beneficiaries = useBeneficiaries();
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [pending, setPending] = useState<{ transfer: Transfer; confirmation: MfaChallenge } | null>(null);
  const [done, setDone] = useState<Transfer | null>(null);
  const key = useRef(newIdempotencyKey());
  const form = useForm<Values>({
    resolver: zodResolver(transferSchema),
    defaultValues: { fromWalletId: '', beneficiaryId: '', amount: '', note: '' },
  });
  const otp = useForm<{ code: string }>({ resolver: zodResolver(otpSchema), defaultValues: { code: '' } });
  const amount = form.watch('amount');
  const fromWallet = wallets.data?.find((w) => w.id === form.watch('fromWalletId'));

  useEffect(() => {
    if (!wallets.data?.[0] || form.getValues('fromWalletId')) return;
    form.setValue('fromWalletId', wallets.data.find((w) => w.currency === 'INR')?.id ?? wallets.data[0].id);
  }, [wallets.data, form]);

  useEffect(() => {
    if (!AMOUNT.test(amount ?? '') || Number(amount) <= 0) return setQuote(null);
    const t = setTimeout(() => {
      bff<{ data: Quote }>('transfers/quote', { method: 'POST', body: { amount, currency: fromWallet?.currency ?? 'INR' } })
        .then((r) => setQuote(r.data))
        .catch(() => setQuote(null));
    }, 300);
    return () => clearTimeout(t);
  }, [amount, fromWallet?.currency]);

  const refresh = () =>
    Promise.all([qc.invalidateQueries({ queryKey: ['wallets'] }), qc.invalidateQueries({ queryKey: ['transfers', 'paged'] })]);

  async function onSubmit(values: Values) {
    setError(null);
    setDone(null);
    try {
      const res = await bff<{ data: Transfer; confirmation?: MfaChallenge }>('transfers', {
        method: 'POST',
        body: { ...values, note: values.note || undefined },
        idempotencyKey: key.current,
      });
      key.current = newIdempotencyKey();
      if (res.confirmation) setPending({ transfer: res.data, confirmation: res.confirmation });
      else {
        setDone(res.data);
        form.reset({ ...values, amount: '', note: '' });
      }
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) key.current = newIdempotencyKey(); // a definite answer; next attempt is new
      setError(applyServerErrors(err, values, form.setError));
    }
  }

  async function onConfirm({ code }: { code: string }) {
    setError(null);
    try {
      const res = await bff<{ data: Transfer }>(`transfers/${pending!.transfer.id}/confirm`, { method: 'POST', body: { code } });
      setPending(null);
      setDone(res.data);
      otp.reset();
      form.reset({ ...form.getValues(), amount: '', note: '' });
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  async function onCancel() {
    await bff(`transfers/${pending!.transfer.id}/cancel`, { method: 'POST' }).catch(() => undefined);
    setPending(null);
    await refresh();
  }

  if (pending)
    return (
      <Card title="Confirm this transfer">
        <form onSubmit={otp.handleSubmit(onConfirm)} noValidate className="space-y-3" aria-label="Confirm transfer">
          <p className="text-sm">
            {formatMoney(pending.transfer.amount)} to {pending.transfer.to.nickname ?? pending.transfer.to.accountNumber} (fee{' '}
            {formatMoney(pending.transfer.fee)}). The money is held until you confirm. Enter the code sent by SMS (simulated).
          </p>
          {pending.confirmation.devCode && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm">
              Demo mode: code <strong data-testid="transfer-dev-code">{pending.confirmation.devCode}</strong>
            </p>
          )}
          <FormAlert message={error} />
          <Field id="confirm-code" label="Verification code" error={otp.formState.errors.code?.message} required>
            {(p) => <input {...p} {...otp.register('code')} inputMode="numeric" maxLength={6} className={inputClassName} />}
          </Field>
          <div className="flex gap-2">
            <SubmitButton pending={otp.formState.isSubmitting} pendingLabel="Confirming…" fullWidth={false}>
              Confirm transfer
            </SubmitButton>
            <button type="button" onClick={onCancel} className="rounded-md border border-slate-300 px-4 py-2 text-sm">
              Cancel and release funds
            </button>
          </div>
        </form>
      </Card>
    );

  return (
    <Card title="Send money">
      {beneficiaries.data?.length === 0 && (
        <p className="mb-3 text-sm">
          You have no beneficiaries yet.{' '}
          <Link className="text-indigo-700 underline" href="/app/beneficiaries">
            Add one first
          </Link>
          .
        </p>
      )}
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="grid gap-4 sm:grid-cols-2" aria-label="Send money">
        <div className="sm:col-span-2">
          <FormAlert message={error} />
          {done && (
            <div role="status" className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
              Sent {formatMoney(done.amount)} to {done.to.nickname ?? done.to.accountNumber}.{' '}
              <Badge tone={TRANSFER_STATUS[done.status].tone}>{TRANSFER_STATUS[done.status].label}</Badge>
            </div>
          )}
        </div>
        <Field id="fromWalletId" label="From wallet" error={form.formState.errors.fromWalletId?.message} required>
          {(p) => (
            <select {...p} {...form.register('fromWalletId')} className={inputClassName}>
              {wallets.data?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.accountNumber}) · available {formatMoney(w.available)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="beneficiaryId" label="To" error={form.formState.errors.beneficiaryId?.message} required>
          {(p) => (
            <select {...p} {...form.register('beneficiaryId')} className={inputClassName}>
              <option value="">Choose a beneficiary…</option>
              {beneficiaries.data
                ?.filter((b) => !fromWallet || b.currency === fromWallet.currency)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nickname} · {b.accountNumber}
                  </option>
                ))}
            </select>
          )}
        </Field>
        <Field
          id="amount"
          label={`Amount (${fromWallet?.currency ?? 'INR'})`}
          error={form.formState.errors.amount?.message}
          hint="Transfers of 10,000.00 or more need a one-time code."
          required
        >
          {(p) => <input {...p} {...form.register('amount')} inputMode="decimal" placeholder="0.00" className={inputClassName} />}
        </Field>
        <Field id="note" label="Note (optional)" error={form.formState.errors.note?.message}>
          {(p) => <input {...p} {...form.register('note')} maxLength={140} className={inputClassName} />}
        </Field>
        <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600" aria-live="polite" data-testid="quote">
            {quote ? (
              <>
                Fee {formatMoney(quote.fee)} · total {formatMoney(quote.total)}
                {quote.requiresConfirmation && ' · needs confirmation'}
              </>
            ) : (
              'Enter an amount to see the fee.'
            )}
          </p>
          <SubmitButton pending={form.formState.isSubmitting} pendingLabel="Sending…" fullWidth={false}>
            Send
          </SubmitButton>
        </div>
      </form>
    </Card>
  );
}
