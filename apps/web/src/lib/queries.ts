'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { bff, type Paged } from './bff';
import type { Beneficiary, Dispute, PaymentIntent, Transfer, Wallet } from './types';

export const useData = <T>(path: string | null, opts: { refetchInterval?: number } = {}) =>
  useQuery({ queryKey: [path], queryFn: async () => (await bff<{ data: T }>(path!)).data, enabled: Boolean(path), ...opts });

/** Keyset pagination: "Load more" fetches the next page with the cursor the API returned. */
export const usePaged = <T>(path: string) =>
  useInfiniteQuery({
    queryKey: [path, 'paged'],
    queryFn: ({ pageParam }) => bff<Paged<T>>(`${path}${path.includes('?') ? '&' : '?'}limit=20${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });

export const useWallets = () => useData<Wallet[]>('wallets');
export const useBeneficiaries = () => useData<Beneficiary[]>('beneficiaries');
export const useTransfers = (status?: string) => usePaged<Transfer>(`transfers${status ? `?status=${status}` : ''}`);
export const usePayments = () => usePaged<PaymentIntent>('payment-intents');
export const useDisputes = (status?: string) => usePaged<Dispute>(`disputes${status ? `?status=${status}` : ''}`);
