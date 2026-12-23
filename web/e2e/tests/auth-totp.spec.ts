import { createHmac, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { e2eAuthHeaders } from '../fixtures/e2e-environment';

function authenticatorCode(secret: string, step: number) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const key = Buffer.alloc(Math.floor(secret.length * 5 / 8));
  let value = 0;
  let bits = 0;
  let offset = 0;
  for (const char of secret) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[offset++] = value >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const truncated = digest.readUInt32BE(digest[digest.length - 1] & 15) & 0x7fff_ffff;
  return String(truncated % 1_000_000).padStart(6, '0');
}

const currentStep = () => Math.floor(Date.now() / 30_000);

async function enterPassword(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByTestId('auth-gate-username').fill(username);
  await page.getByTestId('auth-gate-password').fill(password);
  await page.getByTestId('auth-gate-submit-button').click();
}

test('requires two-step verification after enrollment and rebinds with a recovery code', async ({ browser, page, playwright, request, baseURL }) => {
  const username = 'totp-' + randomUUID();
  const temporaryPassword = 'test-temporary-password-42';
  const password = 'test-password-42';
  const user = await request.post('/api/v1/users', {
    headers: e2eAuthHeaders(),
    data: { username, password: temporaryPassword, displayName: 'TOTP test account', roleIds: ['member'] },
  });
  expect(user.ok()).toBeTruthy();

  const oldSession = await playwright.request.newContext({ baseURL });
  const freshBrowser = await browser.newContext({ baseURL });
  const recoveryBrowser = await browser.newContext({ baseURL });
  try {
    const signedIn = await oldSession.post('/api/v1/auth/login', { data: { username, password: temporaryPassword } });
    expect(signedIn.ok()).toBeTruthy();
    const { csrfToken } = await signedIn.json() as { csrfToken: string };
    expect((await oldSession.put('/api/v1/auth/password', {
      headers: { 'X-CSRF-Token': csrfToken },
      data: { currentPassword: temporaryPassword, newPassword: password },
    })).ok()).toBeTruthy();
    await enterPassword(page, username, password);
    await page.getByTestId('settings-open-button').click();
    await page.locator('[data-settings-tab="account"]').click();
    await page.getByRole('button', { name: /Turn on two-step verification|开启两步验证/ }).click();
    const settings = page.getByRole('dialog', { name: /Turn on two-step verification|开启两步验证/ });
    await settings.getByLabel(/Current password|当前密码/).fill(password);
    await settings.getByRole('button', { name: /Turn on two-step verification|开启两步验证/ }).click();

    const setup = settings;
    await expect(setup.getByRole('img')).toBeVisible();
    const secret = await setup.getByTestId('totp-setup-key').innerText();
    const enrollmentStep = currentStep();
    await setup.getByLabel(/6-digit code|6 位动态码/).fill(authenticatorCode(secret, enrollmentStep));
    await setup.getByRole('button', { name: /^Verify$|^验证$/ }).click();

    const codes = page.locator('.totp-recovery-codes code');
    await expect(codes).toHaveCount(10);
    const recoveryCode = await codes.first().innerText();
    expect((await page.request.get('/api/v1/auth/me')).ok()).toBeTruthy();
    expect((await oldSession.get('/api/v1/auth/me')).status()).toBe(401);
    await page.getByRole('button', { name: /^Done$|^完成$/ }).click();

    const fresh = await freshBrowser.newPage();
    await enterPassword(fresh, username, password);
    const input = fresh.getByTestId('auth-gate-totp-code');
    await expect(input).toBeVisible();
    expect((await fresh.request.get('/api/v1/auth/me')).status()).toBe(401);
    await input.fill(authenticatorCode(secret, enrollmentStep));
    await fresh.getByRole('button', { name: /^Verify$|^验证$/ }).click();
    await expect(fresh.locator('.auth-gate-error-detail')).toContainText('already been used');
    await input.fill(authenticatorCode(secret, Math.max(currentStep(), enrollmentStep + 1)));
    await fresh.getByRole('button', { name: /^Verify$|^验证$/ }).click();
    await expect(fresh.getByTestId('settings-open-button')).toBeVisible();

    const recovery = await recoveryBrowser.newPage();
    await enterPassword(recovery, username, password);
    await recovery.getByRole('button', { name: /Use a recovery code|使用恢复码/ }).click();
    await recovery.getByTestId('auth-gate-recovery-code').fill(recoveryCode);
    await recovery.getByRole('button', { name: /^Verify$|^验证$/ }).click();

    const replacement = await recovery.getByTestId('totp-setup-key').innerText();
    expect(replacement === secret).toBe(false);
    expect((await recovery.request.get('/api/v1/auth/me')).status()).toBe(401);
    await recovery.getByTestId('auth-gate-totp-code').fill(authenticatorCode(replacement, currentStep()));
    await recovery.getByRole('button', { name: /^Verify$|^验证$/ }).click();
    await expect(recovery.locator('.totp-recovery-codes code')).toHaveCount(10);
    await recovery.getByRole('button', { name: /^Done$|^完成$/ }).click();
    await expect(recovery.getByTestId('settings-open-button')).toBeVisible();
    expect((await fresh.request.get('/api/v1/auth/me')).status()).toBe(401);
  } finally {
    await Promise.all([oldSession.dispose(), freshBrowser.close(), recoveryBrowser.close()]);
  }
});
