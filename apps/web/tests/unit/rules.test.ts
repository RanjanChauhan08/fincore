// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { can, canAccess, homeFor } from '@/lib/auth/roles';
import { formatMoney } from '@/lib/format';
import { navFor } from '@/lib/navigation';
import { safeNext, verifyAccessToken } from '@/lib/auth/session';
import { transferSchema } from '@/lib/validation/schemas';
import { accessToken } from '../tokens';

describe('roles and navigation', () => {
  it('keeps customers and staff in their own areas', () => {
    expect(canAccess('customer', '/app/transfers')).toBe(true);
    expect(canAccess('customer', '/ops')).toBe(false);
    expect(canAccess('support_agent', '/app')).toBe(false);
    expect(canAccess('finance_admin', '/ops/ledger')).toBe(true);
    expect(homeFor('customer')).toBe('/app');
    expect(homeFor('operations_analyst')).toBe('/ops');
  });

  it('shows each staff role only the sections it can use', () => {
    const labels = (r: Parameters<typeof navFor>[0]) => navFor(r).map((n) => n.label);
    expect(labels('support_agent')).not.toContain('Ledger & settlement');
    expect(labels('finance_admin')).toContain('Ledger & settlement');
    expect(labels('platform_admin')).toContain('Administration');
    expect(labels('operations_analyst')).not.toContain('Administration');
    expect(can('support_agent', 'money:reverse')).toBe(false);
  });
});

describe('money formatting', () => {
  it('formats decimal strings without floating point and groups INR the Indian way', () => {
    expect(formatMoney({ amount: '1234567.50', currency: 'INR' })).toBe('₹12,34,567.50');
    expect(formatMoney({ amount: '1234567.50', currency: 'USD' })).toBe('$1,234,567.50');
    expect(formatMoney({ amount: '0.10', currency: 'INR' })).toBe('₹0.10');
    expect(formatMoney({ amount: '-19.99', currency: 'USD' })).toBe('−$19.99');
  });
});

describe('session token', () => {
  it('accepts API tokens and rejects other issuers or expired ones', async () => {
    expect((await verifyAccessToken(await accessToken({ role: 'finance_admin' })))?.role).toBe('finance_admin');
    expect(await verifyAccessToken(await accessToken({ issuer: 'someone-else' }))).toBeNull();
    expect(await verifyAccessToken(await accessToken({ expSeconds: -5 }))).toBeNull();
    expect(await verifyAccessToken(await accessToken({ role: 'superuser' }))).toBeNull();
    expect(await verifyAccessToken(await accessToken({ secret: 'x'.repeat(40) }))).toBeNull();
  });

  it('only allows same-site redirects', () => {
    expect(safeNext('/app/transfers')).toBe('/app/transfers');
    expect(safeNext('//evil.test')).toBe('/');
    expect(safeNext('https://evil.test')).toBe('/');
  });
});

describe('client validation', () => {
  it('requires decimal-string amounts with at most two decimals', () => {
    const base = { fromWalletId: '11111111-1111-4111-8111-111111111111', beneficiaryId: '11111111-1111-4111-8111-111111111111' };
    expect(transferSchema.safeParse({ ...base, amount: '250.50' }).success).toBe(true);
    expect(transferSchema.safeParse({ ...base, amount: '250.505' }).success).toBe(false);
    expect(transferSchema.safeParse({ ...base, amount: '0' }).success).toBe(false);
    expect(transferSchema.safeParse({ ...base, amount: '-5' }).success).toBe(false);
  });
});
