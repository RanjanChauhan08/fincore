'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { Field, inputClassName } from '@/components/forms/Field';
import { FormAlert } from '@/components/forms/FormAlert';
import { SubmitButton } from '@/components/forms/SubmitButton';
import { useReauth } from '@/components/providers/ReauthProvider';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { QueryState } from '@/components/ui/QueryState';
import { btnDanger, Table } from '@/components/ui/Table';
import { ApiError, bff } from '@/lib/bff';
import { applyServerErrors } from '@/lib/form-errors';
import { useBeneficiaries } from '@/lib/queries';
import { beneficiarySchema } from '@/lib/validation/schemas';

type Values = z.infer<typeof beneficiarySchema>;

export function Beneficiaries() {
  const qc = useQueryClient();
  const reauth = useReauth();
  const list = useBeneficiaries();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(beneficiarySchema), defaultValues: { accountNumber: '', nickname: '' } });

  async function onSubmit(values: Values) {
    setError(null);
    try {
      await reauth(() => bff('beneficiaries', { method: 'POST', body: values }));
      form.reset();
      await qc.invalidateQueries({ queryKey: ['beneficiaries'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REAUTH_CANCELLED') return;
      setError(applyServerErrors(err, values, form.setError));
    }
  }

  async function remove(id: string) {
    await bff(`beneficiaries/${id}`, { method: 'DELETE' });
    await qc.invalidateQueries({ queryKey: ['beneficiaries'] });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <QueryState isLoading={list.isLoading} error={list.error}>
        {list.data?.length === 0 ? (
          <EmptyState title="No beneficiaries" description="Add a FinCore account number to send money to it." />
        ) : (
          <Table caption="Beneficiaries" head={['Nickname', 'Account', 'Holder', '']}>
            {list.data?.map((b) => (
              <tr key={b.id}>
                <td className="px-3 py-2 font-medium">{b.nickname}</td>
                <td className="px-3 py-2">
                  {b.accountNumber} <span className="text-slate-500">{b.currency}</span>
                </td>
                <td className="px-3 py-2">{b.holderName}</td>
                <td className="px-3 py-2 text-right">
                  <button type="button" className={btnDanger} onClick={() => remove(b.id)} aria-label={`Remove ${b.nickname}`}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </QueryState>
      <Card title="Add a beneficiary">
        <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-3" aria-label="Add a beneficiary">
          <p className="text-xs text-slate-500">For your security we ask for your password before adding a payee.</p>
          <FormAlert message={error} />
          <Field id="accountNumber" label="Account number" error={form.formState.errors.accountNumber?.message} required>
            {(p) => <input {...p} {...form.register('accountNumber')} placeholder="FC1000000003" className={inputClassName} />}
          </Field>
          <Field id="nickname" label="Nickname" error={form.formState.errors.nickname?.message} required>
            {(p) => <input {...p} {...form.register('nickname')} className={inputClassName} />}
          </Field>
          <SubmitButton pending={form.formState.isSubmitting} pendingLabel="Adding…">
            Add beneficiary
          </SubmitButton>
        </form>
      </Card>
    </div>
  );
}
