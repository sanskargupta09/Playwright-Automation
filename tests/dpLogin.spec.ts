import { test, expect } from '@playwright/test';
import {
  clickLoginAndRock,
  waitForSyncingToComplete,
  TIMEOUTS,
} from './helpers';

test('Deployment Panel — login and save auth state', async ({ page }) => {
  test.setTimeout(TIMEOUTS.EXTRA_LONG);
  const username = process.env.POSIST_USERNAME;
  const password = process.env.POSIST_PASSWORD;
  const instancePattern = process.env.POSIST_INSTANCE;

  if (!username || !password) {
    throw new Error('Missing POSIST_USERNAME or POSIST_PASSWORD in .env');
  }

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: /login/i }).click();
  await page.getByRole('textbox').first().fill(username);
  await page.getByRole('textbox').nth(1).fill(password);
  await clickLoginAndRock(page);

  // Instance selection dialog
  await expect(
    page.getByRole('heading', { name: /select instance from list/i }),
  ).toBeVisible({ timeout: TIMEOUTS.LONG });

  if (instancePattern) {
    await page.getByRole('row', { name: new RegExp(instancePattern, 'i') })
      .locator('text=Select').click();
  } else {
    await page.getByRole('table').locator('text=Select').first().click();
  }

  await page.waitForLoadState('domcontentloaded');

  // Second login after instance selection
  await clickLoginAndRock(page);
  await page.waitForURL(/\/billing/i, { timeout: TIMEOUTS.EXTRA_LONG });
  await waitForSyncingToComplete(page);

  // Save authenticated state
  await page.context().storageState({ path: 'dpStorageState.json' });
  console.log('Auth state saved to dpStorageState.json');
});
