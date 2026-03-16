import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import { exec } from 'child_process';
import {
  clickLoginAndRock,
  waitForSyncingToComplete,
  dismissOkModalIfVisible,
  generateRandomOrderId,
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
  type OnlineOrderEvent,
  type StepTiming,
  type IndexedDBSnapshot,
  type LocalStorageSnapshot,
} from './api-tracker';

/**
 * AutoTask — Automated POS Testing with Full Reporting
 *
 * Combines the automated flows of flow.spec.ts with the complete
 * reporting & central server upload of manual.spec.ts.
 *
 * Run with:
 *   npx playwright test autoTask --headed --project=autoTask
 *
 * Produces:
 *   - HTML API Performance Report (test-results/autoTask-report.html)
 *   - Trend JSON (test-results/autoTask-trend.json)
 *   - Uploads to Central Report Server (Master Dashboard)
 */

/* ── Helper: clear growl/toast messages ── */
async function clearAllGrowls(page: Page) {
  // Try to dismiss "Print Utility is Not Running" notification by clicking its close/cross button
  try {
    const printUtilityNotif = page.locator('div').filter({ hasText: /Print Utility is Not Running/i });
    const printUtilClose = printUtilityNotif.locator('button, .close, [ng-click*="remove"], [ng-click*="close"], [ng-click*="delete"]').first();
    if (await printUtilClose.isVisible({ timeout: 1000 }).catch(() => false)) {
      await printUtilClose.click({ timeout: 2000 });
      await page.waitForTimeout(500);
      console.log('  Dismissed Print Utility notification via close button');
    }
  } catch { /* close button not found or not clickable */ }

  // Fallback: remove persistent banners and overlays via JS
  await page.evaluate(() => {
    document.querySelectorAll('.growl-item, .toast, .alert-dismissible, [ng-click="remove(message)"]').forEach(el => (el as HTMLElement).remove());
    document.querySelectorAll('div').forEach(el => {
      if (el.textContent?.includes('Print Utility is Not Running')) el.remove();
    });
  }).catch(() => { });
  const closeBtns = page.locator('.growl-close, .toast-close-button, .alert-close, button[ng-click="growlMessages.deleteMessage(message)"]');
  const count = await closeBtns.count();
  for (let i = 0; i < count; i++) {
    try {
      if (await closeBtns.nth(i).isVisible()) {
        await closeBtns.nth(i).click({ timeout: 2000 });
      }
    } catch { /* element disappeared */ }
  }
}

/* ── Helper: ensure correct tab is active ── */
async function ensureTab(page: Page, tabRegex: RegExp) {
  await clearAllGrowls(page);
  const tab = page.getByRole('listitem').filter({ hasText: tabRegex });
  if (await tab.count() > 0) {
    const classAttr = await tab.first().getAttribute('class') || '';
    if (!classAttr.includes('active')) {
      await page.getByText(tabRegex).first().click();
      await page.waitForTimeout(1000);
    }
  } else {
    await page.getByText(tabRegex).first().click();
    await page.waitForTimeout(1000);
  }
}

/* ── Helper: unlock tables if locked ── */
async function unlockTablesIfNeeded(page: Page) {
  const unlockBtn = page.locator('div').filter({ hasText: /^Unlock$/ }).first();
  if (await unlockBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
    await unlockBtn.click();
    await page.waitForTimeout(1000);

    // Enter passcode for unlock
    const passcodeInput = page.locator('input[type="password"]');
    if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
      await passcodeInput.fill('212121');
      await page.waitForTimeout(2000);
    }
    console.log('  Unlocked tables');
  }
}

/* ── Helper: update deployment settings via API ── */
async function updateDeploymentSettings(
  page: Page,
  settingChanges: { name: string; selected: boolean; tabsSelected?: boolean }[]
) {
  const DEPLOYMENT_ID = '633e7c8f3e3dcb9d666fd800';

  // Extract token from cookie and decode URL encoding
  const cookies = await page.context().cookies();
  const tokenCookie = cookies.find(c => c.name === 'token');
  const bearerToken = tokenCookie
    ? decodeURIComponent(tokenCookie.value).replace(/^"|"$/g, '')
    : '';

  const result = await page.evaluate(async ({ deploymentId, changes, bearerToken }) => {
    const baseUrl = window.location.origin;

    // Helper to get localStorage with ls. prefix and clean quotes
    const getLs = (key: string) => {
      const val = localStorage.getItem(`ls.${key}`) || localStorage.getItem(key) || '';
      return val.replace(/^"|"$/g, '');
    };

    const currentUser = getLs('currentUser');

    // Build loggedInUser from ls.currentUser
    let loggedInUser = '';
    let lsLoggedInUser = '';
    let doer = '';
    try {
      const user = JSON.parse(currentUser);
      loggedInUser = JSON.stringify({ username: user.username, _id: user._id, firstname: user.firstname, lastname: user.lastname });
      lsLoggedInUser = JSON.stringify({ username: user.username, _id: user._id, firstname: user.firstname, lastname: user.lastname, email: user.email, role: user.role });
      doer = `${user.username || ''} ${user.email || ''} ${user._id || ''}`;
    } catch { /* fallback */ }

    const tenantId = getLs('tenant_id');
    const brandId = getLs('brand_id');
    const clusterId = getLs('cluster_id');
    const sbrandId = getLs('sbrand_id');

    const metaData = JSON.stringify({
      pageUrl: `${baseUrl}/enterprise/deployment/${deploymentId}`,
      userAgent: navigator.userAgent,
      browser: 'Netscape',
      reqUrl: `/api/deployments/${deploymentId}`,
      reqMethod: 'PUT',
    });

    const headers: Record<string, string> = {
      'Content-Type': 'application/json;charset=UTF-8',
      'Accept': 'application/json, text/plain, */*',
      'Authorization': `Bearer ${bearerToken}`,
      'deployment_id': deploymentId,
      'tenant_id': tenantId,
      'lsBrand_id': brandId,
      'lsCluster_id': clusterId,
      'lsDeployment_id': deploymentId,
      'lsSbrand_id': sbrandId,
      'lsTenant_id': tenantId,
      'loggedInUser': loggedInUser,
      'lsLoggedInUser': lsLoggedInUser || loggedInUser,
      'Doer': doer,
      'metaData': metaData,
    };

    // GET current deployment
    const getRes = await fetch(`${baseUrl}/api/deployments/${deploymentId}`, { headers });
    if (!getRes.ok) {
      const errText = await getRes.text().catch(() => '');
      return { success: false, error: `GET failed: ${getRes.status} ${errText}` };
    }
    const deployment = await getRes.json();

    // Modify settings
    if (deployment.settings && Array.isArray(deployment.settings)) {
      for (const change of changes) {
        const setting = deployment.settings.find((s: any) => s.name === change.name);
        if (setting) {
          setting.selected = change.selected;
          if (change.tabsSelected !== undefined && setting.tabs) {
            for (const tab of setting.tabs) {
              tab.selected = change.tabsSelected;
            }
          }
        }
      }
    }

    // PUT updated deployment
    const putRes = await fetch(`${baseUrl}/api/deployments/${deploymentId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(deployment),
    });
    if (!putRes.ok) {
      const errText = await putRes.text().catch(() => '');
      return { success: false, error: `PUT failed: ${putRes.status} ${errText}` };
    }
    return { success: true, status: putRes.status };
  }, { deploymentId: DEPLOYMENT_ID, changes: settingChanges, bearerToken });

  return result;
}

/* ── Helper: extract session tokens dynamically from browser context ── */
async function extractSessionTokens(page: Page): Promise<{
  bearerToken: string;
  cookieHeader: string;
  lsHeaders: Record<string, string>;
}> {
  const cookies = await page.context().cookies();
  const tokenCookie = cookies.find(c => c.name === 'token');
  const sidCookie = cookies.find(c => c.name === 'connect.sid');

  const bearerToken = tokenCookie
    ? tokenCookie.value.replace(/^"|"$/g, '')
    : '';

  const cookieParts: string[] = [];
  if (tokenCookie) cookieParts.push(`token=${encodeURIComponent(tokenCookie.value)}`);
  if (sidCookie) cookieParts.push(`connect.sid=${sidCookie.value}`);
  const cookieHeader = cookieParts.join('; ');

  const lsHeaders = await page.evaluate(() => {
    const headers: Record<string, string> = {};
    const keys = ['lsBrand_id', 'lsCluster_id', 'lsDeployment_id', 'lsSbrand_id', 'lsTenant_id'];
    for (const key of keys) {
      const val = localStorage.getItem(key);
      if (val) headers[key] = val.replace(/^"|"$/g, '');
    }
    return headers;
  });

  return { bearerToken, cookieHeader, lsHeaders };
}

test('AutoTask — Full POS Automation with Reporting', async ({ page, request: apiRequest }) => {

  // Allow ample time for the full flow
  test.setTimeout(10 * 60_000);

  /* ──────── API Tracking (via shared api-tracker module) ──────── */

  const SLOW_THRESHOLD_MS = 1000;
  const testStartTime = Date.now();

  const tracker = createApiTracker(page, testStartTime);
  const { apiTimeline, apiStats, networkFailures, jsErrors, wsMessages, consoleErrors, consoleWarnings } = tracker;
  const capturedReceipts = tracker.capturedReceipts;
  const capturedKots = tracker.capturedKots;
  const capturedMasterKots = tracker.capturedMasterKots;
  const capturedBillPayloads = tracker.capturedBillPayloads;

  // Per-step frontend totals
  const frontendTotals = new Map<string, number>();

  // localStorage snapshots
  let localStorageStart: LocalStorageSnapshot = {};
  let localStorageEnd: LocalStorageSnapshot = {};
  let eventListenerResults: Array<{ tag: string; id: string; className: string; listenerCount: number }> = [];

  // Step wall-clock timing
  const stepTimings: StepTiming[] = [];

  // Helper: extract frontend total from billing UI
  async function captureFrontendTotal(stepName: string): Promise<number> {
    try {
      const total = await page.evaluate(() => {
        const els = document.querySelectorAll('.total-amount, [ng-bind="bill.bill_total"], .grand-total, [ng-bind*="payable"], .balance-amount');
        for (const el of Array.from(els)) {
          const txt = (el.textContent || '').replace(/[^0-9.]/g, '');
          if (txt && parseFloat(txt) > 0) return parseFloat(txt);
        }
        return 0;
      });
      if (total > 0) {
        frontendTotals.set(stepName, total);
        console.log(`\n💰 Frontend UI Total [${stepName}]: ₹${total}\n`);
      }
      return total;
    } catch (e) {
      console.log(`⚠️ Could not extract frontend total for [${stepName}]:`, e);
      return 0;
    }
  }

  // Online Order Event Tracking
  const onlineOrderEvents: OnlineOrderEvent[] = [];
  const onlineOrderIds: string[] = [];

  // Auth Validation Tracking
  const authValidations: AuthValidation[] = [];

  // Print / Settlement validation
  interface PrintValidation {
    stepName: string;
    frontendTotal: number | null;
    settlementTotal: number | null;
    printerApiTotal: number | null;
    printerApiPayload: any;
    discrepancy: boolean;
    details: string;
  }
  const printValidations: PrintValidation[] = [];

  // Run-over-run trend file path
  const trendFilePath = path.join(process.cwd(), 'test-results', 'autoTask-trend.json');

  // Wrapper: tracks current step name for API attribution + measures wall-clock duration
  async function trackedStep(name: string, fn: () => Promise<void>) {
    // Extract caller line number from stack trace
    const callerLine = new Error().stack?.split('\n')[2]?.match(/:(\d+):\d+\)?$/)?.[1] || '?';
    console.log(`\n▶ [Line ${callerLine}] ${name}`);
    tracker.setCurrentStep(name);
    const stepStart = Date.now();
    const apiCountBefore = apiTimeline.length;
    await test.step(name, fn);
    const stepDuration = Date.now() - stepStart;
    const apiCountAfter = apiTimeline.length;
    const apiInStep = apiTimeline.slice(apiCountBefore, apiCountAfter);

    // Capture screenshot at end of step (JPEG, low quality to keep size small)
    let screenshotBase64 = '';
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 40, fullPage: false });
      screenshotBase64 = buf.toString('base64');
      if (screenshotBase64.length > 150_000) screenshotBase64 = screenshotBase64.substring(0, 150_000);
    } catch { /* screenshot failed, skip */ }

    stepTimings.push({
      name,
      durationMs: stepDuration,
      apiCallCount: apiCountAfter - apiCountBefore,
      apiFailedCount: apiInStep.filter(e => e.failed).length,
      screenshot: screenshotBase64,
    });
  }

  try {
    const POSIST_USERNAME = process.env.POSIST_USERNAME;
    const POSIST_PASSWORD = process.env.POSIST_PASSWORD;
    const POSIST_PASSCODE = process.env.POSIST_PASSCODE;

    if (!POSIST_USERNAME || !POSIST_PASSWORD || !POSIST_PASSCODE) {
      throw new Error('Missing POSIST_USERNAME, POSIST_PASSWORD, or POSIST_PASSCODE in environment');
    }

    console.log('\n' + '═'.repeat(70));
    console.log('  🤖 AUTOTASK — AUTOMATED POS TESTING SESSION');
    console.log('═'.repeat(70));
    console.log('  URL   : http://172.16.16.92:6789');
    console.log('  Status: Running automated flows with full API tracking...');
    console.log('═'.repeat(70) + '\n');

    /* ══════════════ CLEAR BROWSER CACHE & STORAGE ══════════════ */

    await trackedStep('Clear Browser Cache', async () => {
      // Clear all cookies from the browser context
      await page.context().clearCookies();

      // Navigate first so we have an origin to clear storage on
      await page.goto('/', { waitUntil: 'domcontentloaded' });

      // Clear localStorage, sessionStorage, IndexedDB, and caches
      await page.evaluate(async () => {
        // Clear localStorage & sessionStorage
        localStorage.clear();
        sessionStorage.clear();

        // Clear all IndexedDB databases
        if (window.indexedDB && indexedDB.databases) {
          try {
            const dbs = await indexedDB.databases();
            for (const db of dbs) {
              if (db.name) indexedDB.deleteDatabase(db.name);
            }
          } catch { /* indexedDB.databases() not supported */ }
        }

        // Clear Cache Storage (service worker caches)
        if ('caches' in window) {
          try {
            const cacheNames = await caches.keys();
            for (const name of cacheNames) {
              await caches.delete(name);
            }
          } catch { /* cache API not available */ }
        }

        // Unregister all service workers
        if ('serviceWorker' in navigator) {
          try {
            const registrations = await navigator.serviceWorker.getRegistrations();
            for (const reg of registrations) {
              await reg.unregister();
            }
          } catch { /* service worker API not available */ }
        }
      });

      // Clear cookies again after page load (in case the app set new ones)
      await page.context().clearCookies();
      console.log('  Cleared all browser cache, cookies, localStorage, sessionStorage, IndexedDB, and service workers');
    });

    /* ══════════════ LOGIN ══════════════ */

    await trackedStep('Login', async () => {
      // Navigate fresh after clearing all cached state
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      localStorageStart = await captureLocalStorage(page);
      await page.getByRole('link', { name: /login/i }).click();
      await page.getByRole('textbox').first().fill(POSIST_USERNAME);
      await page.getByRole('textbox').nth(1).fill(POSIST_PASSWORD);
      await clickLoginAndRock(page);
    });

    /* ══════════════ INSTANCE SELECTION ══════════════ */

    await trackedStep('Select Instance', async () => {
      await expect(
        page.getByRole('heading', { name: /select instance from list/i }),
      ).toBeVisible({ timeout: TIMEOUTS.LONG });

      await page
        .getByRole('row', { name: /SR2\s+_PX2-/i })
        .locator('text=Select')
        .click();

      await page.waitForLoadState('domcontentloaded');
      await clickLoginAndRock(page);
      await page.waitForURL(/\/billing/i, { timeout: TIMEOUTS.EXTRA_LONG, waitUntil: 'domcontentloaded' });
      await waitForSyncingToComplete(page);
    });

    // Extract session tokens dynamically for API calls (replaces hardcoded JWT)
    let sessionTokens = await extractSessionTokens(page);
    console.log(`🔑 Session tokens extracted: Bearer=${sessionTokens.bearerToken ? 'YES' : 'MISSING'}, ls-headers=${Object.keys(sessionTokens.lsHeaders).length}`);

    /* ══════════════ TAKE AWAY ══════════════ */

    await trackedStep('Select Take Away', async () => {
      await page.getByText(/TAKE AWAY/i).first().click();
      await page.waitForTimeout(1000);
    });

    /* ══════════════ OPEN NEW TAKEAWAY ORDER ══════════════ */

    await trackedStep('Open New Takeaway Order', async () => {
      await clearAllGrowls(page);
      const newOrderBtn = page.locator("//strong[normalize-space()='New']").first();
      await expect(newOrderBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await newOrderBtn.click();
    });

    /* ══════════════ PASSCODE ══════════════ */

    await trackedStep('Enter Passcode', async () => {
      await page.locator('input[type="password"]').fill('212121');
      await page.waitForTimeout(1000);
    });

    /* ══════════════ ADD ITEMS ══════════════ */

    await trackedStep('Add Items to Order', async () => {
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      // Add Roasted Chicken — paginate until found
      const chickenItem = page.locator('p.ng-binding', { hasText: /^Roasted Chicken$/ });
      let chickenFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await chickenItem.first().isVisible({ timeout: 1500 }).catch(() => false)) {
          await chickenItem.first().click();
          chickenFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!chickenFound) throw new Error('Roasted Chicken not found on any page');

      const itemRow = page.locator('tr', { has: page.locator('text=Roasted Chicken') });
      await itemRow.locator('a.btn-success.btn-xs:has(i.fa-plus)').click();
      await itemRow.locator('a.btn-success.btn-xs:has(i.fa-plus)').click();
      await itemRow.locator('a.btn-danger.btn-xs:has(i.fa-minus)').click();

      // Add addon (Mint Chutney)
      await itemRow.locator('a.btn-default.btn-sm:has-text("...")').click();
      await page.getByRole('dialog').locator('a.btn.ng-binding', { hasText: /mint chutney/i }).click();
      await page.getByRole('dialog').getByRole('button', { name: /^Add$/ }).click();

      // Add Noodles → Half Veg Noodles — paginate until found
      const noodlesItem = page.locator('p.ng-binding', { hasText: /^Noodles$/ });
      let noodlesFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await noodlesItem.first().isVisible({ timeout: 1500 }).catch(() => false)) {
          await noodlesItem.first().click();
          noodlesFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!noodlesFound) throw new Error('Noodles not found on any page');

      await page.getByRole('dialog').getByRole('button', { name: /Half Veg Noodles/i }).click();

      const hakkaRow = page.locator('tr', { has: page.locator('text=Half Veg Noodles') });
      await hakkaRow.getByRole('button', { name: /^Edit$/ }).click();

      // Select Variant
      const variantDialog = page.getByRole('dialog').filter({
        has: page.getByRole('heading', { name: /Select Variant for Noodles/i }),
      });
      await expect(variantDialog).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await variantDialog.getByRole('button', { name: /^Full Veg Noodles/ }).click();

      // Search and add Pasta
      await itemSearch.fill('Pasta');
      await itemSearch.press('Enter');
      await page.locator('input[placeholder="Qty"]').last().fill('2');
      await page.getByRole('button', { name: /^Add/i }).click();
    });

    /* ══════════════ CUSTOMER ══════════════ */

    await trackedStep('Add Customer', async () => {
      await page.getByPlaceholder('Customer Name').fill('Sanskar');
      await page.getByPlaceholder('Customer Name').press('Enter');
      await expect(
        page.getByText('Sanskar', { exact: true }).first(),
      ).toBeVisible({ timeout: TIMEOUTS.SHORT });
    });

    /* ══════════════ OFFERS ══════════════ */

    await trackedStep('Apply Offers', async () => {
      await page.waitForTimeout(2000);
      await page.getByRole('button', { name: /^Offers$/ }).click();

      const offerDialog = page.getByRole('dialog');
      await expect(offerDialog).toBeVisible({ timeout: TIMEOUTS.SHORT });

      const offerItem = offerDialog.locator('h2', { hasText: 'TEST' });
      await offerItem.scrollIntoViewIfNeeded();
      await offerItem.click();

      try {
        await expect(page.getByText(/offer applied/i)).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await expect(page.getByText(/offer applied/i)).toBeHidden({ timeout: TIMEOUTS.SHORT });
      } catch {
        console.log('⚠️ Offer toast was too fast to capture, continuing...');
        await page.waitForTimeout(1000);
      }
    });

    /* ══════════════ PRINT & SETTLEMENT (TAKEAWAY — CASH) ══════════════ */

    await trackedStep('Print Bill & Settle (Takeaway Cash)', async () => {
      await captureFrontendTotal('Print Bill & Settle (Takeaway Cash)');

      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible();
      await printBillBtn.click();

      const cashModeBtn = page.getByRole('button', { name: /^Cash$/ });
      await expect(cashModeBtn).toBeVisible();
      await cashModeBtn.click();

      const addCashBtn = page.getByRole('button', { name: /Add Cash Payment/i });
      await expect(addCashBtn).toBeVisible();
      await addCashBtn.click();

      const settleBillBtn = page.getByRole('button', { name: /Settle Bill/i });
      await expect(settleBillBtn).toBeVisible();
      await expect(settleBillBtn).toBeEnabled();
      await settleBillBtn.click();

      await expect(settleBillBtn).toBeHidden({ timeout: TIMEOUTS.SHORT });
    });

    // NOTE: Online order tests temporarily removed (testing server lands orders after 2-3 mins).
    // Will be added back later.

    /* ══════════════ SAFETY NET: ENSURE DEFAULT SETTINGS ══════════════ */

    await trackedStep('Safety Net — Ensure Default Settings (API)', async () => {
      const result = await updateDeploymentSettings(page, [
        { name: 'settle_bill_on_print', selected: true, tabsSelected: true },
        { name: 'print_kot_with_bill', selected: true, tabsSelected: true },
        { name: 'auto_start_new_bill', selected: false, tabsSelected: false },
      ]);

      if (result.success) {
        console.log('\n✅ Default settings ensured via API (status: ' + result.status + ')');
      } else {
        console.log('  ⚠️ Safety net settings call failed:', JSON.stringify(result));
      }
    });

    /* ══════════════ TABLE ORDER ══════════════ */

    let selectedTableName = ''; // Will store the name of the empty table we pick

    await trackedStep('Navigate to Table Tab', async () => {
      await page.waitForTimeout(5000);
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(1000);
      console.log('\n✅ Navigated to Table tab\n');
    });

    await trackedStep('Open Empty Table', async () => {
      await page.waitForTimeout(5000);
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);

      // Find all empty (grey) table tiles
      const emptyTables = page.locator('div.table-main-grey strong.ng-binding');
      const emptyCount = await emptyTables.count();
      expect(emptyCount).toBeGreaterThan(0);

      // Pick the first available empty table and capture its name
      const firstEmpty = emptyTables.first();
      selectedTableName = (await firstEmpty.textContent() || '').trim();
      console.log(`\n  Picking empty table: ${selectedTableName}\n`);

      await firstEmpty.click();

      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('212121');

      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log(`\n✅ Opened Table ${selectedTableName}\n`);
    });

    await trackedStep('Show H/F Items', async () => {
      const showHFBtn = page.locator('text=Show H/F Items').first();
      await expect(showHFBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await showHFBtn.click();
      await page.waitForTimeout(2000);
    });

    await trackedStep('Add Items to Table Order', async () => {
      const itemSearch = page.getByPlaceholder('Search Item...');

      await itemSearch.fill('Roasted Chicken');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  Added Roasted Chicken');

      await itemSearch.fill('Lababdar');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  Added Lababdar');

      await itemSearch.fill('Bacardi');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  Added Bacardi');

      console.log(`\n✅ All items added to Table ${selectedTableName}\n`);
    });

    await trackedStep('Fire Selected Items', async () => {
      const selectAllCheckbox = page.locator('input[ng-click="checkAllItems(holdFireChkbox.checked)"]');
      await expect(selectAllCheckbox).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await selectAllCheckbox.click();
      await page.waitForTimeout(500);

      const fireSelectedBtn = page.locator('a[ng-click="fireSelected()"]');
      await expect(fireSelectedBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await fireSelectedBtn.click();
      await page.waitForTimeout(5000);
      console.log(`\n✅ Items fired (KOT sent) for Table ${selectedTableName}\n`);
    });

    /* ══════════════ RE-OPEN TABLE & SETTLE WITH CARD ══════════════ */

    await trackedStep(`Re-open Table ${selectedTableName}`, async () => {
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(1000);
      await page.waitForTimeout(5000);

      // After KOT firing the table is no longer grey — find it by name across all table tiles
      const tableNameRegex = new RegExp(`^${selectedTableName}$`);
      const tableTile = page.locator('strong.ng-binding', { hasText: tableNameRegex }).first();
      const tableParent = tableTile.locator('xpath=ancestor::div[contains(@class,"table-main")]').first();
      const isLocked = await tableParent.evaluate(
        (el) => el.classList.contains('locked') || el.classList.contains('disabled') || el.hasAttribute('disabled') || getComputedStyle(el).opacity < '1' || getComputedStyle(el).pointerEvents === 'none',
      ).catch(() => false);

      if (isLocked) {
        const unlockBtn = page.locator('a[ng-click="showLockedTables()"]', { hasText: 'Unlock' });
        await expect(unlockBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await unlockBtn.click();
        await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await page.locator('input[type="password"]').fill('212121');
        await page.waitForTimeout(3000);
      }

      await expect(tableTile).toBeVisible({ timeout: TIMEOUTS.LONG });
      await tableTile.click();

      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('212121');

      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log(`\n✅ Re-opened Table ${selectedTableName}\n`);
    });

    await trackedStep('Print Bill & Settle with Card', async () => {
      await captureFrontendTotal('Print Bill & Settle with Card');

      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();

      const cardModeBtn = page.getByRole('button', { name: /^Card$/ });
      await expect(cardModeBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await cardModeBtn.click();

      // Fill card details
      await page.locator('input[name="cc_name_on_card"]').fill('Test User');
      await page.locator('input[name="cc_card_number"]').fill('4111111111111111');

      const addCCPaymentBtn = page.getByRole('button', { name: /Add CC Payment/i });
      await expect(addCCPaymentBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await addCCPaymentBtn.click();

      const settleBillBtn = page.getByRole('button', { name: /Settle Bill/i });
      await expect(settleBillBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await expect(settleBillBtn).toBeEnabled();
      await settleBillBtn.click();

      await expect(settleBillBtn).toBeHidden({ timeout: TIMEOUTS.SHORT });
      console.log(`\n✅ Table ${selectedTableName} settled with Card\n`);
    });

    /* ══════════════ SYNC BILL ══════════════ */

    await trackedStep('Sync Bill', async () => {
      await page.waitForTimeout(3000);
      const syncResp = await page.request.get('http://172.16.19.2:9000/api/synckots/syncbill?domain=172.16.16.92:6789');
      console.log(`\n Sync Bill — Status: ${syncResp.status()}\n`);
    });

    /* ══════════════ FIND BILL & VOID ══════════════ */

    await trackedStep('Navigate to Find Bill', async () => {
      const currentUrl = page.url();
      const findBillUrl = currentUrl.replace(/\/billing.*/, '/findbill');
      await page.goto(findBillUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);
      console.log(`\n✅ Navigated to Find Bill: ${findBillUrl}\n`);
    });

    await trackedStep('Load Bills and Void', async () => {
      const doneBtn = page.locator('a[ng-click="renderBills()"]', { hasText: 'Done' });
      await expect(doneBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await doneBtn.click();
      await page.waitForTimeout(3000);
      console.log('\n✅ Clicked Done — bills loaded\n');

      const voidBtns = page.locator('button[ng-click="preVoidBill(bill)"]');
      const count = await voidBtns.count();
      let clicked = false;
      for (let i = 0; i < count; i++) {
        const btn = voidBtns.nth(i);
        const isDisabled = await btn.isDisabled();
        if (!isDisabled) {
          await btn.scrollIntoViewIfNeeded();
          await btn.click();
          clicked = true;
          console.log(`\n Clicked Void on bill #${i + 1}\n`);
          break;
        }
      }
      if (!clicked) {
        console.log('\n No enabled Void button found, skipping\n');
        return;
      }

      const okBtn = page.locator('button[data-bb-handler="confirm"]', { hasText: 'OK' });
      await expect(okBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await okBtn.click();
      console.log('\n✅ Confirmed Void with OK\n');

      const saveBtn = page.locator('button.btn.btn-success', { hasText: 'Save' });
      await expect(saveBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await saveBtn.click();
      console.log('\n✅ Void Bill saved successfully\n');

      await page.waitForTimeout(3000);
    });

    /* ══════════════ BACK TO BILLING ══════════════ */

    await trackedStep('Return to Billing', async () => {
      const currentUrl = page.url();
      const billingUrl = currentUrl.replace(/\/findbill.*/, '/billing');
      await page.goto(billingUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);
      console.log(`\n✅ Returned to Billing: ${billingUrl}\n`);
    });

    // NOTE: Bulk online orders & cancel tests temporarily removed (testing server lands orders after 2-3 mins).
    // Will be added back later.

    /* ══════════════ TABLE ORDER WITH OFFER & BLENDED PAYMENT ══════════════ */

    let selectedTableName2 = '';

    await trackedStep('Open Empty Table for Offer & Blended Payment', async () => {
      await page.waitForTimeout(3000);
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(5000);
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);

      // Find all empty (grey) table tiles
      const emptyTables = page.locator('div.table-main-grey strong.ng-binding');
      const emptyCount = await emptyTables.count();
      expect(emptyCount).toBeGreaterThan(0);

      // Pick the first available empty table and capture its name
      const firstEmpty = emptyTables.first();
      selectedTableName2 = (await firstEmpty.textContent() || '').trim();
      console.log(`\n  Picking empty table: ${selectedTableName2}\n`);

      await firstEmpty.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('212121');

      // Wait for table to open
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log(`\n✅ Opened Table ${selectedTableName2}\n`);
    });

    await trackedStep('Add Item & Mark Out of Stock', async () => {
      // Click "Red velvet cake" item tile from the left panel
      const redVelvetTile = page.locator('p.ng-binding', { hasText: /Red velvet cake/i }).first();
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await redVelvetTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await redVelvetTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Red velvet cake not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Red velvet cake to order');

      // View Tax breakup by clicking the Tax amount button
      const taxBtn = page.locator('button[ng-click*="taxBreakup"], li:has-text("Tax") button').first();
      if (await taxBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await taxBtn.click();
        await page.waitForTimeout(1500);

        // Close tax dialog — press Escape as a reliable fallback
        await page.keyboard.press('Escape');
        await page.waitForTimeout(500);
        console.log('  Viewed and closed Tax breakup dialog');
      }

      // Right-click on "Red velvet cake" tile to open context menu → mark Out of Stock
      await redVelvetTile.click({ button: 'right' });
      await page.waitForTimeout(500);

      const outOfStockOption = page.locator('text=Out of Stock').first();
      await expect(outOfStockOption).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await outOfStockOption.click();
      await page.waitForTimeout(1000);

      // Verify item is removed from order (growl: "Item is out of stock")
      console.log('\n✅ Marked Red velvet cake as Out of Stock\n');
    });

    await trackedStep('Add Pasta & Apply Express Offer with Discount', async () => {
      // Click "Pasta" item tile from the left panel
      const pastaTile = page.locator('p.ng-binding', { hasText: /^Pasta$/ }).first();
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await pastaTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await pastaTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Pasta not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Pasta to order');

      // Click "Offers" button to open Express Offer modal
      const offersBtn = page.getByRole('button', { name: /^Offers$/ });
      await expect(offersBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await offersBtn.click();
      await page.waitForTimeout(1000);

      // Click "Apply Express Offer" button
      const applyExpressBtn = page.getByRole('button', { name: 'Apply Express Offer', exact: true });
      await expect(applyExpressBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await applyExpressBtn.click();
      await page.waitForTimeout(1000);

      // Enter percentage value for discount (e.g., 20%)
      const percentInput = page.locator('input#discountValue, input[placeholder*="percent"], input[placeholder*="Amount"], input.form-control[ng-model*="value"]').first();
      if (await percentInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await percentInput.fill('20');
        await page.waitForTimeout(500);
        console.log('  Entered 20% discount');
      }

      // Enter comment for discount
      const commentInput = page.locator('textarea, input[ng-model*="comment"], input[placeholder*="comment"], input[placeholder*="Comment"], input[placeholder*="reason"], input[placeholder*="Reason"]').first();
      if (await commentInput.isVisible({ timeout: 2000 }).catch(() => false)) {
        await commentInput.fill('Test discount for automation');
        await page.waitForTimeout(500);
        console.log('  Entered discount comment');
      }

      // Click "Apply Offer" button
      const applyOfferBtn = page.getByRole('button', { name: 'Apply Offer', exact: true });
      await expect(applyOfferBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await applyOfferBtn.click();
      await page.waitForTimeout(1000);

      console.log('\n✅ Added Pasta & applied 20% Express Offer discount\n');
    });

    await trackedStep('Print Bill & Settle with Blended Payment + Tip', async () => {
      await captureFrontendTotal('Print Bill & Settle with Blended Payment + Tip');

      // Click PrintBill
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();
      await page.waitForTimeout(1000);

      // --- Cash portion: use denomination buttons ---
      // Try button role first, fall back to div with text "Cash"
      const cashModeBtn = page.getByRole('button', { name: /^Cash$/ });
      const cashModeBtnDiv = page.locator('div').filter({ hasText: /^Cash$/ }).first();
      if (await cashModeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await cashModeBtn.click();
      } else {
        await expect(cashModeBtnDiv).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await cashModeBtnDiv.click();
      }
      await page.waitForTimeout(500);

      // Click ₹2 denomination button (h3 inside li)
      const denom2 = page.locator('h3.ng-binding').filter({ hasText: /^₹2$/ }).first();
      if (await denom2.isVisible({ timeout: 2000 }).catch(() => false)) {
        await denom2.click();
        await page.waitForTimeout(300);
        console.log('  Clicked ₹2 denomination');
      }

      // Click ₹10 denomination button (li with ng-click="bill.addCash(...)")
      const denom10 = page.locator('li[ng-click*="addCash"] h3.ng-binding').filter({ hasText: /^₹10$/ }).first();
      if (await denom10.isVisible({ timeout: 2000 }).catch(() => false)) {
        await denom10.click();
        await page.waitForTimeout(300);
        console.log('  Clicked ₹10 denomination');
      }

      // Click Back button to return to payment mode selection
      const backBtn = page.locator('button[ng-click="selectPaymentMode()"]');
      await expect(backBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await backBtn.click();
      await page.waitForTimeout(500);
      console.log('  Clicked Back to payment selection');

      // --- Credit Card portion ---
      // Try button role first, fall back to div with text "Card"
      const cardModeBtn = page.getByRole('button', { name: /^Card$/ });
      const cardModeBtnDiv = page.locator('div').filter({ hasText: /^Card$/ }).first();
      if (await cardModeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await cardModeBtn.click();
      } else {
        await expect(cardModeBtnDiv).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await cardModeBtnDiv.click();
      }
      await page.waitForTimeout(1000);

      // Wait for card form to be visible before filling
      const ccCardInput = page.locator('input[name="cc_card_number"]');
      await expect(ccCardInput).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await ccCardInput.fill('67898754');
      await page.waitForTimeout(300);

      // Add CC Payment (remaining amount auto-filled)
      const addCCPaymentBtn = page.getByRole('button', { name: /Add CC Payment/i });
      await expect(addCCPaymentBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await addCCPaymentBtn.click();
      await page.waitForTimeout(500);
      console.log('  Added Card payment for remaining amount');

      // --- Add Tip ---
      const addTipBtn = page.getByRole('button', { name: 'Add Tip', exact: true });
      if (await addTipBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await addTipBtn.click();
        await page.waitForTimeout(500);

        // Enter 10 in the tip input
        const tipInput = page.locator('input#discountValue[ng-model="tipForm.value"]');
        if (await tipInput.isVisible({ timeout: 3000 }).catch(() => false)) {
          await tipInput.fill('10');
          await page.waitForTimeout(300);
        }

        // Apply Tip
        const applyTipBtn = page.getByRole('button', { name: 'Apply Tip', exact: true });
        if (await applyTipBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
          await applyTipBtn.click();
          await page.waitForTimeout(500);
          console.log('  Added 10% tip');
        }
      } else {
        console.log('  Add Tip button not visible — skipping tip');
      }

      // --- Settle Bill ---
      console.log('  Attempting to settle bill...');
      const settleBillBtn = page.getByRole('button', { name: /Settle Bill/i });
      await expect(settleBillBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await expect(settleBillBtn).toBeEnabled();
      await settleBillBtn.click();

      await expect(settleBillBtn).toBeHidden({ timeout: TIMEOUTS.SHORT });
      console.log(`\n✅ Table ${selectedTableName2} settled with Blended Payment (Cash + Card) + 10% Tip\n`);
    });

    /* ══════════════ IN-STOCK: REVOKE OUT OF STOCK ITEM ══════════════ */

    await trackedStep('Mark Red Velvet Cake as In Stock', async () => {
      // Switch to IN-HOUSE tab
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(3000);

      // Unlock tables if needed
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);

      // Pick an empty (grey) table
      const emptyTable = page.locator('div.table-main-grey strong.ng-binding').first();
      await expect(emptyTable).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await emptyTable.click();
      await page.waitForTimeout(1000);

      // Enter passcode if prompted
      const passcodeInput = page.locator('input[type="password"]');
      if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passcodeInput.fill('212121');
        await page.waitForTimeout(2000);
      }

      // Wait for item panel to load
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      // Paginate to find "Red velvet cake" and right-click on it
      const redVelvetTile = page.locator('p.ng-binding').filter({ hasText: /Red velvet cake/i }).first();
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await redVelvetTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await redVelvetTile.click({ button: 'right' });
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Red velvet cake not found on any page');
      await page.waitForTimeout(1000);

      // Click "In Stock" from context menu
      const inStockOption = page.locator('a').filter({ hasText: /^In Stock$/ }).first();
      await expect(inStockOption).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await inStockOption.click();
      await page.waitForTimeout(1000);
      console.log('\n✅ Marked Red velvet cake as In Stock\n');

      // Go back to IN-HOUSE tab view
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(3000);
    });

    /* ══════════════ ADMIN: DISABLE SETTLE BILL ON PRINT ══════════════ */

    await trackedStep('Admin — Disable Settle Bill on Print (API)', async () => {
      const result = await updateDeploymentSettings(page, [
        { name: 'settle_bill_on_print', selected: false, tabsSelected: false },
        { name: 'print_kot_with_bill', selected: false, tabsSelected: false },
        { name: 'auto_start_new_bill', selected: true, tabsSelected: true },
      ]);

      if (result.success) {
        console.log('\n✅ Settings updated via API (status: ' + result.status + ')');
        console.log('  - Disabled "Settle Bill on Print"');
        console.log('  - Disabled "Print kot with bill"');
        console.log('  - Enabled "Auto Start New Bill"\n');
      } else {
        console.log('  ⚠️ API settings update failed:', JSON.stringify(result));
      }

      // Refresh billing page so settings take effect
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);
      console.log('✅ Billing page refreshed after settings change');
    });

    /* ══════════════ TABLE ORDER WITH SPLIT BILL, VOID & CASH SETTLEMENT ══════════════ */

    let splitFlowTableName = ''; // Store the table used for split bill flow

    await trackedStep('Open Table for Split Bill Flow', async () => {
      await page.waitForTimeout(3000);
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(5000);
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);

      // Pick an empty table
      const emptyTables = page.locator('div.table-main-grey strong.ng-binding');
      const emptyCount = await emptyTables.count();
      expect(emptyCount).toBeGreaterThan(0);
      const firstEmpty = emptyTables.first();
      splitFlowTableName = (await firstEmpty.textContent() || '').trim();
      console.log(`\n  Picking empty table: ${splitFlowTableName}\n`);
      await firstEmpty.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('212121');

      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log(`\n✅ Opened Table ${splitFlowTableName} for Split Bill flow\n`);
    });

    await trackedStep('Add Egg & Avo Toast + Variant Item (Great Popcorn Show)', async () => {
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      // Add "Egg & Avo Toast" via tile click
      const eggToastTile = page.locator('p.ng-binding', { hasText: /Egg & Avo Toast/i }).first();
      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await eggToastTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await eggToastTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Egg & Avo Toast not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Egg & Avo Toast');

      // Add "The Great Popcorn Show" — triggers variant selection dialog
      const popcornTile = page.locator('p.ng-binding', { hasText: /The Great Popcorn Show/i }).first();
      itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await popcornTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await popcornTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('The Great Popcorn Show not found on any page');
      await page.waitForTimeout(1500);

      // Select variant: "American Shell POPCORN 750g"
      const variantDialog = page.getByRole('dialog');
      await expect(variantDialog).toBeVisible({ timeout: TIMEOUTS.SHORT });
      const variant = variantDialog.locator('text=American Shell POPCORN 750g').first();
      if (await variant.isVisible({ timeout: 3000 }).catch(() => false)) {
        await variant.click();
        await page.waitForTimeout(1000);
      } else {
        // If specific variant not found, click first available variant
        const firstVariant = variantDialog.locator('li, tr, .variant-item').first();
        await firstVariant.click();
        await page.waitForTimeout(1000);
      }

      console.log('  Added The Great Popcorn Show (American Shell POPCORN 750g variant)');
    });

    await trackedStep('Print Bill (No Auto-Settle)', async () => {
      await captureFrontendTotal('Print Bill (No Auto-Settle)');

      // Click PrintBill — since "Settle Bill on Print" is disabled, it only prints
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();
      await page.waitForTimeout(5000);

      // With settle_bill_on_print disabled, page may not auto-return to table view
      // Navigate back to IN-HOUSE table view
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(3000);

      const tableSearch = page.locator('input[placeholder*="Search By Table"]');
      await expect(tableSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log('\n✅ Bill printed without auto-settle\n');
    });

    await trackedStep('Split Bill by Category', async () => {
      // Ensure we are on IN-HOUSE table view
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);
      await page.waitForTimeout(2000);
      // Right-click on the specific table used in the split flow
      const targetTable = page.locator('strong.ng-binding', { hasText: new RegExp(`^${splitFlowTableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).first();
      await expect(targetTable).toBeVisible({ timeout: TIMEOUTS.SHORT });
      console.log(`  Found table "${splitFlowTableName}", right-clicking...`);
      await targetTable.click({ button: 'right' });
      await page.waitForTimeout(1000);

      // Click "Split Bill" from context menu
      const splitBillOption = page.locator('text=Split Bill').first();
      await expect(splitBillOption).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await splitBillOption.click();
      await page.waitForTimeout(2000);

      // Switch to "Split by Category" tab in the split dialog
      const splitByCategoryTab = page.locator('a:has-text("Split by Category"), li:has-text("Split by Category")').first();
      if (await splitByCategoryTab.isVisible({ timeout: 3000 }).catch(() => false)) {
        await splitByCategoryTab.click();
        await page.waitForTimeout(1000);
      }

      // Click "Split" button
      const splitBtn = page.locator('button:has-text("Split")').first();
      await expect(splitBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await splitBtn.click();
      await page.waitForTimeout(3000);

      console.log('\n✅ Bill split by category\n');
    });

    await trackedStep('Add Item to Split Table & Print', async () => {
      // Open the exact split table -1 (e.g., "3-1")
      const splitTable = page.locator('strong.ng-binding', { hasText: new RegExp(`^${splitFlowTableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-1$`) }).first();
      await expect(splitTable).toBeVisible({ timeout: TIMEOUTS.SHORT });
      console.log(`  Opening split table "${splitFlowTableName}-1"`);
      await splitTable.click();
      await page.waitForTimeout(2000);

      // Enter passcode if prompted
      const passcodeInput = page.locator('input[type="password"]');
      if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passcodeInput.fill('212121');
        await page.waitForTimeout(2000);
      }

      // Wait for item panel
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      // Add "Red velvet cake" via tile click
      const redVelvetTile = page.locator('p.ng-binding', { hasText: /Red velvet cake/i }).first();
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');
      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await redVelvetTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await redVelvetTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Red velvet cake not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Red velvet cake to split table');

      // Click PrintBill
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();
      await page.waitForTimeout(5000);

      // Should return to table view
      const tableSearch = page.locator('input[placeholder*="Search By Table"]');
      await expect(tableSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log('\n✅ Added item to split table and printed bill\n');
    });

    await trackedStep('Void All Items from Split Table -1', async () => {
      // Open the exact split table -1 (e.g., "3-1")
      const splitTable1 = page.locator('strong.ng-binding', { hasText: new RegExp(`^${splitFlowTableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-1$`) }).first();
      await expect(splitTable1).toBeVisible({ timeout: TIMEOUTS.SHORT });
      console.log(`  Opening split table "${splitFlowTableName}-1" to void items`);
      await splitTable1.click();
      await page.waitForTimeout(2000);

      // Enter passcode if prompted
      const passcodeInput = page.locator('input[type="password"]');
      if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passcodeInput.fill('212121');
        await page.waitForTimeout(2000);
      }

      // Wait for order items to load
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      await page.waitForTimeout(2000);

      // Void each item: click red minus → Remove All → comment → Change quantity
      const redMinusBtns = page.locator('a.btn.btn-danger.btn-sm[ng-click*="openChangeKotQuantity"]');
      let voidCount = 0;
      // Keep voiding items until no more red minus buttons remain
      for (let attempt = 0; attempt < 10; attempt++) {
        const btn = redMinusBtns.first();
        if (!(await btn.isVisible({ timeout: 2000 }).catch(() => false))) break;

        // Click the red minus button
        await btn.click();
        await page.waitForTimeout(1500);

        // Enter passcode if prompted after clicking minus button
        const voidPasscode = page.locator('input[type="password"]');
        if (await voidPasscode.isVisible({ timeout: 3000 }).catch(() => false)) {
          await voidPasscode.fill('212121');
          await page.waitForTimeout(2000);
        }

        // Click "Remove All" button in the modal
        const removeAllBtn = page.locator('button[ng-click="removeAll()"]');
        await expect(removeAllBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await removeAllBtn.click();
        await page.waitForTimeout(1000);

        // Enter a comment
        const commentInput = page.locator('textarea, input[ng-model*="comment"], input[placeholder*="comment"], input[placeholder*="Comment"], input[placeholder*="reason"], input[placeholder*="Reason"]').first();
        if (await commentInput.isVisible({ timeout: 2000 }).catch(() => false)) {
          await commentInput.fill('Voiding item for automation test');
          await page.waitForTimeout(500);
        }

        // Click "Change quantity" to confirm
        const changeQtyBtn = page.locator('a[ng-click="changeQty()"]');
        await expect(changeQtyBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await changeQtyBtn.click();
        await page.waitForTimeout(2000);

        voidCount++;
        console.log(`  Voided item #${voidCount} from split table -1`);
      }

      console.log(`\n✅ Voided ${voidCount} item(s) from split table -1\n`);

      // Go back to table view
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(3000);
    });

    await trackedStep('Settle Split Table -2 with Cash', async () => {
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);

      // Open the exact split table -2 (e.g., "3-2")
      const splitTable2 = page.locator('strong.ng-binding', { hasText: new RegExp(`^${splitFlowTableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-2$`) }).first();
      await expect(splitTable2).toBeVisible({ timeout: TIMEOUTS.SHORT });
      console.log(`  Opening split table "${splitFlowTableName}-2" to settle`);
      await splitTable2.click();
      await page.waitForTimeout(2000);

      // Enter passcode if prompted
      const passcodeInput = page.locator('input[type="password"]');
      if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passcodeInput.fill('212121');
        await page.waitForTimeout(2000);
      }

      // Click Settle button
      const settleBtn = page.locator('div:has-text("Settle")').locator('visible=true').first();
      await expect(settleBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await settleBtn.click();
      await page.waitForTimeout(2000);

      // Cash is default — click "Add Cash Payment"
      const addCashBtn = page.getByRole('button', { name: /Add Cash Payment/i });
      await expect(addCashBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await addCashBtn.click();
      await page.waitForTimeout(500);

      // Click "Settle Bill"
      const settleBillBtn = page.getByRole('button', { name: /Settle Bill/i });
      await expect(settleBillBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await settleBillBtn.click();
      await page.waitForTimeout(5000);

      console.log('\n✅ Split table -2 settled with Cash\n');
    });

    /* ══════════════ IN-HOUSE TABLE: PrintKot → PrintBill → Cash Settlement ══════════════ */

    await trackedStep('Open Empty Table for KOT Flow', async () => {
      // Switch to IN-HOUSE
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(3000);

      // Pick an empty (grey) table
      const emptyTables = page.locator('div.table-main-grey strong.ng-binding');
      const emptyCount = await emptyTables.count();
      expect(emptyCount).toBeGreaterThan(0);
      const emptyTable = emptyTables.first();
      const tableName = (await emptyTable.textContent() || '').trim();
      console.log(`\n  Opening empty table: ${tableName}\n`);
      await clearAllGrowls(page);
      await unlockTablesIfNeeded(page);
      await emptyTable.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('212121');
      await page.waitForTimeout(2000);

      // Verify order panel is visible
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log(`\n✅ Table ${tableName} opened\n`);
    });

    await trackedStep('Add Soya Sauce Serve & PrintKot', async () => {
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      // Add "Soya Sauce Serve" — paginate until found
      const soyaTile = page.locator('p.ng-binding', { hasText: /Soya Sauce Serve/i }).first();
      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await soyaTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await soyaTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Soya Sauce Serve not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Soya Sauce Serve');

      // Click PrintKot
      const printKotArea = page.locator('div').filter({ hasText: /^PrintKot$/ }).last();
      await expect(printKotArea).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printKotArea.click();
      await page.waitForTimeout(3000);
      console.log('  KOT printed');
    });

    await trackedStep('PrintBill & Settle Table with Cash', async () => {
      await captureFrontendTotal('PrintBill & Settle Table with Cash');

      // After KOT, the button should now say "PrintBill"
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();
      await page.waitForTimeout(3000);

      // Since "Settle Bill on Print" is disabled, settle dialog should appear
      const cashBtn = page.locator('div').filter({ hasText: /^Cash$/ }).first();
      await expect(cashBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await cashBtn.click();
      await page.waitForTimeout(5000);

      // Verify we're back at table view
      const tableSearch = page.locator('input[placeholder*="Search By Table"]');
      await expect(tableSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      console.log('\n✅ Table settled with Cash after PrintKot + PrintBill\n');
    });

    /* ══════════════ TAKE AWAY: PrintKot → PrintBill → Cash Settlement ══════════════ */

    await trackedStep('Take Away — New Order & Add Item', async () => {
      // Switch to Take Away tab
      await page.getByText(/TAKE AWAY/i).first().click();
      await page.waitForTimeout(2000);

      // Click "New" to start a new Take Away order
      await clearAllGrowls(page);
      const newOrderBtn = page.locator("//strong[normalize-space()='New']").first();
      await expect(newOrderBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await newOrderBtn.click();

      // Enter passcode
      const passcodeInput = page.locator('input[type="password"]');
      if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passcodeInput.fill('212121');
        await page.waitForTimeout(2000);
      }

      // Verify order panel
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      // Add "Soya Sauce Serve"
      const soyaTile = page.locator('p.ng-binding', { hasText: /Soya Sauce Serve/i }).first();
      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await soyaTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await soyaTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Soya Sauce Serve not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Soya Sauce Serve to Take Away order');
    });

    await trackedStep('Take Away — PrintKot, PrintBill & Settle Cash', async () => {
      await captureFrontendTotal('Take Away — PrintKot, PrintBill & Settle Cash');

      // Click PrintKot
      const printKotArea = page.locator('div').filter({ hasText: /^PrintKot$/ }).last();
      await expect(printKotArea).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printKotArea.click();
      await page.waitForTimeout(3000);
      console.log('  KOT printed for Take Away');

      // After KOT, click PrintBill
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();
      await page.waitForTimeout(3000);

      // Settle dialog — select Cash
      const cashBtn = page.locator('div').filter({ hasText: /^Cash$/ }).first();
      await expect(cashBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await cashBtn.click();
      await page.waitForTimeout(5000);

      console.log('\n✅ Take Away order settled with Cash\n');
    });

    /* ══════════════ TAKE AWAY: Qty Change, Void Item & Cash Settlement ══════════════ */

    await trackedStep('Take Away — New Order with Multiple Items', async () => {
      // Start new Take Away order
      await clearAllGrowls(page);
      const newOrderBtn = page.locator("//strong[normalize-space()='New']").first();
      await expect(newOrderBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await newOrderBtn.click();

      // Enter passcode if prompted
      const passcodeInput = page.locator('input[type="password"]');
      if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await passcodeInput.fill('212121');
        await page.waitForTimeout(2000);
      }

      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
      const nextBtn = page.locator('a[ng-click="itemPagination.nextPage()"]');

      // Add "Soya Sauce Serve"
      const soyaTile = page.locator('p.ng-binding', { hasText: /Soya Sauce Serve/i }).first();
      let itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await soyaTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await soyaTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Soya Sauce Serve not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Soya Sauce Serve');

      // Add "Red velvet cake"
      const redVelvetTile = page.locator('p.ng-binding', { hasText: /Red velvet cake/i }).first();
      itemFound = false;
      for (let pg = 0; pg < 10; pg++) {
        if (await redVelvetTile.isVisible({ timeout: 1500 }).catch(() => false)) {
          await redVelvetTile.click();
          itemFound = true;
          break;
        }
        if (await nextBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await nextBtn.click();
          await page.waitForTimeout(500);
        } else break;
      }
      if (!itemFound) throw new Error('Red velvet cake not found on any page');
      await page.waitForTimeout(1000);
      console.log('  Added Red velvet cake');
    });

    await trackedStep('Take Away — Change Item Quantity to 10', async () => {
      // Click on Soya Sauce Serve quantity to open Item Quantity dialog
      const soyaRow = page.locator('tr', { has: page.locator('text=Soya Sauce Serve') });
      const qtyDisplay = soyaRow.locator('a.btn-xs, span.ng-binding', { hasText: /^\d+$/ }).first();
      await qtyDisplay.click();
      await page.waitForTimeout(1000);

      // Item Quantity dialog should appear
      const qtyDialog = page.getByRole('dialog').filter({
        has: page.getByRole('heading', { name: /Item Quantity/i }),
      });
      await expect(qtyDialog).toBeVisible({ timeout: TIMEOUTS.SHORT });

      // Click "+10" to set quantity
      await qtyDialog.getByRole('heading', { name: /\+ 10/i }).click();
      await page.waitForTimeout(500);

      // Click "Apply"
      await qtyDialog.getByRole('button', { name: /Apply/i }).click();
      await page.waitForTimeout(2000);
      console.log('  Changed Soya Sauce Serve quantity to 10');
    });

    await trackedStep('Take Away — PrintKot & Void Red Velvet Cake', async () => {
      // Click PrintKot
      const printKotArea = page.locator('div').filter({ hasText: /^PrintKot$/ }).last();
      await expect(printKotArea).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printKotArea.click();
      await page.waitForTimeout(3000);
      console.log('  KOT printed');

      // Void Red velvet cake — click the "..." menu on its row
      const redVelvetRow = page.locator('tr', { has: page.locator('text=Red velvet cake') }).first();
      const moreBtn = redVelvetRow.locator('a:has-text("...")').last();
      await expect(moreBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await moreBtn.click();
      await page.waitForTimeout(1000);

      // Click "Void" from the item actions
      const voidBtn = page.locator('a, button', { hasText: /void/i }).first();
      if (await voidBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await voidBtn.click();
        await page.waitForTimeout(1000);

        // Handle passcode prompt for void
        const passcodeInput = page.locator('input[type="password"]');
        if (await passcodeInput.isVisible({ timeout: 3000 }).catch(() => false)) {
          await passcodeInput.fill('212121');
          await page.waitForTimeout(2000);
        }
      }
      await page.waitForTimeout(2000);
      console.log('  Voided Red velvet cake');
    });

    await trackedStep('Take Away — PrintBill & Settle Cash', async () => {
      await captureFrontendTotal('Take Away — PrintBill & Settle Cash (qty 10)');

      // Click PrintBill
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();
      await page.waitForTimeout(3000);

      // Settle dialog — select Cash
      const cashBtn = page.locator('div').filter({ hasText: /^Cash$/ }).first();
      await expect(cashBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await cashBtn.click();
      await page.waitForTimeout(5000);

      console.log('\n✅ Take Away (qty 10) settled with Cash\n');
    });

    /* ══════════════ SETTINGS RESTORATION ══════════════ */

    await trackedStep('Admin — Restore All Changed Settings (API)', async () => {
      const result = await updateDeploymentSettings(page, [
        { name: 'settle_bill_on_print', selected: true, tabsSelected: true },
        { name: 'print_kot_with_bill', selected: true, tabsSelected: true },
        { name: 'auto_start_new_bill', selected: false, tabsSelected: false },
      ]);

      if (result.success) {
        console.log('\n✅ Settings restored via API (status: ' + result.status + ')');
        console.log('  - Re-enabled "Settle Bill on Print"');
        console.log('  - Re-enabled "Print kot with bill"');
        console.log('  - Disabled "Auto Start New Bill"\n');
      } else {
        console.log('  ⚠️ API settings restore failed:', result.error || result.status);
      }

      // Refresh billing page so restored settings take effect
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);
      console.log('✅ Billing page refreshed after settings restoration');
    });

    // ── Capture Event Listeners while POS page is still loaded ──
    try {
      eventListenerResults = await page.evaluate(() => {
        const results: Array<{ tag: string; id: string; className: string; listenerCount: number }> = [];
        const allElements = document.querySelectorAll('*');
        for (const el of Array.from(allElements)) {
          let count = 0;
          const attrs = el.attributes;
          for (let i = 0; i < attrs.length; i++) { if (attrs[i].name.startsWith('on')) count++; }
          for (const a of ['ng-click', 'ng-change', 'ng-submit', 'ng-keydown', 'ng-keyup', 'ng-mouseenter', 'ng-mouseleave', 'ng-focus', 'ng-blur']) {
            if (el.hasAttribute(a)) count++;
          }
          if (count > 0) results.push({
            tag: el.tagName.toLowerCase(), id: el.id || '',
            className: (el.className && typeof el.className === 'string') ? el.className.substring(0, 60) : '',
            listenerCount: count,
          });
        }
        return results.sort((a, b) => b.listenerCount - a.listenerCount).slice(0, 50);
      });
      console.log(`  ✅ Captured ${eventListenerResults.length} elements with event listeners`);
    } catch {
      console.log('  ⚠️ Could not audit event listeners (page may have been closed)');
    }

    console.log('\n🤖 All automated flows completed. Generating report...\n');

  } catch (err: any) {
    console.error(`\n❌ Flow error: ${err.message}\n`);
  } finally {

    /* ══════════════ ALWAYS RESTORE SETTINGS ══════════════ */
    try {
      console.log('\n🔧 Restoring default settings in finally block...');
      // Reload page first to ensure it's in a good state for API calls
      await page.goto('http://172.16.16.92:6789', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(3000);
      const restoreResult = await updateDeploymentSettings(page, [
        { name: 'settle_bill_on_print', selected: true, tabsSelected: true },
        { name: 'print_kot_with_bill', selected: true, tabsSelected: true },
        { name: 'auto_start_new_bill', selected: false, tabsSelected: false },
      ]);
      if (restoreResult.success) {
        console.log('✅ Settings restored in finally block (status: ' + restoreResult.status + ')');
      } else {
        console.log('⚠️ Settings restore in finally block failed:', JSON.stringify(restoreResult));
      }
    } catch (restoreErr: any) {
      console.log('⚠️ Settings restore in finally block threw:', restoreErr.message);
    }

    /* ══════════════════════════════════════════════════════════
       REPORT GENERATION (same as manual.spec.ts)
    ══════════════════════════════════════════════════════════ */

    // Capture localStorage end-state & diff
    localStorageEnd = await captureLocalStorage(page).catch(() => ({}));
    const localStorageDiff = diffLocalStorage(localStorageStart, localStorageEnd);

    // Capture IndexedDB (Posist-Data database)
    const indexedDBSnapshot = await captureIndexedDB(page, 'Posist-Data');

    const totalTestDuration = Date.now() - testStartTime;
    const totalRequests = apiTimeline.length;
    const totalFailed = apiTimeline.filter((e) => e.failed).length;
    const totalSuccess = totalRequests - totalFailed;
    const totalSize = apiTimeline.reduce((sum, e) => sum + e.size, 0);
    const allDurations = apiTimeline.map((e) => e.duration);
    const slowCalls = apiTimeline.filter((e) => e.duration >= SLOW_THRESHOLD_MS);
    const avgDuration = allDurations.length > 0
      ? Math.round(allDurations.reduce((a, b) => a + b, 0) / allDurations.length) : 0;
    const throughput = totalTestDuration > 0
      ? (totalRequests / (totalTestDuration / 1000)).toFixed(2) : '0';

    const statusGroups: Record<string, number> = {};
    apiTimeline.forEach((e) => {
      const group = `${Math.floor(e.status / 100)}xx`;
      statusGroups[group] = (statusGroups[group] || 0) + 1;
    });

    const methodGroups: Record<string, number> = {};
    apiTimeline.forEach((e) => {
      methodGroups[e.method] = (methodGroups[e.method] || 0) + 1;
    });

    const histoBuckets = [
      { label: '<100ms', min: 0, max: 100, count: 0 },
      { label: '100-300ms', min: 100, max: 300, count: 0 },
      { label: '300-500ms', min: 300, max: 500, count: 0 },
      { label: '500ms-1s', min: 500, max: 1000, count: 0 },
      { label: '1-2s', min: 1000, max: 2000, count: 0 },
      { label: '2-5s', min: 2000, max: 5000, count: 0 },
      { label: '>5s', min: 5000, max: Infinity, count: 0 },
    ];
    allDurations.forEach((d) => {
      const bucket = histoBuckets.find((b) => d >= b.min && d < b.max);
      if (bucket) bucket.count++;
    });

    const successRate = totalRequests > 0 ? (totalSuccess / totalRequests) * 100 : 100;
    const avgScore = avgDuration < 200 ? 100 : avgDuration < 500 ? 80 : avgDuration < 1000 ? 60 : avgDuration < 2000 ? 40 : 20;
    const slowPenalty = totalRequests > 0 ? Math.min(30, (slowCalls.length / totalRequests) * 100) : 0;
    const healthScore = Math.round(successRate * 0.4 + avgScore * 0.4 + (100 - slowPenalty) * 0.2);
    const healthGrade = healthScore >= 90 ? '🟢 A' : healthScore >= 75 ? '🟡 B' : healthScore >= 60 ? '🟠 C' : healthScore >= 40 ? '🔴 D' : '⛔ F';

    const sortedStats = [...apiStats.entries()]
      .map(([key, stat]) => ({ key, ...stat, avg: stat.totalTime / stat.count }))
      .sort((a, b) => b.avg - a.avg);

    // ── Console Summary ──
    console.log('\n' + '═'.repeat(90));
    console.log('  📊 API PERFORMANCE REPORT — AUTOTASK');
    console.log('═'.repeat(90));
    console.log(`  🏥 Health Score      : ${healthScore}/100 ${healthGrade}`);
    console.log('─'.repeat(90));
    console.log(`  ⏱️  Total Duration    : ${formatDuration(totalTestDuration)}`);
    console.log(`  📡 Total API Calls   : ${totalRequests}`);
    console.log(`  ✅ Successful        : ${totalSuccess} (${totalRequests ? ((totalSuccess / totalRequests) * 100).toFixed(1) : 0}%)`);
    console.log(`  ❌ Failed Calls      : ${totalFailed} (${totalRequests ? ((totalFailed / totalRequests) * 100).toFixed(1) : 0}%)`);
    console.log(`  📦 Total Data        : ${formatBytes(totalSize)}`);
    console.log(`  🚀 Throughput        : ${throughput} req/s`);
    console.log('─'.repeat(90));

    if (allDurations.length > 0) {
      console.log('  ⏱️  LATENCY PERCENTILES:');
      console.log(`     Min : ${formatDuration(Math.min(...allDurations))}  |  Avg : ${formatDuration(avgDuration)}  |  Max : ${formatDuration(Math.max(...allDurations))}`);
      console.log(`     P50 : ${formatDuration(percentile(allDurations, 50))}  |  P90 : ${formatDuration(percentile(allDurations, 90))}  |  P95 : ${formatDuration(percentile(allDurations, 95))}`);
    }
    console.log('═'.repeat(90) + '\n');

    // ── Auth Validation ──
    const uniqueApis = apiTimeline.filter((e, i, arr) =>
      arr.findIndex(a => a.method === e.method && a.path === e.path) === i
    );

    // ── Per-Step Breakdown ──
    const stepMap = new Map<string, { calls: number; totalTime: number; failed: number; redundant: number; durations: number[]; size: number }>();
    for (const e of apiTimeline) {
      const s = stepMap.get(e.stepName) || { calls: 0, totalTime: 0, failed: 0, redundant: 0, durations: [], size: 0 };
      s.calls++; s.totalTime += e.duration; s.durations.push(e.duration); s.size += e.size;
      if (e.failed) s.failed++;
      if (e.isRedundant) s.redundant++;
      stepMap.set(e.stepName, s);
    }
    const stepBreakdown = [...stepMap.entries()].map(([name, s]) => ({
      name, ...s,
      avg: Math.round(s.totalTime / s.calls),
      max: Math.max(...s.durations),
      p95: percentile(s.durations, 95),
    })).sort((a, b) => b.totalTime - a.totalTime);

    // ── Bill Validation ──
    // Source 1: HTTP API calls containing bill data
    const billUpdateCalls = apiTimeline.filter(e =>
      e.method === 'POST' && e.requestPayload && (
        /billUpdate|bill.*update|order.*update|order.*settle|order.*complete|save.*bill|update.*bill/i.test(e.path) ||
        (e.requestPayload.includes('"billData"') || e.requestPayload.includes('"_kots"'))
      )
    );
    // Source 2: capturedBillPayloads (from WebSocket, console, or request-time capture)
    for (const bp of capturedBillPayloads) {
      const alreadyCaptured = billUpdateCalls.some(e => e.requestPayload === bp.payload);
      if (!alreadyCaptured) {
        billUpdateCalls.push({
          method: 'POST', url: '', path: bp.path, status: 200, duration: 0, size: 0,
          requestSize: bp.payload.length, timestamp: bp.timestamp, failed: false,
          resourceType: 'fetch', hasAuth: false, authType: '', stepName: '',
          requestPayload: bp.payload,
        });
      }
    }
    // Source 3: Scan WebSocket messages for bill data
    for (const wm of wsMessages) {
      if (wm.direction !== 'sent' || wm.payload.length < 50) continue;
      try {
        if (!wm.payload.startsWith('42')) continue;
        const parsed = JSON.parse(wm.payload.substring(2));
        if (!Array.isArray(parsed) || parsed.length < 2) continue;
        const data = parsed[1];
        if (typeof data !== 'object' || !data) continue;
        const payload = JSON.stringify(data);
        if (/billData|"_kots"|billNumber|aggregation/i.test(payload)) {
          const alreadyCaptured = billUpdateCalls.some(e => e.requestPayload === payload);
          if (!alreadyCaptured) {
            billUpdateCalls.push({
              method: 'POST', url: wm.url, path: `ws:${parsed[0]}`, status: 200, duration: 0, size: 0,
              requestSize: payload.length, timestamp: wm.timestamp, failed: false,
              resourceType: 'websocket', hasAuth: false, authType: '', stepName: wm.stepName,
              requestPayload: payload,
            });
          }
        }
      } catch { /* not parseable */ }
    }

    interface BillItemCheck { name: string; rate: number; quantity: number; expectedSubtotal: number; actualSubtotal: number; discountAmount: number; addOns: Array<{ name: string; rate: number; qty: number }>; match: boolean; }
    interface BillCalcCheck { label: string; expected: number; actual: number; match: boolean; }
    interface MatchedReceipt { rawText: string; matchedBy: 'invoice' | 'amount'; extractedTotal: number | null; }
    interface ParsedBill { invoiceNo: string; prefix: string; billNumber: number; tab: string; tabType: string; isVoid: boolean; isSettled: boolean; totalBill: number; aggregation: any; printAmount: number | null; items: BillItemCheck[]; calcChecks: BillCalcCheck[]; allMatch: boolean; matchedReceipt: MatchedReceipt | null; source: string; timestamp: string; }

    function cleanReceiptText(raw: string): string { return raw.replace(/<[^>]+>/g, '').replace(/\d+\^/g, ''); }
    function extractReceiptTotal(cleanText: string): number | null {
      const patterns = [
        /(?:net\s*rounded?\s*amount|grand\s*total|total\s*amount|total\s*invoice\s*value)\s*:?\s*₹?\s*(-?[\d,.]+)/i,
        /PAY\s*:?\s*₹?\s*([\d,.]+)/i,
        /(?<!sub\s?)(?<!sub)total\s*:?\s*₹?\s*(-?[\d,.]+)/i,
      ];
      for (const pat of patterns) { const m = cleanText.match(pat); if (m) return parseFloat(m[1].replace(/,/g, '')); }
      return null;
    }

    const receiptPool = [...capturedReceipts];
    const allParsedBills: ParsedBill[] = [];
    for (const call of billUpdateCalls) {
      try {
        const outer = JSON.parse(call.requestPayload!);
        let billData: any = null;
        if (typeof outer.billData === 'string') billData = JSON.parse(outer.billData);
        else if (outer.billData) billData = outer.billData;
        if (!billData) continue;
        const prefix = billData.prefix || '';
        const billNum = outer.billNumber || billData.billNumber || billData.serialNumber || 0;
        const invoiceNo = prefix ? `${prefix}-${billNum}` : `Bill-${billNum}`;
        const agg = billData.aggregation || null;
        let printAmt: number | null = null;
        if (billData.rePrint?.length > 0) printAmt = billData.rePrint[billData.rePrint.length - 1].amount ?? null;

        const itemChecks: BillItemCheck[] = [];
        for (const kot of (billData._kots || [])) {
          for (const item of (kot.items || [])) {
            const rate = item.rate || item.originalRate || 0;
            const qty = item.quantity || 1;
            const expectedSub = rate * qty;
            const actualSub = item.subtotal ?? item.priceQuantity ?? expectedSub;
            itemChecks.push({
              name: item.name || item.displayName || 'Unknown', rate, quantity: qty,
              expectedSubtotal: expectedSub, actualSubtotal: actualSub,
              discountAmount: item.billDiscountAmount || 0,
              addOns: (item.addOns || []).map((a: any) => ({ name: a.name || a.displayName || '?', rate: a.rate || 0, qty: a.quantity || 1 })),
              match: Math.abs(expectedSub - actualSub) < 0.01,
            });
          }
        }

        const calcChecks: BillCalcCheck[] = [];
        if (agg) {
          const itemsTotal = itemChecks.reduce((s, i) => s + i.actualSubtotal, 0);
          const addOnsTotal = itemChecks.reduce((s, i) => s + i.addOns.reduce((a2, ao) => a2 + ao.rate * ao.qty, 0), 0);
          const gross = itemsTotal + addOnsTotal;
          const apiTotal = agg.totalAmount || 0;
          const disc = agg.billDiscount || 0; const tax = agg.totalTax || 0;
          const expectedNet = apiTotal - disc + tax; const ro = agg.roundOff || 0;
          calcChecks.push(
            { label: 'Items Subtotal', expected: gross, actual: apiTotal, match: Math.abs(gross - apiTotal) < 0.01 },
            { label: 'Net Amount', expected: expectedNet, actual: agg.netAmount || 0, match: Math.abs(expectedNet - (agg.netAmount || 0)) < 0.01 },
            { label: 'Net Rounded', expected: expectedNet + ro, actual: agg.netRoundedAmount || 0, match: Math.abs(expectedNet + ro - (agg.netRoundedAmount || 0)) < 0.01 },
          );
        }

        // ── Match receipt to bill (raw text search — template-agnostic) ──
        let matchedReceipt: MatchedReceipt | null = null;
        let matchedReceiptIdx = -1;
        const invoicePatterns: string[] = [];
        if (prefix && billNum) {
          invoicePatterns.push(`${prefix}-${billNum}`, `${prefix} ${billNum}`, `${prefix}${billNum}`);
        }
        for (let ri = 0; ri < receiptPool.length; ri++) {
          const clean = cleanReceiptText(receiptPool[ri]);
          for (const pat of invoicePatterns) {
            if (clean.includes(pat)) {
              matchedReceipt = { rawText: receiptPool[ri], matchedBy: 'invoice', extractedTotal: extractReceiptTotal(clean) };
              matchedReceiptIdx = ri; break;
            }
          }
          if (matchedReceipt) break;
        }
        if (!matchedReceipt && agg) {
          const netRounded = agg.netRoundedAmount || 0;
          if (netRounded > 0) {
            for (let ri = 0; ri < receiptPool.length; ri++) {
              const clean = cleanReceiptText(receiptPool[ri]);
              const receiptTotal = extractReceiptTotal(clean);
              if (receiptTotal !== null && Math.abs(receiptTotal - netRounded) < 0.01) {
                matchedReceipt = { rawText: receiptPool[ri], matchedBy: 'amount', extractedTotal: receiptTotal };
                matchedReceiptIdx = ri; break;
              }
            }
          }
        }
        if (matchedReceiptIdx >= 0) receiptPool.splice(matchedReceiptIdx, 1);
        if (matchedReceipt && matchedReceipt.extractedTotal !== null && agg) {
          calcChecks.push({ label: '🧾 Receipt Total vs API netRounded', expected: agg.netRoundedAmount || 0, actual: matchedReceipt.extractedTotal, match: Math.abs((agg.netRoundedAmount || 0) - matchedReceipt.extractedTotal) < 0.01 });
        }

        allParsedBills.push({
          invoiceNo, prefix, billNumber: billNum, tab: billData.tab || '', tabType: billData.tabType || '',
          isVoid: billData.isVoid || outer.isVoid || false, isSettled: billData.isSettled || outer.isSettled || false,
          totalBill: outer.totalBill ?? agg?.netRoundedAmount ?? 0, aggregation: agg, printAmount: printAmt,
          items: itemChecks, calcChecks, allMatch: calcChecks.every(c => c.match) && itemChecks.every(i => i.match),
          matchedReceipt, source: 'API', timestamp: call.timestamp ? formatDuration(call.timestamp) : '',
        });
      } catch { /* skip */ }
    }

    const totalBills = allParsedBills.length;
    const passedBills = allParsedBills.filter(b => b.allMatch).length;
    const failedBills = totalBills - passedBills;

    // ── Auth Validation: replay each unique endpoint without auth ──
    console.log('═'.repeat(90));
    console.log('  🔐 FRONTEND vs BACKEND AUTH VALIDATION');
    console.log('═'.repeat(90));

    const baseUrl = 'http://172.16.16.92:6789';
    const seenEndpoints = new Set<string>();
    const uniqueApisForAuth: typeof apiTimeline = [];
    const skipPatterns = [
      /\/favicon/i, /\/assets\//i, /\.js$/i, /\.css$/i, /\.png$/i, /\.svg$/i, /\.woff/i,
      /chat360/i, /google/i, /fonts\./i, /analytics/i,
    ];
    for (const entry of apiTimeline) {
      const key = `${entry.method} ${entry.path}`;
      if (seenEndpoints.has(key)) continue;
      if (skipPatterns.some((p) => p.test(entry.path) || p.test(entry.url))) continue;
      seenEndpoints.add(key);
      uniqueApisForAuth.push(entry);
    }
    console.log(`  Found ${uniqueApisForAuth.length} unique API endpoints to validate\n`);

    for (const api of uniqueApisForAuth) {
      try {
        const targetUrl = api.url.startsWith('http') ? api.url : `${baseUrl}${api.path}`;
        const backendStart = Date.now();
        const noAuthResponse = await apiRequest.fetch(targetUrl, {
          method: api.method,
          headers: { 'Content-Type': 'application/json' },
          timeout: 10000,
        });
        const backendDuration = Date.now() - backendStart;
        const backendStatus = noAuthResponse.status();
        const isVulnerable = backendStatus >= 200 && backendStatus < 300 && api.hasAuth;
        const validation: AuthValidation = {
          method: api.method, path: api.path, url: api.url,
          frontendHasAuth: api.hasAuth, frontendAuthType: api.authType,
          frontendStatus: api.status, backendNoAuthStatus: backendStatus,
          backendNoAuthDuration: backendDuration, isVulnerable,
        };
        authValidations.push(validation);
        const frontendIcon = api.hasAuth ? '🔒' : '🔓';
        const backendIcon = isVulnerable ? '⚠️  VULNERABLE' : '✅ Protected';
        console.log(`  ${api.method.padEnd(5)} ${api.path.substring(0, 55).padEnd(56)} ${frontendIcon} FE:${api.authType.padEnd(7)} → BE:${backendStatus} ${backendIcon}`);
      } catch (err: any) {
        authValidations.push({
          method: api.method, path: api.path, url: api.url,
          frontendHasAuth: api.hasAuth, frontendAuthType: api.authType,
          frontendStatus: api.status, backendNoAuthStatus: null,
          backendNoAuthDuration: 0, isVulnerable: false, error: err.message?.substring(0, 100),
        });
        console.log(`  ${api.method.padEnd(5)} ${api.path.substring(0, 55).padEnd(56)} ❓ Error: ${err.message?.substring(0, 60)}`);
      }
    }
    console.log('\n' + '═'.repeat(90) + '\n');

    // ── KOT Validation (Normal KOT vs Master KOT) ──
    interface ParsedKot {
      type: 'KOT' | 'MASTER-KOT'; brandName: string; orderType: string;
      tableNo: string; billNumber: string; steward: string; date: string;
      kotNumber: string; kitchen: string;
      items: Array<{ name: string; qty: number }>; rawText: string;
    }

    function parseKotText(text: string, type: 'KOT' | 'MASTER-KOT'): ParsedKot {
      const clean = text.replace(/<[^>]+>/g, '').replace(/\d+\^/g, '');
      const extractStr = (labels: string[]): string => {
        for (const label of labels) {
          const m = clean.match(new RegExp(label + '\\s*:?\\s*(.+)', 'i'));
          if (m) return m[1].trim();
        }
        return '';
      };
      const items: Array<{ name: string; qty: number }> = [];
      const lines = clean.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
      let inItems = false;
      for (const line of lines) {
        if (/Qty\s+Item/i.test(line)) { inItems = true; continue; }
        if (inItems && /^-{3,}$/.test(line)) { inItems = false; continue; }
        if (inItems && !/total\s*qty/i.test(line)) {
          const itemMatch = line.match(/^\s*(\d+)\s+\*?\s*(.+?)\s*$/);
          if (itemMatch) items.push({ name: itemMatch[2].trim(), qty: parseInt(itemMatch[1]) });
        }
      }
      let kitchen = '';
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i].trim();
        if (l && !l.startsWith('-') && !l.startsWith('=') && l.length > 2 && !/total/i.test(l)) { kitchen = l; break; }
      }
      return {
        type, brandName: lines[0] || '', orderType: extractStr(['Type']),
        tableNo: extractStr(['T No', 'Table']), billNumber: extractStr(['Bill Number', 'Bill No']),
        steward: extractStr(['Steward']), date: extractStr(['Date']),
        kotNumber: extractStr(['Kot Number', 'Kot No']), kitchen, items, rawText: text,
      };
    }

    const allParsedKots: ParsedKot[] = capturedKots.map(t => parseKotText(t, 'KOT'));
    const allParsedMasterKots: ParsedKot[] = capturedMasterKots.map(t => parseKotText(t, 'MASTER-KOT'));
    const totalKots = allParsedKots.length;
    const totalMasterKots = allParsedMasterKots.length;

    interface KotValidationGroup {
      billNumber: string; kots: ParsedKot[]; masterKot: ParsedKot | null;
      kotItems: Map<string, number>; masterItems: Map<string, number>;
      itemsMatch: boolean; mismatches: string[];
    }

    const kotGroupMap = new Map<string, KotValidationGroup>();
    for (const kot of [...allParsedKots, ...allParsedMasterKots]) {
      const bn = kot.billNumber || 'unknown';
      if (!kotGroupMap.has(bn)) {
        kotGroupMap.set(bn, { billNumber: bn, kots: [], masterKot: null, kotItems: new Map(), masterItems: new Map(), itemsMatch: true, mismatches: [] });
      }
      const group = kotGroupMap.get(bn)!;
      if (kot.type === 'MASTER-KOT') {
        group.masterKot = kot;
        for (const item of kot.items) group.masterItems.set(item.name, (group.masterItems.get(item.name) || 0) + item.qty);
      } else {
        group.kots.push(kot);
        for (const item of kot.items) group.kotItems.set(item.name, (group.kotItems.get(item.name) || 0) + item.qty);
      }
    }
    for (const [, group] of kotGroupMap) {
      if (!group.masterKot || group.kots.length === 0) continue;
      const allItemNames = new Set([...group.kotItems.keys(), ...group.masterItems.keys()]);
      for (const name of allItemNames) {
        const kotQty = group.kotItems.get(name) || 0;
        const masterQty = group.masterItems.get(name) || 0;
        if (kotQty !== masterQty) {
          group.itemsMatch = false;
          group.mismatches.push(`${name}: KOT(${kotQty}) vs Master(${masterQty})`);
        }
      }
    }
    const kotGroups = [...kotGroupMap.values()];
    const kotGroupsPassed = kotGroups.filter(g => g.itemsMatch).length;
    const kotGroupsFailed = kotGroups.filter(g => !g.itemsMatch).length;
    const totalKotPrints = totalKots + totalMasterKots;

    // ── Event Listener Audit (captured earlier while POS page was loaded) ──
    const totalListeners = eventListenerResults.reduce((s, r) => s + r.listenerCount, 0);
    const heavyListeners = eventListenerResults.filter(r => r.listenerCount >= 3);

    // ── Generate Trends ──
    const reportDir = path.join(process.cwd(), 'test-results');
    if (!fs.existsSync(reportDir)) fs.mkdirSync(reportDir, { recursive: true });

    const redundantCalls = apiTimeline.filter(e => e.isRedundant);

    const currentTrendEntry = buildTrendEntry({
      healthScore, avgDuration, allDurations,
      totalRequests, totalFailed, slowCallCount: slowCalls.length,
      totalSize, testDurationMs: totalTestDuration,
      jsErrorCount: jsErrors.length, consoleErrorCount: consoleErrors.length,
      networkFailureCount: networkFailures.length, redundantCallCount: redundantCalls.length,
      billsPassed: passedBills, billsFailed: failedBills,
      authVulnerabilities: authValidations.filter(v => v.isVulnerable).length,
      previousTrend: undefined,
    });

    const { previous: previousTrend, updated: trendHistory } = loadAndUpdateTrend(trendFilePath, currentTrendEntry);

    const currentTrend = buildTrendEntry({
      healthScore, avgDuration, allDurations,
      totalRequests, totalFailed, slowCallCount: slowCalls.length,
      totalSize, testDurationMs: totalTestDuration,
      jsErrorCount: jsErrors.length, consoleErrorCount: consoleErrors.length,
      networkFailureCount: networkFailures.length, redundantCallCount: redundantCalls.length,
      billsPassed: passedBills, billsFailed: failedBills,
      authVulnerabilities: authValidations.filter(v => v.isVulnerable).length,
      previousTrend,
    });

    const regressionBannerHtml = buildRegressionBanner(currentTrend);
    const sparklineHtml = buildTrendSparkline(trendHistory);

    // ── Build HTML rows ──
    const circumference = 2 * Math.PI * 40;
    const scoreColor = healthScore >= 90 ? '#4ade80' : healthScore >= 75 ? '#38bdf8' : healthScore >= 60 ? '#fbbf24' : healthScore >= 40 ? '#fb923c' : '#f87171';
    const strokeDash = (healthScore / 100) * circumference;

    const statsRows = sortedStats.map((stat) => {
      const avg = Math.round(stat.avg);
      const min = Math.min(...stat.durations); const max = Math.max(...stat.durations);
      const p50 = percentile(stat.durations, 50); const p90 = percentile(stat.durations, 90); const p95 = percentile(stat.durations, 95);
      const rowClass = stat.failures > 0 ? 'failed-row' : avg >= SLOW_THRESHOLD_MS ? 'slow-row' : '';
      return `<tr class="${rowClass}"><td>${stat.method}</td><td class="path-cell" title="${stat.path}">${stat.path}</td>
        <td>${stat.count}${stat.redundantCount > 0 ? ` <span style="color:#f87171;font-size:10px">(${stat.redundantCount} dupes)</span>` : ''}</td>
        <td>${formatDuration(avg)}</td><td>${formatDuration(min)}</td><td>${formatDuration(max)}</td>
        <td>${formatDuration(p50)}</td><td>${formatDuration(p90)}</td><td>${formatDuration(p95)}</td>
        <td>${formatBytes(stat.totalSize)}</td><td>${stat.failures}</td><td>${grade(avg)}</td></tr>`;
    }).join('\n');

    const timelineRows = apiTimeline.map((e) => {
      const rowClass = e.failed ? 'failed-row' : e.duration >= SLOW_THRESHOLD_MS ? 'slow-row' : '';
      return `<tr class="${rowClass}"><td>${formatDuration(e.timestamp)}</td>
        <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
        <td class="path-cell" title="${e.url}">${e.path}</td>
        <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
        <td>${formatDuration(e.duration)}</td><td>${formatBytes(e.size)}</td>
        <td style="color:#64748b;font-size:11px">${e.stepName}</td></tr>`;
    }).join('\n');

    const topSlowRows = [...apiTimeline].sort((a, b) => b.duration - a.duration).slice(0, 20).map((e) =>
      `<tr><td class="mono">${formatDuration(e.duration)}</td>
        <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
        <td class="path-cell" title="${e.url}">${e.path}</td>
        <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
        <td>${formatBytes(e.size)}</td><td class="mono">${formatDuration(e.timestamp)}</td></tr>`
    ).join('\n');

    const failedCallsRows = apiTimeline.filter(e => e.failed).slice(0, 25).map((e, idx) =>
      `<tr class="failed-row" style="cursor:pointer" onclick="document.getElementById('fd-${idx}').classList.toggle('active')">
        <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
        <td class="path-cell" title="${e.url}">${e.path}</td>
        <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
        <td class="mono">${formatDuration(e.duration)}</td><td>${formatBytes(e.size)}</td>
        <td><span style="font-size:10px;text-decoration:underline">View Payload</span></td></tr>
      <tr id="fd-${idx}" class="sub-content" style="background:#0f172a">
        <td colspan="6" style="padding:15px">
          <div style="display:flex;gap:20px">
            <div style="flex:1"><div style="color:#64748b;font-size:10px;margin-bottom:4px">REQUEST</div>
              <div style="background:#1e293b;padding:8px;border-radius:4px;font-family:monospace;white-space:pre-wrap;color:#a5b4fc;max-height:150px;overflow-y:auto">${e.requestPayload ? e.requestPayload.replace(/</g, '&lt;') : 'No Payload'}</div></div>
            <div style="flex:1"><div style="color:#64748b;font-size:10px;margin-bottom:4px">RESPONSE</div>
              <div style="background:#1e293b;padding:8px;border-radius:4px;font-family:monospace;white-space:pre-wrap;color:#fca5a5;max-height:150px;overflow-y:auto">${e.responsePayload ? e.responsePayload.replace(/</g, '&lt;') : 'No Body'}</div></div>
          </div>
        </td></tr>`
    ).join('\n');

    const redundantRowsHtml = redundantCalls.map((e) =>
      `<tr><td>${e.stepName}</td><td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
        <td class="path-cell" title="${e.url}">${e.path}</td>
        <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
        <td class="mono">${formatDuration(e.duration)}</td>
        <td><span style="color:#fbbf24">♻️ Duplicate</span></td></tr>`
    ).join('\n');

    const stepBreakdownRows = stepBreakdown.map((s) => {
      const icon = s.failed > 0 ? '🔴' : s.avg > 1000 ? '🟠' : '🟢';
      return `<tr><td>${icon} ${s.name}</td><td class="mono">${s.calls}</td>
        <td class="mono">${formatDuration(s.avg)}</td><td class="mono">${formatDuration(s.p95)}</td>
        <td class="mono">${formatDuration(s.max)}</td><td class="mono">${formatDuration(s.totalTime)}</td>
        <td>${formatBytes(s.size)}</td><td class="mono">${s.failed}</td>
        <td class="mono" style="color:${s.redundant > 0 ? '#fbbf24' : '#4ade80'}">${s.redundant}</td>
        <td>${grade(s.avg)}</td></tr>`;
    }).join('\n');

    // ── Auth Validation Computation ──
    const totalValidated = authValidations.length;
    const withAuth = authValidations.filter(v => v.frontendHasAuth).length;
    const withoutAuth = authValidations.filter(v => !v.frontendHasAuth).length;
    const vulnerable = authValidations.filter(v => v.isVulnerable);
    const protectedApis = authValidations.filter(v => v.frontendHasAuth && !v.isVulnerable && v.backendNoAuthStatus !== null);
    const errored = authValidations.filter(v => v.backendNoAuthStatus === null);
    const authSecurityScore = totalValidated > 0 ? Math.round(((totalValidated - vulnerable.length) / totalValidated) * 100) : 100;
    const authScoreColor = authSecurityScore >= 90 ? '#4ade80' : authSecurityScore >= 70 ? '#fbbf24' : '#f87171';

    const authValidationRows = authValidations.map((v) => {
      const feAuthBadge = v.frontendHasAuth ? `<span class="auth-badge auth-yes">🔒 ${v.frontendAuthType}</span>` : `<span class="auth-badge auth-no">🔓 None</span>`;
      const beStatusBadge = v.backendNoAuthStatus !== null ? `<span class="status-badge status-${Math.floor(v.backendNoAuthStatus / 100)}xx">${v.backendNoAuthStatus}</span>` : `<span class="auth-badge auth-error">Error</span>`;
      const verdictBadge = v.error ? `<span class="auth-badge auth-error">❓ Error</span>` : v.isVulnerable ? `<span class="auth-badge auth-vulnerable">⚠️ VULNERABLE</span>` : !v.frontendHasAuth ? `<span class="auth-badge auth-public">🌐 Public</span>` : `<span class="auth-badge auth-protected">✅ Protected</span>`;
      const rowClass = v.isVulnerable ? 'vulnerable-row' : v.error ? 'failed-row' : '';
      return `<tr class="${rowClass}">
        <td><span class="method-badge method-${v.method.toLowerCase()}">${v.method}</span></td>
        <td class="path-cell" title="${v.url}">${v.path}</td>
        <td>${feAuthBadge}</td>
        <td><span class="status-badge status-${Math.floor(v.frontendStatus / 100)}xx">${v.frontendStatus}</span></td>
        <td>${beStatusBadge}</td>
        <td class="mono">${v.backendNoAuthDuration ? formatDuration(v.backendNoAuthDuration) : '—'}</td>
        <td>${verdictBadge}</td></tr>`;
    }).join('\n');

    // ── Security Headers Rows ──
    const securityRowsHtml = uniqueApisForAuth.map((api) => {
      const sh = api.securityHeaders || {};
      const hsts = sh['strict-transport-security'] ? '<span class="status-accepted">✅ Yes</span>' : '<span class="status-cancelled">❌ No</span>';
      const csp = sh['content-security-policy'] ? '<span class="status-accepted">✅ Yes</span>' : '<span class="status-cancelled">❌ No</span>';
      const xfo = sh['x-frame-options'] ? '<span class="status-accepted">✅ Yes</span>' : '<span class="status-cancelled">❌ No</span>';
      const xcto = sh['x-content-type-options'] ? '<span class="status-accepted">✅ Yes</span>' : '<span class="status-cancelled">❌ No</span>';
      let passCount = 0;
      if (sh['strict-transport-security']) passCount++;
      if (sh['content-security-policy']) passCount++;
      if (sh['x-frame-options']) passCount++;
      if (sh['x-content-type-options']) passCount++;
      const scoreClass = passCount === 4 ? 'status-accepted' : passCount > 0 ? 'status-pending' : 'status-cancelled';
      return `<tr><td><span class="method-badge method-${api.method.toLowerCase()}">${api.method}</span></td>
        <td class="path-cell" title="${api.url}">${api.path}</td>
        <td>${hsts}</td><td>${csp}</td><td>${xfo}</td><td>${xcto}</td>
        <td><span class="order-status ${scoreClass}">${passCount}/4</span></td></tr>`;
    }).join('\n');

    // ── Event Listener Rows ──
    const eventListenerRows = eventListenerResults.map((r) => {
      return `<tr class="${r.listenerCount >= 3 ? 'slow-row' : ''}">
        <td class="mono">${r.tag}</td><td class="mono">${r.id || '—'}</td>
        <td class="path-cell">${r.className || '—'}</td>
        <td style="font-weight:700;color:${r.listenerCount >= 3 ? '#fbbf24' : '#4ade80'}">${r.listenerCount}</td></tr>`;
    }).join('\n');

    // ── Bill Validation HTML ──
    let htmlDiscrepancyContent = '';
    if (totalBills > 0) {
      const overallMatch = failedBills === 0 && totalBills > 0;
      const bgClr = overallMatch ? 'rgba(74,222,128,0.1)' : 'rgba(248,113,113,0.1)';
      const brdClr = overallMatch ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)';
      const billCardsHtml = allParsedBills.map((bill) => {
        const icon = bill.allMatch ? '✅' : '❌';
        const voidTag = bill.isVoid ? '<span class="auth-badge auth-vulnerable">VOID</span>' : '';
        const settleTag = bill.isSettled ? '<span class="auth-badge auth-protected">SETTLED</span>' : '';
        const receiptTag = bill.matchedReceipt ? '<span class="auth-badge auth-yes">🧾 Receipt</span>' : '<span class="auth-badge auth-no">No Receipt</span>';
        const borderCol = bill.allMatch ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)';
        const bgCard = bill.allMatch ? 'rgba(74,222,128,0.04)' : 'rgba(248,113,113,0.04)';
        const itemRows = bill.items.map(item => {
          const aoHtml = item.addOns.map(ao => `<div style="padding-left:20px;font-size:10px;color:#94a3b8">└─ ${ao.name} (₹${ao.rate}×${ao.qty})</div>`).join('');
          return `<tr class="${!item.match ? 'failed-row' : ''}">
            <td>${item.name}${aoHtml ? '<br>' + aoHtml : ''}</td>
            <td class="mono">${item.rate}</td><td class="mono">${item.quantity}</td>
            <td class="mono">${item.expectedSubtotal}</td><td class="mono">${item.actualSubtotal}</td>
            <td class="mono">${item.discountAmount}</td>
            <td>${item.match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171">❌</span>'}</td></tr>`;
        }).join('');
        const calcRows = bill.calcChecks.map(c => `<tr class="${!c.match ? 'failed-row' : ''}">
          <td>${c.label}</td><td class="mono" style="font-weight:600">${c.expected}</td>
          <td class="mono" style="font-weight:600">${c.actual}</td>
          <td>${c.match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171;font-weight:700">❌</span>'}</td></tr>`).join('');
        return `
          <div style="border:1px solid ${borderCol};border-radius:12px;margin-bottom:14px;background:${bgCard};overflow:hidden">
            <div style="padding:14px 18px;cursor:pointer;display:flex;justify-content:space-between;align-items:center" onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none'">
              <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
                <span style="font-size:16px">${icon}</span>
                <span style="font-weight:700;color:#f8fafc;font-size:14px">${bill.invoiceNo}</span>
                <span style="color:#64748b;font-size:12px">${bill.tabType}</span>
                ${voidTag} ${settleTag} ${receiptTag}
              </div>
              <div style="display:flex;gap:16px;align-items:center">
                <span style="font-family:'JetBrains Mono',monospace;font-size:16px;font-weight:700;color:${bill.allMatch ? '#4ade80' : '#f87171'}">₹${bill.totalBill}</span>
                <span style="color:#64748b;font-size:11px">${bill.items.length} items</span>
                <span style="color:#475569;font-size:16px">▼</span>
              </div>
            </div>
            <div style="display:none;padding:0 18px 18px;border-top:1px solid ${borderCol}">
              <div style="margin-top:12px">
                <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">📦 Item Verification</h4>
                <div class="table-wrapper"><table>
                  <thead><tr><th>Item</th><th>Rate</th><th>Qty</th><th>Expected</th><th>Actual</th><th>Disc</th><th></th></tr></thead>
                  <tbody>${itemRows}</tbody>
                </table></div>
              </div>
              <div style="margin-top:12px">
                <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">⚙️ Calculation Pipeline</h4>
                <div class="table-wrapper"><table>
                  <thead><tr><th>Step</th><th>Expected</th><th>Actual</th><th></th></tr></thead>
                  <tbody>${calcRows}</tbody>
                </table></div>
              </div>
              ${bill.matchedReceipt ? (() => {
                const r = bill.matchedReceipt!;
                const netRounded = bill.aggregation?.netRoundedAmount ?? 0;
                const totalMatch = r.extractedTotal !== null && Math.abs(netRounded - r.extractedTotal) < 0.01;
                const totalColor = r.extractedTotal !== null ? (totalMatch ? '#4ade80' : '#f87171') : '#94a3b8';
                return `<div style="margin-top:12px">
                  <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">🧾 Bill Receipt (matched by ${r.matchedBy === 'invoice' ? 'invoice number' : 'total amount'})</h4>
                  <div style="display:flex;gap:12px;margin-bottom:10px;flex-wrap:wrap">
                    <div style="background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.2);border-radius:6px;padding:6px 12px;font-size:11px;color:#7dd3fc">API Net Rounded: <strong>₹${netRounded}</strong></div>
                    ${r.extractedTotal !== null ? `<div style="background:rgba(${totalMatch ? '74,222,128' : '248,113,113'},0.08);border:1px solid rgba(${totalMatch ? '74,222,128' : '248,113,113'},0.2);border-radius:6px;padding:6px 12px;font-size:11px;color:${totalColor}">Receipt Total: <strong>₹${r.extractedTotal}</strong> ${totalMatch ? '✅' : '❌'}</div>` : ''}
                  </div>
                  <pre style="background:rgba(15,23,42,0.8);border:1px solid rgba(30,58,95,0.4);border-radius:8px;padding:14px;font-size:11px;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;max-height:400px;overflow-y:auto;font-family:'JetBrains Mono',Consolas,monospace">${r.rawText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
                </div>`;
              })() : ''}
            </div>
          </div>`;
      }).join('\n');
      htmlDiscrepancyContent = `
        <div id="tab-discrepancy" class="tab-content">
          <div style="background:${bgClr};border:1px solid ${brdClr};border-radius:12px;padding:20px;margin-bottom:18px">
            <h3 style="margin-bottom:12px;font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#f8fafc">🧾 Deep Bill Validation</h3>
            <div class="ol-cards">
              <div class="ol-card"><div class="ol-val blue">${totalBills}</div><div class="ol-lbl">Bills Found</div></div>
              <div class="ol-card"><div class="ol-val green">${passedBills}</div><div class="ol-lbl">Passed</div></div>
              <div class="ol-card"><div class="ol-val ${failedBills > 0 ? 'red' : 'green'}">${failedBills}</div><div class="ol-lbl">Failed</div></div>
              <div class="ol-card"><div class="ol-val blue">${capturedReceipts.length}</div><div class="ol-lbl">Receipts</div></div>
            </div>
            ${failedBills > 0 ? '<div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:8px;padding:10px 14px;color:#fca5a5;font-size:12px;margin-top:10px"><strong>⚠️ ' + failedBills + ' bill(s)</strong> have calculation mismatches.</div>' : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:8px;padding:10px 14px;color:#86efac;font-size:12px;margin-top:10px"><strong>✅ All bills match!</strong></div>'}
          </div>
          <div style="font-size:11px;color:#475569;margin-bottom:12px">Click any bill to expand ▼</div>
          ${billCardsHtml}
        </div>`;
    }

    // ── KOT Validation HTML ──
    let htmlKotContent = '';
    {
      const kotCardsHtml = kotGroups.map((group) => {
        const icon = group.itemsMatch ? '✅' : '❌';
        const borderCol = group.itemsMatch ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)';
        const bgCard = group.itemsMatch ? 'rgba(74,222,128,0.04)' : 'rgba(248,113,113,0.04)';
        const masterBadge = group.masterKot ? '<span class="auth-badge auth-yes">📋 Master KOT</span>' : '<span class="auth-badge auth-no">⚠️ No Master</span>';
        const allItems = new Set([...group.kotItems.keys(), ...group.masterItems.keys()]);
        const compRows = [...allItems].map(name => {
          const kq = group.kotItems.get(name) || 0;
          const mq = group.masterItems.get(name) || 0;
          const match = kq === mq;
          return `<tr class="${!match ? 'failed-row' : ''}">
            <td>${name}</td><td class="mono" style="font-weight:600">${kq}</td>
            <td class="mono" style="font-weight:600">${mq}</td>
            <td>${match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171;font-weight:700">❌</span>'}</td></tr>`;
        }).join('');
        const kotdetails = group.kots.map((kot, ki) => `
          <div style="background:rgba(15,23,42,0.6);border:1px solid rgba(30,58,95,0.4);border-radius:8px;padding:10px 14px;margin-top:8px">
            <div style="font-size:11px;color:#94a3b8;margin-bottom:6px"><strong>KOT #${kot.kotNumber || (ki + 1)}</strong> — ${kot.kitchen || 'Unknown Kitchen'} — ${kot.date}</div>
            <div style="font-size:12px;color:#e2e8f0">${kot.items.map(i => `${i.qty}× ${i.name}`).join(' &nbsp;|&nbsp; ')}</div>
          </div>`).join('');
        const masterDetail = group.masterKot ? `
          <div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.2);border-radius:8px;padding:10px 14px;margin-top:8px">
            <div style="font-size:11px;color:#38bdf8;margin-bottom:6px"><strong>MASTER KOT #${group.masterKot.kotNumber}</strong> — ${group.masterKot.kitchen || 'All Kitchens'} — ${group.masterKot.date}</div>
            <div style="font-size:12px;color:#e2e8f0">${group.masterKot.items.map(i => `${i.qty}× ${i.name}`).join(' &nbsp;|&nbsp; ')}</div>
          </div>` : '';
        return `
          <div style="border:1px solid ${borderCol};border-radius:12px;margin-bottom:14px;background:${bgCard};overflow:hidden">
            <div style="padding:14px 18px;cursor:pointer;display:flex;justify-content:space-between;align-items:center" onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none'">
              <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
                <span style="font-size:16px">${icon}</span>
                <span style="font-weight:700;color:#f8fafc;font-size:14px">Bill: ${group.billNumber}</span>
                <span style="color:#64748b;font-size:12px">${group.kots.length} KOT(s)</span>
                ${masterBadge}
              </div>
              <div style="display:flex;gap:16px;align-items:center">
                <span style="color:#94a3b8;font-size:12px">${[...group.kotItems.values()].reduce((s, q) => s + q, 0)} items total</span>
                <span style="color:#475569;font-size:16px">▼</span>
              </div>
            </div>
            <div style="display:none;padding:0 18px 18px;border-top:1px solid ${borderCol}">
              <div style="margin-top:12px">
                <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">🔄 Items Cross-Check (KOT vs Master KOT)</h4>
                <div class="table-wrapper"><table>
                  <thead><tr><th>Item</th><th>KOT Qty</th><th>Master Qty</th><th></th></tr></thead>
                  <tbody>${compRows}</tbody>
                </table></div>
              </div>
              <div style="margin-top:12px">
                <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">📄 Individual KOTs</h4>
                ${kotdetails}
              </div>
              ${masterDetail ? `<div style="margin-top:12px"><h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">📋 Master KOT</h4>${masterDetail}</div>` : ''}
              ${group.mismatches.length > 0 ? `<div style="margin-top:12px;background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:8px;padding:10px 14px;color:#fca5a5;font-size:12px"><strong>⚠️ Mismatches:</strong><br>${group.mismatches.map(m => `❌ ${m}`).join('<br>')}</div>` : ''}
            </div>
          </div>`;
      }).join('\n');
      const overallKotMatch = kotGroupsFailed === 0;
      const kotBgClr = overallKotMatch ? 'rgba(74,222,128,0.1)' : 'rgba(248,113,113,0.1)';
      const kotBrdClr = overallKotMatch ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)';
      htmlKotContent = `
        <div id="tab-kotval" class="tab-content">
          <div style="background:${kotBgClr};border:1px solid ${kotBrdClr};border-radius:12px;padding:20px;margin-bottom:18px">
            <h3 style="margin-bottom:12px;font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#f8fafc">📋 KOT Validation: Normal vs Master</h3>
            <div class="ol-cards">
              <div class="ol-card"><div class="ol-val blue">${totalKots}</div><div class="ol-lbl">Normal KOTs</div></div>
              <div class="ol-card"><div class="ol-val blue">${totalMasterKots}</div><div class="ol-lbl">Master KOTs</div></div>
              <div class="ol-card"><div class="ol-val blue">${kotGroups.length}</div><div class="ol-lbl">Bill Groups</div></div>
              <div class="ol-card"><div class="ol-val green">${kotGroupsPassed}</div><div class="ol-lbl">✅ Matched</div></div>
              <div class="ol-card"><div class="ol-val ${kotGroupsFailed > 0 ? 'red' : 'green'}">${kotGroupsFailed}</div><div class="ol-lbl">❌ Mismatched</div></div>
            </div>
            ${totalKotPrints === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:8px;padding:14px 18px;color:#fde68a;font-size:13px;margin-top:10px"><strong>⚠️ No KOTs captured.</strong><br><span style="font-size:12px;color:#94a3b8">KOT validation requires placing orders during your session so that KOT print requests are sent to <code>/api/printer</code>.</span></div>'
            : kotGroupsFailed > 0 ? '<div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:8px;padding:10px 14px;color:#fca5a5;font-size:12px;margin-top:10px"><strong>⚠️ ' + kotGroupsFailed + ' bill(s)</strong> have KOT item mismatches.</div>'
            : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:8px;padding:10px 14px;color:#86efac;font-size:12px;margin-top:10px"><strong>✅ All KOTs match!</strong></div>'}
          </div>
          ${totalKotPrints > 0 ? '<div style="font-size:11px;color:#475569;margin-bottom:12px">Click any bill group to expand ▼</div>' : ''}
          ${kotCardsHtml}
        </div>`;
    }

    const statusCodeRows = Object.entries(statusGroups).sort().map(([code, count]) => {
      const pct = ((count / totalRequests) * 100).toFixed(1);
      const color = code.startsWith('2') ? '#4ade80' : code.startsWith('3') ? '#60a5fa' : code.startsWith('4') ? '#fbbf24' : '#f87171';
      return `<div class="dist-bar-row"><span class="dist-label">${code}</span><div class="dist-bar-bg"><div class="dist-bar-fill" style="width:${pct}%;background:${color}"></div></div><span class="dist-value">${count} (${pct}%)</span></div>`;
    }).join('\n');

    const methodDistRows = Object.entries(methodGroups).sort((a, b) => b[1] - a[1]).map(([method, count]) => {
      const pct = ((count / totalRequests) * 100).toFixed(1);
      const colors: Record<string, string> = { GET: '#38bdf8', POST: '#4ade80', PUT: '#fbbf24', DELETE: '#f87171', PATCH: '#c084fc' };
      return `<div class="dist-bar-row"><span class="dist-label">${method}</span><div class="dist-bar-bg"><div class="dist-bar-fill" style="width:${pct}%;background:${colors[method] || '#94a3b8'}"></div></div><span class="dist-value">${count} (${pct}%)</span></div>`;
    }).join('\n');

    const maxBucketCount = Math.max(...histoBuckets.map((b) => b.count), 1);
    const histoBarsHtml = histoBuckets.map((b, i) => {
      const barH = Math.round((b.count / maxBucketCount) * 180);
      const x = i * 90 + 20;
      const pct = totalRequests > 0 ? ((b.count / totalRequests) * 100).toFixed(0) : '0';
      const color = b.min < 300 ? '#4ade80' : b.min < 1000 ? '#fbbf24' : '#f87171';
      return `<g>
        <rect x="${x}" y="${200 - barH}" width="65" height="${barH}" rx="4" fill="${color}" opacity="0.85">
          <animate attributeName="height" from="0" to="${barH}" dur="0.6s" fill="freeze"/>
          <animate attributeName="y" from="200" to="${200 - barH}" dur="0.6s" fill="freeze"/>
        </rect>
        <text x="${x + 32}" y="${195 - barH}" text-anchor="middle" fill="#e2e8f0" font-size="12" font-weight="600">${b.count}</text>
        <text x="${x + 32}" y="218" text-anchor="middle" fill="#94a3b8" font-size="10">${b.label}</text>
        <text x="${x + 32}" y="232" text-anchor="middle" fill="#64748b" font-size="9">${pct}%</text>
      </g>`;
    }).join('\n');

    // ── Online Order tracking rows ──
    const olRows = onlineOrderEvents.map((e) => {
      const statusClass = e.finalStatus === 'cancelled' ? 'status-cancelled' : e.finalStatus === 'pushed' ? 'status-pending' : 'status-accepted';
      return `<tr>
        <td class="mono">${e.index}</td>
        <td class="mono" style="font-size:11px">${e.orderId}</td>
        <td class="mono">${e.pushDuration}ms</td>
        <td><span class="status-badge status-${Math.floor(e.pushStatus / 100)}xx">${e.pushStatus}</span></td>
        <td>${e.cancelDuration ? e.cancelDuration + 'ms' : '—'}</td>
        <td><span class="order-status ${statusClass}">${e.finalStatus}</span></td>
      </tr>`;
    }).join('\n');

    // ── Generate HTML Report ──
    const htmlReport = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AutoTask Report — Posist</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <style>${SHARED_REPORT_CSS}</style>
</head>
<body style="position:relative">
  <div class="rw-logo"><img src="data:image/png;base64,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" alt="Restroworks"><span class="rw-logo-text">Restroworks</span></div>
  <h1>AutoTask Report</h1>
  <p class="subtitle">Generated: ${new Date().toLocaleString()} · Duration: ${formatDuration(totalTestDuration)} · Throughput: ${throughput} req/s · <span style="color:#818cf8">Automated POS Testing</span></p>

  ${regressionBannerHtml}

  <div class="cards">
    <div class="card"><div class="value">${totalRequests}</div><div class="label">Total Requests</div></div>
    <div class="card success"><div class="value">${totalSuccess}</div><div class="label">Successful</div></div>
    <div class="card ${totalFailed > 0 ? 'danger' : ''}"><div class="value">${totalFailed}</div><div class="label">Failed</div></div>
    <div class="card"><div class="value">${formatBytes(totalSize)}</div><div class="label">Data Transfer</div></div>
    <div class="card"><div class="value">${formatDuration(avgDuration)}</div><div class="label">Avg Response</div></div>
    <div class="card"><div class="value">${formatDuration(allDurations.length ? percentile(allDurations, 50) : 0)}</div><div class="label">P50 Latency</div></div>
    <div class="card ${slowCalls.length > 5 ? 'warning' : ''}"><div class="value">${slowCalls.length}</div><div class="label">Slow Calls (&gt;1s)</div></div>
    <div class="card"><div class="value">${formatDuration(allDurations.length ? percentile(allDurations, 95) : 0)}</div><div class="label">P95 Latency</div></div>
  </div>

  <div class="health-section">
    <div class="health-ring">
      <div style="display:flex;gap:24px;align-items:center">
        <svg width="100" height="100" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="40" fill="none" stroke="#1e293b" stroke-width="8"/>
          <circle cx="50" cy="50" r="40" fill="none" stroke="${scoreColor}" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${strokeDash} ${circumference}" stroke-dashoffset="0" transform="rotate(-90 50 50)">
            <animate attributeName="stroke-dasharray" from="0 ${circumference}" to="${strokeDash} ${circumference}" dur="1s" fill="freeze"/>
          </circle>
          <text x="50" y="46" text-anchor="middle" fill="${scoreColor}" font-size="22" font-weight="700">${healthScore}</text>
          <text x="50" y="62" text-anchor="middle" fill="#64748b" font-size="9" font-weight="500">/ 100</text>
        </svg>
        <div class="health-details">
          <div class="health-label">Health Score</div>
          <div>Grade: ${healthGrade}</div>
          <div style="margin-top:6px;font-size:11px;color:#475569">Success: ${successRate.toFixed(1)}% · Avg: ${formatDuration(avgDuration)}</div>
        </div>
      </div>
      ${sparklineHtml}
    </div>
    <div class="dist-panel"><h3>📶 Status Codes</h3>${statusCodeRows}</div>
    <div class="dist-panel"><h3>📂 HTTP Methods</h3>${methodDistRows}</div>
  </div>

  <div class="chart-section">
    <h2>⏱️ Response Time Distribution</h2>
    <svg width="660" height="245" viewBox="0 0 660 245">
      <line x1="20" y1="200" x2="640" y2="200" stroke="#1e3a5f" stroke-width="1"/>
      ${histoBarsHtml}
    </svg>
  </div>

  <div class="tab-bar">
    <button class="tab-btn active" onclick="showTab('stats',this)">📋 Endpoint Stats</button>
    <button class="tab-btn" onclick="showTab('timeline',this)">⏱️ Timeline</button>
    <button class="tab-btn" onclick="showTab('slowest',this)">🐢 Slowest</button>
    ${totalFailed > 0 ? '<button class="tab-btn" onclick="showTab(\'failed\',this)">❌ Failed</button>' : ''}
    ${redundantCalls.length > 0 ? '<button class="tab-btn" onclick="showTab(\'redundant\',this)">♻️ Redundant</button>' : ''}
    <button class="tab-btn" onclick="showTab('authval',this)">🔐 Auth Validation${totalValidated === 0 ? ' (0)' : ''}</button>
    <button class="tab-btn" onclick="showTab('security',this)">🛡️ Security Headers${uniqueApisForAuth.length === 0 ? ' (0)' : ''}</button>
    <button class="tab-btn" onclick="showTab('discrepancy',this)">🧾 Bill Validation${totalBills === 0 ? ' (0)' : ''}</button>
    <button class="tab-btn" onclick="showTab('kotval',this)">📋 KOT Validation${totalKotPrints === 0 ? ' (0)' : ''}</button>
    ${onlineOrderEvents.length > 0 ? '<button class="tab-btn" onclick="showTab(\'online\',this)">📦 Online Orders</button>' : ''}
    <button class="tab-btn" onclick="showTab('steps',this)">📦 Per-Step</button>
    <button class="tab-btn" onclick="showTab('listeners',this)">📡 Event Listeners</button>
    <button class="tab-btn" onclick="showTab('localstorage',this)">🗄️ Storage</button>
    ${jsErrors.length + consoleErrors.length + consoleWarnings.length > 0 ? '<button class="tab-btn" onclick="showTab(\'console\',this)">🔥 Console/JS</button>' : '<button class="tab-btn" onclick="showTab(\'console\',this)">✅ Console/JS</button>'}
    ${networkFailures.length > 0 ? '<button class="tab-btn" onclick="showTab(\'netfail\',this)">⚡ Net Failures (' + networkFailures.length + ')</button>' : ''}
    ${wsMessages.length > 0 ? '<button class="tab-btn" onclick="showTab(\'websocket\',this)">🔌 WebSocket (' + wsMessages.length + ')</button>' : ''}
  </div>

  <div id="tab-stats" class="tab-content active">
    <input class="search-box" placeholder="🔍 Filter endpoints..." oninput="filterTable(this,'stats-table')"/>
    <div class="table-wrapper"><table id="stats-table">
      <thead><tr><th>Method</th><th>Path</th><th>Calls</th><th>Avg</th><th>Min</th><th>Max</th><th>P50</th><th>P90</th><th>P95</th><th>Size</th><th>Fails</th><th>Grade</th></tr></thead>
      <tbody>${statsRows}</tbody>
    </table></div>
  </div>

  <div id="tab-timeline" class="tab-content">
    <input class="search-box" placeholder="🔍 Filter by path, method, status, or step..." oninput="filterTable(this,'timeline-table')"/>
    <div class="table-wrapper"><table id="timeline-table">
      <thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Size</th><th>Step</th></tr></thead>
      <tbody>${timelineRows}</tbody>
    </table></div>
  </div>

  <div id="tab-slowest" class="tab-content">
    <div class="table-wrapper"><table>
      <thead><tr><th>Duration</th><th>Method</th><th>Path</th><th>Status</th><th>Size</th><th>Time Offset</th></tr></thead>
      <tbody>${topSlowRows}</tbody>
    </table></div>
  </div>

  ${totalFailed > 0 ? `<div id="tab-failed" class="tab-content">
    <div class="table-wrapper"><table>
      <thead><tr><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Size</th><th>Payload</th></tr></thead>
      <tbody>${failedCallsRows}</tbody>
    </table></div>
  </div>` : ''}

  ${redundantCalls.length > 0 ? `<div id="tab-redundant" class="tab-content">
    <div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fcd34d;font-size:13px">
      <strong>⚠️ Optimization Opportunity:</strong> ${redundantCalls.length} redundant API calls detected.
    </div>
    <div class="table-wrapper"><table>
      <thead><tr><th>Step</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Info</th></tr></thead>
      <tbody>${redundantRowsHtml}</tbody>
    </table></div>
  </div>` : ''}

  <div id="tab-authval" class="tab-content">
    ${totalValidated === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:18px 22px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ No API endpoints available for auth validation.</strong><br><span style="font-size:12px;color:#94a3b8">Auth validation tests each captured API endpoint by replaying it without authentication. Ensure you interact with the app before closing so that API calls are recorded.</span></div>' : ''}
    <div class="auth-summary-grid">
      <div class="auth-score-ring">
        <svg width="90" height="90" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="40" fill="none" stroke="#1e293b" stroke-width="8"/>
          <circle cx="50" cy="50" r="40" fill="none" stroke="${authScoreColor}" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${(authSecurityScore / 100) * circumference} ${circumference}" stroke-dashoffset="0" transform="rotate(-90 50 50)">
            <animate attributeName="stroke-dasharray" from="0 ${circumference}" to="${(authSecurityScore / 100) * circumference} ${circumference}" dur="1s" fill="freeze"/>
          </circle>
          <text x="50" y="46" text-anchor="middle" fill="${authScoreColor}" font-size="20" font-weight="700" font-family="JetBrains Mono,monospace">${authSecurityScore}</text>
          <text x="50" y="62" text-anchor="middle" fill="#64748b" font-size="9">/ 100</text>
        </svg>
        <div>
          <div style="font-size:16px;font-weight:700;color:#f8fafc">Security Score</div>
          <div style="font-size:12px;color:#94a3b8;margin-top:4px">${authSecurityScore >= 90 ? '🟢 Excellent' : authSecurityScore >= 70 ? '🟡 Needs Attention' : '🔴 Critical'}</div>
          <div style="font-size:11px;color:#475569;margin-top:2px">${totalValidated} endpoints tested</div>
        </div>
      </div>
      <div class="auth-stats-cards">
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#38bdf8">${totalValidated}</div><div class="auth-stat-lbl">Total Tested</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#4ade80">${withAuth}</div><div class="auth-stat-lbl">With Auth</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#4ade80">${protectedApis.length}</div><div class="auth-stat-lbl">✅ Protected</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:${vulnerable.length > 0 ? '#f87171' : '#4ade80'}">${vulnerable.length}</div><div class="auth-stat-lbl">⚠️ Vulnerable</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#38bdf8">${withoutAuth}</div><div class="auth-stat-lbl">🌐 Public</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#64748b">${errored.length}</div><div class="auth-stat-lbl">❓ Errors</div></div>
      </div>
    </div>
    ${vulnerable.length > 0
        ? '<div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fca5a5;font-size:13px"><strong>⚠️ Security Alert:</strong> ' + vulnerable.length + ' endpoint(s) returned HTTP 200 without authentication.</div>'
        : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#86efac;font-size:13px"><strong>✅ All Clear:</strong> All authenticated endpoints properly reject unauthenticated requests.</div>'}
    <div style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap">
      <button class="sub-tab-btn active" onclick="filterAuthTab('all',this)">🔍 All (${totalValidated})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('vulnerable',this)">⚠️ Vulnerable (${vulnerable.length})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('protected',this)">✅ Protected (${protectedApis.length})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('public',this)">🌐 Public (${withoutAuth})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('error',this)">❓ Errors (${errored.length})</button>
    </div>
    <input class="search-box" placeholder="🔍 Filter by path, method, or verdict..." oninput="filterTable(this,'auth-table')"/>
    <div class="table-wrapper" style="max-height:600px"><table id="auth-table">
      <thead><tr><th>Method</th><th>Path</th><th>Frontend Auth</th><th>FE Status</th><th>BE No-Auth Status</th><th>BE Time</th><th>Verdict</th></tr></thead>
      <tbody>${authValidationRows}</tbody>
    </table></div>
  </div>

  <div id="tab-security" class="tab-content">
    ${uniqueApisForAuth.length === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:18px 22px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ No API data available for security header analysis.</strong><br><span style="font-size:12px;color:#94a3b8">Security headers are captured from API responses. Ensure API calls are recorded during the test.</span></div>' : ''}
    <div class="table-wrapper"><table>
      <thead><tr><th>Method</th><th>Path</th><th>HSTS</th><th>CSP</th><th>X-Frame-Options</th><th>X-Content-Type</th><th>Score</th></tr></thead>
      <tbody>${securityRowsHtml}</tbody>
    </table></div>
  </div>

  ${htmlDiscrepancyContent || `
    <div id="tab-discrepancy" class="tab-content">
      <div style="background:rgba(148,163,184,0.06);border:1px solid rgba(148,163,184,0.2);border-radius:12px;padding:20px;margin-bottom:18px">
        <h3 style="margin-bottom:12px;font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#f8fafc">🧾 Bill Validation</h3>
        <div class="ol-cards">
          <div class="ol-card"><div class="ol-val blue">0</div><div class="ol-lbl">Bills Found</div></div>
          <div class="ol-card"><div class="ol-val blue">0</div><div class="ol-lbl">Receipts</div></div>
        </div>
        <div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:8px;padding:14px 18px;color:#fde68a;font-size:13px;margin-top:10px">
          <strong>⚠️ No bills or receipts captured.</strong><br>
          <span style="font-size:12px;color:#94a3b8">Bill validation requires <code>billUpdate</code> POST API calls. Complete a billing flow during the test.</span>
        </div>
      </div>
    </div>`}

  ${htmlKotContent}

  ${onlineOrderEvents.length > 0 ? `<div id="tab-online" class="tab-content">
    <div class="ol-cards">
      <div class="ol-card"><div class="ol-val blue">${onlineOrderEvents.length}</div><div class="ol-lbl">Total Orders</div></div>
      <div class="ol-card"><div class="ol-val green">${onlineOrderEvents.filter(e => e.finalStatus !== 'cancelled').length}</div><div class="ol-lbl">Active</div></div>
      <div class="ol-card"><div class="ol-val red">${onlineOrderEvents.filter(e => e.finalStatus === 'cancelled').length}</div><div class="ol-lbl">Cancelled</div></div>
    </div>
    <div class="table-wrapper"><table>
      <thead><tr><th>#</th><th>Order ID</th><th>Push Time</th><th>Push Status</th><th>Cancel Time</th><th>Final Status</th></tr></thead>
      <tbody>${olRows}</tbody>
    </table></div>
  </div>` : ''}

  <div id="tab-steps" class="tab-content">
    <div class="table-wrapper" style="max-height:600px"><table>
      <thead><tr><th>Step</th><th>Calls</th><th>Avg</th><th>P95</th><th>Max</th><th>Total Time</th><th>Size</th><th>Fails</th><th>Dupes</th><th>Grade</th></tr></thead>
      <tbody>${stepBreakdownRows}</tbody>
    </table></div>
  </div>

  <div id="tab-listeners" class="tab-content">
    <div class="ol-cards" style="margin-bottom:18px">
      <div class="ol-card"><div class="ol-val blue">${eventListenerResults.length}</div><div class="ol-lbl">Elements w/ Listeners</div></div>
      <div class="ol-card"><div class="ol-val yellow">${totalListeners}</div><div class="ol-lbl">Total Listeners</div></div>
      <div class="ol-card"><div class="ol-val ${heavyListeners.length > 0 ? 'red' : 'green'}">${heavyListeners.length}</div><div class="ol-lbl">Heavy (≥3)</div></div>
    </div>
    ${eventListenerResults.length === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fde68a;font-size:13px">⚠️ Audit not available — page was closed before the audit could run.</div>' : heavyListeners.length > 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ Potential Memory Leak:</strong> ' + heavyListeners.length + ' element(s) have 3+ event listeners.</div>' : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#86efac;font-size:13px"><strong>✅ Clean:</strong> No elements with excessive event listeners.</div>'}
    <div class="table-wrapper" style="max-height:500px"><table>
      <thead><tr><th>Tag</th><th>ID</th><th>Class</th><th>Listener Count</th></tr></thead>
      <tbody>${eventListenerRows}</tbody>
    </table></div>
  </div>

  ${buildLocalStorageTabHtml(localStorageStart, localStorageEnd, localStorageDiff).replace(/<\/div>\s*$/, buildIndexedDBSectionHtml(indexedDBSnapshot) + '</div>')}
  ${buildConsoleTabHtml(consoleErrors, consoleWarnings, jsErrors, formatDuration)}
  ${buildNetworkFailuresTabHtml(networkFailures, formatDuration)}
  ${wsMessages.length > 0 ? buildWebSocketTabHtml(wsMessages, formatDuration) : ''}
  ${buildStepWaterfallTabHtml(stepTimings, formatDuration)}

  <footer>Restroworks AutoTask Report — Playwright &nbsp;•&nbsp; ${new Date().toISOString()}</footer>

<script>${SHARED_REPORT_JS}</script>
</body>
</html>`;

    const reportPath = path.join(reportDir, 'autoTask-report.html');
    fs.writeFileSync(reportPath, htmlReport, 'utf-8');
    console.log(`\n📄 HTML Report saved to: ${reportPath}\n`);

    // ── Upload to Central Report Server (Master Dashboard) ──
    const centralUrl = process.env.CENTRAL_SERVER_URL;
    if (centralUrl) {
      try {
        const payload = JSON.stringify({
          machineId: os.hostname(),
          testerName: process.env.TESTER_NAME || os.hostname(),
          platform: os.platform(),
          timestamp: Date.now(),
          trend: currentTrend,
          endpointStats: sortedStats.slice(0, 25).map(s => ({
            method: s.method, path: s.path, count: s.count,
            avg: Math.round(s.avg), p95: percentile(s.durations, 95),
            failures: s.failures, totalSize: s.totalSize, redundantCount: s.redundantCount,
          })),
          failedCalls: apiTimeline.filter(e => e.failed).slice(0, 20).map(e => ({
            method: e.method, path: e.path, status: e.status, duration: e.duration, stepName: e.stepName,
            requestPayload: e.requestPayload ? e.requestPayload.substring(0, 300) : null,
            responsePayload: e.responsePayload ? e.responsePayload.substring(0, 300) : null,
          })),
          slowCalls: [...apiTimeline].sort((a, b) => b.duration - a.duration).slice(0, 15).map(e => ({
            method: e.method, path: e.path, duration: e.duration, status: e.status, stepName: e.stepName,
          })),
          vulnerableApis: authValidations.filter(v => v.isVulnerable).map(v => ({
            method: v.method, path: v.path, frontendAuthType: v.frontendAuthType,
            backendNoAuthStatus: v.backendNoAuthStatus,
          })),
          jsErrorsList: jsErrors.slice(0, 10).map(e => ({ message: e.message, stepName: e.stepName })),
          networkFailuresList: networkFailures.slice(0, 15).map(f => ({
            method: f.method, path: f.path, errorText: f.errorText, stepName: f.stepName,
          })),
          pageBreakdown: stepBreakdown.map(s => ({
            name: s.name, calls: s.calls, avg: s.avg, p95: s.p95, failed: s.failed, redundant: s.redundant,
          })),

          // ── New fields for enhanced master dashboard ──

          // Step timings for waterfall tab
          stepTimings: stepTimings.slice(0, 50).map(s => ({
            name: s.name, durationMs: s.durationMs,
            apiCallCount: s.apiCallCount, apiFailedCount: s.apiFailedCount,
          })),

          // Step screenshots (base64 JPEG, capped at 100KB each, max 20)
          stepScreenshots: stepTimings
            .filter(s => s.screenshot && s.screenshot.length > 0)
            .slice(0, 20)
            .map(s => ({ stepName: s.name, jpeg: s.screenshot!.substring(0, 100_000) })),

          // Full console data
          consoleErrorsFull: consoleErrors.slice(0, 50),
          consoleWarningsFull: consoleWarnings.slice(0, 30),

          // WebSocket messages
          wsMessagesList: wsMessages.slice(0, 50).map(m => ({
            url: m.url, direction: m.direction,
            payload: m.payload.substring(0, 300),
            timestamp: m.timestamp, stepName: m.stepName,
          })),

          // localStorage snapshots (before/after/diffs)
          localStorageData: {
            before: Object.fromEntries(
              Object.entries(localStorageStart).slice(0, 100).map(([k, v]) => [k, v.substring(0, 500)]),
            ),
            after: Object.fromEntries(
              Object.entries(localStorageEnd).slice(0, 100).map(([k, v]) => [k, v.substring(0, 500)]),
            ),
            diffs: localStorageDiff.slice(0, 50).map(d => ({
              key: d.key, status: d.status,
              before: d.before?.substring(0, 300), after: d.after?.substring(0, 300),
            })),
          },

          // IndexedDB (Posist-Data)
          indexedDB: indexedDBSnapshot ? {
            databaseName: indexedDBSnapshot.databaseName,
            version: indexedDBSnapshot.version,
            objectStores: indexedDBSnapshot.objectStores.slice(0, 30).map(store => ({
              name: store.name, keyPath: store.keyPath,
              recordCount: store.recordCount,
              sampleRecords: store.sampleRecords.slice(0, 3),
            })),
          } : null,

          // Bill validation data
          billValidation: {
            totalBills, passedBills, failedBills,
            receiptsCount: capturedReceipts.length,
            bills: allParsedBills.slice(0, 20).map(b => ({
              invoiceNo: b.invoiceNo, tabType: b.tabType, totalBill: b.totalBill,
              allMatch: b.allMatch, isVoid: b.isVoid, isSettled: b.isSettled,
              itemCount: b.items.length,
              failedChecks: b.calcChecks.filter(c => !c.match).map(c => c.label),
            })),
          },

          // KOT validation data
          kotValidation: {
            totalKots, totalMasterKots,
            groups: kotGroups.slice(0, 20).map(g => ({
              billNumber: g.billNumber, kotCount: g.kots.length,
              hasMaster: !!g.masterKot, itemsMatch: g.itemsMatch,
              mismatches: g.mismatches,
            })),
          },

          // Event listeners audit
          eventListeners: {
            totalElements: eventListenerResults.length,
            totalListeners,
            heavyCount: heavyListeners.length,
            top: eventListenerResults.slice(0, 20).map(r => ({
              tag: r.tag, id: r.id, className: r.className, count: r.listenerCount,
            })),
          },
        });
        const target = new URL('/report', centralUrl);
        const options: http.RequestOptions = {
          hostname: target.hostname,
          port: Number(target.port) || 80,
          path: '/report',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        };
        await new Promise<void>((resolve) => {
          const req = http.request(options, (res) => {
            console.log(`📡 Report uploaded to Master Dashboard (${centralUrl}) — HTTP ${res.statusCode}`);
            resolve();
          });
          req.on('error', (e) => {
            console.log(`⚠️  Could not reach central server (${centralUrl}): ${e.message}`);
            resolve();
          });
          req.write(payload);
          req.end();
        });
      } catch (err: any) {
        console.log(`⚠️  Central server upload failed: ${err.message}`);
      }
    }

    // Attach report to Playwright HTML report
    await test.info().attach('AutoTask Report', { path: reportPath, contentType: 'text/html' });
    if (fs.existsSync(trendFilePath)) {
      await test.info().attach('AutoTask Trend Data', { path: trendFilePath, contentType: 'application/json' });
    }

    // Auto-open in browser
    const openCmd = process.platform === 'darwin' ? `open "${reportPath}"` : `start "" "${reportPath}"`;
    exec(openCmd, (err) => {
      if (err) console.log(`⚠️ Could not auto-open report: ${err.message}`);
    });
  }
});
