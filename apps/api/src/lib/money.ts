/**
 * Money in the API is always an integer number of minor units (paise/cents). Clients send and receive
 * decimal strings ("1250.50"); floats never touch an amount. Minor-unit integers stay far below
 * Number.MAX_SAFE_INTEGER because amounts are capped (MAX_TRANSACTION_MINOR, DB checks).
 */
import { z } from 'zod';

export const CURRENCIES = ['INR', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

const AMOUNT = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;

export function parseAmount(value: string): number {
  if (!AMOUNT.test(value)) throw new Error('invalid amount');
  const [whole, frac = ''] = value.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

export function formatMinor(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export const money = (minor: number, currency: string) => ({ amount: formatMinor(minor), amountMinor: minor, currency });

/** Zod field: a positive decimal string with at most two decimals, converted to minor units. */
export const amountField = z
  .string({ required_error: 'Amount is required.', invalid_type_error: 'Send the amount as a string, e.g. "250.00".' })
  .trim()
  .regex(AMOUNT, 'Enter an amount like 250 or 250.50 (at most two decimals).')
  .transform(parseAmount)
  .refine((v) => v > 0, 'Amount must be greater than zero.');

/** Integer division rounded half-to-even (banker's rounding), matching Python's ROUND_HALF_EVEN. */
export function divRoundHalfEven(numerator: number, denominator: number): number {
  const q = Math.floor(numerator / denominator);
  const r = numerator - q * denominator;
  const twice = 2 * r;
  if (twice > denominator) return q + 1;
  if (twice < denominator) return q;
  return q % 2 === 0 ? q : q + 1;
}

/**
 * Transfer fee schedule (same rule as services/analytics/app/fees.py, checked against
 * fixtures/fee-vectors.json by both test suites): free up to 1,000.00; above that 0.50 % rounded
 * half-even to the minor unit, clamped to [5.00, 250.00].
 */
export const FEE_SCHEDULE = { freeUpToMinor: 100_000, bps: 50, minFeeMinor: 500, maxFeeMinor: 25_000 } as const;

export function transferFee(amountMinor: number): number {
  if (amountMinor <= FEE_SCHEDULE.freeUpToMinor) return 0;
  const fee = divRoundHalfEven(amountMinor * FEE_SCHEDULE.bps, 10_000);
  return Math.min(Math.max(fee, FEE_SCHEDULE.minFeeMinor), FEE_SCHEDULE.maxFeeMinor);
}
