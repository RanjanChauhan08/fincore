import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginForm } from '@/components/auth/LoginForm';
import { DisputeQueue } from '@/components/ops/Disputes';
import { RiskAlerts } from '@/components/ops/Risk';
import { renderWithProviders, routeFetch } from '../utils';

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, refresh: vi.fn() }), usePathname: () => '/ops' }));
beforeEach(() => vi.unstubAllGlobals());

const alerts = {
  'GET /api/bff/ops/risk/alerts': () => ({
    status: 200,
    body: {
      data: {
        disclaimer: 'x',
        alerts: [
          {
            id: 'a1',
            rule: 'structuring',
            severity: 'high',
            score: 70,
            reason: '3 transfers just below the threshold.',
            status: 'open',
            customer_name: 'Ravi Kumar',
            created_at: '2026-12-01T10:00:00Z',
            review_note: null,
          },
        ],
      },
    },
  }),
};

describe('risk alerts', () => {
  it('always states that scores are decision support, not proof of fraud', async () => {
    vi.stubGlobal('fetch', routeFetch(alerts));
    renderWithProviders(<RiskAlerts />, { role: 'support_agent' });
    expect(await screen.findByRole('note')).toHaveTextContent(/not proof of fraud/i);
    expect(await screen.findByText('structuring')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /run risk scan/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Escalate' })).not.toBeInTheDocument();
  });

  it('lets the operations analyst run a scan', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        ...alerts,
        'POST /api/bff/ops/risk/scan': () => ({ status: 200, body: { data: { evaluated: 12, alertsCreated: 1 } } }),
      }),
    );
    renderWithProviders(<RiskAlerts />, { role: 'operations_analyst' });
    await userEvent.setup().click(await screen.findByRole('button', { name: /run risk scan/i }));
    expect(await screen.findByText(/Scanned 12 transactions/)).toBeInTheDocument();
  });
});

describe('dispute queue', () => {
  const list = (status: string) => ({
    status: 200,
    body: {
      data: [
        {
          id: 'd1',
          status,
          reason: 'unauthorized',
          description: 'Not me',
          transferId: 't1',
          paymentIntentId: null,
          customer: { id: 'c', name: 'Asha Verma' },
          assignedTo: null,
          resolutionNote: null,
          version: 1,
          createdAt: '2026-12-01T10:00:00Z',
        },
      ],
      page: { nextCursor: null },
    },
  });
  it('shows review to support and resolve only to finance', async () => {
    vi.stubGlobal('fetch', routeFetch({ 'GET /api/bff/disputes': () => list('open') }));
    const { unmount } = renderWithProviders(<DisputeQueue />, { role: 'support_agent' });
    expect(await screen.findByRole('button', { name: /start review/i })).toBeInTheDocument();
    unmount();
    vi.stubGlobal('fetch', routeFetch({ 'GET /api/bff/disputes': () => list('under_review') }));
    renderWithProviders(<DisputeQueue />, { role: 'support_agent' });
    await screen.findByText('Asha Verma');
    expect(screen.queryByRole('button', { name: /uphold/i })).not.toBeInTheDocument();
  });

  it('explains a version conflict instead of overwriting', async () => {
    vi.stubGlobal(
      'fetch',
      routeFetch({
        'GET /api/bff/disputes': () => list('open'),
        'POST /api/bff/disputes/d1/review': () => ({ status: 409, body: { error: { code: 'VERSION_CONFLICT', message: 'x' } } }),
      }),
    );
    renderWithProviders(<DisputeQueue />, { role: 'support_agent' });
    await userEvent.setup().click(await screen.findByRole('button', { name: /start review/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/someone else updated/i);
  });
});

describe('login', () => {
  it('goes through the MFA step for staff', async () => {
    const fetchMock = routeFetch({
      'POST /api/auth/login': () => ({
        status: 200,
        body: { data: { mfaRequired: true, challengeId: 'c1', channel: 'sms', devCode: '654321' } },
      }),
      'POST /api/auth/mfa': () => ({ status: 200, body: { data: { redirectTo: '/ops' } } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderWithProviders(<LoginForm />);
    await user.type(screen.getByLabelText(/email/i), 'finance@fincore.test');
    await user.type(screen.getByLabelText(/password/i), 'Password123!');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByTestId('dev-code')).toHaveTextContent('654321');
    await user.type(screen.getByRole('textbox', { name: /verification code/i }), '654321');
    await user.click(screen.getByRole('button', { name: /verify/i }));
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/ops'));
    expect(JSON.parse(fetchMock.calls[1]!.init!.body as string)).toEqual({ challengeId: 'c1', code: '654321' });
  });

  it('validates before calling the server', async () => {
    const fetchMock = routeFetch({});
    vi.stubGlobal('fetch', fetchMock);
    renderWithProviders(<LoginForm />);
    await userEvent.setup().click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Email is required.')).toBeInTheDocument();
    expect(fetchMock.calls).toHaveLength(0);
  });
});
