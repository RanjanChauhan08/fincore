import type { Money, TransferStatus } from './types';

const SYMBOL: Record<string, string> = { INR: '₹', USD: '$' };

/** Formats a decimal string without converting it to a float first. */
export function formatMoney(m: Pick<Money, 'amount' | 'currency'> | { amount: string; currency: string }): string {
  const [whole = '0', frac = '00'] = m.amount.replace('-', '').split('.');
  const grouped = m.currency === 'INR' ? whole.replace(/(\d)(?=(\d\d)+\d$)/g, '$1,') : whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${m.amount.startsWith('-') ? '−' : ''}${SYMBOL[m.currency] ?? `${m.currency} `}${grouped}.${frac.padEnd(2, '0')}`;
}

export const TRANSFER_STATUS: Record<TransferStatus, { label: string; tone: 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'indigo' }> = {
  pending_confirmation: { label: 'Awaiting confirmation', tone: 'amber' },
  completed: { label: 'Completed', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
  reversed: { label: 'Reversed', tone: 'indigo' },
};

export const PAYMENT_STATUS = {
  requires_confirmation: { label: 'Awaiting payment', tone: 'amber' },
  processing: { label: 'Processing', tone: 'blue' },
  succeeded: { label: 'Succeeded', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  canceled: { label: 'Cancelled', tone: 'gray' },
} as const;

export const DISPUTE_STATUS = {
  open: { label: 'Open', tone: 'amber' },
  under_review: { label: 'Under review', tone: 'blue' },
  resolved_customer: { label: 'Resolved in your favour', tone: 'green' },
  resolved_rejected: { label: 'Not upheld', tone: 'gray' },
} as const;

export function formatDateTime(value: string): string {
  return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const today = () => new Date().toISOString().slice(0, 10);
export const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
