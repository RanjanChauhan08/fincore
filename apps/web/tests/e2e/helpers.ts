import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'Password123!';
export const USERS = {
  asha: 'asha@fincore.test',
  ravi: 'ravi@fincore.test',
  support: 'support@fincore.test',
  analyst: 'analyst@fincore.test',
  finance: 'finance@fincore.test',
  admin: 'admin@fincore.test',
};

/** Signs in; for staff, reads the demo one-time code from the screen and completes MFA. */
export async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  const code = page.getByTestId('dev-code');
  if (email !== USERS.asha && email !== USERS.ravi) {
    await expect(code).toBeVisible();
    await page.getByRole('textbox', { name: /verification code/i }).fill((await code.textContent())!.trim());
    await page.getByRole('button', { name: /verify/i }).click();
  }
  await expect(page).toHaveURL(email.includes('fincore.test') && (email === USERS.asha || email === USERS.ravi) ? /\/app$/ : /\/ops$/);
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: /sign out/i }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Answers the "Confirm it's you" dialog if it appears. */
export async function reauthIfAsked(page: Page) {
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await dialog.getByLabel(/password/i).fill(PASSWORD);
    await dialog.getByRole('button', { name: /confirm/i }).click();
  }
}
