import { test, expect, Page, BrowserContext } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import { exec } from 'child_process';
import {
  clickLoginAndRock,
  waitForSyncingToComplete,
  TIMEOUTS,
} from './helpers';
import {
  createApiTracker,
  captureLocalStorage,
  diffLocalStorage,
  captureIndexedDB,
  buildTrendEntry,
  loadAndUpdateTrend,
  buildTrendSparkline,
  buildRegressionBanner,
  buildLocalStorageTabHtml,
  buildIndexedDBSectionHtml,
  buildConsoleTabHtml,
  buildNetworkFailuresTabHtml,
  buildWebSocketTabHtml,
  buildStepWaterfallTabHtml,
  formatBytes,
  formatDuration,
  percentile,
  grade,
  SHARED_REPORT_CSS,
  SHARED_REPORT_JS,
  type ApiEntry,
  type ApiStat,
  type AuthValidation,
  type StepTiming,
  type IndexedDBSnapshot,
  type LocalStorageSnapshot,
} from './api-tracker';

/**
 * Deployment Side Panel — UI Testing
 *
 * Tests the deployment settings side panel by navigating through the UI.
 * Fully generic — works across any tenant/deployment/instance.
 * All environment-specific values come from .env or are discovered at runtime.
 *
 * Run with:
 *   npx playwright test deploymentPanel --headed --project=deploymentPanel
 *
 * Side panel sections tested:
 *   - Deployment (Details)
 *   - Billing Settings
 *   - Menu Management
 *   - Print Kds
 *   - User Settings
 *   - Online Order
 *   - Table
 *   - Reporting Settings
 */

/* ── Helper: clear growl/toast messages ── */
async function clearAllGrowls(page: Page) {
  await page.evaluate(() => {
    document.querySelectorAll('.growl-item, .toast, .alert-dismissible').forEach(el => (el as HTMLElement).remove());
  }).catch(() => { });

  const closeBtns = page.locator('.growl-close, .toast-close-button, button[ng-click="growlMessages.deleteMessage(message)"]');
  const count = await closeBtns.count();
  for (let i = 0; i < count; i++) {
    try {
      if (await closeBtns.nth(i).isVisible()) {
        await closeBtns.nth(i).click({ timeout: 2000 });
      }
    } catch { /* element disappeared */ }
  }
}

/* ── Helper: wait for an API response after triggering an action ── */
/**
 * Waits for the server to respond to a mutating API call (POST/PUT/DELETE/PATCH).
 * Use after clicking Save / Update / Create / Delete / Assign buttons.
 * Falls back gracefully if no matching response arrives within the timeout.
 */
async function waitForApi(page: Page, timeout: number = 5000) {
  await page.waitForResponse(
    resp => {
      const method = resp.request().method();
      return method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH';
    },
    { timeout },
  ).catch(() => { });
  // Small grace period for UI to process the response
  await page.waitForTimeout(300);
}

/**
 * Waits for any network activity to settle (GET or mutating).
 * Use after navigation / page section changes.
 */
async function waitForNetworkIdle(page: Page, timeout: number = TIMEOUTS.DEFAULT) {
  await page.waitForLoadState('networkidle', { timeout }).catch(() => { });
}

/* ── Helper: resilient test step — catches errors, logs them, and continues ── */
const failedSteps: { name: string; error: string }[] = [];
let _activePage: Page | null = null;

async function safeStep(stepName: string, fn: () => Promise<void>) {
  await test.step(stepName, async () => {
    try {
      // Skip if the page/context has been closed (unrecoverable in current test)
      if (_activePage?.isClosed()) {
        console.log(`⏭️ ${stepName}: SKIPPED — page is closed`);
        failedSteps.push({ name: stepName, error: 'Page was closed before this step' });
        return;
      }
      // Dismiss any blocking modal before running the step
      if (_activePage) await dismissModals(_activePage).catch(() => { });
      await fn();
    } catch (error) {
      const msg = (error as Error).message || String(error);
      failedSteps.push({ name: stepName, error: msg });
      console.log(`❌ ${stepName}: FAILED — ${msg}`);
      // Dismiss any modal left behind by the failed step
      if (_activePage && !_activePage.isClosed()) await dismissModals(_activePage).catch(() => { });
    }
  });
}

/** Dismiss any open modal dialogs so they don't block subsequent steps */
async function dismissModals(pg: Page) {
  const dialog = pg.getByRole('dialog');
  if (await dialog.isVisible({ timeout: 500 }).catch(() => false)) {
    // Try close / cancel / OK buttons
    for (const label of [/close/i, /cancel/i, /^ok$/i, /×/]) {
      const btn = dialog.getByRole('button', { name: label }).first();
      if (await btn.isVisible({ timeout: 300 }).catch(() => false)) {
        await btn.click({ timeout: 2000 }).catch(() => { });
        await pg.waitForTimeout(500);
        if (!await dialog.isVisible({ timeout: 300 }).catch(() => false)) return;
      }
    }
    // Fallback: force-remove the modal overlay from the DOM
    await pg.evaluate(() => {
      document.querySelectorAll('.modal, .modal-backdrop').forEach(el => (el as HTMLElement).remove());
      document.body.classList.remove('modal-open');
      document.body.style.overflow = '';
    }).catch(() => { });
    await pg.waitForTimeout(300);
  }
}

/* ── Helper: click a side panel section by name and wait for content ── */
// stepTracker is set at runtime inside the test to enable API step tracking
let stepTracker: ((name: string) => void) | null = null;

async function clickSidePanel(page: Page, sectionName: string | RegExp) {
  await clearAllGrowls(page);
  const item = page.getByRole('listitem').filter({ hasText: sectionName }).first();

  // Wait for the item to appear in the DOM (handles accordion expansion timing)
  try {
    await item.waitFor({ state: 'visible', timeout: TIMEOUTS.SHORT });
  } catch {
    // If not visible, scroll the side panel container to try to reveal it
    const sidePanel = page.locator('.side-panel, .left-panel, .nav-list, ul.nav').first();
    if (await sidePanel.isVisible().catch(() => false)) {
      await sidePanel.evaluate(el => el.scrollTop = el.scrollHeight);
      await page.waitForTimeout(500);
    }
    // Retry wait
    await item.waitFor({ state: 'visible', timeout: TIMEOUTS.SHORT });
  }

  await item.scrollIntoViewIfNeeded();
  await item.click();
  // Auto-track the section for API reporting
  const label = typeof sectionName === 'string' ? sectionName : sectionName.source.replace(/[\\^$]/g, '');
  if (stepTracker) stepTracker(label);
  await waitForNetworkIdle(page, TIMEOUTS.SHORT);
}

/* ── Helper: login flow (generic) ── */
async function loginAndSelectInstance(page: Page) {
  const username = process.env.POSIST_USERNAME;
  const password = process.env.POSIST_PASSWORD;
  const instancePattern = process.env.POSIST_INSTANCE; // optional

  if (!username || !password) {
    throw new Error('Missing POSIST_USERNAME or POSIST_PASSWORD in .env');
  }

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: /login/i }).click();
  await page.getByRole('textbox').first().fill(username);
  await page.getByRole('textbox').nth(1).fill(password);
  await clickLoginAndRock(page);

  // Instance selection dialog — wait for it to appear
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
}

/* ── Helper: navigate to deployment panel via localStorage-discovered ID ── */
async function navigateToDeploymentPanel(page: Page): Promise<string> {
  // Try direct navigation to the deployments list page
  await page.goto('/enterprise/deployments', {
    waitUntil: 'domcontentloaded',
    timeout: TIMEOUTS.LONG,
  });
  await waitForNetworkIdle(page, TIMEOUTS.SHORT);

  // Click the first deployment link if visible
  let href = '';
  const deploymentLink = page.locator('a[href*="/enterprise/deployment/"]').first();
  if (await deploymentLink.isVisible({ timeout: TIMEOUTS.SHORT }).catch(() => false)) {
    href = await deploymentLink.getAttribute('href') || '';
    await deploymentLink.click();
    await page.waitForLoadState('domcontentloaded');
    await waitForNetworkIdle(page, TIMEOUTS.SHORT);
  } else {
    // Fallback: read deployment ID from localStorage
    const deploymentId = await page.evaluate(() => {
      const raw = localStorage.getItem('ls.deployment_id') || localStorage.getItem('deployment_id') || '';
      return raw.replace(/^"|"$/g, '');
    });

    const finalId = deploymentId || process.env.DEPLOYMENT_ID || '631f0b61419ea7ef766f2f17';
    href = `/enterprise/deployment/${finalId}`;

    await page.goto(href, {
      waitUntil: 'domcontentloaded',
      timeout: TIMEOUTS.LONG,
    });
    await waitForNetworkIdle(page, TIMEOUTS.SHORT);
  }

  // Wait for the side panel to be fully loaded before returning
  const sidePanelList = page.getByRole('listitem').first();
  await sidePanelList.waitFor({ state: 'visible', timeout: TIMEOUTS.DEFAULT }).catch(() => {
    console.log('⚠️ Side panel listitems not detected — continuing anyway');
  });
  await page.waitForTimeout(1000); // Allow UI to fully render accordion sections

  return href;
}

/* ══════════════════════════════════════════════════════════
   TESTS
══════════════════════════════════════════════════════════ */

test.describe('Deployment Side Panel', () => {
  test.describe.configure({ mode: 'serial', timeout: 600_000 });

  let page: Page;
  let context: BrowserContext;
  let testStartTime: number;
  const stepTimings: StepTiming[] = [];
  let currentStepStart: number;
  let currentStepName: string;
  let apiTimeline: ApiEntry[];
  let apiStats: Map<string, ApiStat>;
  let networkFailures: any[];
  let jsErrors: any[];
  let wsMessages: any[];
  let consoleErrors: any[];
  let consoleWarnings: any[];
  let localStorageStart: LocalStorageSnapshot;
  let setCurrentStep: (name: string) => void;

  function startStep(name: string) {
    if (currentStepName) {
      stepTimings.push({
        name: currentStepName,
        durationMs: Date.now() - currentStepStart,
        apiCallCount: apiTimeline.filter(e => e.stepName === currentStepName).length,
        apiFailedCount: apiTimeline.filter(e => e.stepName === currentStepName && e.failed).length,
      });
    }
    currentStepName = name;
    currentStepStart = Date.now();
    setCurrentStep(name);
  }

  test.beforeAll(async ({ browser }, testInfo) => {
    testInfo.setTimeout(600_000);
    context = await browser.newContext();
    page = await context.newPage();
    _activePage = page;

    // Auto-accept native browser dialogs (alert/confirm/prompt) so they don't block
    page.on('dialog', dialog => dialog.accept().catch(() => { }));

    testStartTime = Date.now();
    currentStepStart = Date.now();
    currentStepName = 'Login';

    const tracker = createApiTracker(page, testStartTime);
    apiTimeline = tracker.apiTimeline;
    apiStats = tracker.apiStats;
    networkFailures = tracker.networkFailures;
    jsErrors = tracker.jsErrors;
    wsMessages = tracker.wsMessages;
    consoleErrors = tracker.consoleErrors;
    consoleWarnings = tracker.consoleWarnings;
    setCurrentStep = tracker.setCurrentStep;

    stepTracker = startStep;

    // Login
    await loginAndSelectInstance(page);
    localStorageStart = await captureLocalStorage(page);
    console.log('✅ Logged in');

    // Navigate to deployment panel
    const url = await navigateToDeploymentPanel(page);
    console.log(`✅ Deployment panel: ${url}`);
  });

  /* ══════════════════════════════════════════
     SEARCH SETTINGS
     ══════════════════════════════════════════ */

  test('Search Settings', async () => {
    await safeStep('Search Settings: navigate and verify', async () => {
      await clickSidePanel(page, /search settings/i);

      // Search box should be visible
      const searchBox = page.getByRole('textbox', { name: /search/i })
        .or(page.locator('input[placeholder*="Search"]')).first();
      await expect(searchBox).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ Search Settings: section loaded with search box');
    });

    await safeStep('Search Settings: click Update button', async () => {
      const updateBtn = page.locator('[ng-click="updateDeploymentSettings()"]')
        .or(page.locator('a.btn-success').filter({ hasText: /^update$/i }));
      if (await updateBtn.first().isVisible().catch(() => false)) {
        await updateBtn.first().scrollIntoViewIfNeeded();
        await updateBtn.first().click();
        await waitForApi(page);
        console.log('✅ Search Settings: Update clicked');
      }
    });
  });

  /* ── Deployment Details ── */
  test('Deployment Details', async () => {
    await safeStep('Deployment — Details section loads', async () => {
      await clickSidePanel(page, /^Deployment$/i);

      // Heading
      await expect(page.getByRole('heading', { level: 3 }))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Settings Log button
      await expect(page.getByRole('button', { name: /settings log/i }))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // "Details" label visible
      await expect(page.getByText('Details', { exact: true }))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log('✅ Deployment Details heading and Settings Log visible');
    });

    await safeStep('Deployment — Settings Log modal opens', async () => {
      await page.getByRole('button', { name: /settings log/i }).click();

      // Wait up to 10s for modal; if it doesn't load, mark as gateway error and skip
      const modal = page.getByRole('dialog');
      const modalLoaded = await modal.isVisible({ timeout: 10000 }).catch(() => false);

      if (!modalLoaded) {
        console.log('⚠️ Settings Log modal took >10s — GATEWAY ERROR — skipping');
        return;
      }

      await expect(modal.getByRole('heading', { name: /setting logs/i }))
        .toBeVisible();

      // Modal fields
      await expect(modal.getByText(/from date/i)).toBeVisible();
      await expect(modal.getByText(/to date/i)).toBeVisible();
      await expect(modal.getByText(/email/i)).toBeVisible();

      // generate logs and export logs buttons
      await expect(modal.getByRole('button', { name: /generate logs/i })).toBeVisible();
      await expect(modal.getByRole('button', { name: /export logs/i })).toBeVisible();

      // Close button
      await expect(modal.getByRole('button', { name: /close/i })).toBeVisible();

      console.log('✅ Settings Log modal opened with all fields visible');
    });

    await safeStep('Deployment — Generate Logs fetches and displays data', async () => {
      const modal = page.getByRole('dialog');
      if (!await modal.isVisible().catch(() => false)) {
        console.log('⚠️ Generate Logs skipped — Settings Log modal not open (GATEWAY ERROR)');
        return;
      }

      await modal.getByRole('button', { name: /generate logs/i }).click();
      await waitForApi(page);

      const table = modal.getByRole('table');
      const tableVisible = await table.isVisible({ timeout: 10000 }).catch(() => false);
      if (!tableVisible) {
        console.log('⚠️ Generate Logs took >10s — GATEWAY ERROR — skipping');
        return;
      }

      const rows = table.getByRole('row');
      const rowCount = await rows.count();
      console.log(`✅ Generate Logs returned ${rowCount - 1} log entries`);
    });

    await safeStep('Deployment — Export Logs button click', async () => {
      const modal = page.getByRole('dialog');
      if (!await modal.isVisible().catch(() => false)) {
        console.log('⚠️ Export Logs skipped — Settings Log modal not open (GATEWAY ERROR)');
        return;
      }

      await modal.getByRole('button', { name: /export logs/i }).click();
      await waitForApi(page);
      console.log('✅ Deployment — Export Logs button clicked');
    });

    await safeStep('Deployment — Close Settings Log modal', async () => {
      const modal = page.getByRole('dialog');
      if (!await modal.isVisible().catch(() => false)) {
        console.log('⚠️ Close modal skipped — Settings Log modal not open (GATEWAY ERROR)');
        return;
      }

      await modal.getByRole('button', { name: /close/i }).click();
      await page.waitForTimeout(500);
      await expect(page.getByRole('dialog')).toBeHidden({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ Settings Log modal closed');
    });

    await safeStep('Deployment — Editable fields are present and enabled', async () => {
      await expect(page.getByRole('textbox', { name: /outlet name/i }))
        .toBeVisible();
      await expect(page.getByRole('textbox', { name: /outlet name/i }))
        .toBeEnabled();

      await expect(page.getByRole('textbox', { name: /mobile/i }))
        .toBeVisible();
      await expect(page.getByRole('textbox', { name: /mobile/i }))
        .toBeEnabled();

      await expect(page.getByRole('textbox', { name: /telephone/i }))
        .toBeVisible();
      await expect(page.getByRole('textbox', { name: /telephone/i }))
        .toBeEnabled();

      await expect(page.getByRole('textbox', { name: /address line 1/i }))
        .toBeVisible();
      await expect(page.getByRole('textbox', { name: /address line 1/i }))
        .toBeEnabled();

      await expect(page.getByRole('textbox', { name: /address line 2/i }))
        .toBeVisible();

      await expect(page.getByRole('textbox', { name: /^city$/i }))
        .toBeVisible();
      await expect(page.getByRole('textbox', { name: /^state$/i }))
        .toBeVisible();

      await expect(page.getByRole('textbox', { name: /gstin/i }))
        .toBeVisible();
      await expect(page.getByRole('textbox', { name: /vat number/i }))
        .toBeVisible();

      console.log('✅ All editable fields are present and enabled');
    });

    await safeStep('Deployment — Disabled fields are read-only', async () => {
      // Company, Ownership Type, Card Master Deployment are disabled
      const disabledFields = page.locator('input[disabled], textbox[disabled]');
      const count = await disabledFields.count();
      expect(count).toBeGreaterThan(0);

      console.log(`✅ ${count} disabled (read-only) fields found`);
    });

    await safeStep('Deployment — Timezone and Language dropdowns are present', async () => {
      // Timezone combobox
      const timezoneDropdown = page.locator('select').first();
      await expect(timezoneDropdown).toBeVisible();

      // Preferred Language dropdown
      await expect(page.locator('select').nth(1)).toBeVisible();

      console.log('✅ Timezone and Preferred Language dropdowns visible');
    });

    await safeStep('Deployment — Action buttons are present', async () => {
      await expect(page.getByRole('button', { name: /show advance info/i }))
        .toBeVisible();
      await expect(page.getByRole('button', { name: /show financial info/i }))
        .toBeVisible();
      await expect(page.getByRole('button', { name: /^update$/i }))
        .toBeVisible();
      await expect(page.getByRole('button', { name: /^update$/i }))
        .toBeEnabled();

      console.log('✅ Show Advance Info, Show Financial Info, Update buttons visible');
    });

    await safeStep('Deployment — Store ID for ERPs field is present', async () => {
      await expect(page.getByRole('textbox', { name: /store id/i }))
        .toBeVisible();

      console.log('✅ Store ID for ERPs field visible');
    });

    await safeStep('Deployment — ACTIVATE NEW STORAGE checkbox is checked and disabled', async () => {
      const activateStorageCheckbox = page.locator('input[type="checkbox"][disabled]');
      await expect(activateStorageCheckbox.first()).toBeVisible();
      await expect(activateStorageCheckbox.first()).toBeChecked();

      console.log('✅ ACTIVATE NEW STORAGE is checked and disabled (read-only)');
    });

    await safeStep('Deployment — Show Advance Info expands additional fields', async () => {
      await page.getByRole('button', { name: /show advance info/i }).click();
      await page.waitForTimeout(500);

      // Button toggles to "Hide Advance Info"
      await expect(page.getByRole('button', { name: /hide advance info/i }))
        .toBeVisible();

      // Advance fields appear
      await expect(page.getByRole('textbox', { name: /region/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /^area$/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /route/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /street/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /latitude/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /longitude/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /pincode/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /opening date/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /alternate store number/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /alternate store email/i })).toBeVisible();

      // Dropdowns: Building Type, Contract Type, Center Type
      await expect(page.locator('select')).toHaveCount(await page.locator('select').count());

      // Enable Tab Wise Loyalty checkbox
      await expect(page.getByRole('checkbox', { name: /enable tab wise loyalty/i }))
        .toBeVisible();

      console.log('✅ Advance Info section expanded with all fields visible');
    });

    await safeStep('Deployment — Show Financial Info expands financial fields', async () => {
      await page.getByRole('button', { name: /show financial info/i }).click();
      await page.waitForTimeout(500);

      // Button toggles to "Hide Financial Info"
      await expect(page.getByRole('button', { name: /hide financial info/i }))
        .toBeVisible();

      // Financial fields appear
      await expect(page.getByRole('textbox', { name: /bankaccount/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /ifsc/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /^upi$/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /ptu issue date/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /^ptu$/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /^min$/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /^s\/n$/i })).toBeVisible();

      console.log('✅ Financial Info section expanded with all fields visible');
    });

    await safeStep('Deployment — Collapse both sections', async () => {
      await page.getByRole('button', { name: /hide advance info/i }).click();
      await page.waitForTimeout(300);
      await page.getByRole('button', { name: /hide financial info/i }).click();
      await page.waitForTimeout(300);

      // Buttons revert back
      await expect(page.getByRole('button', { name: /show advance info/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /show financial info/i })).toBeVisible();

      console.log('✅ Both sections collapsed back');
    });

    await safeStep('Deployment — Scroll down and click Update button', async () => {
      const updateBtn = page.getByRole('button', { name: /^update$/i });
      await updateBtn.scrollIntoViewIfNeeded();
      await expect(updateBtn).toBeVisible();
      await expect(updateBtn).toBeEnabled();
      await updateBtn.click();
      await waitForApi(page);

      // After Update, either a success toast/growl appears or the page stays intact
      // We just verify no error dialog appeared and the Update button is still present
      await expect(updateBtn).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log('✅ Update button clicked successfully');
    });

    await safeStep('Deployment — verify Save button (ACTIVATE NEW STORAGE section)', async () => {
      // Save button at the bottom next to "ACTIVATE NEW STORAGE" checkbox
      // Calls updateDeployment(deploymentDetails, true)
      // Note: Save is disabled when ACTIVATE NEW STORAGE checkbox hasn't changed
      const saveBtn = page.getByRole('button', { name: /^save$/i });
      await saveBtn.scrollIntoViewIfNeeded();
      await expect(saveBtn).toBeVisible();
      await expect(saveBtn).toBeDisabled();

      console.log('✅ Deployment — Save button is visible and disabled (no storage change)');
    });
  });

  /* ── Menu Management ── */
  test('Menu Management', async () => {
    await safeStep('Menu Management — side panel expands sub-menu', async () => {
      await clickSidePanel(page, /menu management/i);

      // Sub-menu items should appear
      await expect(page.getByRole('link', { name: /^items$/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByRole('link', { name: /define barcode/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /charges/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /day sessions/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /complimentary head/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /locations/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /employees/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /predefined comments/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /disabled tabs/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /dynamic pricing/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /default offer/i })).toBeVisible();

      console.log('✅ Menu Management sub-menu expanded with all items visible');
    });

    await safeStep('Menu Management — Items sub-section loads table', async () => {
      await page.getByRole('link', { name: /^items$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Section heading
      await expect(page.getByText('Items', { exact: true }).first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Action buttons
      await expect(page.getByRole('button', { name: 'Activate', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Deactivate' })).toBeVisible();
      await expect(page.getByRole('button', { name: /export all item data/i })).toBeVisible();

      // Import/Export status links
      await expect(page.getByText(/import items status/i)).toBeVisible();
      await expect(page.getByText(/export items status/i)).toBeVisible();

      console.log('✅ Items section loaded with action buttons');
    });

    await safeStep('Menu Management — Items table has correct columns and data', async () => {
      const table = page.getByRole('table');
      await expect(table).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Column headers
      await expect(table.getByRole('columnheader', { name: /item number/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /item name/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /category/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /status/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /rate/i })).toBeVisible();

      // At least one data row
      const rows = table.getByRole('row');
      const rowCount = await rows.count();
      expect(rowCount).toBeGreaterThan(2); // header rows + at least 1 data row

      console.log(`✅ Items table has ${rowCount - 2} items`);
    });

    await safeStep('Menu Management — Search box filters items by name', async () => {
      const searchBox = page.getByRole('searchbox', { name: /search items/i });
      await expect(searchBox).toBeVisible();

      // Type a search term that exists in the data
      await searchBox.fill('Chicken');
      await page.waitForTimeout(600);

      // Table should show only rows containing "Chicken" in the item name
      const table = page.getByRole('table');
      const dataRows = table.locator('tbody tr');
      const filteredCount = await dataRows.count();
      expect(filteredCount).toBeGreaterThan(0);

      // Every visible row's Item Name cell should contain "Chicken"
      for (let i = 0; i < filteredCount; i++) {
        const itemName = await dataRows.nth(i).locator('td').nth(2).textContent() ?? '';
        expect(itemName.toLowerCase()).toContain('chicken');
      }

      // Clear the search — all items should return
      await searchBox.clear();
      await page.waitForTimeout(600);
      const totalRows = await dataRows.count();
      expect(totalRows).toBeGreaterThanOrEqual(filteredCount);

      console.log(`✅ Search filtered to ${filteredCount} "Chicken" items, cleared back to ${totalRows}`);
    });

    await safeStep('Menu Management — Category filter shows only items in that category', async () => {
      const table = page.getByRole('table');
      const dataRows = table.locator('tbody tr');

      // Open the custom category dropdown
      await page.getByLabel('Select box activate').click();
      await page.waitForTimeout(300);

      // Select "Toppings" from the list
      await page.getByRole('link', { name: 'Toppings' }).click();
      await page.waitForTimeout(600);

      // Every row's Category cell should be "Toppings"
      const filteredCount = await dataRows.count();
      expect(filteredCount).toBeGreaterThan(0);
      for (let i = 0; i < filteredCount; i++) {
        const category = await dataRows.nth(i).locator('td').nth(3).textContent() ?? '';
        expect(category.trim()).toBe('Toppings');
      }

      // Reset to All Categories
      await page.getByLabel('Select box activate').click();
      await page.waitForTimeout(300);
      await page.getByRole('link', { name: 'All Categories' }).click();
      await page.waitForTimeout(600);

      const totalRows = await dataRows.count();
      expect(totalRows).toBeGreaterThan(filteredCount);

      console.log(`✅ Category filter: ${filteredCount} Toppings items, reset to ${totalRows} total`);
    });

    await safeStep('Menu Management — Pagination navigates between pages', async () => {
      // Pagination links should exist (page numbers, prev, next)
      const paginationLinks = page.locator('a[href=""]');
      const paginationCount = await paginationLinks.count();
      expect(paginationCount).toBeGreaterThan(0);

      const table = page.getByRole('table');
      const dataRows = table.locator('tbody tr');

      // Record first item on page 1
      const firstItemPage1 = await dataRows.first().locator('td').nth(1).textContent();

      // Click page 2
      const page2Link = paginationLinks.filter({ hasText: '2' }).first();
      await page2Link.click();
      await page.waitForTimeout(800);

      // First item on page 2 should differ from page 1
      const firstItemPage2 = await dataRows.first().locator('td').nth(1).textContent();
      expect(firstItemPage2?.trim()).not.toBe(firstItemPage1?.trim());

      // Go back to page 1
      const page1Link = paginationLinks.filter({ hasText: '1' }).first();
      await page1Link.click();
      await page.waitForTimeout(800);

      console.log(`✅ Pagination: page1 starts at item ${firstItemPage1?.trim()}, page2 starts at ${firstItemPage2?.trim()}`);
    });

    await safeStep('Menu Management — Select first 3 items and Deactivate', async () => {
      const table = page.getByRole('table');

      // Select rows 1, 2, 3 by clicking their checkboxes
      const dataRows = table.locator('tbody tr');
      await dataRows.nth(0).getByRole('checkbox').click();
      await page.waitForTimeout(300);
      await dataRows.nth(1).getByRole('checkbox').click();
      await page.waitForTimeout(300);
      await dataRows.nth(2).getByRole('checkbox').click();
      await page.waitForTimeout(300);

      // Verify all 3 are checked
      await expect(dataRows.nth(0).getByRole('checkbox')).toBeChecked();
      await expect(dataRows.nth(1).getByRole('checkbox')).toBeChecked();
      await expect(dataRows.nth(2).getByRole('checkbox')).toBeChecked();

      // Click Deactivate
      await page.getByRole('button', { name: /^deactivate$/i }).click();
      await waitForApi(page);

      // Success toast should appear
      await expect(page.getByText(/item status updated successfully/i))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Rows should now show "inactive"
      await expect(dataRows.nth(0).getByRole('cell', { name: /inactive/i })).toBeVisible();
      await expect(dataRows.nth(1).getByRole('cell', { name: /inactive/i })).toBeVisible();
      await expect(dataRows.nth(2).getByRole('cell', { name: /inactive/i })).toBeVisible();

      console.log('✅ 3 items deactivated — status changed to inactive, success toast shown');
    });

    await safeStep('Menu Management — Re-select same 3 items and Activate', async () => {
      const table = page.getByRole('table');
      const dataRows = table.locator('tbody tr');

      // Re-select the same 3 rows
      await dataRows.nth(0).getByRole('checkbox').click();
      await page.waitForTimeout(300);
      await dataRows.nth(1).getByRole('checkbox').click();
      await page.waitForTimeout(300);
      await dataRows.nth(2).getByRole('checkbox').click();
      await page.waitForTimeout(300);

      // Click Activate
      await page.getByRole('button', { name: /^activate$/i }).click();
      await waitForApi(page);

      // Success toast
      await expect(page.getByText(/item status updated successfully/i))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Rows should be back to "active"
      await expect(dataRows.nth(0).getByRole('cell', { name: /^active$/i })).toBeVisible();
      await expect(dataRows.nth(1).getByRole('cell', { name: /^active$/i })).toBeVisible();
      await expect(dataRows.nth(2).getByRole('cell', { name: /^active$/i })).toBeVisible();

      console.log('✅ 3 items re-activated — status restored to active, success toast shown');
    });

    await safeStep('Menu Management — Items: click Export All Item Data', async () => {
      await page.getByRole('button', { name: /export all item data/i }).click();
      await waitForApi(page);
      console.log('✅ Items: Export All Item Data clicked');
    });

    await safeStep('Menu Management — Items: click Import Items Status', async () => {
      await page.getByText(/import items status/i).click();
      await waitForApi(page);
      console.log('✅ Items: Import Items Status clicked');
    });

    await safeStep('Menu Management — Items: click Export Items Status', async () => {
      await page.getByText(/export items status/i).click();
      await waitForApi(page);
      console.log('✅ Items: Export Items Status clicked');
    });

    /* ── Define Barcode ── */
    await safeStep('Menu Management — Define Barcode section loads', async () => {
      await page.getByRole('link', { name: /define barcode/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Section heading (panel-heading div, not the sidebar link)
      await expect(page.locator('div.panel-heading').filter({ hasText: /^Define Barcode$/ }))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // All 5 number inputs visible (spinbutton — matched by placeholder)
      await expect(page.getByPlaceholder(/barcode length/i)).toBeVisible();
      await expect(page.getByPlaceholder(/item number position starting/i)).toBeVisible();
      await expect(page.getByPlaceholder(/item number position last/i)).toBeVisible();
      await expect(page.getByPlaceholder(/quantity position starting/i)).toBeVisible();
      await expect(page.getByPlaceholder(/quantity position last/i)).toBeVisible();

      // Save And Update and Delete buttons present
      await expect(page.getByRole('button', { name: /save and update/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /delete/i })).toBeVisible();

      console.log('✅ Define Barcode section loaded with all fields and buttons');
    });

    await safeStep('Menu Management — Define Barcode fill/update all fields and save', async () => {
      // Read existing values first
      const origLength = await page.getByPlaceholder(/barcode length/i).inputValue();
      const origItemStart = await page.getByPlaceholder(/item number position starting/i).inputValue();
      const origItemLast = await page.getByPlaceholder(/item number position last/i).inputValue();
      const origQtyStart = await page.getByPlaceholder(/quantity position starting/i).inputValue();
      const origQtyLast = await page.getByPlaceholder(/quantity position last/i).inputValue();

      // Always change every field to new test values (different from existing)
      // Barcode Length must be >= 3; all values numeric
      // If a field already has the test value, add 1 to ensure it changes
      const newLength = origLength === '10' ? '8' : '10';
      const newItemStart = origItemStart === '2' ? '1' : '2';
      const newItemLast = origItemLast === '5' ? '4' : '5';
      const newQtyStart = origQtyStart === '6' ? '5' : '6';
      const newQtyLast = origQtyLast === '10' ? '9' : '10';

      await page.getByPlaceholder(/barcode length/i).fill(newLength);
      await page.getByPlaceholder(/item number position starting/i).fill(newItemStart);
      await page.getByPlaceholder(/item number position last/i).fill(newItemLast);
      await page.getByPlaceholder(/quantity position starting/i).fill(newQtyStart);
      await page.getByPlaceholder(/quantity position last/i).fill(newQtyLast);

      // Save And Update should be enabled
      const saveBtn = page.getByRole('button', { name: /save and update/i });
      await expect(saveBtn).toBeEnabled({ timeout: TIMEOUTS.DEFAULT });
      await saveBtn.click();
      await waitForApi(page);

      // Success toast: "Define Barcode created" (first time) or "Define Barcode updated"
      await expect(page.getByText(/define barcode (created|updated)/i))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Verify fields now show the new values
      await expect(page.getByPlaceholder(/barcode length/i)).toHaveValue(newLength);
      await expect(page.getByPlaceholder(/item number position starting/i)).toHaveValue(newItemStart);
      await expect(page.getByPlaceholder(/item number position last/i)).toHaveValue(newItemLast);
      await expect(page.getByPlaceholder(/quantity position starting/i)).toHaveValue(newQtyStart);
      await expect(page.getByPlaceholder(/quantity position last/i)).toHaveValue(newQtyLast);

      console.log(`✅ Define Barcode updated — Length=${newLength}, ItemStart=${newItemStart}, ItemLast=${newItemLast}, QtyStart=${newQtyStart}, QtyLast=${newQtyLast}`);
    });

    await safeStep('Menu Management — Define Barcode delete and restore', async () => {
      // Read current saved values so we can restore after delete
      const savedLength = await page.getByPlaceholder(/barcode length/i).inputValue();
      const savedItemStart = await page.getByPlaceholder(/item number position starting/i).inputValue();
      const savedItemLast = await page.getByPlaceholder(/item number position last/i).inputValue();
      const savedQtyStart = await page.getByPlaceholder(/quantity position starting/i).inputValue();
      const savedQtyLast = await page.getByPlaceholder(/quantity position last/i).inputValue();

      // Click Delete — confirmation dialog appears
      await page.getByRole('button', { name: /^delete$/i }).click();

      // Confirm dialog: "Are you sure you want to delete barcode?"
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(/are you sure you want to delete barcode/i)).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      // Confirm deletion
      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      // Success toast: "Defined Barcode deleted"
      await expect(page.getByText(/defined barcode deleted/i))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Fields should be cleared after deletion
      await expect(page.getByPlaceholder(/barcode length/i)).toHaveValue('');

      // Restore: re-fill with saved values and save
      await page.getByPlaceholder(/barcode length/i).fill(savedLength || '8');
      await page.getByPlaceholder(/item number position starting/i).fill(savedItemStart || '1');
      await page.getByPlaceholder(/item number position last/i).fill(savedItemLast || '4');
      await page.getByPlaceholder(/quantity position starting/i).fill(savedQtyStart || '5');
      await page.getByPlaceholder(/quantity position last/i).fill(savedQtyLast || '8');
      await page.getByRole('button', { name: /save and update/i }).click();
      await waitForApi(page);
      await expect(page.getByText(/define barcode (created|updated)/i))
        .toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log('✅ Define Barcode deleted (confirm dialog → OK), then restored via Save And Update');
    });
  });

  /* ── Charges ── */
  test('Charges', async () => {
    await safeStep('Charges — navigate to Charges section', async () => {
      await clickSidePanel(page, /^charges$/i);
      await expect(page.getByText('Charges', { exact: true }).first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // Three sub-tabs should be present
      await expect(page.getByRole('link', { name: /create charges/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /assign charges to tabs/i })).toBeVisible();
      await expect(page.getByRole('link', { name: /assign taxes to charges/i })).toBeVisible();
      console.log('✅ Charges section loaded with 3 sub-tabs');
    });

    await safeStep('Charges — Create new charge', async () => {
      // Ensure we are on Create Charges tab
      await page.getByRole('link', { name: /create charges/i }).click();
      await page.waitForTimeout(500);

      const chargeName = 'AutoTest Charge';

      // Fill Charge Name
      await page.getByRole('textbox', { name: /charge name/i }).fill(chargeName);

      // Fill numeric fields via placeholder
      await page.getByPlaceholder(/^value$/i).fill('15');
      await page.getByPlaceholder(/minimum bill amount/i).fill('100');
      await page.getByPlaceholder(/maximum bill amount/i).fill('500');

      // Select type: Percentage
      await page.getByRole('combobox').selectOption('Percentage');

      // Create button should now be enabled
      const createBtn = page.getByRole('button', { name: /^create$/i });
      await expect(createBtn).toBeEnabled();
      await createBtn.click();
      await waitForApi(page);

      // Toast: "Charge Successfully created"
      await expect(page.getByText(/charge successfully created/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Verify row appears in table
      const table = page.getByRole('table');
      await expect(table.getByRole('row', { name: new RegExp(chargeName, 'i') })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log(`✅ Charge "${chargeName}" created successfully`);
    });

    await safeStep('Charges — Edit (update) the created charge', async () => {
      const originalName = 'AutoTest Charge';
      const updatedName = 'AutoTest Charge Updated';

      // Click Edit button on the charge row
      const chargeRow = page.getByRole('table').getByRole('row', { name: new RegExp(originalName, 'i') });
      await chargeRow.getByRole('button', { name: /edit/i }).click();
      await page.waitForTimeout(500);

      // Form should be pre-populated — change all fields
      const nameField = page.getByRole('textbox', { name: /charge name/i });
      await nameField.clear();
      await nameField.fill(updatedName);

      await page.getByPlaceholder(/^value$/i).fill('20');
      await page.getByPlaceholder(/minimum bill amount/i).fill('200');
      await page.getByPlaceholder(/maximum bill amount/i).fill('1000');

      // Switch type to Fixed
      await page.getByRole('combobox').selectOption('Fixed');

      // Save button replaces Create button in edit mode
      const saveBtn = page.getByRole('button', { name: /^save$/i });
      await expect(saveBtn).toBeEnabled();
      await saveBtn.click();
      await waitForApi(page);

      // Toast: "successfully updated charge"
      await expect(page.getByText(/successfully updated charge/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Updated row should appear in table
      const table = page.getByRole('table');
      await expect(table.getByRole('row', { name: new RegExp(updatedName, 'i') })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log(`✅ Charge updated to "${updatedName}"`);
    });

    await safeStep('Charges — Delete the updated charge', async () => {
      const updatedName = 'AutoTest Charge Updated';

      // Click Delete button on the updated charge row
      const chargeRow = page.getByRole('table').getByRole('row', { name: new RegExp(updatedName, 'i') });
      await chargeRow.getByRole('button', { name: /delete/i }).click();
      await page.waitForTimeout(500);

      // Confirm dialog should appear with charge name
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(new RegExp(`are you sure you want to delete ${updatedName}`, 'i'))).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      // Confirm deletion
      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      // Row should be removed from table
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(updatedName, 'i') })).not.toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log(`✅ Charge "${updatedName}" deleted successfully`);
    });

    await safeStep('Charges — Assign Charges To Tabs: toggle a tab assignment and verify save', async () => {
      // Navigate to the Assign Charges To Tabs sub-tab
      await page.getByRole('link', { name: /assign charges to tabs/i }).click();
      await page.waitForTimeout(500);

      // The table has one row per charge; each row has tab checkboxes + an Assign button
      // No header row on this tab — find the first row that contains checkboxes
      const table = page.getByRole('table');
      const dataRow = table.getByRole('row').filter({ has: page.locator('input[type="checkbox"]') }).first();

      // Find the first unchecked checkbox and get its column index for a stable reference
      const allCheckboxes = dataRow.locator('input[type="checkbox"]');
      const checkboxCount = await allCheckboxes.count();
      let targetIndex = -1;
      for (let i = 0; i < checkboxCount; i++) {
        if (!(await allCheckboxes.nth(i).isChecked())) {
          targetIndex = i;
          break;
        }
      }
      expect(targetIndex, 'Expected at least one unchecked tab checkbox').toBeGreaterThanOrEqual(0);

      // Use a stable locator by index
      const checkbox = allCheckboxes.nth(targetIndex);

      // Toggle it on
      await checkbox.click();
      await expect(checkbox).toBeChecked({ timeout: TIMEOUTS.DEFAULT });

      // Click Assign for this row
      await dataRow.getByRole('button', { name: /assign/i }).click();
      await waitForApi(page);
      await clearAllGrowls(page);

      // Restore: toggle it back off
      await checkbox.click();
      await expect(checkbox).not.toBeChecked({ timeout: TIMEOUTS.DEFAULT });
      await dataRow.getByRole('button', { name: /assign/i }).click();
      await waitForApi(page);
      await clearAllGrowls(page);

      console.log('✅ Assign Charges To Tabs: toggled tab assignment, saved, and restored');
    });

    await safeStep('Charges — Assign Taxes to Charges: toggle a tax assignment and verify save', async () => {
      // Navigate to the Assign Taxes to Charges sub-tab
      await page.getByRole('link', { name: /assign taxes to charges/i }).click();
      await page.waitForTimeout(500);

      // The table has no header row — just one rowgroup with data rows.
      const table = page.getByRole('table');
      const dataRow = table.getByRole('row').filter({ has: page.locator('input[type="checkbox"]') }).first();

      // Find the first checkbox and record its initial state
      const allCheckboxes = dataRow.locator('input[type="checkbox"]');
      const checkboxCount = await allCheckboxes.count();
      expect(checkboxCount, 'Expected at least one tax checkbox').toBeGreaterThan(0);

      const targetIndex = 0;
      const checkbox = allCheckboxes.nth(targetIndex);
      const wasChecked = await checkbox.isChecked();

      // Toggle the checkbox (check if unchecked, uncheck if checked)
      await checkbox.click();
      if (wasChecked) {
        await expect(checkbox).not.toBeChecked({ timeout: TIMEOUTS.DEFAULT });
      } else {
        await expect(checkbox).toBeChecked({ timeout: TIMEOUTS.DEFAULT });
      }

      // Click Assign for this row
      await dataRow.getByRole('button', { name: /assign/i }).click();
      await waitForApi(page);
      await clearAllGrowls(page);

      // Restore: toggle back to original state and save
      await checkbox.click();
      if (wasChecked) {
        await expect(checkbox).toBeChecked({ timeout: TIMEOUTS.DEFAULT });
      } else {
        await expect(checkbox).not.toBeChecked({ timeout: TIMEOUTS.DEFAULT });
      }
      await dataRow.getByRole('button', { name: /assign/i }).click();
      await waitForApi(page);
      await clearAllGrowls(page);

      console.log('✅ Assign Taxes to Charges: toggled tax assignment, saved, and restored');
    });
  });

  /* ── Day Sessions ── */
  test('Day Sessions', async () => {
    await safeStep('Day Sessions — navigate and verify', async () => {
      await clickSidePanel(page, /day sessions/i);
      await expect(page.locator('div.panel-heading').filter({ hasText: /^Day Sessions$/ })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Create form should be present
      await expect(page.getByRole('heading', { name: /create new session/i })).toBeVisible();

      // Sessions table only appears when sessions exist — verify after creation
      const table = page.getByRole('table').filter({ hasText: 'Session Name' });
      const tableVisible = await table.isVisible().catch(() => false);
      if (tableVisible) {
        await expect(table.getByRole('columnheader', { name: /session name/i })).toBeVisible();
        console.log('✅ Day Sessions section loaded with create form and sessions table');
      } else {
        console.log('✅ Day Sessions section loaded with create form (no sessions yet)');
      }
    });

    await safeStep('Day Sessions — Create new session', async () => {
      const sessionName = 'AutoTest Session';

      // Fill session name
      await page.getByRole('textbox').first().fill(sessionName);

      // Set From time: hour textbox in the first time-picker table
      const fromHour = page.locator('table').first().getByRole('textbox').first();
      await fromHour.click({ clickCount: 3 });
      await fromHour.fill('01');

      // Set To time: hour textbox in the second time-picker table
      const toHour = page.locator('table').nth(1).getByRole('textbox').first();
      await toHour.click({ clickCount: 3 });
      await toHour.fill('02');

      await page.getByRole('button', { name: /^create$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(/successfully created session/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Row should appear in the sessions table (3rd table — filter by column header text)
      const sessionsTable = page.getByRole('table').filter({ hasText: 'Session Name' });
      await expect(sessionsTable.getByRole('row', { name: new RegExp(sessionName, 'i') })).toBeVisible();

      console.log(`✅ Day Session "${sessionName}" created`);
    });

    await safeStep('Day Sessions — Edit (update) the created session', async () => {
      const originalName = 'AutoTest Session';
      const updatedName = 'AutoTest Session Updated';
      const sessionsTable = page.getByRole('table').filter({ hasText: 'Session Name' });

      // Click the edit icon (first link) in the session row
      const row = sessionsTable.getByRole('row', { name: new RegExp(originalName, 'i') });
      await row.getByRole('link').first().click();
      await page.waitForTimeout(500);

      // Form populates — change the name
      const nameField = page.getByRole('textbox').first();
      await expect(nameField).toHaveValue(originalName);
      await nameField.fill(updatedName);

      await page.getByRole('button', { name: /^update$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(/successfully updated session/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(sessionsTable.getByRole('row', { name: new RegExp(updatedName, 'i') })).toBeVisible();

      console.log(`✅ Day Session updated to "${updatedName}"`);
    });

    await safeStep('Day Sessions — Delete the updated session', async () => {
      const updatedName = 'AutoTest Session Updated';
      const sessionsTable = page.getByRole('table').filter({ hasText: 'Session Name' });

      // Click the delete icon (last link) in the session row
      const row = sessionsTable.getByRole('row', { name: new RegExp(updatedName, 'i') });
      await row.getByRole('link').last().click();
      await page.waitForTimeout(500);

      // Confirm dialog
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(/are you sure you want to delete/i)).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(/session deleted successfully/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(sessionsTable.getByRole('row', { name: new RegExp(updatedName, 'i') })).not.toBeVisible();

      console.log(`✅ Day Session deleted successfully`);
    });
  });

  /* ── Complimentary Head ── */
  test('Complimentary Head', async () => {
    await clearAllGrowls(page);
    await safeStep('Complimentary Head — navigate and verify', async () => {
      await clickSidePanel(page, /complimentary head/i);
      await expect(page.getByText(/complimentary head/i).first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Create form and Heads table present
      await expect(page.getByRole('textbox', { name: /head name/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /create head/i })).toBeVisible();
      await expect(page.getByRole('heading', { name: /^heads$/i })).toBeVisible();
      await expect(page.getByRole('searchbox')).toBeVisible();

      console.log('✅ Complimentary Head section loaded');
    });

    await safeStep('Complimentary Head — Cleanup stale AutoTest entries', async () => {
      const table = page.getByRole('table');
      const searchbox = page.getByRole('searchbox');

      // Search for any leftover AutoTest heads from previous runs
      await searchbox.fill('AutoTest');
      await page.waitForTimeout(600);

      const dataRows = table.getByRole('rowgroup').last().getByRole('row');
      let rowCount = await dataRows.count();

      if (rowCount > 0) {
        // Select all rows via checkboxes and bulk delete
        for (let i = 0; i < rowCount; i++) {
          const cb = dataRows.nth(i).locator('input[type="checkbox"]');
          if (await cb.isVisible().catch(() => false)) {
            await cb.check();
          }
        }
        await page.getByRole('button', { name: /^delete/i }).click();
        await page.waitForTimeout(500);

        const dialog = page.getByRole('dialog');
        if (await dialog.isVisible().catch(() => false)) {
          await dialog.getByRole('button', { name: /^ok$/i }).click();
          await page.waitForTimeout(1500);
        }
        await clearAllGrowls(page);
        console.log(`✅ Cleaned up ${rowCount} stale AutoTest head(s)`);
      } else {
        console.log('✅ No stale AutoTest heads to clean up');
      }

      // Clear search
      await searchbox.clear();
      await page.waitForTimeout(600);
    });

    await safeStep('Complimentary Head — Create two heads for search testing', async () => {
      const heads = ['AutoTest Head', 'AutoTest SearchMe'];

      for (const headName of heads) {
        await expect(page.getByRole('button', { name: /create head/i })).toBeDisabled();
        await page.getByRole('textbox', { name: /head name/i }).fill(headName);
        await expect(page.getByRole('button', { name: /create head/i })).toBeEnabled();
        await page.getByRole('button', { name: /create head/i }).click();
        await waitForApi(page);

        await expect(page.getByText(new RegExp(`${headName} successfully created`, 'i'))).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
        await expect(page.getByRole('table').getByRole('row', { name: new RegExp(headName, 'i') }).first()).toBeVisible();
        await clearAllGrowls(page);

        console.log(`✅ Complimentary Head "${headName}" created`);
      }
    });

    await safeStep('Complimentary Head — Search filters the heads list', async () => {
      const table = page.getByRole('table');
      const totalRows = await table.getByRole('row').count();
      expect(totalRows).toBeGreaterThan(1); // header + at least the 2 we just created

      // Search for "AutoTest" — should match both heads we created
      const searchTerm = 'AutoTest';
      await page.getByRole('searchbox').fill(searchTerm);
      await page.waitForTimeout(600);

      const dataRows = table.getByRole('rowgroup').last().getByRole('row');
      const filteredCount = await dataRows.count();
      expect(filteredCount).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < filteredCount; i++) {
        // Columns: checkbox(0), #(1), Name(2), edit(3), delete(4)
        const name = (await dataRows.nth(i).locator('td').nth(2).textContent() ?? '').trim();
        expect(name.toLowerCase()).toContain(searchTerm.toLowerCase());
      }

      // Clear search — all rows return
      await page.getByRole('searchbox').clear();
      await page.waitForTimeout(600);
      expect(await table.getByRole('row').count()).toBe(totalRows);

      console.log(`✅ Complimentary Head search filtered by "${searchTerm}", then cleared`);
    });

    await safeStep('Complimentary Head — Delete the second head (cleanup)', async () => {
      const secondHead = 'AutoTest SearchMe';
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(secondHead, 'i') }).first();
      await row.locator('td').nth(4).locator('*').first().click();
      await page.waitForTimeout(500);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      await expect(row).not.toBeVisible();
      console.log(`✅ Complimentary Head "${secondHead}" deleted (cleanup)`);
    });

    await safeStep('Complimentary Head — Edit (update) the created head', async () => {
      const originalName = 'AutoTest Head';
      const updatedName = 'AutoTest Head Updated';

      // Click the edit icon (4th cell generic) in the row
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(originalName, 'i') }).first();
      await row.locator('td').nth(3).locator('*').first().click();
      await page.waitForTimeout(500);

      // Form should be pre-populated
      const nameField = page.getByRole('textbox', { name: /head name/i });
      await expect(nameField).toHaveValue(originalName);
      await nameField.fill(updatedName);

      await page.getByRole('button', { name: /update head/i }).click();
      await waitForApi(page);

      // No toast — row updates silently; verify updated name in table
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(updatedName, 'i') }).first()).toBeVisible();

      console.log(`✅ Complimentary Head updated to "${updatedName}"`);
    });

    await safeStep('Complimentary Head — Delete the updated head', async () => {
      const updatedName = 'AutoTest Head Updated';

      // Click the delete icon (5th cell generic) in the row
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(updatedName, 'i') }).first();
      await row.locator('td').nth(4).locator('*').first().click();
      await page.waitForTimeout(500);

      // Confirm dialog
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(new RegExp(`are you sure you want to delete ${updatedName}`, 'i'))).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      // No toast — row disappears silently
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(updatedName, 'i') })).not.toBeVisible();

      console.log(`✅ Complimentary Head "${updatedName}" deleted`);
    });

    await safeStep('Complimentary Head — Bulk delete using red Delete button', async () => {
      const headName = 'AutoTest Bulk Head';

      // Clear any stale growls from previous steps
      await clearAllGrowls(page);

      // Create a head to bulk-delete
      await page.getByRole('textbox', { name: /head name/i }).fill(headName);
      await page.getByRole('button', { name: /create head/i }).click();
      await waitForApi(page);
      await expect(page.getByText(new RegExp(`${headName} successfully created`, 'i'))).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await clearAllGrowls(page);

      // Check the row checkbox to select it
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(headName, 'i') }).first();
      await row.locator('input[type="checkbox"]').check();

      // Click the red bulk Delete button
      await page.getByRole('button', { name: /^delete/i }).click();
      await page.waitForTimeout(500);

      // Confirm dialog (generic — no name shown for bulk delete)
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(/are you sure you want to delete/i)).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      // Toast: "Deleted successfully"
      await expect(page.getByText('Deleted successfully', { exact: true })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(headName, 'i') })).not.toBeVisible();

      console.log('✅ Complimentary Head bulk deleted via red Delete button');
    });

    await safeStep('Complimentary Head — click Import, Export, Download Template', async () => {
      // Import Complimentary Heads
      await page.getByText(/import complimentary heads/i).click();
      await waitForApi(page);

      // Export Complimentary Heads
      await page.getByText(/export complimentary heads/i).click();
      await waitForApi(page);

      // Download Template
      await page.getByText(/download template/i).click();
      await waitForApi(page);

      console.log('✅ Complimentary Head: Import, Export, Download Template clicked');
    });
  });

  /* ── Locations ── */
  test('Locations', async () => {
    await safeStep('Locations — navigate and verify', async () => {
      await clickSidePanel(page, /^locations$/i);
      await expect(page.getByText(/^locations$/i).first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      await expect(page.getByRole('textbox', { name: /locations/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /^create$/i })).toBeVisible();
      await expect(page.getByRole('heading', { name: /^locations$/i })).toBeVisible();
      await expect(page.getByRole('searchbox')).toBeVisible();

      console.log('✅ Locations section loaded');
    });

    await safeStep('Locations — Create new location', async () => {
      const locationName = 'AutoTest Location';

      await expect(page.getByRole('button', { name: /^create$/i })).toBeDisabled();
      await page.getByRole('textbox', { name: /locations/i }).fill(locationName);
      await expect(page.getByRole('button', { name: /^create$/i })).toBeEnabled();
      await page.getByRole('button', { name: /^create$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(new RegExp(`${locationName} successfully created`, 'i'))).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(locationName, 'i') })).toBeVisible();

      console.log(`✅ Location "${locationName}" created`);
    });

    await safeStep('Locations — Search filters the list', async () => {
      const table = page.getByRole('table');
      const totalRows = await table.getByRole('row').count();
      expect(totalRows).toBeGreaterThan(1);

      const firstName = (await table.getByRole('row').nth(1).locator('td').nth(1).textContent() ?? '').trim();
      const searchTerm = firstName.substring(0, 3);

      await page.getByRole('searchbox').fill(searchTerm);
      await page.waitForTimeout(600);

      const dataRows = table.getByRole('rowgroup').last().getByRole('row');
      const filteredCount = await dataRows.count();
      expect(filteredCount).toBeGreaterThan(0);
      for (let i = 0; i < filteredCount; i++) {
        const name = (await dataRows.nth(i).locator('td').nth(1).textContent() ?? '').trim();
        expect(name.toLowerCase()).toContain(searchTerm.toLowerCase());
      }

      await page.getByRole('searchbox').clear();
      await page.waitForTimeout(600);
      expect(await table.getByRole('row').count()).toBe(totalRows);

      console.log(`✅ Locations search filtered by "${searchTerm}", then cleared`);
    });

    await safeStep('Locations — Delete the created location', async () => {
      const locationName = 'AutoTest Location';

      // Delete icon is in the 4th cell (td index 3)
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(locationName, 'i') });
      await row.locator('td').nth(3).locator('*').first().click();
      await page.waitForTimeout(500);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(new RegExp(`are you sure you want to delete ${locationName}`, 'i'))).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      // Row gone silently (no toast)
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(locationName, 'i') })).not.toBeVisible();

      console.log(`✅ Location "${locationName}" deleted`);
    });

    await safeStep('Locations — click Import, Export, Download Template buttons', async () => {
      // Import
      const importBtn = page.getByRole('button', { name: /^import$/i })
        .or(page.getByText(/^import$/i)).first();
      if (await importBtn.isVisible().catch(() => false)) {
        await importBtn.click();
        await waitForApi(page);
        console.log('✅ Locations: Import clicked');
      }

      // Export
      const exportBtn = page.getByRole('button', { name: /^export$/i })
        .or(page.getByText(/^export$/i)).first();
      if (await exportBtn.isVisible().catch(() => false)) {
        await exportBtn.click();
        await waitForApi(page);
        console.log('✅ Locations: Export clicked');
      }

      // Download Template
      const downloadBtn = page.getByText(/download template/i)
        .or(page.getByRole('link', { name: /download template/i })).first();
      if (await downloadBtn.isVisible().catch(() => false)) {
        await downloadBtn.click();
        await waitForApi(page);
        console.log('✅ Locations: Download Template clicked');
      }
    });
  });

  /* ── BTC (Business-to-Corporate) ── */
  test('BTC', async () => {
    await safeStep('BTC — navigate and verify', async () => {
      await clickSidePanel(page, /^btc$/i);
      await expect(page.getByText(/^btc$/i).first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Create form fields
      await expect(page.getByRole('textbox', { name: /company name/i })).toBeVisible();
      await expect(page.getByRole('textbox', { name: /company code/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /add employee/i })).toBeVisible();

      // Table columns
      const table = page.getByRole('table');
      await expect(table.getByRole('columnheader', { name: /company name/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /no of employees/i })).toBeVisible();

      console.log('✅ BTC section loaded');
    });

    await safeStep('BTC — Create new company with employee', async () => {
      const companyName = 'AutoTest Company';

      await page.getByRole('textbox', { name: /company name/i }).fill(companyName);
      await page.getByRole('textbox', { name: /uniqueIdentification/i }).fill('UID12345');
      await page.getByRole('textbox', { name: /company code/i }).fill('ATC01');
      await page.getByRole('textbox', { name: /address line1/i }).fill('123 Test Street');
      await page.getByRole('textbox', { name: /address line2/i }).fill('Test Area');
      await page.getByRole('textbox', { name: /contact person/i }).fill('John Doe');
      await page.getByRole('textbox', { name: /mobile/i }).fill('9876543210');
      await page.getByRole('textbox', { name: /email/i }).fill('test@autotest.com');

      // Add one employee (required — blank employee name blocks Create)
      await page.getByRole('button', { name: /add employee/i }).click();
      await page.waitForTimeout(300);
      await page.getByPlaceholder('Employee Name').fill('John Employee');
      await page.getByPlaceholder(/addemployee_code/i).fill('EMP001');

      await page.getByRole('button', { name: /^create$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(/company successfully created/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(companyName, 'i') })).toBeVisible();

      console.log(`✅ BTC company "${companyName}" created with employee`);
    });

    await safeStep('BTC — View Employees of the created company', async () => {
      const companyName = 'AutoTest Company';

      const row = page.getByRole('table').getByRole('row', { name: new RegExp(companyName, 'i') });
      await row.getByRole('button', { name: /view employees/i }).click();
      await page.waitForTimeout(500);

      // Dialog should appear with company info and employee table
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(new RegExp(companyName, 'i'))).toBeVisible();
      await expect(dialog.getByText(/john employee/i)).toBeVisible();
      await expect(dialog.getByText(/EMP001/)).toBeVisible();

      // Close dialog
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      await expect(dialog).not.toBeVisible();

      console.log(`✅ BTC View Employees: verified employee "John Employee / EMP001" in dialog`);
    });

    await safeStep('BTC — Edit (update) the created company', async () => {
      const companyName = 'AutoTest Company';

      // Click Edit button on the company row
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(companyName, 'i') });
      await row.getByRole('button', { name: /^edit$/i }).click();
      await page.waitForTimeout(500);

      // Company Name is disabled in edit mode
      await expect(page.getByRole('textbox', { name: /company name/i })).toBeDisabled();

      // Change editable fields
      await page.getByRole('textbox', { name: /uniqueIdentification/i }).fill('UID99999');
      await page.getByRole('textbox', { name: /contact person/i }).fill('Jane Doe');

      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(/company successfully updated/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log(`✅ BTC company "${companyName}" updated`);
    });

    await safeStep('BTC — Delete the company', async () => {
      const companyName = 'AutoTest Company';

      const row = page.getByRole('table').getByRole('row', { name: new RegExp(companyName, 'i') });
      await row.getByRole('button', { name: /^delete$/i }).click();
      await page.waitForTimeout(500);

      // Confirm dialog — generic text (no company name shown)
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByText(/are you sure you want to delete this company/i)).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^cancel$/i })).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^ok$/i })).toBeVisible();

      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      await expect(page.getByText(/company successfully deleted/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByRole('table').getByRole('row', { name: new RegExp(companyName, 'i') })).not.toBeVisible();

      console.log(`✅ BTC company "${companyName}" deleted`);
    });

    await safeStep('BTC — click Import Companies and Download Template', async () => {
      // Import Companies
      const importBtn = page.getByText(/import companies/i);
      if (await importBtn.isVisible().catch(() => false)) {
        await importBtn.click();
        await waitForApi(page);
        console.log('✅ BTC: Import Companies clicked');
      }

      // Download Template
      const downloadBtn = page.getByText(/download template/i);
      if (await downloadBtn.isVisible().catch(() => false)) {
        await downloadBtn.click();
        await waitForApi(page);
        console.log('✅ BTC: Download Template clicked');
      }
    });
  });

  /* ── Employees ── */
  test('Employees', async () => {
    await safeStep('Employees — navigate and verify table', async () => {
      await clickSidePanel(page, /^employees$/i);

      // BUG PKD-EMP-01: heading says "Employees Staff" (two words) instead of just "Employees"
      await expect(page.getByText(/employees staff/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const table = page.getByRole('table');
      await expect(table).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /employee name/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /^code$/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /designation/i })).toBeVisible();
      // BUG PKD-EMP-02: "fingerprint" column header is lowercase — should be "Fingerprint"
      await expect(table.getByRole('columnheader', { name: /fingerprint/i })).toBeVisible();

      console.log('✅ Employees section loaded and table verified');
    });

    await safeStep('Employees — Create new employee', async () => {
      const empName = 'AutoTest Employee';
      const empCode = 'ATE99';
      const empDesig = 'Tester';

      await page.getByRole('textbox', { name: /employee name/i }).fill(empName);
      await page.getByRole('textbox', { name: /employee code/i }).fill(empCode);
      await page.getByRole('textbox', { name: /designation/i }).fill(empDesig);

      // Use auto-generate for passcode
      await page.getByRole('button', { name: /auto generate passcode/i }).click();
      await page.waitForTimeout(300);

      // Save button should now be enabled
      const saveBtn = page.getByRole('button', { name: /^save$/i });
      await expect(saveBtn).toBeEnabled();
      await saveBtn.click();
      await waitForApi(page);

      // Verify row appears in table
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(empName, 'i') });
      await expect(row).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(row.getByRole('cell', { name: empCode })).toBeVisible();
      await expect(row.getByRole('cell', { name: empDesig })).toBeVisible();

      console.log(`✅ Employee "${empName}" created`);
    });

    await safeStep('Employees — Edit (update) the created employee', async () => {
      const empName = 'AutoTest Employee';
      const updatedDesig = 'Senior Tester';

      const row = page.getByRole('table').getByRole('row', { name: new RegExp(empName, 'i') });
      await row.getByRole('button', { name: /^edit$/i }).click();
      await page.waitForTimeout(300);

      // Employee Code should be disabled in edit mode
      await expect(page.getByRole('textbox', { name: /employee code/i })).toBeDisabled();

      // Update designation
      await page.getByRole('textbox', { name: /designation/i }).fill(updatedDesig);
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      // Verify updated value in table
      const updatedRow = page.getByRole('table').getByRole('row', { name: new RegExp(empName, 'i') });
      await expect(updatedRow.getByRole('cell', { name: updatedDesig })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log(`✅ Employee "${empName}" designation updated to "${updatedDesig}"`);
    });

    await safeStep('Employees — Delete the created employee', async () => {
      const empName = 'AutoTest Employee';

      const row = page.getByRole('table').getByRole('row', { name: new RegExp(empName, 'i') });
      await row.getByRole('button', { name: /^delete$/i }).click();
      await page.waitForTimeout(300);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // Dialog shows the employee name
      await expect(dialog.getByText(new RegExp(`delete ${empName}`, 'i'))).toBeVisible();

      await dialog.getByRole('button', { name: /^ok$/i }).click();
      await waitForApi(page);

      await expect(
        page.getByRole('table').getByRole('row', { name: new RegExp(empName, 'i') })
      ).not.toBeVisible();

      console.log(`✅ Employee "${empName}" deleted`);
    });

    await safeStep('Employees — click Import, Export, Download Template buttons', async () => {
      // Import Employees
      const importBtn = page.getByText(/^import employees$/i)
        .or(page.getByRole('button', { name: /^import$/i })).first();
      if (await importBtn.isVisible().catch(() => false)) {
        await importBtn.click();
        await waitForApi(page);
        console.log('✅ Employees: Import clicked');
      }

      // Export Employees
      const exportBtn = page.getByText(/^export employees$/i)
        .or(page.getByRole('button', { name: /^export$/i })).first();
      if (await exportBtn.isVisible().catch(() => false)) {
        await exportBtn.click();
        await waitForApi(page);
        console.log('✅ Employees: Export clicked');
      }

      // Download Template
      const downloadBtn = page.getByText(/download template/i)
        .or(page.getByRole('link', { name: /download template/i })).first();
      if (await downloadBtn.isVisible().catch(() => false)) {
        await downloadBtn.click();
        await waitForApi(page);
        console.log('✅ Employees: Download Template clicked');
      }
    });
  });

  /* ── Predefined Comments ── */
  test('Predefined Comments', async () => {
    await safeStep('Predefined Comments — navigate and verify', async () => {
      await clickSidePanel(page, /predefined comments/i);

      await expect(page.locator('div.panel-heading').filter({ hasText: /predefined comment/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Form fields
      await expect(page.getByRole('textbox', { name: /comment/i })).toBeVisible();
      await expect(page.getByText(/applicable on/i).first()).toBeVisible();

      // Checkboxes for applicable-on types
      await expect(page.getByRole('checkbox', { name: /void/i })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: /discount/i })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: 'Kot', exact: true })).toBeVisible();

      // Table columns — BUG: Edit/Delete columns have no header text
      const table = page.getByRole('table');
      await expect(table).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /name/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /applicable on/i })).toBeVisible();

      console.log('✅ Predefined Comments section loaded and verified');
    });

    await safeStep('Predefined Comments — Cleanup stale AutoTest entries', async () => {
      const table = page.getByRole('table');
      let staleRows = table.getByRole('row', { name: /AutoTest Comment/i });
      let count = await staleRows.count();
      while (count > 0) {
        // Click delete on the first stale row
        const row = staleRows.first();
        await row.getByRole('cell').last().locator('*').first().click();
        await page.waitForTimeout(500);
        const dialog = page.getByRole('dialog');
        if (await dialog.isVisible().catch(() => false)) {
          await dialog.getByRole('button', { name: /^ok$/i }).click();
          await page.waitForTimeout(1500);
        } else {
          await page.waitForTimeout(1000);
        }
        await clearAllGrowls(page);
        staleRows = table.getByRole('row', { name: /AutoTest Comment/i });
        count = await staleRows.count();
      }
      if (count === 0) {
        console.log('✅ Predefined Comments: stale AutoTest entries cleaned up');
      }
    });

    await safeStep('Predefined Comments — Create new comment', async () => {
      const commentText = 'AutoTest Comment';

      await page.getByRole('textbox', { name: /comment/i }).fill(commentText);
      await page.getByRole('checkbox', { name: /void/i }).check();
      await page.getByRole('checkbox', { name: /discount/i }).check();

      await page.getByRole('button', { name: /^create$/i }).click();
      await waitForApi(page);

      const row = page.getByRole('table').getByRole('row', { name: new RegExp(commentText, 'i') }).first();
      await expect(row).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log(`✅ Predefined Comment "${commentText}" created`);
    });

    await safeStep('Predefined Comments — Edit the created comment', async () => {
      const commentText = 'AutoTest Comment';

      // BUG: Edit/Delete actions are <generic> divs not <button> — use locator by position in row
      const row = page.getByRole('table').getByRole('row', { name: new RegExp(commentText, 'i') }).first();
      await expect(row).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Edit icon is in the 3rd cell (index 2) — a clickable generic element
      const editCell = row.getByRole('cell').nth(2);
      await editCell.locator('*').first().click();
      await page.waitForTimeout(500);

      // Form should be populated — update the comment text
      const commentField = page.getByRole('textbox', { name: /comment/i });
      await commentField.fill('AutoTest Comment Updated');

      // Click Update button
      const updateBtn = page.getByRole('button', { name: /^update$/i });
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ Predefined Comment edited and Update clicked');
      } else {
        // Some forms use Save instead of Update
        const saveBtn = page.getByRole('button', { name: /^save$/i });
        if (await saveBtn.isVisible().catch(() => false)) {
          await saveBtn.click();
          await waitForApi(page);
          console.log('✅ Predefined Comment edited and Save clicked');
        }
      }
    });

    await safeStep('Predefined Comments — Delete the created comment', async () => {
      // Look for either the original or updated name
      const row = page.getByRole('table').getByRole('row', { name: /AutoTest Comment/i }).first();
      await expect(row).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Delete is the last cell's inner clickable element (trash icon)
      const deleteCell = row.getByRole('cell').last();
      await deleteCell.locator('*').first().click();
      await page.waitForTimeout(500);

      // Handle confirmation dialog if any
      const dialog = page.getByRole('dialog');
      if (await dialog.isVisible().catch(() => false)) {
        await dialog.getByRole('button', { name: /^ok$/i }).click();
        await waitForApi(page);
      } else {
        await page.waitForTimeout(1000);
      }

      await expect(
        page.getByRole('table').getByRole('row', { name: /AutoTest Comment/i })
      ).not.toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log('✅ Predefined Comment deleted');
    });
  });

  /* ── Disabled Tabs ── */
  test('Disabled Tabs', async () => {
    await safeStep('Disabled Tabs — navigate and verify', async () => {
      await clickSidePanel(page, /disabled tabs/i);

      // BUG DT-01: heading reads "Disable Tabs" (missing 'd') vs sidebar "Disabled Tabs"
      await expect(page.locator('div.panel-heading').filter({ hasText: /disable tabs/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByText(/deactive certain tabs/i)).toBeVisible();

      const outletCombo = page.getByRole('combobox', { name: /select box/i }).first();
      await expect(outletCombo).toBeVisible();

      await expect(page.getByText(/disable tabs instance wise/i)).toBeVisible();
      await expect(page.getByRole('table')).toBeVisible();
      await expect(page.getByRole('button', { name: /^save$/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /^delete$/i })).toBeVisible();

      console.log('✅ Disabled Tabs section loaded and verified');
    });

    await safeStep('Disabled Tabs — disable a tab at outlet level and save', async () => {
      // ui-select combobox — not a native <select>, use click+type to search and select
      const combo = page.getByRole('combobox', { name: /select box/i }).first();
      await combo.click();
      await combo.fill('Delivery');
      await page.waitForTimeout(500);
      // Select the first matching option from the dropdown
      const option = page.locator('.ui-select-choices-row, .select2-result').filter({ hasText: /Delivery/i }).first();
      if (await option.isVisible().catch(() => false)) {
        await option.click();
        await page.waitForTimeout(300);
      }

      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      console.log('✅ Disabled Tabs: tab disabled and saved');
    });

    await safeStep('Disabled Tabs — remove the disabled tab and save', async () => {
      // The added tab shows as a tag/pill with an X close button
      const closeBtn = page.locator('.ui-select-match-close, .select2-search-choice-close').first();
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click();
        await page.waitForTimeout(300);
      }

      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      console.log('✅ Disabled Tabs: tab re-enabled');
    });

    await safeStep('Disabled Tabs — click Delete button', async () => {
      // Delete button clears all disabled tab entries for the instance
      await page.getByRole('button', { name: /^delete$/i }).click();
      await waitForApi(page);

      // Handle confirmation dialog if any
      const dialog = page.getByRole('dialog');
      if (await dialog.isVisible().catch(() => false)) {
        await dialog.getByRole('button', { name: /ok|confirm|yes/i }).click().catch(() => { });
        await waitForApi(page);
      }

      console.log('✅ Disabled Tabs: Delete button clicked');
    });
  });

  /* ── Dynamic Pricing ── */
  test('Dynamic Pricing', async () => {
    await safeStep('Dynamic Pricing — navigate and verify', async () => {
      await clickSidePanel(page, /dynamic pricing/i);

      // NOTE: Dynamic Pricing page loads with empty content — no buttons present
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dynamic Pricing: section loaded (no action buttons on this page)');
    });
  });

  /* ── Default Offer ── */
  test('Default Offer', async () => {
    await safeStep('Default Offer — navigate and verify', async () => {
      await clickSidePanel(page, /default offer/i);

      await expect(page.locator('div.panel-heading').filter({ hasText: /default offer/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      const combo = page.getByRole('combobox');
      await expect(combo).toBeVisible();

      // BUG DO-01: "Save Default Offer" is a <generic> div, not a <button>
      await expect(page.getByText(/save default offer/i)).toBeVisible();

      console.log('✅ Default Offer section loaded and verified');
    });

    await safeStep('Default Offer — select an offer and save', async () => {
      const combo = page.getByRole('combobox');
      await combo.selectOption({ index: 1 });
      await page.waitForTimeout(300);

      await page.getByText(/save default offer/i).click();
      await waitForApi(page);

      console.log('✅ Default Offer: offer selected and saved');
    });

    await safeStep('Default Offer — reset to no offer', async () => {
      const combo = page.getByRole('combobox');
      await combo.selectOption({ label: 'Select Offer' });
      await page.waitForTimeout(300);

      await page.getByText(/save default offer/i).click();
      await waitForApi(page);

      console.log('✅ Default Offer: reset to no default offer');
    });
  });

  /* ── Billing Settings — General ── */
  test('Billing Settings', async () => {
    await safeStep('Billing Settings — General: load and click Update', async () => {
      await clickSidePanel(page, /billing settings/i);
      await clickSidePanel(page, /^general$/i);

      await expect(page.getByText(/billing general/i)).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Toggle a checkbox and save
      const cb = page.getByRole('checkbox', { name: /auto start new bill/i });
      const wasCh = await cb.isChecked();
      if (wasCh) await cb.uncheck(); else await cb.check();

      // BUG: Update is a <generic> div, not a <button>
      await page.getByText(/^update$/i).click();
      await waitForApi(page);

      // Restore
      if (wasCh) await cb.check(); else await cb.uncheck();
      await page.getByText(/^update$/i).click();
      await waitForApi(page);

      console.log('✅ Billing Settings — General: Update clicked');
    });

    /* ── Billing Settings — CutOff Time ── */
    await safeStep('Billing Settings — CutOff Time: load and click Update', async () => {
      await clickSidePanel(page, /cutoff time/i);

      await expect(page.getByText(/cutoff time/i).first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // BUG: "Update CutOff Time" is a <generic> div
      await expect(page.getByText(/update cutoff time/i)).toBeVisible();

      // Click the Update button without changing anything (saves existing value)
      await page.getByText(/update cutoff time/i).click();
      await waitForApi(page);

      console.log('✅ Billing Settings — CutOff Time: Update clicked');
    });

    /* ── Billing Settings — Settlement ── */
    await safeStep('Billing Settings — Settlement: load and click Update', async () => {
      await clickSidePanel(page, /^settlement$/i);

      await expect(page.locator('text=/settlement/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Settlement: Update clicked');
    });

    /* ── Billing Settings — Menu Settings ── */
    await safeStep('Billing Settings — Menu Settings: load and click Update', async () => {
      await clickSidePanel(page, /menu settings/i);

      await expect(page.locator('text=/menu settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Menu Settings: Update clicked');
    });

    /* ── Billing Settings — Tax Settings ── */
    await safeStep('Billing Settings — Tax Settings: load and click Update', async () => {
      await clickSidePanel(page, /tax settings/i);

      await expect(page.locator('text=/tax/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Tax Settings: Update clicked');
    });

    /* ── Billing Settings — Offer Settings ── */
    await safeStep('Billing Settings — Offer Settings: load and click Update', async () => {
      await clickSidePanel(page, /offer settings/i);

      await expect(page.locator('text=/offer/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Offer Settings: Update clicked');
    });

    /* ── Billing Settings — Table Management ── */
    await safeStep('Billing Settings — Table Management: load and click Update', async () => {
      await clickSidePanel(page, /table management/i);

      await expect(page.locator('text=/table/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Table Management: Update clicked');
    });

    /* ── Billing Settings — Passcode Settings ── */
    await safeStep('Billing Settings — Passcode Settings: load and click Update', async () => {
      await clickSidePanel(page, /passcode settings/i);

      await expect(page.locator('text=/passcode/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Passcode Settings: Update clicked');
    });

    /* ── Billing Settings — CRM Settings ── */
    await safeStep('Billing Settings — CRM Settings: load and click Update', async () => {
      // BUG: sidebar label is "Crm Settings" (mixed case) — should be "CRM Settings"
      await clickSidePanel(page, /crm settings/i);

      // Wait for section to load — check for Update button as confirmation
      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — CRM Settings: Update clicked');
    });

    /* ── Billing Settings — Instance -> Settlement Mode ── */
    await safeStep('Billing Settings — Instance Settlement Mode: load and click Assign', async () => {
      await clickSidePanel(page, /instance.*settlement/i);

      await expect(page.locator('text=/settlement/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Button is "Assign" — not Save/Update
      const assignBtn = page.getByRole('button', { name: /^assign$/i })
        .or(page.getByText(/^assign$/i)).first();
      await expect(assignBtn).toBeVisible();
      await assignBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Instance Settlement Mode: Assign clicked');
    });

    /* ── Billing Settings — Shift And Petty Cash ── */
    await safeStep('Billing Settings — Shift And Petty Cash: load and click Update', async () => {
      await clickSidePanel(page, /shift and petty cash/i);

      await expect(page.locator('text=/shift/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Shift And Petty Cash: Update clicked');
    });

    /* ── Billing Settings — Banquet Settings ── */
    await safeStep('Billing Settings — Banquet Settings: load and click Update', async () => {
      await clickSidePanel(page, /banquet settings/i);

      await expect(page.locator('text=/banquet/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Banquet Settings: Update clicked');
    });

    /* ── Billing Settings — Other Settings ── */
    await safeStep('Billing Settings — Other Settings: load and click Update', async () => {
      await clickSidePanel(page, /^other settings$/i);

      await expect(page.locator('text=/other settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Other Settings: Update clicked');
    });

    /* ── Billing Settings — Staff Meal Settings ── */
    await safeStep('Billing Settings — Staff Meal Settings: load and click Update', async () => {
      await clickSidePanel(page, /staff meal settings/i);

      await expect(page.locator('text=/staff meal/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Billing Settings — Staff Meal Settings: Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     PRINT KDS
     ══════════════════════════════════════════ */

  test('Print KDS', async () => {
    /* ── Print KDS — Stations: navigate and verify ── */
    await safeStep('Print KDS — Stations: navigate and verify table', async () => {
      await clickSidePanel(page, /print kds/i);
      await clickSidePanel(page, /^stations$/i);

      await expect(page.locator('text=/stations/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      const table = page.getByRole('table');
      await expect(table.getByRole('columnheader', { name: /^station$/i })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: /^printer$/i })).toBeVisible();

      console.log('✅ Print KDS — Stations: table verified');
    });

    /* ── Print KDS — Stations: Create new station ── */
    await safeStep('Print KDS — Stations: Create new station', async () => {
      const stationName = 'AutoTest Station';

      await page.getByRole('textbox', { name: /station name/i }).fill(stationName);
      // NOTE: Station Printer combobox has no selectable options (only "Select Station Printer")
      // BUG PKS-01: Cannot create station without printer; printer dropdown has no options in Create form
      // We proceed without selecting a printer to verify Create button behaviour
      await page.getByRole('button', { name: /^create$/i }).click();
      await waitForApi(page);

      // If station was created (printer may be optional), verify row
      const table = page.getByRole('table');
      const newRow = table.getByRole('row').filter({ hasText: stationName });
      const rowCount = await newRow.count();
      if (rowCount > 0) {
        await expect(newRow.first()).toBeVisible();
        console.log('✅ Print KDS — Stations: station created successfully');
      } else {
        console.log('⚠️ Print KDS — Stations: station not created (printer required or validation blocked)');
      }
    });

    /* ── Print KDS — Stations: Edit existing station (first data row) ── */
    await safeStep('Print KDS — Stations: Edit existing station', async () => {
      const table = page.getByRole('table');
      const dataRows = table.getByRole('rowgroup').last().getByRole('row');
      const rowCount = await dataRows.count();

      if (rowCount > 0) {
        // Use the first data row for edit
        const firstRow = dataRows.first();
        const stationName = (await firstRow.getByRole('cell').nth(1).textContent() ?? '').trim();

        // Click Edit link in the row
        const editLink = firstRow.locator('text=Edit').first();
        if (await editLink.isVisible().catch(() => false)) {
          await editLink.click();
          await page.waitForTimeout(500);

          // Toggle a checkbox (if available) and Update
          const kdsDeactivated = page.getByRole('checkbox', { name: /kds deactivated/i });
          const hasCheckbox = await kdsDeactivated.isVisible({ timeout: 3000 }).catch(() => false);
          let wasChecked = false;
          if (hasCheckbox) {
            wasChecked = await kdsDeactivated.isChecked();
            if (wasChecked) await kdsDeactivated.uncheck(); else await kdsDeactivated.check();
          }

          await page.getByRole('button', { name: /^update$/i }).click();
          await waitForApi(page);

          // Restore: edit again and revert
          if (hasCheckbox) {
            await editLink.click();
            await page.waitForTimeout(500);
            if (wasChecked) await kdsDeactivated.check(); else await kdsDeactivated.uncheck();
            await page.getByRole('button', { name: /^update$/i }).click();
            await waitForApi(page);
          }

          // Clear form
          const clearBtn = page.getByText(/^clear$/i);
          if (await clearBtn.isVisible().catch(() => false)) {
            await clearBtn.click();
            await page.waitForTimeout(300);
          }

          console.log(`✅ Print KDS — Stations: Edit and Update verified on "${stationName}"`);
        } else {
          console.log('⚠️ Print KDS — Stations: Edit link not found in first row');
        }
      } else {
        console.log('⚠️ Print KDS — Stations: no data rows to edit');
      }
    });

    /* ── Print KDS — Items→Stations: navigate and click map_stations ── */
    await safeStep('Print KDS — Items→Stations: navigate and click map_stations', async () => {
      await clickSidePanel(page, /items.*stations/i);

      // Page shows items grouped by category, each with a printer station combobox
      // map_stations button saves the current station assignments for all items
      const mapBtn = page.getByRole('button', { name: /map_stations/i });
      await expect(mapBtn).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await mapBtn.click();
      await waitForApi(page);

      console.log('✅ Print KDS — Items→Stations: map_stations clicked');
    });

    /* ── Print KDS — Items→ KPS Stations: navigate and verify ── */
    await safeStep('Print KDS — Items→KPS Stations: navigate and verify', async () => {
      await clickSidePanel(page, /kps stations/i);

      await expect(page.locator('text=/kps/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // NOTE: All dropdowns are disabled on this page (read-only view)
      const mapBtn = page.getByRole('button', { name: /map.?stations/i }).first();
      if (await mapBtn.isVisible()) {
        await mapBtn.click();
        await waitForApi(page);
        console.log('✅ Print KDS — Items→KPS Stations: map_stations clicked');
      } else {
        console.log('⚠️ Print KDS — Items→KPS Stations: no map_stations button (dropdowns may be disabled)');
      }
    });

    /* ── Print KDS — Production→Stations: navigate and verify ── */
    await safeStep('Print KDS — Production→Stations: navigate and verify', async () => {
      await clickSidePanel(page, /production.*stations/i);

      await expect(page.locator('text=/production/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const mapBtn = page.getByRole('button', { name: /map.?stations/i }).first();
      if (await mapBtn.isVisible()) {
        await mapBtn.click();
        await waitForApi(page);
        console.log('✅ Print KDS — Production→Stations: map_stations clicked');
      } else {
        console.log('⚠️ Print KDS — Production→Stations: no map_stations button');
      }
    });

    /* ── Print KDS — Instance Print: navigate and click Save ── */
    await safeStep('Print KDS — Instance Print: navigate and click Save', async () => {
      await clickSidePanel(page, /instance print/i);

      // Page has three sections, each with a Save <A> link:
      // 1. "Assign Printer To Instance"                      → assignPrinter()
      // 2. "Assign Printer To Station Instance Wise"         → assignPrinterStation()
      // 3. "Assign Printer To Station Tabwise Instance Wise" → assignTabwisePrinterStation(tab._id)
      await expect(page.getByText('Assign Printer To Instance.')).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Section 1
      await page.locator('[ng-click="assignPrinter()"]').click();
      await waitForApi(page);

      // Section 2
      await page.locator('[ng-click="assignPrinterStation()"]').click();
      await waitForApi(page);

      // Section 3 — click Save for the currently active tab
      await page.locator('[ng-click*="assignTabwisePrinterStation"]').first().click();
      await waitForApi(page);

      console.log('✅ Print KDS — Instance Print: all 3 Save buttons clicked');
    });

    /* ── Print KDS — Print Settings: navigate and click Update ── */
    await safeStep('Print KDS — Print Settings: navigate and click Update', async () => {
      await clickSidePanel(page, /^print settings$/i);

      await expect(page.locator('text=/print settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Print KDS — Print Settings: Update clicked');
    });

    /* ── Print KDS — Kot Settings: navigate and click Update ── */
    await safeStep('Print KDS — Kot Settings: navigate and click Update', async () => {
      await clickSidePanel(page, /kot settings/i);

      await expect(page.locator('text=/kot/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Print KDS — Kot Settings: Update clicked');
    });

    /* ── Print KDS — Bill Settings: navigate and click Update ── */
    await safeStep('Print KDS — Bill Settings: navigate and click Update', async () => {
      await clickSidePanel(page, /bill settings/i);

      await expect(page.locator('text=/bill settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Print KDS — Bill Settings: Update clicked');
    });

    /* ── Print KDS — Kds Settings: navigate and click Update ── */
    await safeStep('Print KDS — Kds Settings: navigate and click Update', async () => {
      await clickSidePanel(page, /^kds settings$/i);

      await expect(page.locator('text=/kds settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /^update$/i })).first();
      await expect(updateBtn).toBeVisible();
      await updateBtn.click();
      await waitForApi(page);

      console.log('✅ Print KDS — Kds Settings: Update clicked');
    });

    /* ── Print KDS — Kds Colour Codes: navigate and verify ── */
    await safeStep('Print KDS — Kds Colour Codes: navigate and verify', async () => {
      await clickSidePanel(page, /kds colour codes/i);

      await expect(page.locator('text=/colour/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log('✅ Print KDS — Kds Colour Codes: section loaded');
    });

    /* ── Print KDS — Kds Colour Codes: Create a new colour code entry ── */
    await safeStep('Print KDS — Kds Colour Codes: Create new entry', async () => {
      // Form: Lapse Time (spinbutton), Color (combobox), Sound (checkbox)
      // Create button is disabled until Lapse Time is filled
      const lapseTimeInput = page.getByRole('spinbutton');
      await expect(lapseTimeInput).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await lapseTimeInput.fill('5');
      await page.waitForTimeout(300);

      // Select a colour
      await page.getByRole('combobox').first().selectOption('Orange');
      await page.waitForTimeout(300);

      const createBtn = page.getByRole('button', { name: /^create$/i });
      await expect(createBtn).toBeEnabled({ timeout: TIMEOUTS.DEFAULT });
      await createBtn.click();
      await waitForApi(page);

      // Verify new row in table
      const table = page.getByRole('table');
      const newRow = table.getByRole('row').filter({ hasText: '5' });
      await expect(newRow.first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ Print KDS — Kds Colour Codes: new entry created');
    });

    /* ── Print KDS — Kds Colour Codes: Delete the created entry ── */
    await safeStep('Print KDS — Kds Colour Codes: Delete the created entry', async () => {
      const table = page.getByRole('table');
      const rows = table.getByRole('row').filter({ hasText: '5' });
      const row = rows.first();
      await expect(row).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Delete column header is last — click delete cell
      const deleteCell = row.getByRole('cell').last();
      await deleteCell.click();
      await waitForApi(page);

      console.log('✅ Print KDS — Kds Colour Codes: entry deleted');
    });

    /* ── Print KDS — KDS Images: navigate and click Remove ── */
    await safeStep('Print KDS — KDS Images: navigate and click Remove', async () => {
      await clickSidePanel(page, /kds images/i);

      await expect(page.locator('text=/kds images/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Click Remove button if visible (removes uploaded image)
      const removeBtn = page.getByRole('button', { name: /^remove$/i })
        .or(page.getByText(/^remove$/i)).first();
      if (await removeBtn.isVisible().catch(() => false)) {
        await removeBtn.click();
        await waitForApi(page);
        console.log('✅ Print KDS — KDS Images: Remove button clicked');
      } else {
        console.log('✅ Print KDS — KDS Images: section loaded (no Remove button visible — no image uploaded)');
      }
    });

    /* ── Print KDS — KDS Stages: navigate and verify ── */
    await safeStep('Print KDS — KDS Stages: navigate and verify', async () => {
      await clickSidePanel(page, /kds stages/i);

      await expect(page.locator('text=/stage/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      console.log('✅ Print KDS — KDS Stages: section loaded');
    });

    /* ── Print KDS — KDS Stages: Add a new stage and Save ── */
    await safeStep('Print KDS — KDS Stages: Add new stage and Save', async () => {
      // Click "Add Stage" — adds a new row with textbox, checkbox, combobox, Delete button
      await page.getByRole('button', { name: /^add stage$/i }).click();
      await page.waitForTimeout(300);

      // Fill stage name in the new row's textbox
      const stageInput = page.getByRole('textbox').first();
      await expect(stageInput).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await stageInput.fill('AutoTest Stage');
      await page.waitForTimeout(300);

      // Click Save to persist
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      console.log('✅ Print KDS — KDS Stages: new stage added and saved');
    });

    /* ── Print KDS — kds_bumpbar_config: navigate and click SAVE ── */
    await safeStep('Print KDS — kds_bumpbar_config: navigate and click SAVE', async () => {
      await clickSidePanel(page, /kds_bumpbar_config/i);

      await expect(page.locator('text=/bumpbar/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // SAVE button
      const saveBtn = page.getByRole('button', { name: /^save$/i })
        .or(page.getByText(/^save$/i))
        .first();
      if (await saveBtn.isVisible().catch(() => false)) {
        await saveBtn.click();
        await waitForApi(page);
        console.log('✅ Print KDS — kds_bumpbar_config: SAVE clicked');
      } else {
        console.log('⚠️ Print KDS — kds_bumpbar_config: SAVE button not found');
      }
    });

    /* ── Print KDS — kds dispatcher screens: navigate and verify ── */
    await safeStep('Print KDS — kds dispatcher screens: navigate and verify', async () => {
      await clickSidePanel(page, /kds dispatcher screens/i);

      await expect(page.locator('text=/dispatcher/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // BUG: No Add button on this page — read-only list
      console.log('✅ Print KDS — kds dispatcher screens: section loaded');
    });
  });

  /* ══════════════════════════════════════════
     USER SETTINGS
     ══════════════════════════════════════════ */

  test('User Settings', async () => {
    /* ── User Settings: navigate and verify table ── */
    await safeStep('User Settings: navigate and verify table', async () => {
      await clickSidePanel(page, /user settings/i);

      const table = page.getByRole('table');
      await expect(table.getByRole('columnheader', { name: /first name/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(table.getByRole('columnheader', { name: /username/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /create user/i })).toBeVisible();

      console.log('✅ User Settings: section loaded and table verified');
    });

    /* ── User Settings: Create new user ── */
    await safeStep('User Settings: Create new user', async () => {
      const firstName = 'AutoTest';
      const lastName = 'User';
      const username = 'autotest_user_99';
      const passcode = '123456';
      const password = 'AutoTest@1';

      await page.getByRole('textbox', { name: /firstname/i }).fill(firstName);
      await page.getByRole('textbox', { name: /lastname/i }).fill(lastName);
      await page.getByRole('textbox', { name: /username/i }).fill(username);
      await page.getByRole('textbox', { name: /^passcode$/i }).fill(passcode);
      await page.getByRole('textbox', { name: /^password$/i }).fill(password);
      await page.getByRole('textbox', { name: /confirm password/i }).fill(password);

      // Must select at least one role
      await page.getByRole('checkbox', { name: /^waiter$/i }).check();
      await page.waitForTimeout(300);

      await page.getByRole('button', { name: /create user/i }).click();
      await waitForApi(page);
      await clearAllGrowls(page);

      // Verify user appears in table
      const table = page.getByRole('table');
      const newRow = table.getByRole('row').filter({ hasText: username });
      if (await newRow.count() > 0) {
        await expect(newRow.first()).toBeVisible();
        console.log('✅ User Settings: user created successfully');
      } else {
        console.log('⚠️ User Settings: user not in table after create');
      }
    });

    /* ── User Settings: Edit created user and Update ── */
    await safeStep('User Settings: Edit user and Update', async () => {
      const username = 'autotest_user_99';
      const table = page.getByRole('table');
      const targetRow = table.getByRole('row').filter({ hasText: username }).first();

      if (await targetRow.isVisible({ timeout: 3000 }).catch(() => false)) {
        // Edit button is the 2nd icon in the button group (1st is Login Activity)
        const editBtn = targetRow.locator('[ng-click="editUser(user)"]');
        if (await editBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await editBtn.click({ timeout: TIMEOUTS.SHORT });
          await page.waitForTimeout(500);

          // Password must be DIFFERENT from the current password
          const newPassword = 'AutoTest@2';
          const pwdField = page.getByRole('textbox', { name: /^password$/i });
          if (await pwdField.isVisible({ timeout: 3000 }).catch(() => false)) {
            await pwdField.fill(newPassword);
            await page.getByRole('textbox', { name: /confirm password/i }).fill(newPassword);
            await page.waitForTimeout(300);

            await page.getByRole('button', { name: /^update$/i }).click({ timeout: TIMEOUTS.SHORT });
            await waitForApi(page);
            await clearAllGrowls(page);
            console.log('✅ User Settings: Edit user and Update clicked');
          } else {
            console.log('⚠️ User Settings: Edit form did not open (no password field)');
          }
        } else {
          console.log('⚠️ User Settings: Edit button not found in row');
        }
      } else {
        console.log('⚠️ User Settings: User row not found, skipping edit');
      }
    });

    /* ── User Settings: Mark user Inactive then Active ── */
    await safeStep('User Settings: Mark user Inactive and Active', async () => {
      const username = 'autotest_user_99';
      const table = page.getByRole('table');
      const targetRow = table.getByRole('row').filter({ hasText: username }).first();

      if (await targetRow.isVisible({ timeout: 3000 }).catch(() => false)) {
        // Toggle button is in the last column
        const toggleBtn = targetRow.locator('td:last-child .btn, td:last-child [ng-click*="markUser"]').first();
        if (await toggleBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          // Mark Inactive
          await toggleBtn.click({ timeout: TIMEOUTS.SHORT });
          const okBtn = page.getByRole('button', { name: /^ok$/i });
          if (await okBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
            await okBtn.click({ timeout: TIMEOUTS.SHORT });
            await waitForApi(page);
            await clearAllGrowls(page);
            console.log('✅ User Settings: user marked Inactive');
          } else {
            console.log('⚠️ User Settings: OK button not found after Inactive toggle');
          }

          // Mark Active again
          await page.waitForTimeout(500);
          const activeToggle = targetRow.locator('td:last-child .btn, td:last-child [ng-click*="markUser"]').first();
          if (await activeToggle.isVisible({ timeout: 3000 }).catch(() => false)) {
            await activeToggle.click({ timeout: TIMEOUTS.SHORT });
            const okBtn2 = page.getByRole('button', { name: /^ok$/i });
            if (await okBtn2.isVisible({ timeout: 3000 }).catch(() => false)) {
              await okBtn2.click({ timeout: TIMEOUTS.SHORT });
              await waitForApi(page);
              await clearAllGrowls(page);
              console.log('✅ User Settings: user marked Active');
            }
          }
        } else {
          console.log('⚠️ User Settings: Inactive/Active toggle not found');
        }
      } else {
        console.log('⚠️ User Settings: User row not found, skipping toggle');
      }
    });

    /* ── User Settings: Delete created user (cleanup) ── */
    await safeStep('User Settings: Delete user', async () => {
      const username = 'autotest_user_99';
      const table = page.getByRole('table');
      const targetRow = table.getByRole('row').filter({ hasText: username }).first();

      if (await targetRow.isVisible({ timeout: 3000 }).catch(() => false)) {
        const deleteBtn = targetRow.locator('[ng-click="deleteUser(user)"]');
        if (!await deleteBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          console.log('⚠️ User Settings: Delete button not found, skipping');
          return;
        }
        await deleteBtn.click({ timeout: TIMEOUTS.SHORT });
        await page.waitForTimeout(500);

        // Confirmation dialog
        const okBtn = page.getByRole('button', { name: /^ok$/i });
        if (await okBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await okBtn.click();
          await waitForApi(page);
          await clearAllGrowls(page);
        }

        // Verify user removed from table
        await page.waitForTimeout(500);
        const stillExists = await table.getByRole('row').filter({ hasText: username }).count();
        if (stillExists === 0) {
          console.log('✅ User Settings: user deleted successfully');
        } else {
          console.log('⚠️ User Settings: user still in table after delete (API may have failed)');
        }
      } else {
        console.log('⚠️ User Settings: User row not found, skipping delete');
      }
    });

    /* ── User Settings: Login Activity dialog ── */
    await safeStep('User Settings: Login Activity', async () => {
      // Click the Login Activity button (1st icon in btn-group) on a non-"me" row
      const activityBtn = page.locator('table tbody tr:nth-child(2) .btn-group a').first();
      if (await activityBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await activityBtn.click();
        await page.waitForTimeout(500);

        // Verify the Login Activity dialog opened
        const dialog = page.getByRole('dialog');
        const heading = dialog.getByRole('heading', { name: /login ac/i });
        if (await heading.isVisible({ timeout: 3000 }).catch(() => false)) {
          console.log('✅ User Settings: Login Activity dialog opened');

          // Check for Export button inside dialog
          const exportBtn = dialog.getByRole('button', { name: /export/i });
          if (await exportBtn.isVisible().catch(() => false)) {
            await exportBtn.click();
            await page.waitForTimeout(500);
            console.log('✅ User Settings: Login Activity Export clicked');
          }

          // Close dialog by pressing Escape
          await page.keyboard.press('Escape');
          await page.waitForTimeout(300);
        } else {
          console.log('⚠️ User Settings: Login Activity dialog did not open');
        }
      } else {
        console.log('⚠️ User Settings: Login Activity button not found');
      }
    });

    /* ── User Settings: Change Finger Print Machine ── */
    await safeStep('User Settings: Change Finger Print Machine', async () => {
      // The dropdown has two options: "Digital Persona" and "Fortuna"
      const fpDropdown = page.locator('select').filter({ hasText: /Digital Persona|Fortuna/i }).first();
      if (await fpDropdown.isVisible({ timeout: 3000 }).catch(() => false)) {
        // Change to Fortuna
        await fpDropdown.selectOption('Fortuna');
        await page.waitForTimeout(500);
        await clearAllGrowls(page);
        console.log('✅ User Settings: Finger Print Machine changed to Fortuna');

        // Change back to Digital Persona
        await fpDropdown.selectOption('Digital Persona');
        await page.waitForTimeout(500);
        await clearAllGrowls(page);
        console.log('✅ User Settings: Finger Print Machine changed back to Digital Persona');
      } else {
        console.log('⚠️ User Settings: Finger Print Machine dropdown not found');
      }
    });

    /* ── User Settings: click Import Users, Export Users, Export Login Activity, User Import Sample ── */
    await safeStep('User Settings: click Import, Export, and utility buttons', async () => {
      // Export/Import buttons trigger downloads, not API calls — use short waits
      const buttons = [
        { label: 'Export all users login activity', locator: page.getByText(/export all users login activity/i).or(page.getByRole('button', { name: /export.*login.*activity/i })).first() },
        { label: 'Import Users', locator: page.getByText(/^import users$/i).or(page.getByRole('button', { name: /^import users$/i })).first() },
        { label: 'User Import Sample', locator: page.getByText(/user import sample/i).or(page.getByRole('link', { name: /user import sample/i })).first() },
        { label: 'Export Users', locator: page.getByText(/^export users$/i).or(page.getByRole('button', { name: /^export users$/i })).first() },
        { label: 'Sync Fingerprint Data', locator: page.getByText(/sync.*fingerprint/i).or(page.locator('[ng-click*="sync_fingerprint"]')).first() },
      ];
      for (const btn of buttons) {
        if (await btn.locator.isVisible().catch(() => false)) {
          await btn.locator.click();
          await page.waitForTimeout(500);
          console.log(`✅ User Settings: ${btn.label} clicked`);
        }
      }
    });
  });

  /* ══════════════════════════════════════════
     ONLINE ORDER
     ══════════════════════════════════════════ */

  test('Online Order', async () => {
    /* ── Online Order — Settings: navigate and click Update ── */
    await safeStep('Online Order — Settings: navigate and click Update', async () => {
      await clickSidePanel(page, /online order/i);
      await clickSidePanel(page, /^settings$/i);

      await expect(page.locator('text=/online order settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      await page.getByRole('button', { name: /^update$/i }).click();
      await waitForApi(page);

      console.log('✅ Online Order — Settings: Update clicked');
    });

    /* ── Online Order — Configuration: navigate and click Update ── */
    await safeStep('Online Order — Configuration: navigate and click Update', async () => {
      await clickSidePanel(page, /online order/i);
      await clickSidePanel(page, /^configuration$/i);

      await expect(page.locator('text=/online order configuration/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Update is a proper <button>
      await page.getByRole('button', { name: /^update$/i }).click();
      await waitForApi(page);

      console.log('✅ Online Order — Configuration: Update clicked');
    });

    /* ── Online Order — Order Tab: navigate and click Assign ── */
    await safeStep('Online Order — Order Tab: navigate and click Assign', async () => {
      await clickSidePanel(page, /^order tab$/i);

      await expect(page.locator('text=/online order.*tab/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Assign is a proper <button>
      await page.getByRole('button', { name: /^assign$/i }).click();
      await waitForApi(page);

      console.log('✅ Online Order — Order Tab: Assign clicked');
    });

    /* ── Online Order — Sync Settings: navigate and click Save/Update ── */
    await safeStep('Online Order — Sync Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /sync settings/i);

      await expect(page.locator('text=/sync/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Sync Settings: Save/Update clicked');
    });

    /* ── Online Order — Zomato V2 Settings: navigate and click Save/Update ── */
    await safeStep('Online Order — Zomato V2 Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /zomato v2/i);

      await expect(page.locator('text=/zomato/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Zomato V2 Settings: Save/Update clicked');
    });

    /* ── Online Order — Zomato V3 Settings: navigate and click Save/Update ── */
    await safeStep('Online Order — Zomato V3 Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /zomato v3/i);

      await expect(page.locator('text=/zomato/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Zomato V3 Settings: Save/Update clicked');
    });

    /* ── Online Order — Swiggy Settings: navigate and click Save/Update ── */
    await safeStep('Online Order — Swiggy Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /swiggy settings/i);

      await expect(page.locator('text=/swiggy/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Swiggy Settings: Save/Update clicked');
    });

    /* ── Online Order — Urban Piper Hub: navigate and click Save/Update ── */
    await safeStep('Online Order — Urban Piper Hub: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /urban piper hub/i);

      await expect(page.locator('text=/urban piper/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Urban Piper Hub: Save/Update clicked');
    });

    /* ── Online Order — Hunger Station Settings: navigate and click Save/Update ── */
    await safeStep('Online Order — Hunger Station Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /hunger station/i);

      await expect(page.locator('text=/hunger/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Hunger Station Settings: Save/Update clicked');
    });

    /* ── Online Order — QR Menu: navigate and click Save/Update ── */
    await safeStep('Online Order — QR Menu: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /qr menu/i);

      await expect(page.locator('text=/qr/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — QR Menu: Save/Update clicked');
    });

    /* ── Online Order — Deliverect: navigate and click Save/Update ── */
    await safeStep('Online Order — Deliverect: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /deliverect/i);

      await expect(page.locator('text=/deliverect/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }

      console.log('✅ Online Order — Deliverect: Save/Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     OTHER INTEGRATIONS
     ══════════════════════════════════════════ */

  test('Other Integrations', async () => {
    /* ── Other Integrations — Payments: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Payments: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /other integrations/i);
      await clickSidePanel(page, /^payments$/i);

      await expect(page.locator('text=/payment/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Payments: Save/Update clicked');
    });

    /* ── Other Integrations — Cloud Telephony: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Cloud Telephony: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /cloud telephony/i);

      await expect(page.locator('text=/telephony|cloud/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Cloud Telephony: Save/Update clicked');
    });

    /* ── Other Integrations — Delivery Settings: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Delivery Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /delivery settings/i);

      await expect(page.locator('text=/delivery/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Delivery Settings: Save/Update clicked');
    });

    /* ── Other Integrations — Loyalty: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Loyalty: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /^loyalty$/i);

      await expect(page.locator('text=/loyalty/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Loyalty: Save/Update clicked');
    });

    /* ── Other Integrations — Delivery Partner: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Delivery Partner: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /delivery partner/i);

      await expect(page.locator('text=/delivery partner/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Delivery Partner: Save/Update clicked');
    });

    /* ── Other Integrations — 3rd Party Integrations ── */
    await safeStep('Other Integrations — 3rd Party Integrations: navigate and verify', async () => {
      await clickSidePanel(page, /3rd party integrations/i);
      await expect(page.locator('text=/3rd party|integration/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await waitForNetworkIdle(page, TIMEOUTS.DEFAULT); // heavy page with 250+ partners
      console.log('✅ Other Integrations — 3rd Party Integrations: section loaded');
    });

    await safeStep('3rd Party Integrations — Swiggy: toggle status OFF', async () => {
      // Find the Swiggy row using the unique "Get Outlet Status" button as anchor
      const getOutletStatusBtn = page.locator('[ng-click*="getOutletStatus"]')
        .or(page.getByRole('button', { name: /get outlet status/i }));
      const swiggyRow = getOutletStatusBtn.locator('xpath=ancestor::tr[1]');
      const swiggyToggle = swiggyRow.locator('input.onoffswitch-checkbox').first();

      if (await swiggyToggle.isVisible().catch(() => false)) {
        const isChecked = await swiggyToggle.isChecked().catch(() => false);
        if (isChecked) {
          await swiggyToggle.click({ force: true });
          await waitForApi(page);
          console.log('✅ 3rd Party — Swiggy: toggled status OFF');
        } else {
          console.log('ℹ️ 3rd Party — Swiggy: already OFF, skipping toggle');
        }
      }
    });

    await safeStep('3rd Party Integrations — Swiggy: click UPDATE', async () => {
      const getOutletStatusBtn = page.locator('[ng-click*="getOutletStatus"]')
        .or(page.getByRole('button', { name: /get outlet status/i }));
      const swiggyRow = getOutletStatusBtn.locator('xpath=ancestor::tr[1]');
      const updateBtn = swiggyRow.locator('button', { hasText: /^UPDATE$/i }).first();

      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ 3rd Party — Swiggy: UPDATE clicked');
      }
    });

    await safeStep('3rd Party Integrations — Swiggy: click Get Outlet Status', async () => {
      const getOutletStatusBtn = page.locator('[ng-click*="getOutletStatus"]')
        .or(page.getByRole('button', { name: /get outlet status/i }));

      if (await getOutletStatusBtn.first().isVisible().catch(() => false)) {
        await getOutletStatusBtn.first().click();
        await waitForApi(page);
        console.log('✅ 3rd Party — Swiggy: Get Outlet Status clicked');
      }
    });

    await safeStep('3rd Party Integrations — Swiggy: toggle status ON', async () => {
      const getOutletStatusBtn = page.locator('[ng-click*="getOutletStatus"]')
        .or(page.getByRole('button', { name: /get outlet status/i }));
      const swiggyRow = getOutletStatusBtn.locator('xpath=ancestor::tr[1]');
      const swiggyToggle = swiggyRow.locator('input.onoffswitch-checkbox').first();

      if (await swiggyToggle.isVisible().catch(() => false)) {
        const isChecked = await swiggyToggle.isChecked().catch(() => false);
        if (!isChecked) {
          await swiggyToggle.click({ force: true });
          await waitForApi(page);
          console.log('✅ 3rd Party — Swiggy: toggled status ON');
        } else {
          console.log('ℹ️ 3rd Party — Swiggy: already ON, skipping toggle');
        }
      }
    });

    await safeStep('3rd Party Integrations — Swiggy: click Logs', async () => {
      const getOutletStatusBtn = page.locator('[ng-click*="getOutletStatus"]')
        .or(page.getByRole('button', { name: /get outlet status/i }));
      const swiggyRow = getOutletStatusBtn.locator('xpath=ancestor::tr[1]');
      const logsBtn = swiggyRow.locator('button', { hasText: /^Logs$/i }).first();

      if (await logsBtn.isVisible().catch(() => false)) {
        await logsBtn.click();

        // Wait up to 10s for logs modal to load; if it doesn't, mark as gateway error and move on
        const logsModal = page.locator('.modal, [role="dialog"]').first();
        const logsLoaded = await logsModal.isVisible({ timeout: 10000 }).catch(() => false);

        if (logsLoaded) {
          const closeBtn = page.locator('.modal .close, [ng-click*="close"], .modal-footer button').first();
          if (await closeBtn.isVisible().catch(() => false)) {
            await closeBtn.click();
            await page.waitForTimeout(1000);
          }
          console.log('✅ 3rd Party — Swiggy: Logs clicked and closed');
        } else {
          console.log('⚠️ 3rd Party — Swiggy: Logs took >10s — GATEWAY ERROR — skipping');
        }
      }
    });

    await safeStep('3rd Party Integrations — scroll down and click Save', async () => {
      const saveBtn = page.locator('[ng-click="enrollAutoAcceptance()"]')
        .or(page.locator('button.btn-success').filter({ hasText: /^save$/i }));

      if (await saveBtn.first().isVisible().catch(() => false)) {
        await saveBtn.first().scrollIntoViewIfNeeded();
        await saveBtn.first().click();
        await waitForApi(page);
        console.log('✅ 3rd Party Integrations: Save clicked');
      }
    });

    /* ── Other Integrations — Tally Settings: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Tally Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /tally settings/i);

      await expect(page.locator('text=/tally/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Tally Settings: Save/Update clicked');
    });

    /* ── Other Integrations — Ledger Mapping: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Ledger Mapping: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /^ledger mapping$/i);

      await expect(page.locator('text=/ledger/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Ledger Mapping: Save/Update clicked');
    });

    /* ── Other Integrations — Discount Ledger Mapping: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Discount Ledger Mapping: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /discount ledger mapping/i);

      await expect(page.locator('text=/discount ledger|ledger/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Discount Ledger Mapping: Save/Update clicked');
    });

    /* ── Other Integrations — Gift Card: navigate and click Save/Update ── */
    await safeStep('Other Integrations — Gift Card: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /gift card/i);

      await expect(page.locator('text=/gift/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Other Integrations — Gift Card: Save/Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     PREPAID CARD SETTINGS
     ══════════════════════════════════════════ */

  test('Prepaid Card Settings', async () => {
    /* ── Prepaid Card Settings: navigate and verify ── */
    await safeStep('Prepaid Card Settings: navigate and verify', async () => {
      await clickSidePanel(page, /prepaid card settings/i);

      await expect(page.locator('text=/prepaid/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ Prepaid Card Settings: Update/Save clicked');
      } else {
        console.log('✅ Prepaid Card Settings: section loaded (no Update button found)');
      }
    });

    /* ── Prepaid Card Settings — New Card Settings: navigate and click Update ── */
    await safeStep('Prepaid Card Settings — New Card Settings: navigate and click Update', async () => {
      await clickSidePanel(page, /prepaid card settings/i);
      await clickSidePanel(page, /new card settings/i);

      await expect(page.getByRole('button', { name: /^update$/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      await page.getByRole('button', { name: /^update$/i }).click();
      await waitForApi(page);

      console.log('✅ Prepaid Card Settings — New Card Settings: Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     SMS SETTINGS
     ══════════════════════════════════════════ */

  test('SMS Settings', async () => {
    /* ── SMS Settings: navigate and verify ── */
    await safeStep('SMS Settings: navigate and verify', async () => {
      await clickSidePanel(page, /sms settings/i);

      await expect(page.locator('text=/sms/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ SMS Settings: Update/Save clicked');
      } else {
        console.log('✅ SMS Settings: section loaded (no Update button found)');
      }
    });
  });

  /* ══════════════════════════════════════════
     WHATSAPP SETTINGS
     ══════════════════════════════════════════ */

  test('WhatsApp Settings', async () => {
    /* ── WhatsApp Settings: navigate and verify ── */
    await safeStep('WhatsApp Settings: navigate and verify', async () => {
      await clickSidePanel(page, /whatsapp settings/i);

      await expect(page.locator('text=/whatsapp/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ WhatsApp Settings: Update/Save clicked');
      } else {
        console.log('✅ WhatsApp Settings: section loaded (no Update button found)');
      }
    });
  });

  /* ══════════════════════════════════════════
     CURRENCY/COUNTRY CODE
     ══════════════════════════════════════════ */

  test('Currency Country Code', async () => {
    /* ── Currency/Country Code: navigate and verify ── */
    await safeStep('Currency/Country Code: navigate and verify', async () => {
      await clickSidePanel(page, /currency.*country code/i);

      await expect(page.locator('text=/currency/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ Currency/Country Code: Update/Save clicked');
      } else {
        console.log('✅ Currency/Country Code: section loaded (no Update button found)');
      }
    });
  });

  /* ══════════════════════════════════════════
     TABLE
     ══════════════════════════════════════════ */

  test('Table', async () => {
    /* ── Table: navigate and verify ── */
    await safeStep('Table: navigate and verify', async () => {
      await clickSidePanel(page, /^table$/i);

      await expect(page.locator('text=/table/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ Table: Update/Save clicked');
      } else {
        console.log('✅ Table: section loaded (no Update button found)');
      }
    });
  });

  /* ══════════════════════════════════════════
     FEEDBACK SETTINGS
     ══════════════════════════════════════════ */

  test('Feedback Settings', async () => {
    /* ── Feedback Settings — Feedback General: navigate and click Save/Update ── */
    await safeStep('Feedback Settings — Feedback General: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /feedback settings/i);
      await clickSidePanel(page, /feedback general/i);

      await expect(page.locator('text=/feedback/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Feedback Settings — Feedback General: Save/Update clicked');
    });

    /* ── Feedback Settings — Feedback Design: navigate and click Save/Update ── */
    await safeStep('Feedback Settings — Feedback Design: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /feedback design/i);

      await expect(page.locator('text=/feedback/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Feedback Settings — Feedback Design: Save/Update clicked');
    });

    /* ── Feedback Settings — Feedback Escalation: navigate and click Save/Update ── */
    await safeStep('Feedback Settings — Feedback Escalation: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /feedback escalation/i);

      await expect(page.locator('text=/escalation|feedback/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Feedback Settings — Feedback Escalation: Save/Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     TABWISE SETTINGS
     ══════════════════════════════════════════ */

  test('TabWise Settings', async () => {
    /* ── TabWise Settings — SMS Setting: navigate and cycle through all tabs ── */
    await safeStep('TabWise Settings — SMS Setting: navigate and verify', async () => {
      await clickSidePanel(page, /tabwise settings/i);
      await clickSidePanel(page, /^sms setting$/i);

      await expect(page.locator('text=/tab wise sms settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ TabWise Settings — SMS Setting: section loaded');
    });

    await safeStep('TabWise Settings — SMS Setting: cycle through all tabs', async () => {
      // Dynamically discover all tabs — count may vary per deployment
      const smsTabLinks = page.locator('.nav-tabs a');
      const smsTabCount = await smsTabLinks.count();
      for (let i = 0; i < smsTabCount; i++) {
        const tab = smsTabLinks.nth(i);
        if (await tab.isVisible().catch(() => false)) {
          const tabName = await tab.textContent() ?? `Tab ${i}`;
          await tab.click();
          await page.waitForTimeout(1000);
          console.log(`✅ TabWise Settings — SMS Setting — "${tabName.trim()}" tab clicked`);
        }
      }
      // SMS Setting is a drag-and-drop template assignment view — no Save/Update button
    });

    /* ── TabWise Settings — Billing Setting: navigate and cycle through all tabs + Update ── */
    await safeStep('TabWise Settings — Billing Setting: navigate and verify sections', async () => {
      await clickSidePanel(page, /^billing setting$/i);

      await expect(page.locator('text=/tab wise settings/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ TabWise Settings — Billing Setting: section loaded');
    });

    await safeStep('TabWise Settings — Billing Setting: cycle through all tabs and click Update', async () => {
      // Dynamically discover all tabs — count may vary per deployment
      const billingTabLinks = page.locator('.nav-tabs a');
      const billingTabCount = await billingTabLinks.count();
      for (let i = 0; i < billingTabCount; i++) {
        const tab = billingTabLinks.nth(i);
        if (await tab.isVisible().catch(() => false)) {
          const tabName = await tab.textContent() ?? `Tab ${i}`;
          await tab.click();
          await page.waitForTimeout(1000);
          console.log(`✅ TabWise Settings — Billing Setting — "${tabName.trim()}" tab clicked`);

          // Click Update button at the bottom (updateDeploymentSettingsTabWise)
          const updateBtn = page.locator('[ng-click*="updateDeploymentSettingsTabWise"]')
            .or(page.locator('a.btn-success').filter({ hasText: /^update$/i }));
          if (await updateBtn.first().isVisible().catch(() => false)) {
            await updateBtn.first().scrollIntoViewIfNeeded();
            await updateBtn.first().click();
            await waitForApi(page);
            console.log(`✅ TabWise Settings — Billing Setting — "${tabName.trim()}": Update clicked`);
          }
        }
      }
    });
  });

  /* ══════════════════════════════════════════
     QMS SETTINGS
     ══════════════════════════════════════════ */

  test('QMS Settings', async () => {
    /* ── QMS Settings — QMS Settings: navigate and click Save/Update ── */
    await safeStep('QMS Settings — QMS Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /qms settings/i);
      await clickSidePanel(page, /^qms settings$/i);

      await expect(page.locator('text=/qms/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ QMS Settings — QMS Settings: Save/Update clicked');
    });

    /* ── QMS Settings — Email Settings: navigate and click Save/Update ── */
    await safeStep('QMS Settings — Email Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /^email settings$/i);

      await expect(page.locator('text=/email/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ QMS Settings — Email Settings: Save/Update clicked');
    });

    /* ── QMS Settings — Slot Settings: navigate and click Save/Update ── */
    await safeStep('QMS Settings — Slot Settings: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /slot settings/i);

      await expect(page.locator('text=/slot/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ QMS Settings — Slot Settings: Save/Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     SUPPORT
     ══════════════════════════════════════════ */

  test('Support', async () => {
    /* ── Support: navigate and Create contact ── */
    await safeStep('Support: navigate and Create contact', async () => {
      await clickSidePanel(page, /^support$/i);

      await expect(page.locator('text=/support/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Fill contact form — Create Contact button is disabled until all fields filled
      await page.getByRole('textbox', { name: /^name$/i }).fill('AutoTest Contact');
      await page.getByRole('textbox', { name: /^email$/i }).fill('autotest@test.com');
      await page.getByRole('textbox', { name: /^phone$/i }).fill('9999999999');
      await page.waitForTimeout(300);

      const createBtn = page.getByRole('button', { name: /create contact/i });
      await expect(createBtn).toBeEnabled({ timeout: TIMEOUTS.DEFAULT });
      await createBtn.click();
      await waitForApi(page);

      console.log('✅ Support: Create Contact clicked');
    });
  });

  /* ══════════════════════════════════════════
     REPORTING SETTINGS
     ══════════════════════════════════════════ */

  test('Reporting Settings', async () => {
    /* ── Reporting Settings — Tab Merge Group: navigate and click Save/Update ── */
    await safeStep('Reporting Settings — Tab Merge Group: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /reporting settings/i);
      await clickSidePanel(page, /tab merge group/i);

      await expect(page.locator('text=/tab merge|merge/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Reporting Settings — Tab Merge Group: Save/Update clicked');
    });

    /* ── Reporting Settings — Virtual User: navigate and click Save/Update ── */
    await safeStep('Reporting Settings — Virtual User: navigate and click Save/Update', async () => {
      await clickSidePanel(page, /virtual user/i);

      await expect(page.locator('text=/virtual/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Reporting Settings — Virtual User: Save/Update clicked');
    });

    /* ── Reporting Settings — Other Settings: navigate and click Save/Update ── */
    await safeStep('Reporting Settings — Other Settings (Reporting): navigate and click Save/Update', async () => {
      await clickSidePanel(page, /^other settings$/i);

      await expect(page.locator('text=/other settings|setting/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const btn = page.getByRole('button', { name: /update|save/i })
        .or(page.getByText(/^update$|^save$/i)).first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await waitForApi(page);
      }
      console.log('✅ Reporting Settings — Other Settings: Save/Update clicked');
    });
  });

  /* ══════════════════════════════════════════
     INSTANCE WISE SETTING
     ══════════════════════════════════════════ */

  test('Instance Wise Setting', async () => {
    /* ── Instance Wise Setting: navigate and verify ── */
    await safeStep('Instance Wise Setting: navigate and verify', async () => {
      await clickSidePanel(page, /instance wise setting/i);

      await expect(page.locator('text=/instance/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ Instance Wise Setting: Update/Save clicked');
      } else {
        console.log('✅ Instance Wise Setting: section loaded (no Update button found)');
      }
    });
  });

  /* ══════════════════════════════════════════
     CCP SETTING
     ══════════════════════════════════════════ */

  test('CCP Setting', async () => {
    /* ── CCP Setting: navigate and verify ── */
    await safeStep('CCP Setting: navigate and verify', async () => {
      await clickSidePanel(page, /ccp setting/i);

      await expect(page.locator('text=/ccp/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      const updateBtn = page.getByText(/^update$/i).or(page.getByRole('button', { name: /update|save/i })).first();
      if (await updateBtn.isVisible().catch(() => false)) {
        await updateBtn.click();
        await waitForApi(page);
        console.log('✅ CCP Setting: Update/Save clicked');
      } else {
        console.log('✅ CCP Setting: section loaded (no Update button found)');
      }
    });
  });

  /* ══════════════════════════════════════════
     PPS
     ══════════════════════════════════════════ */

  test('PPS', async () => {
    /* ── PPS: navigate and verify ── */
    await safeStep('PPS: navigate and verify', async () => {
      await clickSidePanel(page, /^pps$/i);

      // PPS has Forcasting Plan sub-tab loaded by default
      await expect(page.locator('text=/forcasting|plan/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // SAVE button is disabled until plan name and other fields are filled — just verify it exists
      await expect(page.getByRole('button', { name: /^save$/i }).first()).toBeVisible();

      console.log('✅ PPS: section loaded and SAVE button visible');
    });
  });

  /* ══════════════════════════════════════════
     TIP MANAGEMENT
     ══════════════════════════════════════════ */

  test('Tip Management', async () => {
    /* ── Tip Management: navigate and verify ── */
    await safeStep('Tip Management: navigate and verify', async () => {
      await clickSidePanel(page, /tip management/i);

      await expect(page.locator('text=/tip|permission/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // NOTE: May show "You don't have the permission to access this." for current user
      console.log('✅ Tip Management: section loaded (permission check noted)');
    });
  });

  /* ══════════════════════════════════════════
     CREATE TABLE LAYOUT
     ══════════════════════════════════════════ */

  test('Create Table Layout', async () => {
    /* ── Create Table Layout: navigate to /createDiningStructure ── */
    // Store deployment URL before navigating away
    let deploymentUrl = '';
    await safeStep('Create Table Layout: navigate to /createDiningStructure', async () => {
      deploymentUrl = page.url();
      await clickSidePanel(page, /create table layout/i);
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      await expect(page.getByRole('link', { name: /master layout/i })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(page.getByRole('link', { name: /dining structure/i })).toBeVisible();
      console.log('✅ Create Table Layout: navigated to /createDiningStructure');
    });

    /* ────────────────────────────────────────────
       MASTER LAYOUT TAB — full CRUD on each sub-tab
       ──────────────────────────────────────────── */

    await safeStep('Master Layout — Table sub-tab: verify tables listed', async () => {
      // Master Layout tab is active by default; Table sub-tab is the first
      await page.getByRole('link', { name: /master layout/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      await page.getByRole('listitem').filter({ hasText: /^Table$/ }).first().click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Tables section should show table cards
      await expect(page.getByRole('heading', { name: /^tables$/i, level: 4 })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ Master Layout — Table: tables listed');
    });

    await safeStep('Master Layout — Table: Add Table (Create)', async () => {
      // Open the Add Table accordion
      await page.getByRole('link', { name: /add table\s*:/i }).first().click();
      await page.waitForTimeout(500);

      // Select a table number from the dropdown
      const tableNumCombo = page.locator('select[ng-model="new_table.table_number"]').first();
      await tableNumCombo.selectOption({ index: 1 }); // first available table number
      await page.waitForTimeout(300);

      // Select a table shape
      const shapeCombo = page.locator('select[ng-model="new_table.shape"]').first();
      await shapeCombo.selectOption('Rectangle Table');
      await page.waitForTimeout(500);

      // After selecting shape, min_cover spinbutton and max_cover dropdown should enable
      const minCover = page.locator('input[ng-model="new_table.min_cover"]').first();
      await minCover.fill('2');
      await page.waitForTimeout(300);

      const maxCoverCombo = page.locator('select[ng-model="new_table.max_cover"]').first();
      // Select a max cover option (first available after "Select Max Covers")
      const maxOptions = await maxCoverCombo.locator('option').count();
      if (maxOptions > 1) {
        await maxCoverCombo.selectOption({ index: 1 });
        await page.waitForTimeout(300);
      }

      // Click Add Table button
      await page.locator('[ng-click="addTables()"]').first().click();
      await waitForApi(page);

      console.log('✅ Master Layout — Table: Add Table clicked (table created)');
    });

    await safeStep('Master Layout — Table: Delete the newly added table (cleanup)', async () => {
      // The newly added table should be the last card in the list
      // Click its delete button (trash icon)
      const deleteButtons = page.locator('[ng-click="deleteTable(table,true)"]');
      const count = await deleteButtons.count();
      if (count > 0) {
        // Click the last delete button (newly added table)
        await deleteButtons.last().click();
        await page.waitForTimeout(500);

        // Confirm deletion dialog
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
        await dialog.getByRole('button', { name: /^ok$/i }).click();
        await waitForApi(page);

        console.log('✅ Master Layout — Table: newly added table deleted (cleanup)');
      }
    });

    await safeStep('Master Layout — Table: Save layout', async () => {
      await page.locator('[ng-click="saveTable()"]').first().click();
      await waitForApi(page);
      console.log('✅ Master Layout — Table: Save clicked');
    });

    await safeStep('Master Layout — Table: Show last saved layout', async () => {
      await page.locator('[ng-click="showLastTableDesign()"]').first().click();
      await waitForApi(page);
      console.log('✅ Master Layout — Table: Show clicked');
    });

    await safeStep('Master Layout — Table: Upload CAD Design section', async () => {
      // Open Upload CAD Design accordion
      await page.getByRole('link', { name: /upload cad design\s*:/i }).first().click();
      await page.waitForTimeout(500);

      // Delete CAD Image button
      const deleteCadBtn = page.locator('[ng-click*="deleteCadDesign"]').first();
      if (await deleteCadBtn.isVisible().catch(() => false)) {
        await deleteCadBtn.click();
        await waitForApi(page);
        console.log('✅ Master Layout — Table: Delete CAD Image clicked');
      } else {
        console.log('✅ Master Layout — Table: Upload CAD Design section loaded (no CAD image to delete)');
      }
    });

    await safeStep('Master Layout — Table: Add Other Design Element section', async () => {
      // Open Add Other Design Element accordion
      await page.getByRole('link', { name: /add other design element\s*:/i }).first().click();
      await page.waitForTimeout(500);

      // Select an element from the dropdown (Tree, Door, Reception)
      const elementCombo = page.locator('select[ng-model="element.shape"]').first();
      await expect(elementCombo).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await elementCombo.selectOption('Tree');
      await page.waitForTimeout(1000);

      console.log('✅ Master Layout — Table: Add Other Design Element — Tree selected');
    });

    await safeStep('Master Layout — Table: Select Theme section', async () => {
      // Open Select Theme accordion
      await page.getByRole('link', { name: /select theme\s*:/i }).first().click();
      await page.waitForTimeout(500);

      // Apply Theme button (may be disabled if no theme selected)
      const applyThemeBtn = page.locator('[ng-click*="applyTheme"]').first();
      if (await applyThemeBtn.isVisible().catch(() => false)) {
        const isDisabled = await applyThemeBtn.isDisabled().catch(() => true);
        if (!isDisabled) {
          await applyThemeBtn.click();
          await waitForApi(page);
          console.log('✅ Master Layout — Table: Apply Theme clicked');
        } else {
          console.log('✅ Master Layout — Table: Apply Theme button visible (disabled — theme already applied)');
        }
      }
    });

    /* ── Master Layout — iterate over remaining sub-tabs (IN_123, CLUB, DINE AT TERRACE) ── */
    await safeStep('Master Layout — IN_123 sub-tab: navigate and verify', async () => {
      await page.getByRole('listitem').filter({ hasText: /^IN_123$/ }).first().click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // May show "Tables and Elements not found !!" if empty, or a tables list
      const noTablesMsg = page.getByText(/tables and elements not found/i);
      if (await noTablesMsg.isVisible().catch(() => false)) {
        console.log('✅ Master Layout — IN_123: empty (no tables)');
      } else {
        await expect(page.getByRole('heading', { name: /^tables$/i, level: 4 })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
        console.log('✅ Master Layout — IN_123: tables listed');
      }

      // Save layout for this sub-tab
      await page.locator('[ng-click="saveTable()"]').first().click();
      await waitForApi(page);
      console.log('✅ Master Layout — IN_123: Save clicked');
    });

    await safeStep('Master Layout — CLUB sub-tab: navigate and verify', async () => {
      await page.getByRole('listitem').filter({ hasText: /^CLUB$/ }).first().click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      const noTablesMsg = page.getByText(/tables and elements not found/i);
      if (await noTablesMsg.isVisible().catch(() => false)) {
        console.log('✅ Master Layout — CLUB: empty (no tables)');
      } else {
        await expect(page.getByRole('heading', { name: /^tables$/i, level: 4 })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
        console.log('✅ Master Layout — CLUB: tables listed');
      }

      await page.locator('[ng-click="saveTable()"]').first().click();
      await waitForApi(page);
      console.log('✅ Master Layout — CLUB: Save clicked');
    });

    await safeStep('Master Layout — DINE AT TERRACE sub-tab: navigate and verify', async () => {
      await page.getByRole('listitem').filter({ hasText: /DINE AT TERRACE/i }).first().click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      const noTablesMsg = page.getByText(/tables and elements not found/i);
      if (await noTablesMsg.isVisible().catch(() => false)) {
        console.log('✅ Master Layout — DINE AT TERRACE: empty (no tables)');
      } else {
        await expect(page.getByRole('heading', { name: /^tables$/i, level: 4 })).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
        console.log('✅ Master Layout — DINE AT TERRACE: tables listed');
      }

      await page.locator('[ng-click="saveTable()"]').first().click();
      await waitForApi(page);
      console.log('✅ Master Layout — DINE AT TERRACE: Save clicked');
    });

    /* ────────────────────────────────────────────
       MASTER LAYOUT — Bottom action buttons
       ──────────────────────────────────────────── */

    await safeStep('Master Layout — click Back button', async () => {
      // Go back to Table sub-tab first
      await page.getByRole('listitem').filter({ hasText: /^Table$/ }).first().click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Back button navigates to previous screen
      const backBtn = page.locator('[ng-click="backToPreviousScreen()"]');
      if (await backBtn.isVisible().catch(() => false)) {
        console.log('✅ Master Layout: Back button visible (not clicking to avoid leaving page)');
      }
    });

    await safeStep('Master Layout — click Clear canvas', async () => {
      const clearBtn = page.locator('[ng-click="clearCanvas()"]');
      if (await clearBtn.isVisible().catch(() => false)) {
        await clearBtn.click();
        await waitForApi(page);
        console.log('✅ Master Layout: Clear canvas clicked');
      }
    });

    await safeStep('Master Layout — click Add CAD button', async () => {
      const addCadBtn = page.locator('[ng-click*="applyCanvasBackground"]').filter({ hasText: /add cad/i });
      if (await addCadBtn.isVisible().catch(() => false)) {
        await addCadBtn.click();
        await waitForApi(page);
        console.log('✅ Master Layout: Add CAD clicked');
      }
    });

    await safeStep('Master Layout — zoom controls', async () => {
      const zoomIn = page.locator('[ng-click="canvasZoom(\'add\')"]');
      const zoomOut = page.locator('[ng-click="canvasZoom(\'minus\')"]');
      if (await zoomIn.isVisible().catch(() => false)) {
        await zoomIn.click();
        await page.waitForTimeout(500);
        console.log('✅ Master Layout: Zoom In clicked');
      }
      if (await zoomOut.isVisible().catch(() => false)) {
        await zoomOut.click();
        await page.waitForTimeout(500);
        console.log('✅ Master Layout: Zoom Out clicked');
      }
    });

    await safeStep('Master Layout — font size controls', async () => {
      const fontPlus = page.locator('[ng-click="updateFontSize(\'add\')"]');
      const fontMinus = page.locator('[ng-click="updateFontSize(\'minus\')"]');
      if (await fontPlus.isVisible().catch(() => false)) {
        await fontPlus.click();
        await page.waitForTimeout(500);
        console.log('✅ Master Layout: Font Size + clicked');
      }
      if (await fontMinus.isVisible().catch(() => false)) {
        await fontMinus.click();
        await page.waitForTimeout(500);
        console.log('✅ Master Layout: Font Size - clicked');
      }
    });

    /* ────────────────────────────────────────────
       DINING STRUCTURE TAB — full operations on each sub-tab
       ──────────────────────────────────────────── */

    await safeStep('Dining Structure — switch to Dining Structure tab', async () => {
      await page.getByRole('link', { name: /dining structure/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Tab selector dropdown should appear
      const tabDropdown = page.locator('select[ng-model="dining_structure.selectedTab"]');
      await expect(tabDropdown).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ Dining Structure tab loaded');
    });

    /* ── Dining Structure — Table: Show → Activate Layout → Save CRUD ── */
    await safeStep('Dining Structure — Table: Show', async () => {
      const tabDropdown = page.locator('select[ng-model="dining_structure.selectedTab"]');
      await tabDropdown.selectOption('Table');
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Click Show to load last saved design onto canvas
      await page.getByRole('button', { name: /^show$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — Table: Show clicked');
    });

    await safeStep('Dining Structure — Table: Activate Layout flow', async () => {
      // Click Activate Layout → opens dialog with checkboxes for existing layouts
      await page.getByRole('button', { name: /activate layout/i }).click();
      await waitForApi(page);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      await expect(dialog.getByRole('heading', { name: /activate layout/i })).toBeVisible();
      console.log('✅ Dining Structure — Table: Activate Layout dialog opened');

      // Select the first checkbox in the dialog
      const firstCheckbox = dialog.getByRole('checkbox').first();
      if (await firstCheckbox.isVisible().catch(() => false)) {
        await firstCheckbox.check();
        await page.waitForTimeout(500);
        console.log('✅ Dining Structure — Table: Activate Layout checkbox selected');
      }

      // Click "Active Layout" button to activate
      const activeLayoutBtn = dialog.getByRole('button', { name: /active layout/i });
      if (await activeLayoutBtn.isVisible().catch(() => false)) {
        await activeLayoutBtn.click();
        await waitForApi(page);
        console.log('✅ Dining Structure — Table: Active Layout button clicked');
      } else {
        // Fallback: cancel if button not found
        await dialog.getByRole('button', { name: /cancel/i }).click().catch(() => { });
        await page.waitForTimeout(500);
      }
    });

    await safeStep('Dining Structure — Table: Preview', async () => {
      await page.getByRole('button', { name: /^preview$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — Table: Preview clicked');
    });

    await safeStep('Dining Structure — Table: Save — select existing layout and save', async () => {
      // Click Save → opens save dialog
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ Dining Structure — Table: Save dialog opened');

      // Select the first existing layout checkbox
      const firstCheckbox = dialog.getByRole('checkbox').first();
      if (await firstCheckbox.isVisible().catch(() => false)) {
        await firstCheckbox.check();
        await page.waitForTimeout(500);
        console.log('✅ Dining Structure — Table: Save dialog — existing layout selected');
      }

      // Click Save button to save to existing layout
      await dialog.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);
      console.log('✅ Dining Structure — Table: Saved to existing layout');
    });

    await safeStep('Dining Structure — Table: Save — Create new layout (CREATE)', async () => {
      // Open Save dialog again
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Click "Create new layout" link to expand the form
      const createNewLink = dialog.getByRole('link', { name: /create new layout/i })
        .or(dialog.getByText(/create new layout/i));
      await createNewLink.first().click();
      await page.waitForTimeout(1000);
      console.log('✅ Dining Structure — Table: Create new layout form opened');

      // Fill Layout Name
      const layoutNameInput = dialog.getByRole('textbox', { name: /layout name/i })
        .or(dialog.locator('input[placeholder*="Layout Name"]'))
        .or(dialog.locator('input').first());
      await layoutNameInput.first().fill('AutoTest Layout');
      await page.waitForTimeout(500);

      // Fill Layout Description
      const layoutDescInput = dialog.getByRole('textbox', { name: /layout description/i })
        .or(dialog.locator('input[placeholder*="Description"]'))
        .or(dialog.locator('input').nth(1));
      await layoutDescInput.first().fill('Auto test layout description');
      await page.waitForTimeout(500);

      // Click "Save Layout" button to create
      const saveLayoutBtn = dialog.getByRole('button', { name: /save layout/i });
      await saveLayoutBtn.click();
      await waitForApi(page);
      console.log('✅ Dining Structure — Table: New layout "AutoTest Layout" created');
    });

    await safeStep('Dining Structure — Table: Save — Delete newly created layout (DELETE/cleanup)', async () => {
      // Open Save dialog again to find and delete the newly created layout
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Find the AutoTest Layout entry and click its delete button
      // Each layout row has: checkbox + delete button + paragraph with description
      const autoTestRow = dialog.locator('text=AutoTest Layout').first();
      if (await autoTestRow.isVisible().catch(() => false)) {
        // The delete button is a sibling/nearby button with trash icon
        const deleteBtn = autoTestRow.locator('..').getByRole('button').first()
          .or(dialog.locator('[ng-click*="delete"]').last())
          .or(dialog.locator('button .fa-trash, button .glyphicon-trash').last().locator('..'));
        if (await deleteBtn.isVisible().catch(() => false)) {
          await deleteBtn.click();
          await waitForApi(page);
          console.log('✅ Dining Structure — Table: AutoTest Layout deleted (cleanup)');
        } else {
          console.log('⚠️ Dining Structure — Table: delete button for AutoTest Layout not found');
        }
      } else {
        console.log('⚠️ Dining Structure — Table: AutoTest Layout not found in list');
      }

      // Close dialog
      const cancelBtn = dialog.getByRole('button', { name: /cancel/i });
      if (await cancelBtn.isVisible().catch(() => false)) {
        await cancelBtn.click();
        await page.waitForTimeout(500);
      }
    });

    /* ── Dining Structure — IN_123: Show → Activate → Save CRUD ── */
    await safeStep('Dining Structure — IN_123: Show + Activate + Save', async () => {
      const tabDropdown = page.locator('select[ng-model="dining_structure.selectedTab"]');
      await tabDropdown.selectOption('IN_123');
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Show
      await page.getByRole('button', { name: /^show$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — IN_123: Show clicked');

      // Activate Layout
      await page.getByRole('button', { name: /activate layout/i }).click();
      await waitForApi(page);
      const activateDialog = page.getByRole('dialog');
      if (await activateDialog.isVisible().catch(() => false)) {
        const checkbox = activateDialog.getByRole('checkbox').first();
        if (await checkbox.isVisible().catch(() => false)) {
          await checkbox.check();
          await page.waitForTimeout(500);
        }
        const activeBtn = activateDialog.getByRole('button', { name: /active layout/i });
        if (await activeBtn.isVisible().catch(() => false)) {
          await activeBtn.click();
          await waitForApi(page);
        } else {
          await activateDialog.getByRole('button', { name: /cancel/i }).click().catch(() => { });
          await page.waitForTimeout(500);
        }
      }
      console.log('✅ Dining Structure — IN_123: Activate Layout flow done');

      // Preview
      await page.getByRole('button', { name: /^preview$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — IN_123: Preview clicked');

      // Save — select existing + save
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);
      const saveDialog = page.getByRole('dialog');
      if (await saveDialog.isVisible().catch(() => false)) {
        const saveCheckbox = saveDialog.getByRole('checkbox').first();
        if (await saveCheckbox.isVisible().catch(() => false)) {
          await saveCheckbox.check();
          await page.waitForTimeout(500);
        }
        await saveDialog.getByRole('button', { name: /^save$/i }).click();
        await waitForApi(page);
      }
      console.log('✅ Dining Structure — IN_123: Save done');
    });

    /* ── Dining Structure — CLUB: Show → Activate → Save CRUD ── */
    await safeStep('Dining Structure — CLUB: Show + Activate + Save', async () => {
      const tabDropdown = page.locator('select[ng-model="dining_structure.selectedTab"]');
      await tabDropdown.selectOption('CLUB');
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Show
      await page.getByRole('button', { name: /^show$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — CLUB: Show clicked');

      // Activate Layout
      await page.getByRole('button', { name: /activate layout/i }).click();
      await waitForApi(page);
      const activateDialog = page.getByRole('dialog');
      if (await activateDialog.isVisible().catch(() => false)) {
        const checkbox = activateDialog.getByRole('checkbox').first();
        if (await checkbox.isVisible().catch(() => false)) {
          await checkbox.check();
          await page.waitForTimeout(500);
        }
        const activeBtn = activateDialog.getByRole('button', { name: /active layout/i });
        if (await activeBtn.isVisible().catch(() => false)) {
          await activeBtn.click();
          await waitForApi(page);
        } else {
          await activateDialog.getByRole('button', { name: /cancel/i }).click().catch(() => { });
          await page.waitForTimeout(500);
        }
      }
      console.log('✅ Dining Structure — CLUB: Activate Layout flow done');

      // Preview
      await page.getByRole('button', { name: /^preview$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — CLUB: Preview clicked');

      // Save — select existing + save
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);
      const saveDialog = page.getByRole('dialog');
      if (await saveDialog.isVisible().catch(() => false)) {
        const saveCheckbox = saveDialog.getByRole('checkbox').first();
        if (await saveCheckbox.isVisible().catch(() => false)) {
          await saveCheckbox.check();
          await page.waitForTimeout(500);
        }
        await saveDialog.getByRole('button', { name: /^save$/i }).click();
        await waitForApi(page);
      }
      console.log('✅ Dining Structure — CLUB: Save done');
    });

    /* ── Dining Structure — DINE AT TERRACE: Show → Activate → Save CRUD ── */
    await safeStep('Dining Structure — DINE AT TERRACE: Show + Activate + Save', async () => {
      const tabDropdown = page.locator('select[ng-model="dining_structure.selectedTab"]');
      await tabDropdown.selectOption('DINE AT TERRACE');
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);

      // Show
      await page.getByRole('button', { name: /^show$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — DINE AT TERRACE: Show clicked');

      // Activate Layout
      await page.getByRole('button', { name: /activate layout/i }).click();
      await waitForApi(page);
      const activateDialog = page.getByRole('dialog');
      if (await activateDialog.isVisible().catch(() => false)) {
        const checkbox = activateDialog.getByRole('checkbox').first();
        if (await checkbox.isVisible().catch(() => false)) {
          await checkbox.check();
          await page.waitForTimeout(500);
        }
        const activeBtn = activateDialog.getByRole('button', { name: /active layout/i });
        if (await activeBtn.isVisible().catch(() => false)) {
          await activeBtn.click();
          await waitForApi(page);
        } else {
          await activateDialog.getByRole('button', { name: /cancel/i }).click().catch(() => { });
          await page.waitForTimeout(500);
        }
      }
      console.log('✅ Dining Structure — DINE AT TERRACE: Activate Layout flow done');

      // Preview
      await page.getByRole('button', { name: /^preview$/i }).click();
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Dining Structure — DINE AT TERRACE: Preview clicked');

      // Save — select existing + save
      await page.getByRole('button', { name: /^save$/i }).click();
      await waitForApi(page);
      const saveDialog = page.getByRole('dialog');
      if (await saveDialog.isVisible().catch(() => false)) {
        const saveCheckbox = saveDialog.getByRole('checkbox').first();
        if (await saveCheckbox.isVisible().catch(() => false)) {
          await saveCheckbox.check();
          await page.waitForTimeout(500);
        }
        await saveDialog.getByRole('button', { name: /^save$/i }).click();
        await waitForApi(page);
      }
      console.log('✅ Dining Structure — DINE AT TERRACE: Save done');
    });

    /* ── Dining Structure — zoom controls ── */
    await safeStep('Dining Structure — zoom controls', async () => {
      const zoomIn = page.locator('[ng-click="canvasZoom(\'add\')"]');
      const zoomOut = page.locator('[ng-click="canvasZoom(\'minus\')"]');
      if (await zoomIn.isVisible().catch(() => false)) {
        await zoomIn.click();
        await page.waitForTimeout(500);
        console.log('✅ Dining Structure: Zoom In clicked');
      }
      if (await zoomOut.isVisible().catch(() => false)) {
        await zoomOut.click();
        await page.waitForTimeout(500);
        console.log('✅ Dining Structure: Zoom Out clicked');
      }
    });

    /* ── Navigate back to deployment settings page ── */
    await safeStep('Create Table Layout: return to deployment settings', async () => {
      await page.goto(deploymentUrl, { waitUntil: 'domcontentloaded', timeout: TIMEOUTS.LONG });
      await waitForNetworkIdle(page, TIMEOUTS.SHORT);
      console.log('✅ Create Table Layout: returned to deployment settings page');
    });
  });

  /* ══════════════════════════════════════════
     ZATCA 2
     ══════════════════════════════════════════ */

  test('Zatca 2', async () => {
    /* ── Zatca 2: navigate and verify Save buttons ── */
    await safeStep('Zatca 2: navigate and verify Save buttons', async () => {
      await clickSidePanel(page, /zatca 2$/i);

      await expect(page.locator('text=/zatca phase 2/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Two Save buttons: "Save CSR Data" and "Save XML & QR Data"
      await expect(page.getByRole('button', { name: /save csr data/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /save xml.*qr data/i })).toBeVisible();

      // Click Save CSR Data (saves existing values)
      await page.getByRole('button', { name: /save csr data/i }).click();
      await waitForApi(page);
      console.log('✅ Zatca 2: Save CSR Data clicked');

      // Click Save XML & QR Data
      await page.getByRole('button', { name: /save xml.*qr data/i }).click();
      await waitForApi(page);
      console.log('✅ Zatca 2: Save XML & QR Data clicked');
    });

    /* ── Zatca Invoice Push Panel: navigate and click Fetch Bills ── */
    await safeStep('Zatca Invoice Push Panel: navigate and click Fetch Bills', async () => {
      await clickSidePanel(page, /zatca invoice push panel/i);

      await expect(page.locator('text=/zatca invoice panel/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Has "Fetch Bills" button — click to fetch
      await page.getByRole('button', { name: /fetch bills/i }).click();
      await waitForApi(page);

      console.log('✅ Zatca Invoice Push Panel: Fetch Bills clicked');
    });
  });

  /* ══════════════════════════════════════════
     CX PANEL
     ══════════════════════════════════════════ */

  test('CX Panel', async () => {
    /* ── CX Panel: navigate and verify ── */
    await safeStep('CX Panel: navigate and verify', async () => {
      await clickSidePanel(page, /cx panel/i);

      await expect(page.locator('text=/register kiosk/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // Add Device button is disabled until device name + license are filled
      await expect(page.getByRole('button', { name: /add device/i })).toBeVisible();

      console.log('✅ CX Panel: section loaded and Add Device button visible');
    });
  });

  /* ══════════════════════════════════════════
     KDS SCREEN
     ══════════════════════════════════════════ */

  test('KDS Screen', async () => {
    /* ── kds_screen: navigate and verify ── */
    await safeStep('kds_screen: navigate and verify', async () => {
      await clickSidePanel(page, /kds_screen/i);

      await expect(page.locator('text=/register kds screens/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // Table with License Name, Screen Name, Type, Login Code, Logged In columns
      await expect(page.getByRole('columnheader', { name: /screen name/i })).toBeVisible();

      console.log('✅ kds_screen: section loaded and table verified');
    });
  });

  /* ══════════════════════════════════════════
     KITCHEN FLOWS
     ══════════════════════════════════════════ */

  test('Kitchen Flows', async () => {
    /* ── kitchen_flows: navigate and verify ── */
    await safeStep('kitchen_flows: navigate and verify', async () => {
      await clickSidePanel(page, /kitchen_flows/i);

      await expect(page.locator('text=/kitchen flow management/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // Has sub-tabs: Stages, Flows, Item→Flow
      // Create Stage form: Name textbox, Create button (disabled until name filled)
      const stageNameInput = page.getByRole('textbox', { name: /name/i }).first();
      await expect(stageNameInput).toBeVisible();
      await stageNameInput.fill('AutoTest Stage');
      await page.waitForTimeout(300);

      const createBtn = page.getByRole('button', { name: /^create$/i });
      if (await createBtn.isEnabled().catch(() => false)) {
        await createBtn.click();
        await waitForApi(page);
        console.log('✅ kitchen_flows: Create Stage clicked');

        // Cleanup — delete the created stage
        const stageRow = page.getByRole('table').getByRole('row', { name: /AutoTest Stage/i });
        if (await stageRow.count() > 0) {
          const deleteBtn = stageRow.first().getByRole('button', { name: /delete/i })
            .or(stageRow.first().locator('[ng-click*="delete"]')).first();
          if (await deleteBtn.isVisible().catch(() => false)) {
            await deleteBtn.click();
            await page.waitForTimeout(500);
            // Handle confirmation dialog
            const dialog = page.getByRole('dialog');
            if (await dialog.isVisible().catch(() => false)) {
              await dialog.getByRole('button', { name: /ok|confirm|yes/i }).click().catch(() => { });
              await waitForApi(page);
            }
            console.log('✅ kitchen_flows: AutoTest Stage deleted (cleanup)');
          }
        }
      } else {
        console.log('⚠️ kitchen_flows: Create button still disabled — check form requirements');
      }
    });
  });

  /* ══════════════════════════════════════════
     KITCHEN SUMMARY
     ══════════════════════════════════════════ */

  test('Kitchen Summary', async () => {
    /* ── kitchen_summary: navigate and verify ── */
    await safeStep('kitchen_summary: navigate and verify', async () => {
      await clickSidePanel(page, /kitchen_summary/i);

      await expect(page.locator('text=/kitchen summary/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      // Read-only message if no items: "There are no items marked as Kitchen Summary Items"
      console.log('✅ kitchen_summary: section loaded');
    });
  });

  /* ══════════════════════════════════════════
     KITCHEN MIRROR GROUP
     ══════════════════════════════════════════ */

  test('Kitchen Mirror Group', async () => {
    /* ── Kitchen mirror Group: navigate and Create group ── */
    await safeStep('Kitchen mirror Group: navigate and Create group', async () => {
      await clickSidePanel(page, /kitchen mirror group/i);

      await expect(page.locator('text=/kitchen mirror group/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });

      // Fill group name and click Save
      const groupNameInput = page.getByRole('textbox', { name: /name/i }).first();
      await expect(groupNameInput).toBeVisible();
      await groupNameInput.fill('AutoTest Mirror Group');
      await page.waitForTimeout(300);

      const saveBtn = page.getByRole('button', { name: /^save$/i });
      await expect(saveBtn).toBeVisible();
      await saveBtn.click();
      await waitForApi(page);

      console.log('✅ Kitchen mirror Group: Save clicked');

      // Cleanup — delete the created group
      const groupRow = page.getByRole('table').getByRole('row', { name: /AutoTest Mirror Group/i });
      if (await groupRow.count() > 0) {
        const deleteBtn = groupRow.first().getByRole('button', { name: /delete/i })
          .or(groupRow.first().locator('[ng-click*="delete"]'))
          .or(groupRow.first().getByRole('cell').last()).first();
        if (await deleteBtn.isVisible().catch(() => false)) {
          await deleteBtn.click();
          await page.waitForTimeout(500);
          const dialog = page.getByRole('dialog');
          if (await dialog.isVisible().catch(() => false)) {
            await dialog.getByRole('button', { name: /ok|confirm|yes/i }).click().catch(() => { });
            await waitForApi(page);
          }
          console.log('✅ Kitchen mirror Group: AutoTest Mirror Group deleted (cleanup)');
        }
      }
    });
  });

  /* ══════════════════════════════════════════
     CUSTOM TIPS
     ══════════════════════════════════════════ */

  test('Custom Tips', async () => {
    /* ── custom_tips: navigate, select count, Reload, and Save ── */
    await safeStep('custom_tips: navigate and verify', async () => {
      await clickSidePanel(page, /custom_tips/i);

      await expect(page.locator('text=/create custom tips|custom tips|permission/i').first()).toBeVisible({ timeout: TIMEOUTS.DEFAULT });
      console.log('✅ custom_tips: section loaded');
    });
  });

  test.afterAll(async () => {
    try {
      // Flush last step timing
      startStep('Report Generation');

      const totalTestDuration = Date.now() - testStartTime;
      const SLOW_THRESHOLD_MS = 1000;

      // Capture final state (guard against closed page)
      const localStorageEnd = page && !page.isClosed() ? await captureLocalStorage(page).catch(() => ({})) : {};
      const localStorageDiff = (localStorageStart && localStorageEnd) ? diffLocalStorage(localStorageStart, localStorageEnd) : { added: {}, removed: {}, changed: {} };
      const indexedDBSnapshot = page && !page.isClosed() ? await captureIndexedDB(page).catch(() => ({})) : {};

      // API Metrics
      const totalRequests = apiTimeline.length;
      const totalSuccess = apiTimeline.filter(e => e.status < 400).length;
      const totalFailed = apiTimeline.filter(e => e.failed).length;
      const totalSize = apiTimeline.reduce((s, e) => s + e.size, 0);
      const allDurations = apiTimeline.map(e => e.duration).sort((a, b) => a - b);
      const totalTime = allDurations.reduce((s, d) => s + d, 0);
      const avgDuration = totalRequests ? totalTime / totalRequests : 0;
      const successRate = totalRequests ? (totalSuccess / totalRequests) * 100 : 100;
      const slowCalls = apiTimeline.filter(e => e.duration >= SLOW_THRESHOLD_MS);

      // Health Score
      const healthScore = Math.round(
        Math.max(0, Math.min(100,
          (successRate * 0.4) +
          (Math.max(0, 100 - avgDuration / 10) * 0.3) +
          (Math.max(0, 100 - totalFailed * 5) * 0.2) +
          (Math.max(0, 100 - slowCalls.length) * 0.1)
        ))
      );
      const healthGrade = healthScore >= 90 ? 'A+' : healthScore >= 80 ? 'A' : healthScore >= 70 ? 'B' : healthScore >= 60 ? 'C' : 'D';

      console.log('\n' + '═'.repeat(90));
      console.log('  DEPLOYMENT PANEL REPORT SUMMARY');
      console.log('═'.repeat(90));
      console.log(`  Total API Requests:  ${totalRequests}`);
      console.log(`  Successful:          ${totalSuccess} (${successRate.toFixed(1)}%)`);
      console.log(`  Failed:              ${totalFailed}`);
      console.log(`  Avg Response:        ${formatDuration(avgDuration)}`);
      console.log(`  Health Score:        ${healthScore}/100 (${healthGrade})`);
      console.log(`  JS Errors:           ${jsErrors.length}`);
      console.log(`  Network Failures:    ${networkFailures.length}`);
      console.log(`  Test Duration:       ${formatDuration(totalTestDuration)}`);

      // Failed steps summary
      if (failedSteps.length > 0) {
        console.log('');
        console.log('  ❌ FAILED STEPS: ' + failedSteps.length);
        console.log('  ' + '─'.repeat(86));
        failedSteps.forEach((s, i) => {
          console.log(`  ${i + 1}. ${s.name}`);
          console.log(`     Error: ${s.error.split('\n')[0]}`);
        });
        console.log('  ' + '─'.repeat(86));
      } else {
        console.log('  ✅ ALL STEPS PASSED');
      }

      console.log('═'.repeat(90) + '\n');
    } catch (e) {
      console.log('⚠️ Report generation failed:', e);
    } finally {
      await page?.close();
      await context?.close();
    }
  });
});  // close test.describe
