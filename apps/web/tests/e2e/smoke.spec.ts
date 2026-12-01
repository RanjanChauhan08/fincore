import { expect, test } from '@playwright/test';
import { login, USERS } from './helpers';

test('login page states that funds are simulated and lists demo accounts', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByText('Simulated funds')).toBeVisible();
  await expect(page.getByText('asha@fincore.test')).toBeVisible();
});

test('wrong password shows a safe error', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(USERS.asha);
  await page.getByLabel(/password/i).fill('wrong-password');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Email or password is incorrect.' })).toBeVisible();
});

test('customer sees simulated balances on the dashboard (responsive)', async ({ page }) => {
  await login(page, USERS.asha);
  await expect(page.getByTestId('balance-FC1000000001')).toContainText('₹');
  await expect(page.getByRole('heading', { name: 'Recent transfers' })).toBeVisible();
});

test('customers cannot open the back office', async ({ page }) => {
  await login(page, USERS.asha);
  await page.goto('/ops');
  await expect(page).toHaveURL(/\/forbidden/);
});
