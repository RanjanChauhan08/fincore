import { expect, test } from '@playwright/test';
import { login, logout, reauthIfAsked, USERS } from './helpers';

test.describe.configure({ mode: 'serial' });

test('customer sends money with a fee, and a large transfer needs a one-time code', async ({ page }) => {
  await login(page, USERS.asha);
  await page.goto('/app/transfers');
  await page.getByLabel(/^To/).selectOption({ label: 'Ravi (rent share) · FC1000000003' });
  await page.getByLabel(/Amount/).fill('2005');
  await expect(page.getByTestId('quote')).toContainText('Fee ₹10.02');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sent ₹2,005.00' })).toBeVisible();

  await page.getByLabel(/Amount/).fill('12000');
  await page.getByRole('button', { name: 'Send' }).click();
  const code = page.getByTestId('transfer-dev-code');
  await expect(code).toBeVisible();
  await page.getByRole('textbox', { name: /verification code/i }).fill((await code.textContent())!.trim());
  await page.getByRole('button', { name: /confirm transfer/i }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sent ₹12,000.00' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Transfers' }).getByText('Completed').first()).toBeVisible();
});

test('customer tops up by test card; the wallet is credited when the signed webhook arrives', async ({ page }) => {
  await login(page, USERS.asha);
  await page.goto('/app/top-up');
  await expect(page).toHaveURL(/\/app\/top-up$/);
  await expect(page.getByRole('combobox', { name: /^Wallet/ })).toContainText('Everyday'); // wait for the form to load
  await page.getByLabel(/^Amount/).fill('750');
  await page.getByRole('button', { name: /pay with test card/i }).click();
  await expect(page.getByRole('status').getByText('Succeeded')).toBeVisible({ timeout: 20_000 });
});

test('customer opens a dispute; support reviews; finance upholds it and the transfer is reversed', async ({ page }) => {
  await login(page, USERS.asha);
  await page.goto('/app/disputes');
  const transfer = page.getByRole('combobox', { name: /^Transfer/ });
  await expect(transfer.locator('option')).toHaveCount(4);
  await transfer.selectOption({ index: 1 });
  await page.getByLabel(/what happened/i).fill('I did not authorise this transfer.');
  await page.getByRole('button', { name: /open dispute/i }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Dispute opened' })).toBeVisible();
  await logout(page);

  await login(page, USERS.support);
  await page.goto('/ops/disputes');
  await page
    .getByRole('button', { name: /start review/i })
    .first()
    .click();
  await expect(page.getByText('Under review').first()).toBeVisible();
  await logout(page);

  await login(page, USERS.finance);
  await page.goto('/ops/disputes');
  page.once('dialog', (d) => d.accept('Customer confirmed it was not them.'));
  await page.getByRole('button', { name: 'Uphold' }).first().click();
  await reauthIfAsked(page);
  await expect(page.getByText('Resolved in your favour').first()).toBeVisible();
  await page.goto('/ops/transfers');
  await expect(page.getByRole('table', { name: 'All transfers' }).getByText('Reversed').first()).toBeVisible();
});

test('analyst runs a risk scan and sees a balanced ledger; settlement failure is handled', async ({ page }) => {
  await login(page, USERS.analyst);
  await page.goto('/ops/risk');
  await expect(page.getByRole('note')).toContainText('not proof of fraud');
  await page.getByRole('button', { name: /run risk scan/i }).click();
  await expect(page.getByText(/Scanned \d+ transactions/)).toBeVisible();
  await page.goto('/ops/ledger');
  await expect(page.getByTestId('invariants')).toContainText('Ledger balanced');
  await page.getByRole('button', { name: /run reconciliation/i }).click();
  await expect(page.getByText(/matched items hidden/)).toBeVisible();
  await logout(page);

  await login(page, USERS.finance);
  await page.goto('/ops/ledger');
  await page.getByRole('button', { name: /simulate failed payout/i }).click();
  await expect(page.getByText(/bank_account_restricted/)).toBeVisible();
  await page.getByRole('button', { name: /run settlement/i }).click();
  await expect(page.getByRole('table', { name: 'Settlements' }).getByText('settled').first()).toBeVisible();
  await expect(page.getByTestId('invariants')).toContainText('Ledger balanced');
});

test('support cannot reach finance-only areas', async ({ page }) => {
  await login(page, USERS.support);
  await expect(page.getByRole('link', { name: /ledger/i })).toHaveCount(0);
  await page.goto('/ops/ledger');
  await expect(page.getByText('You do not have permission to do this.').first()).toBeVisible();
});
