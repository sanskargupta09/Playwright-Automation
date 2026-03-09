import { test, expect } from '@playwright/test';
import {
  clickLoginAndRock,
  clickLoginIfVisible,
  waitForSyncingToComplete,
  TIMEOUTS,
} from './helpers';

test('Login to ENTP Stock and select instance (T1)', async ({ page }) => {
  const { POSIST_USERNAME, POSIST_PASSWORD } = process.env;

  if (!POSIST_USERNAME || !POSIST_PASSWORD) {
    throw new Error('Missing POSIST_USERNAME or POSIST_PASSWORD in .env');
  }

  // 1️⃣ Open application
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  // 2️⃣ Click Login (top-right)
  await page.getByRole('link', { name: /login/i }).click();

  // 3️⃣ Enter credentials
  await page.getByRole('textbox').first().fill(POSIST_USERNAME);
  await page.getByRole('textbox').nth(1).fill(POSIST_PASSWORD);

  // 4️⃣ Click Login & Rock!
  await clickLoginAndRock(page);

  // 5️⃣ Wait for instance selection dialog
  await expect(
    page.getByRole('heading', { name: /select instance from list/i }),
  ).toBeVisible({ timeout: TIMEOUTS.LONG });

  // 6️⃣ Select instance: T1 TT
  await page
    .getByRole('row', { name: /T1\s+TT/ })
    .locator('text=Select')
    .click();

  // 7️⃣ App reloads after instance selection
  await page.waitForLoadState('domcontentloaded');

  // 8️⃣ Some environments ask Login again → handle safely
  await clickLoginIfVisible(page);

  // 9️⃣ Wait for Syncing dialog to disappear
  await waitForSyncingToComplete(page);

  await expect(
    page.getByText(/synced deployment settings/i),
  ).toBeHidden({ timeout: TIMEOUTS.EXTRA_LONG });

  // 🔟 Save authenticated state
  await page.context().storageState({ path: 'storageState.json' });
});