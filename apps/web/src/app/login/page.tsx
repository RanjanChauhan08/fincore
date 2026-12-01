import { LoginForm } from '@/components/auth/LoginForm';
import { SimulatedBadge } from '@/components/ui/Badge';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@/lib/demo-accounts';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  const showDemo = process.env.SHOW_DEMO_ACCOUNTS === 'true';
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center p-6">
      <div className="mb-6 text-center">
        <h1 className="text-2xl font-semibold">FinCore</h1>
        <p className="mt-1 text-sm text-slate-600">Digital wallet and payments training platform</p>
        <div className="mt-3">
          <SimulatedBadge />
        </div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <LoginForm />
      </div>
      {showDemo && (
        <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 text-sm" aria-label="Demo accounts">
          <h2 className="font-medium">Demo accounts (synthetic data)</h2>
          <p className="text-slate-600">
            Password for all: <code>{DEMO_PASSWORD}</code>. Staff accounts ask for a one-time code, shown on screen in demo mode.
          </p>
          <ul className="mt-2 space-y-1">
            {DEMO_ACCOUNTS.map((a) => (
              <li key={a.email} className="flex justify-between gap-2">
                <code>{a.email}</code>
                <span className="text-slate-500">{a.role}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-6 text-center text-xs text-slate-500">No real money, cards or bank accounts are used. All data is synthetic.</p>
    </main>
  );
}
