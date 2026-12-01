/**
 * Screenshot evidence for the submission (runs only with EVIDENCE=1):
 *   EVIDENCE=1 npx playwright test evidence --project=desktop
 * Images go to evidence/screenshots/ at the repository root.
 */
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { login, logout, reauthIfAsked, USERS } from './helpers';

test.skip(!process.env.EVIDENCE, 'evidence capture only');
test.describe.configure({ mode: 'serial' });
const OUT = path.resolve(__dirname, '../../../../evidence/screenshots');
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });

test('capture evidence', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/login');
  await shot(page, '01-login-simulated-funds');
  await page.getByLabel(/email/i).fill(USERS.finance);
  await page.getByLabel(/password/i).fill('Password123!');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByTestId('dev-code')).toBeVisible();
  await shot(page, '02-staff-mfa-step');
  await page.goto('/login');

  await login(page, USERS.asha);
  await expect(page.getByTestId('balance-FC1000000001')).toBeVisible();
  await expect(page.getByText('Completed').first()).toBeVisible();
  await shot(page, '03-customer-dashboard');
  await page.getByRole('link', { name: 'Send money' }).first().click();
  await page.getByLabel(/^To/).selectOption({ label: 'Ravi (rent share) · FC1000000003' });
  await page.getByLabel(/Amount/).fill('2005');
  await expect(page.getByTestId('quote')).toContainText('Fee');
  await shot(page, '04-send-money-fee-quote');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sent' })).toBeVisible();
  await page.getByLabel(/Amount/).fill('15000');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByTestId('transfer-dev-code')).toBeVisible();
  await shot(page, '05-large-transfer-needs-one-time-code');
  await page.getByRole('textbox', { name: /verification code/i }).fill((await page.getByTestId('transfer-dev-code').textContent())!.trim());
  await page.getByRole('button', { name: /confirm transfer/i }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sent ₹15,000.00' })).toBeVisible();
  await page.getByLabel(/Amount/).fill('999999');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /available balance|at most/i })).toBeVisible();
  await shot(page, '06-insufficient-funds-error-and-history');
  await page.getByRole('link', { name: 'Add money' }).click();
  await expect(page).toHaveURL(/\/app\/top-up$/);
  await expect(page.getByRole('combobox', { name: /^Wallet/ })).toContainText('Everyday'); // wait for the form to load
  await page.getByLabel(/^Amount/).fill('750');
  await page.getByRole('button', { name: /pay with test card/i }).click();
  await expect(page.getByRole('status').getByText('Succeeded')).toBeVisible({ timeout: 20_000 });
  await shot(page, '07-top-up-confirmed-by-webhook');
  await page.getByRole('link', { name: 'Overview' }).click();
  await page.getByRole('link', { name: /Everyday wallet/ }).click();
  await page.getByRole('button', { name: /view statement/i }).click();
  await expect(page.getByTestId('statement')).toBeVisible();
  await shot(page, '08-wallet-history-and-statement');
  await page.getByRole('link', { name: 'Disputes' }).click();
  await expect(page).toHaveURL(/\/app\/disputes$/);
  await expect(page.getByRole('combobox', { name: /^Transfer/ }).locator('option')).not.toHaveCount(1);
  await page.getByRole('combobox', { name: /^Transfer/ }).selectOption({ index: 1 });
  await page.getByLabel(/what happened/i).fill('I did not authorise this transfer.');
  await page.getByRole('button', { name: /open dispute/i }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Dispute opened' })).toBeVisible();
  await shot(page, '09-customer-dispute-opened');
  await page.getByRole('link', { name: 'Messages' }).click();
  await shot(page, '10-email-sms-sandbox-messages');
  await logout(page);

  await login(page, USERS.support);
  await page.getByRole('link', { name: 'Disputes' }).click();
  await page
    .getByRole('button', { name: /start review/i })
    .first()
    .click();
  await expect(page.getByText('Under review').first()).toBeVisible();
  await shot(page, '11-support-dispute-queue');
  await page.goto('/ops/ledger');
  await expect(page.getByText('You do not have permission to do this.').first()).toBeVisible();
  await shot(page, '12-support-blocked-from-ledger');
  await logout(page);

  await login(page, USERS.analyst);
  await page.getByRole('link', { name: 'Risk alerts' }).click();
  await page.getByRole('button', { name: /run risk scan/i }).click();
  await expect(page.getByText(/Scanned/)).toBeVisible();
  await shot(page, '13-risk-alerts-decision-support');
  await logout(page);

  await login(page, USERS.finance);
  await expect(page.getByTestId('ledger-health')).toBeVisible();
  await expect(page.getByText(/\d+ transactions/)).toBeVisible();
  await shot(page, '14-finance-operations-overview');
  await page.getByRole('link', { name: 'Disputes' }).click();
  page.once('dialog', (d) => d.accept('Customer confirmed it was not them.'));
  await page.getByRole('button', { name: 'Uphold' }).first().click();
  await reauthIfAsked(page);
  await expect(page.getByText('Resolved in your favour').first()).toBeVisible();
  await page.getByRole('link', { name: 'Transfers' }).click();
  await expect(page.getByRole('table', { name: 'All transfers' }).getByText('Reversed').first()).toBeVisible();
  await shot(page, '15-dispute-upheld-transfer-reversed');
  await page.getByRole('link', { name: /ledger/i }).click();
  await page.getByRole('button', { name: /simulate failed payout/i }).click();
  await expect(page.getByText(/bank_account_restricted/)).toBeVisible();
  await page.getByRole('button', { name: /run settlement/i }).click();
  await page.getByRole('button', { name: /run reconciliation/i }).click();
  await expect(page.getByText(/matched items hidden/)).toBeVisible();
  await shot(page, '16-ledger-settlement-reconciliation');
  await page.getByRole('link', { name: 'Audit trail' }).click();
  await expect(page.getByText('transfer.reversed').first()).toBeVisible();
  await shot(page, '17-audit-trail');
  await logout(page);

  await login(page, USERS.admin);
  await page.goto('/ops/admin');
  await expect(page.getByRole('table', { name: 'Users' })).toBeVisible();
  await shot(page, '18-admin-users-and-failed-jobs');
  await page.setViewportSize({ width: 390, height: 844 });
  await logout(page);
  await login(page, USERS.asha);
  await expect(page.getByTestId('balance-FC1000000001')).toBeVisible();
  await shot(page, '19-mobile-customer-dashboard');
});
