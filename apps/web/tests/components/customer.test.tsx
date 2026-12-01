import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Beneficiaries } from '@/components/customer/Beneficiaries';
import { CustomerDashboard } from '@/components/customer/Dashboard';
import { SendMoney } from '@/components/customer/SendMoney';
import { money, renderWithProviders, routeFetch } from '../utils';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), usePathname: () => '/app' }));

const W = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const wallet = {
  id: W,
  accountNumber: 'FC1000000001',
  name: 'Everyday',
  currency: 'INR',
  status: 'active',
  balance: money('50000.00'),
  held: money('0.00'),
  available: money('50000.00'),
  simulated: true,
};
const transfer = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  status: 'completed',
  direction: 'outgoing',
  from: { walletId: W, accountNumber: 'FC1000000001' },
  to: { walletId: 'x', accountNumber: 'FC1000000003', nickname: 'Ravi' },
  amount: money('2005.00'),
  fee: money('10.02'),
  total: money('2015.02'),
  note: null,
  failureCode: null,
  createdAt: '2026-12-01T10:00:00Z',
  ...over,
});
const base = {
  'GET /api/bff/wallets': () => ({ status: 200, body: { data: [wallet] } }),
  'GET /api/bff/beneficiaries': () => ({
    status: 200,
    body: { data: [{ id: B, nickname: 'Ravi', accountNumber: 'FC1000000003', currency: 'INR', holderName: 'Ravi K.' }] },
  }),
  'GET /api/bff/transfers': () => ({
    status: 200,
    body: { data: [transfer(), transfer({ id: 't2', status: 'failed', failureCode: 'INSUFFICIENT_FUNDS' })], page: { nextCursor: null } },
  }),
  'POST /api/bff/transfers/quote': () => ({
    status: 200,
    body: { data: { fee: money('10.02'), total: money('2015.02'), requiresConfirmation: false } },
  }),
};

beforeEach(() => vi.unstubAllGlobals());

describe('customer dashboard', () => {
  it('labels balances as simulated and shows transaction states', async () => {
    vi.stubGlobal('fetch', routeFetch(base));
    renderWithProviders(<CustomerDashboard />);
    expect(await screen.findByTestId('balance-FC1000000001')).toHaveTextContent('₹50,000.00');
    expect(screen.getAllByText(/simulated funds/i).length).toBeGreaterThan(0);
    expect(await screen.findByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText(/insufficient funds/i)).toBeInTheDocument();
  });
});

describe('send money', () => {
  it('shows the fee quote, sends with an Idempotency-Key and reports success', async () => {
    const fetchMock = routeFetch({ ...base, 'POST /api/bff/transfers': () => ({ status: 201, body: { data: transfer() } }) });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderWithProviders(<SendMoney />);
    await screen.findByRole('option', { name: /Ravi/ });
    await user.selectOptions(screen.getByLabelText(/^To/), B);
    await user.type(screen.getByLabelText(/Amount/), '2005.00');
    await waitFor(() => expect(screen.getByTestId('quote')).toHaveTextContent('Fee ₹10.02'));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Sent ₹2,005.00 to Ravi');
    const sent = fetchMock.calls.find((c) => c.key === 'POST /api/bff/transfers')!;
    expect((sent.init!.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    expect(JSON.parse(sent.init!.body as string)).toMatchObject({ amount: '2005.00', beneficiaryId: B });
  });

  it('reuses the same Idempotency-Key when retrying after a network error', async () => {
    let attempt = 0;
    const fetchMock = routeFetch(base);
    const wrapped = Object.assign(
      async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/api/bff/transfers') && init?.method === 'POST') {
          fetchMock.calls.push({ key: 'POST /api/bff/transfers', init });
          if (attempt++ === 0) throw new TypeError('network down');
          return { ok: true, status: 201, json: async () => ({ data: transfer() }) };
        }
        return fetchMock(url, init);
      },
      { calls: fetchMock.calls },
    );
    vi.stubGlobal('fetch', wrapped);
    const user = userEvent.setup();
    renderWithProviders(<SendMoney />);
    await screen.findByRole('option', { name: /Ravi/ });
    await user.selectOptions(screen.getByLabelText(/^To/), B);
    await user.type(screen.getByLabelText(/Amount/), '100');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('status');
    const keys = fetchMock.calls
      .filter((c) => c.key === 'POST /api/bff/transfers')
      .map((c) => (c.init!.headers as Record<string, string>)['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('asks for the one-time code for large transfers', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        ...base,
        'POST /api/bff/transfers': () => ({
          status: 202,
          body: {
            data: transfer({ id: 't9', status: 'pending_confirmation', amount: money('15000.00'), fee: money('75.00') }),
            confirmation: { challengeId: 'c', channel: 'sms', expiresInSeconds: 300, devCode: '424242' },
          },
        }),
        'POST /api/bff/transfers/t9/confirm': () => ({ status: 200, body: { data: transfer({ id: 't9', amount: money('15000.00') }) } }),
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<SendMoney />);
    await screen.findByRole('option', { name: /Ravi/ });
    await user.selectOptions(screen.getByLabelText(/^To/), B);
    await user.type(screen.getByLabelText(/Amount/), '15000');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByTestId('transfer-dev-code')).toHaveTextContent('424242');
    await user.type(screen.getByRole('textbox', { name: /verification code/i }), '424242');
    await user.click(screen.getByRole('button', { name: /confirm transfer/i }));
    expect(await screen.findByRole('status')).toHaveTextContent('Sent ₹15,000.00');
  });

  it('shows field errors without calling the API', async () => {
    const fetchMock = routeFetch(base);
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderWithProviders(<SendMoney />);
    await screen.findByRole('option', { name: /Ravi/ });
    await user.type(screen.getByLabelText(/Amount/), '12.345');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Choose a beneficiary.')).toBeInTheDocument();
    expect(screen.getByText(/at most|like 250/i)).toBeInTheDocument();
    expect(fetchMock.calls.some((c) => c.key === 'POST /api/bff/transfers')).toBe(false);
  });

  it('shows the server’s insufficient-funds message', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        ...base,
        'POST /api/bff/transfers': () => ({
          status: 422,
          body: { error: { code: 'INSUFFICIENT_FUNDS', message: 'Available balance 10.00 is less than 100.00 (amount plus fee).' } },
        }),
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<SendMoney />);
    await screen.findByRole('option', { name: /Ravi/ });
    await user.selectOptions(screen.getByLabelText(/^To/), B);
    await user.type(screen.getByLabelText(/Amount/), '100');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Available balance 10.00');
  });
});

describe('beneficiaries', () => {
  it('asks for the password when the API requires re-authentication, then retries', async () => {
    let adds = 0;
    const fetchMock = routeFetch({
      ...base,
      'POST /api/bff/beneficiaries': () =>
        adds++ === 0
          ? { status: 403, body: { error: { code: 'REAUTH_REQUIRED', message: 'Please confirm your password to continue.' } } }
          : { status: 201, body: { data: {} } },
      'POST /api/bff/auth/reauth': () => ({ status: 200, body: { data: {} } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderWithProviders(<Beneficiaries />);
    await user.type(await screen.findByLabelText(/account number/i), 'FC1000000004');
    await user.type(screen.getByLabelText(/nickname/i), 'Meera');
    await user.click(screen.getByRole('button', { name: /add beneficiary/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/password/i), 'Password123!');
    await user.click(within(dialog).getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(fetchMock.calls.filter((c) => c.key === 'POST /api/bff/beneficiaries')).toHaveLength(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
