import { z } from 'zod';

/** Client-side checks for fast feedback. The API validates everything again; these are not security controls. */
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1, 'Email is required.').email('Enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});
export const otpSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});

export const AMOUNT = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;
export const amount = z
  .string()
  .trim()
  .min(1, 'Amount is required.')
  .regex(AMOUNT, 'Enter an amount like 250 or 250.50.')
  .refine((v) => Number(v) > 0, 'Amount must be greater than zero.');

export const transferSchema = z.object({
  fromWalletId: z.string().uuid('Choose a wallet.'),
  beneficiaryId: z.string().uuid('Choose a beneficiary.'),
  amount,
  note: z.string().max(140, 'Keep the note under 140 characters.').optional(),
});
export const beneficiarySchema = z.object({
  accountNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^FC\d{10}$/, 'Account numbers look like FC1000000001.'),
  nickname: z.string().trim().min(1, 'Nickname is required.').max(60),
});
export const topUpSchema = z.object({
  walletId: z.string().uuid('Choose a wallet.'),
  amount,
  testCard: z.enum(['4242424242424242', '4000000000000002']),
});
export const disputeSchema = z.object({
  transferId: z.string().uuid('Choose a transfer.'),
  reason: z.enum(['unauthorized', 'wrong_amount', 'not_received', 'duplicate', 'other']),
  description: z.string().trim().min(10, 'Describe the problem in at least 10 characters.').max(1000),
});
