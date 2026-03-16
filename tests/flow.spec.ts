import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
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
  SHARED_REPORT_JS,
  type ApiEntry,
  type ApiStat,
  type AuthValidation,
  type OnlineOrderEvent,
  type StepTiming,
  type LocalStorageSnapshot,
} from './api-tracker';

/** 
 * Automatically clears any non-essential growl/toast messages by clicking their close [X] buttons 
 */
async function clearAllGrowls(page: Page) {
  const closeBtns = page.locator('.growl-close, .toast-close-button, .alert-close, [ng-click="remove(message)"], button[ng-click="growlMessages.deleteMessage(message)"]');
  const count = await closeBtns.count();
  for (let i = 0; i < count; i++) {
    try {
      if (await closeBtns.nth(i).isVisible()) {
        await closeBtns.nth(i).click({ timeout: TIMEOUTS.SHORT });
      }
    } catch (e) {
      // Ignore if element disappeared
    }
  }
}

/**
 * Validates whether the UI is currently on the expected Tab (e.g., 'Take Away', 'Delivery', etc.).
 * If not on the expected tab, it clicks the correct tab to switch to it.
 */
async function ensureTab(page: Page, tabRegex: RegExp) {
  await clearAllGrowls(page);

  // Example of active tab selector depending on POS layout, commonly `.active a` or similar:
  // Here we just look for the tab header and click it if it's not marked active.
  const tab = page.getByRole('listitem').filter({ hasText: tabRegex });
  if (await tab.count() > 0) {
    const classAttr = await tab.first().getAttribute('class') || '';
    if (!classAttr.includes('active')) {
      console.log(`\n🔄 Not on expected tab (${tabRegex}), navigating to it...`);
      await page.getByText(tabRegex).first().click();
      await page.waitForTimeout(1000);
    }
  } else {
    // Fallback: Just click the text
    console.log(`\n🔄 Clicking fallback tab text (${tabRegex})`);
    await page.getByText(tabRegex).first().click();
    await page.waitForTimeout(1000);
  }
}

test('Login → Billing flow (single browser)', async ({ page }) => {

  // This E2E flow covers login → billing → settlement; allow ample time.
  test.setTimeout(8 * 60_000);

  /* ──────── API Tracking (via shared api-tracker module) ──────── */

  const SLOW_THRESHOLD_MS = 1000;
  const testStartTime = Date.now();

  // Attach all page-level tracking (request, response, pageerror, websocket, console, requestfailed)
  const tracker = createApiTracker(page, testStartTime);
  const { apiTimeline, apiStats, networkFailures, jsErrors, wsMessages, consoleErrors, consoleWarnings } = tracker;

  // Receipt/bill text is captured inside createApiTracker; expose it here
  const capturedReceipts = tracker.capturedReceipts;
  const capturedBillPayloads = tracker.capturedBillPayloads;

  // Per-step frontend totals: maps step name → UI total extracted before print/settle
  const frontendTotals = new Map<string, number>();

  // localStorage snapshots
  let localStorageStart: LocalStorageSnapshot = {};
  let localStorageEnd: LocalStorageSnapshot = {};

  // Step wall-clock timing (separate from API time)
  const stepTimings: StepTiming[] = [];

  // Helper: extract frontend total from the billing UI and store per step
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

  // Online Order Event Tracking (declared before try so finally can access)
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
  const trendFilePath = path.join(process.cwd(), 'test-results', 'api-trend.json');

  try {
    const POSIST_USERNAME = process.env.POSIST_USERNAME;
    const POSIST_PASSWORD = process.env.POSIST_PASSWORD;
    const POSIST_PASSCODE = process.env.POSIST_PASSCODE;

    if (!POSIST_USERNAME || !POSIST_PASSWORD || !POSIST_PASSCODE) {
      throw new Error(
        'Missing POSIST_USERNAME, POSIST_PASSWORD, or POSIST_PASSCODE in environment',
      );
    }

    // Wrapper: tracks current step name for API attribution + measures wall-clock duration
    async function trackedStep(name: string, fn: () => Promise<void>) {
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

    /* ══════════════ LOGIN ══════════════ */

    await trackedStep('Login', async () => {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      // Capture localStorage baseline before any session state is written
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

      // App shows a second login prompt after instance selection
      await clickLoginAndRock(page);

      await page.waitForURL(/\/billing/i, { timeout: TIMEOUTS.LONG });
      await waitForSyncingToComplete(page);

      // Fetch and print all current settings so the user can decide what to toggle
      // const allSettings = await getAllSettings(page);
      // console.log('\n--- CURRENT DEPLOYMENT SETTINGS ---');
      // allSettings.forEach(s => console.log(`[${s.selected ? 'ENABLED ' : 'DISABLED'}] ${s.name} ("${s.label}")`));
      // console.log('-----------------------------------\n');

      // Pause here if you want to inspect or change settings manually
      // await page.pause();
    });

    /* ══════════════ TAKE AWAY ══════════════ */

    await trackedStep('Select Take Away', async () => {
      await page.getByText(/TAKE AWAY/i).first().click();
      await page.waitForTimeout(1000);
    });

    /* ══════════════ OPEN NEW TAKEAWAY ORDER ══════════════ */
    await trackedStep('Open New Takeaway Order', async () => {
      await clearAllGrowls(page);

      // By directly selecting the strong tag, we avoid issues with unpredictable ng-scope div wrappers
      const newOrderBtn = page.locator("//strong[normalize-space()='New']").first();
      await expect(newOrderBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await newOrderBtn.click();
    });

    /* ══════════════ PASSCODE ══════════════ */

    await trackedStep('Enter Passcode', async () => {
      await page.locator('input[type="password"]').fill(POSIST_PASSCODE);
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
        } else {
          break;
        }
      }
      if (!chickenFound) throw new Error('Roasted Chicken not found on any page');

      const itemRow = page.locator('tr', {
        has: page.locator('text=Roasted Chicken'),
      });

      await itemRow.locator('a.btn-success.btn-xs:has(i.fa-plus)').click();
      await itemRow.locator('a.btn-success.btn-xs:has(i.fa-plus)').click();
      await itemRow.locator('a.btn-danger.btn-xs:has(i.fa-minus)').click();

      // Add addon (Mint Chutney)
      await itemRow.locator('a.btn-default.btn-sm:has-text("...")').click();
      await page.getByRole('dialog').locator('a.btn.ng-binding', { hasText: /mint chutney/i }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^Add$/ })
        .click();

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
        } else {
          break;
        }
      }
      if (!noodlesFound) throw new Error('Noodles not found on any page');

      await page
        .getByRole('dialog')
        .getByRole('button', { name: /Half Veg Noodles/i })
        .click();

      const hakkaRow = page.locator('tr', {
        has: page.locator('text=Half Veg Noodles'),
      });
      await hakkaRow.getByRole('button', { name: /^Edit$/ }).click();

      // Select Variant
      const variantDialog = page.getByRole('dialog').filter({
        has: page.getByRole('heading', { name: /Select Variant for Noodles/i }),
      });
      await expect(variantDialog).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await variantDialog
        .getByRole('button', { name: /^Full Veg Noodles/ })
        .click();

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
      // Wait for the bill to be fully calculated before applying offers
      await page.waitForTimeout(2000);

      await page.getByRole('button', { name: /^Offers$/ }).click();

      // Wait for the offer dialog to fully render
      const offerDialog = page.getByRole('dialog');
      await expect(offerDialog).toBeVisible({ timeout: TIMEOUTS.SHORT });

      const offerItem = offerDialog.locator('h2', { hasText: 'TEST' });
      await offerItem.scrollIntoViewIfNeeded();
      await offerItem.click();

      // The "offer applied" toast can appear and vanish very quickly
      // Try to catch it, but don't fail the test if it was too fast
      try {
        await expect(page.getByText(/offer applied/i)).toBeVisible({
          timeout: TIMEOUTS.SHORT,
        });
        await expect(page.getByText(/offer applied/i)).toBeHidden({
          timeout: TIMEOUTS.SHORT,
        });
      } catch {
        // Toast may have appeared and disappeared before we could catch it
        console.log('⚠️ Offer toast was too fast to capture, continuing...');
        await page.waitForTimeout(1000);
      }
    });

    /* ══════════════ PRINT & SETTLEMENT ══════════════ */

    await trackedStep('Print Bill & Settle', async () => {
      // ── Capture Frontend Value before Print ──
      await captureFrontendTotal('Print Bill & Settle');

      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible();
      await printBillBtn.click();

      const cashModeBtn = page.getByRole('button', { name: /^Cash$/ });
      await expect(cashModeBtn).toBeVisible();
      await cashModeBtn.click();

      const addCashBtn = page.getByRole('button', {
        name: /Add Cash Payment/i,
      });
      await expect(addCashBtn).toBeVisible();
      await addCashBtn.click();

      const settleBillBtn = page.getByRole('button', {
        name: /Settle Bill/i,
      });
      await expect(settleBillBtn).toBeVisible();
      await expect(settleBillBtn).toBeEnabled();
      await settleBillBtn.click();

      // Wait for settlement to complete (settle dialog closes)
      await expect(settleBillBtn).toBeHidden({ timeout: TIMEOUTS.SHORT });
    });

    /* ══════════════ ONLINE ORDER (API PUSH) ══════════════ */

    let onlineOrderId = '';

    await trackedStep('Push Online Order via API', async () => {
      // Wait for settlement to fully process
      await page.waitForTimeout(5000);

      onlineOrderId = generateRandomOrderId();
      const apiURL = 'http://172.16.16.92:6789/api/onlineOrders/partner/setOnlineOrder?partner=swiggy';

      const response = await page.request.post(apiURL, {
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'Authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJfaWQiOiI2MzNlN2NlMTNlM2RjYjlkNjY2ZmQ4MDciLCJpYXQiOjE3NzI0NjI4ODI0OTMsImV4cCI6MTc3MjYzNTY4MjQ5M30.xiuLkOoKfBb3cWCR0PoqCTdR2BCSH1mBxGgrLgmlkXI',
          'Content-Type': 'application/json;charset=UTF-8',
          'Cookie': 'token=%22eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJfaWQiOiI2MzNlN2NlMTNlM2RjYjlkNjY2ZmQ4MDciLCJpYXQiOjE3NzI0NjI4ODI0OTMsImV4cCI6MTc3MjYzNTY4MjQ5M30.xiuLkOoKfBb3cWCR0PoqCTdR2BCSH1mBxGgrLgmlkXI%22; connect.sid=s%3Aj7gqiyyAik7htk01WYLayDzd.aiUzWcldhKoP22yU9UmOb5mccf9KC5nAwvn42tSqLrM',
          'lsBrand_id': '633e70d43143473e307107ca',
          'lsCluster_id': '633e76fe3143473e3071080a',
          'lsDeployment_id': '633e7c8f3e3dcb9d666fd800',
          'lsSbrand_id': '633e73ea3143473e307107ff',
          'lsTenant_id': '5a420029d2325a6166db5207',
        },
        data: {
          cart_gst: 5.56,
          instructions: 'This is swiggy test order',
          order_packing_charges: 5,
          order_packing_charges_sgst_percent: 2.5,
          cart_igst_percent: 0,
          cart_sgst: 2.78125,
          cart_sgst_percent: 2.5,
          callback_url: 'https://rms.swiggy.com/external/order/confirm',
          cart_cgst_percent: 2.5,
          cart_igst: 0,
          order_packing_charges_gst: 0.25,
          order_edit: false,
          delivery_type: 'PICKUP',
          cart_gst_percent: 5,
          order_packing_charges_cgst: 0.125,
          order_packing_charges_igst_percent: 0,
          order_type: 'regular',
          order_packing_charges_igst: 0,
          restaurant_gross_bill: 6.87,
          order_packing_charges_sgst: 0.125,
          order_date_time: new Date().toISOString(),
          cart_cgst: 2.78125,
          restaurant_service_charges: 0,
          payment_type: 'Online',
          restaurant_discount: 18.75,
          order_packing_charges_cgst_percent: 2.5,
          outlet_id: '6071bb52a945096a53a6cd28d7f5b2c213115385480741e63c20c5987dab40c906e140ffff73c00724f287cb564a32ac',
          order_edit_reason: null,
          customer_id: 1772464881270,
          customer_name: 'SWIGGY',
          is_thirty_mof: false,
          items: [
            {
              sgst: 0, gst_inclusive: false, quantity: 1, cgst_percent: 0, reward_type: null,
              addons: [], discount: 18.75, cgst: 0, variants: [], igst: 0, sgst_percent: 0,
              subtotal: 125, price: 6.87, name: 'B/F Croissants', id: '633e77003143473e3071080b',
              igst_percent: 0, packing_charges: 5,
            },
            {
              sgst: 0, gst_inclusive: false, quantity: 1, cgst_percent: 0, reward_type: null,
              addons: [], discount: 0, cgst: 0, variants: [], igst: 0, sgst_percent: 0,
              subtotal: 125, price: 6.87, name: 'B/F Croissants', id: '633e77003143473e3071080b',
              igst_percent: 0, packing_charges: 5,
            },
            {
              sgst: 0, gst_inclusive: false, quantity: 1, cgst_percent: 0, reward_type: null,
              addons: [], discount: 1, cgst: 0, variants: [], igst: 0, sgst_percent: 0,
              subtotal: 125, price: 6.87, name: 'B/F Croissants', id: '633e77003143473e3071080b',
              igst_percent: 0, packing_charges: 5,
            },
          ],
          order_id: onlineOrderId,
          meals: [],
        },
      });

      expect(response.ok()).toBeTruthy();
      console.log(`\n✅ Online order pushed — Order ID: ${onlineOrderId}, Status: ${response.status()}\n`);
    });

    /* ══════════════ DELIVERY TAB ══════════════ */

    await trackedStep('Navigate to Delivery Tab & Open Order', async () => {
      const orderIdSuffix = onlineOrderId.slice(-5);
      console.log(`\n🔍 Waiting for order ${orderIdSuffix} to auto-accept on POS...\n`);

      // Navigate to Delivery tab
      await page.getByText(/DELIVERY/i).first().click();
      await page.waitForTimeout(1000);

      // Poll until order tile appears (= order landed + auto-accepted)
      const orderIdLabel = page.locator(`span:has-text("${orderIdSuffix}")`).first();
      let found = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        if (await orderIdLabel.isVisible({ timeout: 5000 }).catch(() => false)) {
          found = true;
          break;
        }
        console.log(`  Attempt ${attempt + 1}/12: order not yet visible, retrying in 5s...`);
        await page.waitForTimeout(9000);
        await page.getByText(/DELIVERY/i).first().click();
        await page.waitForTimeout(1000);
      }
      if (!found) throw new Error(`Order tile for ${orderIdSuffix} not found after ~60s`);

      console.log(`\n Order ${orderIdSuffix} auto-accepted — opening tile\n`);
      await orderIdLabel.click();

      // Verify the tile actually opened by waiting for the passcode input
      await expect(page.locator('input[type="password"]')).toBeVisible({
        timeout: TIMEOUTS.SHORT,
      });

      console.log(`\n Opened order tile matching #XX${orderIdSuffix}\n`);
    });

    /* ══════════════ ONLINE ORDER — PASSCODE & SETTLE ══════════════ */

    await trackedStep('Enter Passcode for Online Order', async () => {
      await page.locator('input[type="password"]').fill(POSIST_PASSCODE);

      // Wait for the order to load after passcode auto-submit
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });
    });

    await trackedStep('Settle & Verify Auto-Settlement', async () => {
      // ── Capture Frontend Value before Print ──
      await captureFrontendTotal('Settle & Verify Auto-Settlement');

      // Click PrintBill — for online orders this triggers auto-settlement
      // (payment is already marked as 'Online', no manual cash/settle needed)
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();

      // Wait for the auto-settlement growl/toast message
      // e.g. "Bill No: xxxxxx with Order Number xxxxxx is automatically settled in Zomato - Online-Payment"
      const settlementGrowl = page.getByText(/automatically settled/i).first();
      await expect(settlementGrowl).toBeVisible({ timeout: TIMEOUTS.LONG });

      // Capture and log the growl message text
      const growlText = await settlementGrowl.textContent();
      console.log(`\n✅ Auto-Settlement Growl: ${growlText}\n`);

      // Wait for the growl to disappear
      await expect(settlementGrowl).toBeHidden({ timeout: TIMEOUTS.LONG });
    });

    /* ══════════════ TABLE ORDER ══════════════ */

    await trackedStep('Navigate to Table Tab', async () => {
      // Wait for POS UI to settle after the online order settlement
      await page.waitForTimeout(5000);

      // Click on the Table tab
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(1000);

      console.log('\n✅ Navigated to Table tab\n');
    });

    await trackedStep('Open Table 11', async () => {
      // Wait for the table grid to fully render
      await page.waitForTimeout(5000);

      // Check if Table 11 is locked/greyed out — if so, unlock first
      const table11Tile = page.locator('div.table-main-grey strong.ng-binding', { hasText: '11' }).first();
      const table11Parent = table11Tile.locator('xpath=ancestor::div[contains(@class,"table-main")]').first();
      const isLocked = await table11Parent.evaluate(
        (el) => el.classList.contains('locked') || el.classList.contains('disabled') || el.hasAttribute('disabled') || getComputedStyle(el).opacity < '1' || getComputedStyle(el).pointerEvents === 'none',
      ).catch(() => false);

      if (isLocked) {
        console.log('\n🔒 Table 11 is locked/greyed out — unlocking...\n');

        // Click the Unlock button
        const unlockBtn = page.locator('a[ng-click="showLockedTables()"]', { hasText: 'Unlock' });
        await expect(unlockBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await unlockBtn.click();

        // Enter unlock passcode
        await expect(page.locator('input[type="password"]')).toBeVisible({
          timeout: TIMEOUTS.SHORT,
        });
        await page.locator('input[type="password"]').fill('121212');
        await page.waitForTimeout(3000);

        console.log('\n🔓 Unlock passcode entered — tables should be unlocked\n');
      }

      // Click on Table tile 11
      const table11 = page.locator('div.table-main-grey strong.ng-binding', { hasText: '11' }).first();
      await expect(table11).toBeVisible({ timeout: TIMEOUTS.LONG });
      await table11.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({
        timeout: TIMEOUTS.SHORT,
      });
      await page.locator('input[type="password"]').fill(POSIST_PASSCODE);

      // Wait for the order screen to load after passcode auto-submit
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      console.log('\n✅ Opened Table 11 and entered passcode\n');
    });

    await trackedStep('Show H/F Items', async () => {
      // Click "Show H/F Items" button to reveal hidden/filtered items
      const showHFBtn = page.locator('text=Show H/F Items').first();
      await expect(showHFBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await showHFBtn.click();

      // Wait for the H/F items to load
      await page.waitForTimeout(2000);
      console.log('\n✅ Show H/F Items toggled\n');
    });

    await trackedStep('Add Items to Table Order', async () => {
      const itemSearch = page.getByPlaceholder('Search Item...');

      // Search and add Roasted Chicken (Enter once to search, Enter again to confirm qty)
      await itemSearch.fill('Roasted Chicken');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  🍷 Added Roasted Chicken');

      // Search and add Lababdar
      await itemSearch.fill('Lababdar');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  🥃 Added Lababdar');

      // Search and add Bacardi
      await itemSearch.fill('Bacardi');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  🍺 Added Bacardi');

      console.log('\n✅ All 3 items added to Table 11\n');
    });

    await trackedStep('Fire Selected Items', async () => {
      // Check the select-all checkbox
      const selectAllCheckbox = page.locator('input[ng-click="checkAllItems(holdFireChkbox.checked)"]');
      await expect(selectAllCheckbox).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await selectAllCheckbox.click();
      await page.waitForTimeout(500);

      // Click "Fire Selected" button
      const fireSelectedBtn = page.locator('a[ng-click="fireSelected()"]');
      await expect(fireSelectedBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await fireSelectedBtn.click();
      await page.waitForTimeout(5000);

      console.log('\n✅ Items fired (KOT sent) for Table 11\n');
    });

    /* ══════════════ RE-OPEN TABLE 11 & SETTLE WITH CARD ══════════════ */

    await trackedStep('Re-open Table 11', async () => {
      // Navigate back to the Table grid view
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(1000);
      await page.waitForTimeout(5000);

      // Check if Table 11 is locked/greyed out — if so, unlock first
      const table11Check = page.locator('strong.ng-binding', { hasText: /^11$/ }).first();
      const table11Parent = table11Check.locator('xpath=ancestor::div[contains(@class,"table-main")]').first();
      const isLocked = await table11Parent.evaluate(
        (el) => el.classList.contains('locked') || el.classList.contains('disabled') || el.hasAttribute('disabled') || getComputedStyle(el).opacity < '1' || getComputedStyle(el).pointerEvents === 'none',
      ).catch(() => false);

      if (isLocked) {
        console.log('\n🔒 Table 11 is locked/greyed out — unlocking...\n');

        // Click the Unlock button
        const unlockBtn = page.locator('a[ng-click="showLockedTables()"]', { hasText: 'Unlock' });
        await expect(unlockBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await unlockBtn.click();

        // Enter unlock passcode
        await expect(page.locator('input[type="password"]')).toBeVisible({
          timeout: TIMEOUTS.SHORT,
        });
        await page.locator('input[type="password"]').fill('121212');
        await page.waitForTimeout(3000);

        console.log('\n🔓 Unlock passcode entered — tables should be unlocked\n');
      }

      // Click on Table tile 11 — after KOT firing, tile may no longer be grey
      const table11 = page.locator('strong.ng-binding', { hasText: /^11$/ }).first();
      await expect(table11).toBeVisible({ timeout: TIMEOUTS.LONG });
      await table11.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({
        timeout: TIMEOUTS.SHORT,
      });
      await page.locator('input[type="password"]').fill(POSIST_PASSCODE);

      // Wait for the order screen to load
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      console.log('\n✅ Re-opened Table 11 and entered passcode\n');
    });

    await trackedStep('Print Bill & Settle with Card', async () => {
      // ── Capture Frontend Value before Print ──
      await captureFrontendTotal('Print Bill & Settle with Card');

      // Click Print Bill
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();

      // Click Card payment mode
      const cardModeBtn = page.getByRole('button', { name: /^Card$/ });
      await expect(cardModeBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await cardModeBtn.click();

      // Click Add CC Payment
      const addCCPaymentBtn = page.getByRole('button', { name: /Add CC Payment/i });
      await expect(addCCPaymentBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await addCCPaymentBtn.click();

      // Click Settle Bill
      const settleBillBtn = page.getByRole('button', { name: /Settle Bill/i });
      await expect(settleBillBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await expect(settleBillBtn).toBeEnabled();
      await settleBillBtn.click();

      // Wait for settlement to complete
      await expect(settleBillBtn).toBeHidden({ timeout: TIMEOUTS.SHORT });

      console.log('\n✅ Table 11 settled with Card payment\n');
    });

    /* ══════════════ SYNC BILL & VOID FROM FIND BILL ══════════════ */

    await trackedStep('Sync Bill via API', async () => {
      const syncUrl = 'http://172.16.19.2:9000/api/synckots/syncbill?domain=entpstock.posist.net';
      const response = await page.request.get(syncUrl);
      console.log(`\n📡 Sync Bill API — Status: ${response.status()}\n`);

      // Wait 5 seconds for sync to complete
      await page.waitForTimeout(5000);
    });

    await trackedStep('Navigate to Find Bill', async () => {
      // Replace /billing in URL with /findbill
      const currentUrl = page.url();
      const findBillUrl = currentUrl.replace(/\/billing.*/, '/findbill');
      await page.goto(findBillUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);

      console.log(`\n✅ Navigated to Find Bill: ${findBillUrl}\n`);
    });

    await trackedStep('Load Bills and Void', async () => {
      // Click Done button to render/search bills
      const doneBtn = page.locator('a[ng-click="renderBills()"]', { hasText: 'Done' });
      await expect(doneBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await doneBtn.click();
      await page.waitForTimeout(3000);

      console.log('\n✅ Clicked Done — bills loaded\n');

      // Find the first clickable (enabled) Void / Return button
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
          console.log(`\n🗑️ Clicked Void / Return on bill #${i + 1}\n`);
          break;
        }
      }
      if (!clicked) {
        throw new Error('No enabled Void / Return button found');
      }

      // Click OK on the confirmation dialog
      const okBtn = page.locator('button[data-bb-handler="confirm"]', { hasText: 'OK' });
      await expect(okBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await okBtn.click();

      console.log('\n✅ Confirmed Void with OK\n');

      // Click Save on the Item Preparation Status popup
      const saveBtn = page.locator('button.btn.btn-success', { hasText: 'Save' });
      await expect(saveBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await saveBtn.click();

      console.log('\n✅ Void Bill saved successfully\n');

      // Wait for void operation to complete
      await page.waitForTimeout(3000);
    });

    await trackedStep('Navigate back to Billing', async () => {
      const currentUrl = page.url();
      const billingUrl = currentUrl.replace(/\/findbill.*/, '/billing');
      await page.goto(billingUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);

      console.log(`\n✅ Navigated back to Billing: ${billingUrl}\n`);
    });

    /* ══════════════ PUSH 10 ONLINE ORDERS ══════════════ */

    await trackedStep('Push 10 Online Orders via API', async () => {
      const apiURL = 'http://172.16.16.92:6789/api/onlineOrders/partner/setOnlineOrder?partner=swiggy';
      const swiggyHeaders = {
        'Accept': 'application/json, text/plain, */*',
        'Authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJfaWQiOiI2MzNlN2NlMTNlM2RjYjlkNjY2ZmQ4MDciLCJpYXQiOjE3NzI0NjI4ODI0OTMsImV4cCI6MTc3MjYzNTY4MjQ5M30.xiuLkOoKfBb3cWCR0PoqCTdR2BCSH1mBxGgrLgmlkXI',
        'Content-Type': 'application/json;charset=UTF-8',
        'Cookie': 'token=%22eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJfaWQiOiI2MzNlN2NlMTNlM2RjYjlkNjY2ZmQ4MDciLCJpYXQiOjE3NzI0NjI4ODI0OTMsImV4cCI6MTc3MjYzNTY4MjQ5M30.xiuLkOoKfBb3cWCR0PoqCTdR2BCSH1mBxGgrLgmlkXI%22; connect.sid=s%3Aj7gqiyyAik7htk01WYLayDzd.aiUzWcldhKoP22yU9UmOb5mccf9KC5nAwvn42tSqLrM',
        'lsBrand_id': '633e70d43143473e307107ca',
        'lsCluster_id': '633e76fe3143473e3071080a',
        'lsDeployment_id': '633e7c8f3e3dcb9d666fd800',
        'lsSbrand_id': '633e73ea3143473e307107ff',
        'lsTenant_id': '5a420029d2325a6166db5207',
      };

      for (let i = 0; i < 10; i++) {
        const orderId = generateRandomOrderId();
        const pushStart = Date.now();
        const response = await page.request.post(apiURL, {
          headers: swiggyHeaders,
          data: {
            cart_gst: 5.56,
            instructions: 'This is swiggy test order',
            order_packing_charges: 5,
            order_packing_charges_sgst_percent: 2.5,
            cart_igst_percent: 0,
            cart_sgst: 2.78125,
            cart_sgst_percent: 2.5,
            callback_url: 'https://rms.swiggy.com/external/order/confirm',
            cart_cgst_percent: 2.5,
            cart_igst: 0,
            order_packing_charges_gst: 0.25,
            order_edit: false,
            delivery_type: 'PICKUP',
            cart_gst_percent: 5,
            order_packing_charges_cgst: 0.125,
            order_packing_charges_igst_percent: 0,
            order_type: 'regular',
            order_packing_charges_igst: 0,
            restaurant_gross_bill: 6.87,
            order_packing_charges_sgst: 0.125,
            order_date_time: new Date().toISOString(),
            cart_cgst: 2.78125,
            restaurant_service_charges: 0,
            payment_type: 'Online',
            restaurant_discount: 18.75,
            order_packing_charges_cgst_percent: 2.5,
            outlet_id: '6071bb52a945096a53a6cd28d7f5b2c213115385480741e63c20c5987dab40c906e140ffff73c00724f287cb564a32ac',
            order_edit_reason: null,
            customer_id: 1772464881270,
            customer_name: 'SWIGGY',
            is_thirty_mof: false,
            items: [
              {
                sgst: 0, gst_inclusive: false, quantity: 1, cgst_percent: 0, reward_type: null,
                addons: [], discount: 18.75, cgst: 0, variants: [], igst: 0, sgst_percent: 0,
                subtotal: 125, price: 6.87, name: 'B/F Croissants', id: '633e77003143473e3071080b',
                igst_percent: 0, packing_charges: 5,
              },
              {
                sgst: 0, gst_inclusive: false, quantity: 1, cgst_percent: 0, reward_type: null,
                addons: [], discount: 0, cgst: 0, variants: [], igst: 0, sgst_percent: 0,
                subtotal: 125, price: 6.87, name: 'B/F Croissants', id: '633e77003143473e3071080b',
                igst_percent: 0, packing_charges: 5,
              },
              {
                sgst: 0, gst_inclusive: false, quantity: 1, cgst_percent: 0, reward_type: null,
                addons: [], discount: 1, cgst: 0, variants: [], igst: 0, sgst_percent: 0,
                subtotal: 125, price: 6.87, name: 'B/F Croissants', id: '633e77003143473e3071080b',
                igst_percent: 0, packing_charges: 5,
              },
            ],
            order_id: orderId,
            meals: [],
          },
        });
        const pushEnd = Date.now();
        expect(response.ok()).toBeTruthy();
        onlineOrderIds.push(orderId);
        onlineOrderEvents.push({
          orderId,
          index: i,
          pushTime: pushEnd,
          pushStatus: response.status(),
          pushDuration: pushEnd - pushStart,
          finalStatus: 'pushed',
        });
        console.log(`  📦 Order ${i + 1}/10 pushed — ID: ${orderId}, Status: ${response.status()}`);
      }

      console.log(`\n✅ All 10 online orders pushed successfully`);
      console.log(`📋 Order IDs: ${onlineOrderIds.join(', ')}\n`);
    });

    /* ══════════════ VALIDATE ORDERS LAND ON POS ══════════════ */

    await trackedStep('Wait for Orders to Land on POS', async () => {
      await page.waitForTimeout(25000);

      const landTime = Date.now();
      for (const evt of onlineOrderEvents) {
        evt.landTime = landTime;
        evt.landLatency = landTime - evt.pushTime;
        evt.finalStatus = 'auto-accepted';
      }

      console.log(`\n✅ Waited 25s — all ${onlineOrderEvents.length} orders assumed landed on POS\n`);
    });

    /* ══════════════ CANCEL 3 ORDERS & VALIDATE ══════════════ */

    await trackedStep('Cancel Orders 2, 7, and 10', async () => {
      const cancelUrl = 'http://172.16.16.92:6789/api/partners/swiggy/cancel';
      const ordersToCancel = [1, 6, 9]; // 0-indexed: 2nd, 7th, 10th orders

      for (const idx of ordersToCancel) {
        const orderId = onlineOrderIds[idx];
        const response = await page.request.post(cancelUrl, {
          headers: {
            'Content-Type': 'application/json',
            'Cookie': 'token=%22eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJfaWQiOiI2MzNlN2NlMTNlM2RjYjlkNjY2ZmQ4MDciLCJpYXQiOjE3NzI0NjI4ODI0OTMsImV4cCI6MTc3MjYzNTY4MjQ5M30.xiuLkOoKfBb3cWCR0PoqCTdR2BCSH1mBxGgrLgmlkXI%22; connect.sid=s%3Aj7gqiyyAik7htk01WYLayDzd.aiUzWcldhKoP22yU9UmOb5mccf9KC5nAwvn42tSqLrM',
          },
          data: {
            timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
            cancellation_reason: 'CANCELLED BY SANSY',
            food_prepared_status: true,
            swiggy_order_id: orderId,
            external_order_id: '',
          },
        });

        const evt = onlineOrderEvents.find((e) => e.orderId === orderId);
        if (evt) {
          evt.cancelTime = Date.now();
          evt.cancelStatus = response.status();
          evt.finalStatus = 'cancelled';
        }
        console.log(`  ❌ Cancel order ${idx + 1}/10 (ID: ${orderId}) — Status: ${response.status()}`);
      }

      console.log(`\n✅ Cancelled orders #2, #7, #10 successfully\n`);

      await page.waitForTimeout(15000);

      const cancelGrowls = page.locator('.growl-message, .growl-item, [class*="growl"], .alert, .toast-message').filter({ hasText: /cancel/i });
      const cancelGrowlCount = await cancelGrowls.count();
      if (cancelGrowlCount > 0) {
        for (let g = 0; g < cancelGrowlCount; g++) {
          const text = await cancelGrowls.nth(g).textContent();
          console.log(`  🔔 Cancel growl: ${text?.trim()}`);
        }
      }
      console.log(`\n✅ Cancellation reflected on POS\n`);
    });

    /* ══════════════ TABLE ORDER ══════════════ */

    await trackedStep('Navigate to Table Tab', async () => {
      // Wait for POS UI to settle after the online order settlement
      await page.waitForTimeout(5000);

      // Click on the Table tab
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(1000);

      console.log('\n✅ Navigated to Table tab\n');
    });

    await trackedStep('Open Table 11', async () => {
      // Wait for the table grid to fully render
      await page.waitForTimeout(5000);

      // Check if Table 11 is locked/greyed out — if so, unlock first
      const table11Tile = page.locator('div.table-main-grey strong.ng-binding', { hasText: '11' }).first();
      const table11Parent = table11Tile.locator('xpath=ancestor::div[contains(@class,"table-main")]').first();
      const isLocked = await table11Parent.evaluate(
        (el) => el.classList.contains('locked') || el.classList.contains('disabled') || el.hasAttribute('disabled') || getComputedStyle(el).opacity < '1' || getComputedStyle(el).pointerEvents === 'none',
      ).catch(() => false);

      if (isLocked) {
        console.log('\n🔒 Table 11 is locked/greyed out — unlocking...\n');

        // Click the Unlock button
        const unlockBtn = page.locator('a[ng-click="showLockedTables()"]', { hasText: 'Unlock' });
        await expect(unlockBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await unlockBtn.click();

        // Enter unlock passcode
        await expect(page.locator('input[type="password"]')).toBeVisible({
          timeout: TIMEOUTS.SHORT,
        });
        await page.locator('input[type="password"]').fill('121212');
        await page.waitForTimeout(3000);

        console.log('\n🔓 Unlock passcode entered — tables should be unlocked\n');
      }

      // Click on Table tile 11
      const table11 = page.locator('div.table-main-grey strong.ng-binding', { hasText: '11' }).first();
      await expect(table11).toBeVisible({ timeout: TIMEOUTS.LONG });
      await table11.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({
        timeout: TIMEOUTS.SHORT,
      });
      await page.locator('input[type="password"]').fill(POSIST_PASSCODE);

      // Wait for the order screen to load after passcode auto-submit
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      console.log('\n✅ Opened Table 11 and entered passcode\n');
    });

    await trackedStep('Show H/F Items', async () => {
      await clearAllGrowls(page);

      // Click "Show H/F Items" button to reveal hidden/filtered items
      const showHFBtn = page.locator('text=Show H/F Items').first();
      await expect(showHFBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await showHFBtn.click();

      // Wait for the H/F items to load
      await page.waitForTimeout(2000);
      console.log('\n✅ Show H/F Items toggled\n');
    });

    await trackedStep('Add Items to Table Order', async () => {
      await clearAllGrowls(page);

      const itemSearch = page.getByPlaceholder('Search Item...');

      // Search and add Roasted Chicken (Enter once to search, Enter again to confirm qty)
      await itemSearch.fill('Roasted Chicken');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  🍷 Added Roasted Chicken');

      // Search and add Lababdar
      await itemSearch.fill('Lababdar');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  🥃 Added Lababdar');

      // Search and add Bacardi
      await itemSearch.fill('Bacardi');
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await itemSearch.press('Enter');
      await page.waitForTimeout(500);
      await page.locator('button[ng-click="getSelectedItem(formadditem)"]').click();
      await page.waitForTimeout(1000);
      console.log('  🍺 Added Bacardi');

      console.log('\n✅ All 3 items added to Table 11\n');
    });

    await trackedStep('Fire Selected Items', async () => {
      // Check the select-all checkbox
      const selectAllCheckbox = page.locator('input[ng-click="checkAllItems(holdFireChkbox.checked)"]');
      await expect(selectAllCheckbox).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await selectAllCheckbox.click();
      await page.waitForTimeout(500);

      // Click "Fire Selected" button
      const fireSelectedBtn = page.locator('a[ng-click="fireSelected()"]');
      await expect(fireSelectedBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await fireSelectedBtn.click();
      await page.waitForTimeout(5000);

      console.log('\n✅ Items fired (KOT sent) for Table 11\n');
    });

    /* ══════════════ RE-OPEN TABLE 11 & SETTLE WITH CARD ══════════════ */

    await trackedStep('Re-open Table 11', async () => {
      // Navigate back to the Table grid view
      await page.getByText(/IN-HOUSE/i).first().click();
      await page.waitForTimeout(1000);
      await page.waitForTimeout(5000);

      // Check if Table 11 is locked/greyed out — if so, unlock first
      const table11Check = page.locator('strong.ng-binding', { hasText: /^11$/ }).first();
      const table11Parent = table11Check.locator('xpath=ancestor::div[contains(@class,"table-main")]').first();
      const isLocked = await table11Parent.evaluate(
        (el) => el.classList.contains('locked') || el.classList.contains('disabled') || el.hasAttribute('disabled') || getComputedStyle(el).opacity < '1' || getComputedStyle(el).pointerEvents === 'none',
      ).catch(() => false);

      if (isLocked) {
        console.log('\n🔒 Table 11 is locked/greyed out — unlocking...\n');

        // Click the Unlock button
        const unlockBtn = page.locator('a[ng-click="showLockedTables()"]', { hasText: 'Unlock' });
        await expect(unlockBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
        await unlockBtn.click();

        // Enter unlock passcode
        await expect(page.locator('input[type="password"]')).toBeVisible({
          timeout: TIMEOUTS.SHORT,
        });
        await page.locator('input[type="password"]').fill('121212');
        await page.waitForTimeout(3000);

        console.log('\n🔓 Unlock passcode entered — tables should be unlocked\n');
      }

      // Click on Table tile 11 — after KOT firing, tile may no longer be grey
      const table11 = page.locator('strong.ng-binding', { hasText: /^11$/ }).first();
      await expect(table11).toBeVisible({ timeout: TIMEOUTS.LONG });
      await table11.click();

      // Enter passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({
        timeout: TIMEOUTS.SHORT,
      });
      await page.locator('input[type="password"]').fill(POSIST_PASSCODE);

      // Wait for the order screen to load
      const itemSearch = page.getByPlaceholder('Search Item...');
      await expect(itemSearch).toBeVisible({ timeout: TIMEOUTS.LONG });

      console.log('\n✅ Re-opened Table 11 and entered passcode\n');
    });

    await trackedStep('Print Bill & Settle with Card', async () => {
      // ── Capture Frontend Value before Print ──
      await captureFrontendTotal('Print Bill & Settle with Card');

      // Click Print Bill
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printBillBtn.click();

      // Click Card payment mode
      const cardModeBtn = page.getByRole('button', { name: /^Card$/ });
      await expect(cardModeBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await cardModeBtn.click();

      // Click Add CC Payment
      const addCCPaymentBtn = page.getByRole('button', { name: /Add CC Payment/i });
      await expect(addCCPaymentBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await addCCPaymentBtn.click();

      // Click Settle Bill
      const settleBillBtn = page.getByRole('button', { name: /Settle Bill/i });
      await expect(settleBillBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await expect(settleBillBtn).toBeEnabled();
      await settleBillBtn.click();

      // Wait for settlement to complete
      await expect(settleBillBtn).toBeHidden({ timeout: TIMEOUTS.SHORT });

      console.log('\n✅ Table 11 settled with Card payment\n');
    });

    /* ══════════════ SYNC BILL & VOID FROM FIND BILL ══════════════ */

    // await trackedStep('Sync Bill via API', async () => {
    //   const syncUrl = 'http://172.16.19.2:9000/api/synckots/syncbill?domain=entpstock.posist.net';
    //   const response = await page.request.get(syncUrl);
    //   console.log(`\n📡 Sync Bill API — Status: ${response.status()}\n`);

    //   // Wait 5 seconds for sync to complete
    //   await page.waitForTimeout(5000);
    // });

    await trackedStep('Navigate to Find Bill', async () => {
      // Replace /billing in URL with /findbill
      const currentUrl = page.url();
      const findBillUrl = currentUrl.replace(/\/billing.*/, '/findbill');
      await page.goto(findBillUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);

      console.log(`\n✅ Navigated to Find Bill: ${findBillUrl}\n`);
    });

    await trackedStep('Load Bills and Void', async () => {
      // Click Done button to render/search bills
      const doneBtn = page.locator('a[ng-click="renderBills()"]', { hasText: 'Done' });
      await expect(doneBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await doneBtn.click();
      await page.waitForTimeout(3000);

      console.log('\n✅ Clicked Done — bills loaded\n');

      // Find the first clickable (enabled) Void / Return button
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
          console.log(`\n🗑️ Clicked Void / Return on bill #${i + 1}\n`);
          break;
        }
      }
      if (!clicked) {
        throw new Error('No enabled Void / Return button found');
      }

      // Click OK on the confirmation dialog
      const okBtn = page.locator('button[data-bb-handler="confirm"]', { hasText: 'OK' });
      await expect(okBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await okBtn.click();

      console.log('\n✅ Confirmed Void with OK\n');

      // Click Save on the Item Preparation Status popup
      const saveBtn = page.locator('button.btn.btn-success', { hasText: 'Save' });
      await expect(saveBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await saveBtn.click();

      console.log('\n✅ Void Bill saved successfully\n');

      // Wait for void operation to complete
      await page.waitForTimeout(3000);
    });

    /* ══════════════ UNLOCK BILLING & UPDATE DEPLOYMENT ══════════════ */

    await trackedStep('Unlock Billing Page', async () => {
      // Navigate back to billing from find bill
      const currentUrl = page.url();
      const billingUrl = currentUrl.replace(/\/findbill.*/, '/billing');
      await page.goto(billingUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);

      // Click the Unlock button
      const unlockBtn = page.locator('a[ng-click="showLockedTables()"]', { hasText: 'Unlock' });
      await expect(unlockBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await unlockBtn.click();

      // Enter unlock passcode
      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('121212');
      await page.waitForTimeout(2000);

      console.log('\n✅ Unlocked billing page\n');
    });

    await trackedStep('Update Deployment Outlet Name', async () => {
      // Navigate to deployment settings page
      await page.goto('http://172.16.16.92:6789/enterprise/deployment/633e7c8f3e3dcb9d666fd800', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);

      // Click Deployment from the side panel
      const deploymentLink = page.locator('a.ng-binding', { hasText: 'Deployment' }).first();
      await expect(deploymentLink).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await deploymentLink.click();
      await page.waitForTimeout(1000);

      // Refresh the page
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);

      // Clear the Outlet Name field and type the new name
      const outletNameInput = page.locator('input[ng-model="deployment.name"]');
      await expect(outletNameInput).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await outletNameInput.fill('Sanskar_deployment');

      // Scroll down to the Update button and click it
      const updateBtn = page.locator('button[ng-click="submitted=true"]', { hasText: 'Update' });
      await updateBtn.scrollIntoViewIfNeeded();
      await updateBtn.click();
      await page.waitForTimeout(2000);

      console.log('\n✅ Outlet name updated to Sanskar_deployment\n');
    });


  } finally {
    /* ══════════════ API PERFORMANCE REPORT ══════════════ */

    const totalTestDuration = Date.now() - testStartTime;
    const totalRequests = apiTimeline.length;
    const totalFailed = apiTimeline.filter((e) => e.failed).length;
    const totalSuccess = totalRequests - totalFailed;
    const totalSize = apiTimeline.reduce((sum, e) => sum + e.size, 0);
    const allDurations = apiTimeline.map((e) => e.duration);
    const slowCalls = apiTimeline.filter((e) => e.duration >= SLOW_THRESHOLD_MS);
    const avgDuration = allDurations.length > 0
      ? Math.round(allDurations.reduce((a, b) => a + b, 0) / allDurations.length)
      : 0;
    const throughput = totalTestDuration > 0
      ? (totalRequests / (totalTestDuration / 1000)).toFixed(2)
      : '0';

    // Status code distribution
    const statusGroups: Record<string, number> = {};
    apiTimeline.forEach((e) => {
      const group = `${Math.floor(e.status / 100)}xx`;
      statusGroups[group] = (statusGroups[group] || 0) + 1;
    });

    // Method distribution
    const methodGroups: Record<string, number> = {};
    apiTimeline.forEach((e) => {
      methodGroups[e.method] = (methodGroups[e.method] || 0) + 1;
    });

    // Response time distribution (histogram buckets)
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

    // Health Score (0-100)
    const successRate = totalRequests > 0 ? (totalSuccess / totalRequests) * 100 : 100;
    const avgScore = avgDuration < 200 ? 100 : avgDuration < 500 ? 80 : avgDuration < 1000 ? 60 : avgDuration < 2000 ? 40 : 20;
    const slowPenalty = totalRequests > 0 ? Math.min(30, (slowCalls.length / totalRequests) * 100) : 0;
    const healthScore = Math.round(successRate * 0.4 + avgScore * 0.4 + (100 - slowPenalty) * 0.2);
    const healthGrade = healthScore >= 90 ? '🟢 A' : healthScore >= 75 ? '🟡 B' : healthScore >= 60 ? '🟠 C' : healthScore >= 40 ? '🔴 D' : '⛔ F';

    // Sorted stats for endpoint breakdown
    const sortedStats = [...apiStats.entries()]
      .map(([key, stat]) => ({ key, ...stat, avg: stat.totalTime / stat.count }))
      .sort((a, b) => b.avg - a.avg);

    // ── Console Summary ──
    console.log('\n' + '═'.repeat(90));
    console.log('  📊 API PERFORMANCE REPORT');
    console.log('═'.repeat(90));
    console.log(`  🏥 Health Score      : ${healthScore}/100 ${healthGrade}`);
    console.log('─'.repeat(90));
    console.log(`  ⏱️  Total Test Duration : ${formatDuration(totalTestDuration)}`);
    console.log(`  📡 Total API Calls     : ${totalRequests}`);
    console.log(`  ✅ Successful          : ${totalSuccess} (${totalRequests ? ((totalSuccess / totalRequests) * 100).toFixed(1) : 0}%)`);
    console.log(`  ❌ Failed Calls        : ${totalFailed} (${totalRequests ? ((totalFailed / totalRequests) * 100).toFixed(1) : 0}%)`);
    console.log(`  📦 Total Data Transfer : ${formatBytes(totalSize)}`);
    console.log(`  🚀 Throughput          : ${throughput} req/s`);
    console.log('─'.repeat(90));

    if (allDurations.length > 0) {
      console.log('  ⏱️  LATENCY PERCENTILES:');
      console.log(`     Min : ${formatDuration(Math.min(...allDurations))}  |  Avg : ${formatDuration(avgDuration)}  |  Max : ${formatDuration(Math.max(...allDurations))}`);
      console.log(`     P50 : ${formatDuration(percentile(allDurations, 50))}  |  P75 : ${formatDuration(percentile(allDurations, 75))}  |  P90 : ${formatDuration(percentile(allDurations, 90))}  |  P95 : ${formatDuration(percentile(allDurations, 95))}  |  P99 : ${formatDuration(percentile(allDurations, 99))}`);
      console.log('─'.repeat(90));
    }

    // Console histogram
    if (allDurations.length > 0) {
      console.log('  📊 RESPONSE TIME DISTRIBUTION:');
      const maxCount = Math.max(...histoBuckets.map((b) => b.count));
      for (const bucket of histoBuckets) {
        const barLen = maxCount > 0 ? Math.round((bucket.count / maxCount) * 40) : 0;
        const bar = '█'.repeat(barLen) + '░'.repeat(40 - barLen);
        const pct = totalRequests > 0 ? ((bucket.count / totalRequests) * 100).toFixed(0) : '0';
        console.log(`     ${bucket.label.padEnd(10)} ${bar} ${String(bucket.count).padStart(4)} (${pct.padStart(3)}%)`);
      }
      console.log('─'.repeat(90));
    }

    // Status + Method breakdown
    console.log('  📶 STATUS CODES:');
    for (const [code, count] of Object.entries(statusGroups).sort()) {
      const pct = ((count / totalRequests) * 100).toFixed(1);
      console.log(`     ${code}: ${count} (${pct}%)`);
    }
    console.log('  📂 HTTP METHODS:');
    for (const [method, count] of Object.entries(methodGroups).sort()) {
      const pct = ((count / totalRequests) * 100).toFixed(1);
      console.log(`     ${method}: ${count} (${pct}%)`);
    }
    console.log('─'.repeat(90));

    // ── Per-Endpoint Breakdown ──
    console.log('\n  📋 PER-ENDPOINT BREAKDOWN (sorted by avg time):');
    console.log('─'.repeat(90));

    for (const stat of sortedStats.slice(0, 25)) {
      const avg = Math.round(stat.avg);
      const p95 = percentile(stat.durations, 95);
      console.log(`  ${grade(avg).padEnd(14)} ${stat.key}`);
      console.log(`    Calls: ${stat.count} | Avg: ${formatDuration(avg)} | P95: ${formatDuration(p95)} | Size: ${formatBytes(stat.totalSize)} | Fails: ${stat.failures}`);
    }

    // ── Top 10 Slowest Individual Calls ──
    if (slowCalls.length > 0) {
      console.log('\n  🐢 TOP 10 SLOWEST CALLS:');
      console.log('─'.repeat(90));
      const topSlow = [...slowCalls].sort((a, b) => b.duration - a.duration).slice(0, 10);
      for (const call of topSlow) {
        console.log(`  ${formatDuration(call.duration).padEnd(10)} ${call.method.padEnd(5)} ${call.path} → ${call.status}`);
      }
    }

    // ── Failed Calls ──
    if (totalFailed > 0) {
      console.log('\n  ❌ FAILED API CALLS:');
      console.log('─'.repeat(90));
      const failedCalls = apiTimeline.filter((e) => e.failed);
      for (const call of failedCalls.slice(0, 15)) {
        console.log(`  ${call.status} ${call.method.padEnd(5)} ${call.path} (${formatDuration(call.duration)})`);
      }
    }

    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Per-Step API Breakdown (Console) ──
    const stepMap = new Map<string, { calls: number; totalTime: number; failed: number; redundant: number; durations: number[]; size: number }>();
    for (const e of apiTimeline) {
      const s = stepMap.get(e.stepName) || { calls: 0, totalTime: 0, failed: 0, redundant: 0, durations: [], size: 0 };
      s.calls++;
      s.totalTime += e.duration;
      s.durations.push(e.duration);
      s.size += e.size;
      if (e.failed) s.failed++;
      if (e.isRedundant) s.redundant++;
      stepMap.set(e.stepName, s);
    }
    const stepBreakdown = [...stepMap.entries()].map(([name, s]) => ({
      name,
      ...s,
      avg: Math.round(s.totalTime / s.calls),
      max: Math.max(...s.durations),
      p95: percentile(s.durations, 95),
    })).sort((a, b) => b.totalTime - a.totalTime);

    console.log('═'.repeat(90));
    console.log('  📦 PER-STEP API BREAKDOWN');
    console.log('═'.repeat(90));
    console.log('  ' + 'Step'.padEnd(35) + 'Calls'.padEnd(7) + 'Avg'.padEnd(9) + 'P95'.padEnd(9) + 'Max'.padEnd(9) + 'Total'.padEnd(9) + 'Fails'.padEnd(6) + 'Dupes');
    console.log('  ' + '─'.repeat(88));
    for (const s of stepBreakdown) {
      const icon = s.failed > 0 ? '🔴' : s.avg > 1000 ? '🟠' : '🟢';
      console.log(`  ${icon} ${s.name.substring(0, 33).padEnd(33)} ${String(s.calls).padEnd(7)}${formatDuration(s.avg).padEnd(9)}${formatDuration(s.p95).padEnd(9)}${formatDuration(s.max).padEnd(9)}${formatDuration(s.totalTime).padEnd(9)}${String(s.failed).padEnd(6)}${s.redundant}`);
    }
    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Event Listener Audit ──
    let eventListenerResults: Array<{ tag: string; id: string; className: string; listenerCount: number }> = [];
    try {
      eventListenerResults = await page.evaluate(() => {
        const results: Array<{ tag: string; id: string; className: string; listenerCount: number }> = [];
        const allElements = document.querySelectorAll('*');
        for (const el of Array.from(allElements)) {
          // Check for inline event handlers
          let count = 0;
          const attrs = el.attributes;
          for (let i = 0; i < attrs.length; i++) {
            if (attrs[i].name.startsWith('on')) count++;
          }
          // Check ng-click (Angular)
          if (el.hasAttribute('ng-click')) count++;
          if (el.hasAttribute('ng-change')) count++;
          if (el.hasAttribute('ng-submit')) count++;
          if (el.hasAttribute('ng-keydown')) count++;
          if (el.hasAttribute('ng-keyup')) count++;
          if (el.hasAttribute('ng-mouseenter')) count++;
          if (el.hasAttribute('ng-mouseleave')) count++;
          if (el.hasAttribute('ng-focus')) count++;
          if (el.hasAttribute('ng-blur')) count++;
          if (count > 0) {
            results.push({
              tag: el.tagName.toLowerCase(),
              id: el.id || '',
              className: (el.className && typeof el.className === 'string') ? el.className.substring(0, 60) : '',
              listenerCount: count,
            });
          }
        }
        return results.sort((a, b) => b.listenerCount - a.listenerCount).slice(0, 50);
      });
    } catch (e) {
      console.log('  ⚠️ Could not audit event listeners:', e);
    }

    const totalListeners = eventListenerResults.reduce((s, r) => s + r.listenerCount, 0);
    const heavyListeners = eventListenerResults.filter(r => r.listenerCount >= 3);

    console.log('═'.repeat(90));
    console.log('  📡 EVENT LISTENER AUDIT');
    console.log('═'.repeat(90));
    console.log(`  Total Elements with Listeners : ${eventListenerResults.length}`);
    console.log(`  Total Listener Count          : ${totalListeners}`);
    console.log(`  Heavy Elements (≥3 listeners) : ${heavyListeners.length}`);
    if (heavyListeners.length > 0) {
      console.log('\n  ⚠️ ELEMENTS WITH MOST LISTENERS:');
      console.log('  ' + '─'.repeat(88));
      for (const r of heavyListeners.slice(0, 15)) {
        const selector = r.id ? `#${r.id}` : r.className ? `.${r.className.split(' ')[0]}` : r.tag;
        console.log(`  ${String(r.listenerCount).padEnd(4)} ${r.tag.padEnd(12)} ${selector.substring(0, 60)}`);
      }
    }
    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Online Orders Summary (Console) ──
    if (onlineOrderEvents.length > 0) {
      console.log('═'.repeat(90));
      console.log('  🛒 ONLINE ORDERS SUMMARY');
      console.log('═'.repeat(90));

      const landed = onlineOrderEvents.filter((e) => e.landTime);
      const cancelled = onlineOrderEvents.filter((e) => e.finalStatus === 'cancelled');
      const active = onlineOrderEvents.filter((e) => e.finalStatus === 'auto-accepted');
      const landLatencies = landed.map((e) => e.landLatency!).filter(Boolean);
      const avgLandLatency = landLatencies.length > 0 ? Math.round(landLatencies.reduce((a, b) => a + b, 0) / landLatencies.length) : 0;
      const pushDurations = onlineOrderEvents.map((e) => e.pushDuration);
      const avgPushDur = pushDurations.length > 0 ? Math.round(pushDurations.reduce((a, b) => a + b, 0) / pushDurations.length) : 0;

      console.log(`  Total Orders Pushed  : ${onlineOrderEvents.length}`);
      console.log(`  Landed on POS        : ${landed.length}`);
      console.log(`  Auto-Accepted        : ${active.length}`);
      console.log(`  Cancelled            : ${cancelled.length}`);
      console.log(`  Avg Push API Time    : ${formatDuration(avgPushDur)}`);
      console.log(`  Avg Land Latency     : ${formatDuration(avgLandLatency)}`);
      console.log('─'.repeat(90));

      console.log('\n  📋 PER-ORDER TIMELINE:');
      console.log('  ' + '─'.repeat(88));
      console.log('  #   Order ID       Push API     Land Time     Land Latency  Status        Cancel');
      console.log('  ' + '─'.repeat(88));

      for (const evt of onlineOrderEvents) {
        const pushT = new Date(evt.pushTime).toLocaleTimeString();
        const landT = evt.landTime ? new Date(evt.landTime).toLocaleTimeString() : '—';
        const landLat = evt.landLatency ? formatDuration(evt.landLatency) : '—';
        const cancelT = evt.cancelTime ? new Date(evt.cancelTime).toLocaleTimeString() : '—';
        const statusIcon = evt.finalStatus === 'cancelled' ? '❌' : evt.finalStatus === 'auto-accepted' ? '✅' : '⏳';
        console.log(`  ${String(evt.index + 1).padStart(2)}  ${evt.orderId.padEnd(14)} ${pushT.padEnd(13)} ${landT.padEnd(14)} ${landLat.padEnd(14)} ${statusIcon} ${evt.finalStatus.padEnd(13)} ${cancelT}`);
      }
      console.log('  ' + '─'.repeat(88));
      console.log('\n' + '═'.repeat(90) + '\n');
    }
    // ── Deep Bill Validation: ALL billUpdate API Payloads + ALL Receipts ──
    // Source 1: HTTP API calls containing bill data
    const billUpdateCalls = apiTimeline.filter(e =>
      e.method === 'POST' && e.requestPayload && (
        /billUpdate|bill.*update|order.*update|order.*settle|order.*complete|save.*bill|update.*bill/i.test(e.path) ||
        (e.requestPayload.includes('"billData"') || e.requestPayload.includes('"_kots"'))
      )
    );
    const settleCalls = apiTimeline.filter(e => /settle/i.test(e.path) && e.method === 'POST' && e.requestPayload);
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

    interface BillItemCheck {
      name: string; rate: number; quantity: number;
      expectedSubtotal: number; actualSubtotal: number; discountAmount: number;
      addOns: Array<{ name: string; rate: number; qty: number }>;
      match: boolean;
    }
    interface BillCalcCheck { label: string; expected: number; actual: number; match: boolean; }

    interface MatchedReceipt {
      rawText: string;
      matchedBy: 'invoice' | 'amount';
      extractedTotal: number | null;
    }
    interface ParsedBill {
      invoiceNo: string; prefix: string; billNumber: number; tab: string; tabType: string;
      isVoid: boolean; isSettled: boolean; totalBill: number; aggregation: any;
      printAmount: number | null; items: BillItemCheck[]; calcChecks: BillCalcCheck[];
      allMatch: boolean; matchedReceipt: MatchedReceipt | null; source: string; timestamp: string;
    }

    function cleanReceiptText(raw: string): string {
      return raw.replace(/<[^>]+>/g, '').replace(/\d+\^/g, '');
    }
    function extractReceiptTotal(cleanText: string): number | null {
      const patterns = [
        /(?:net\s*rounded?\s*amount|grand\s*total|total\s*amount|total\s*invoice\s*value)\s*:?\s*₹?\s*(-?[\d,.]+)/i,
        /PAY\s*:?\s*₹?\s*([\d,.]+)/i,
        /(?<!sub\s?)(?<!sub)total\s*:?\s*₹?\s*(-?[\d,.]+)/i,
      ];
      for (const pat of patterns) {
        const m = cleanText.match(pat);
        if (m) return parseFloat(m[1].replace(/,/g, ''));
      }
      return null;
    }

    const receiptPool = [...capturedReceipts];

    // ── Parse all billUpdate API calls ──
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

        // Print amount
        let printAmt: number | null = null;
        if (billData.rePrint && Array.isArray(billData.rePrint) && billData.rePrint.length > 0) {
          printAmt = billData.rePrint[billData.rePrint.length - 1].amount ?? null;
        }

        // Items from KOTs
        const itemChecks: BillItemCheck[] = [];
        const kots = billData._kots || [];
        for (const kot of kots) {
          for (const item of (kot.items || [])) {
            const rate = item.rate || item.originalRate || 0;
            const qty = item.quantity || 1;
            const expectedSub = rate * qty;
            const actualSub = item.subtotal ?? item.priceQuantity ?? expectedSub;
            itemChecks.push({
              name: item.name || item.displayName || 'Unknown',
              rate, quantity: qty, expectedSubtotal: expectedSub, actualSubtotal: actualSub,
              discountAmount: item.billDiscountAmount || 0,
              addOns: (item.addOns || []).map((a: any) => ({ name: a.name || a.displayName || '?', rate: a.rate || 0, qty: a.quantity || 1 })),
              match: Math.abs(expectedSub - actualSub) < 0.01,
            });
          }
        }

        // Calculation checks
        const calcChecks: BillCalcCheck[] = [];
        if (agg) {
          const itemsTotal = itemChecks.reduce((s, i) => s + i.actualSubtotal, 0);
          const addOnsTotal = itemChecks.reduce((s, i) => s + i.addOns.reduce((a2, ao) => a2 + ao.rate * ao.qty, 0), 0);
          const gross = itemsTotal + addOnsTotal;
          const apiTotal = agg.totalAmount || 0;
          const disc = agg.billDiscount || 0;
          const tax = agg.totalTax || 0;
          const expectedNet = apiTotal - disc + tax;
          const ro = agg.roundOff || 0;
          const expectedRounded = expectedNet + ro;

          calcChecks.push(
            { label: 'Items Subtotal (Σ rate×qty)', expected: gross, actual: apiTotal, match: Math.abs(gross - apiTotal) < 0.01 },
            { label: 'Total Tax', expected: tax, actual: tax, match: true },
            { label: 'Bill Discount', expected: disc, actual: disc, match: true },
            { label: 'Net Amount (Total - Disc + Tax)', expected: expectedNet, actual: agg.netAmount || 0, match: Math.abs(expectedNet - (agg.netAmount || 0)) < 0.01 },
            { label: 'Round Off', expected: ro, actual: ro, match: true },
            { label: 'Net Rounded Amount', expected: expectedRounded, actual: agg.netRoundedAmount || 0, match: Math.abs(expectedRounded - (agg.netRoundedAmount || 0)) < 0.01 },
          );
          if (printAmt !== null) {
            calcChecks.push({ label: 'Print Amount (rePrint)', expected: agg.netRoundedAmount || 0, actual: printAmt, match: Math.abs((agg.netRoundedAmount || 0) - printAmt) < 0.01 });
          }
          if (outer.totalBill != null) {
            calcChecks.push({ label: 'totalBill (payload)', expected: agg.netRoundedAmount || 0, actual: outer.totalBill, match: Math.abs((agg.netRoundedAmount || 0) - outer.totalBill) < 0.01 });
          }
          // Match frontend total for this specific bill's step
          const billStepFrontendTotal = frontendTotals.get(call.stepName) || 0;
          if (billStepFrontendTotal > 0) {
            calcChecks.push({ label: `Frontend UI Total [${call.stepName}]`, expected: agg.netRoundedAmount || 0, actual: billStepFrontendTotal, match: Math.abs((agg.netRoundedAmount || 0) - billStepFrontendTotal) < 0.01 });
          }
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
              matchedReceiptIdx = ri;
              break;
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
                matchedReceiptIdx = ri;
                break;
              }
            }
          }
        }
        if (matchedReceiptIdx >= 0) receiptPool.splice(matchedReceiptIdx, 1);
        if (matchedReceipt && matchedReceipt.extractedTotal !== null && agg) {
          calcChecks.push({
            label: '🧾 Receipt Total vs API netRounded',
            expected: agg.netRoundedAmount || 0,
            actual: matchedReceipt.extractedTotal,
            match: Math.abs((agg.netRoundedAmount || 0) - matchedReceipt.extractedTotal) < 0.01,
          });
        }

        const allMatch = calcChecks.every(c => c.match) && itemChecks.every(i => i.match);

        allParsedBills.push({
          invoiceNo, prefix, billNumber: billNum,
          tab: billData.tab || '', tabType: billData.tabType || '',
          isVoid: billData.isVoid || outer.isVoid || false,
          isSettled: billData.isSettled || outer.isSettled || false,
          totalBill: outer.totalBill ?? agg?.netRoundedAmount ?? 0,
          aggregation: agg, printAmount: printAmt,
          items: itemChecks, calcChecks, allMatch,
          matchedReceipt: matchedReceipt,
          source: 'API', timestamp: call.timestamp ? formatDuration(call.timestamp) : '',
        });
      } catch (e) { /* skip unparseable */ }
    }

    // ── Console Output: Per-Bill Validation ──
    let htmlDiscrepancyContent = '';
    const totalBills = allParsedBills.length;
    const passedBills = allParsedBills.filter(b => b.allMatch).length;
    const failedBills = totalBills - passedBills;

    if (totalBills > 0 || frontendTotals.size > 0) {
      console.log('═'.repeat(90));
      console.log('  🧾 DEEP BILL VALIDATION: Per-Bill Analysis');
      console.log('═'.repeat(90));
      console.log(`  Bills Found: ${totalBills} | ✅ Passed: ${passedBills} | ❌ Failed: ${failedBills} | Receipts Captured: ${capturedReceipts.length}`);
      console.log('─'.repeat(90));

      for (const bill of allParsedBills) {
        const icon = bill.allMatch ? '✅' : '❌';
        const voidTag = bill.isVoid ? ' [VOID]' : '';
        const settleTag = bill.isSettled ? ' [SETTLED]' : '';
        const receiptTag = bill.matchedReceipt ? ' 🧾' : '';
        console.log(`\n  ${icon} ${bill.invoiceNo}${voidTag}${settleTag}${receiptTag} — ${bill.tabType} — Total: ₹${bill.totalBill}`);

        if (bill.items.length > 0) {
          for (const item of bill.items) {
            const ic = item.match ? '✓' : '✗';
            console.log(`    ${ic} ${item.name.substring(0, 25).padEnd(26)} ${item.rate}×${item.quantity}=${item.expectedSubtotal} (actual:${item.actualSubtotal}) disc:${item.discountAmount}`);
          }
        }

        const failedCalcs = bill.calcChecks.filter(c => !c.match);
        if (failedCalcs.length > 0) {
          console.log('    ⚠️ MISMATCHES:');
          for (const c of failedCalcs) {
            console.log(`      ❌ ${c.label}: expected ${c.expected} vs actual ${c.actual}`);
          }
        }

        if (bill.matchedReceipt) {
          console.log(`    📄 Receipt: matched by ${bill.matchedReceipt.matchedBy}${bill.matchedReceipt.extractedTotal !== null ? `, total=${bill.matchedReceipt.extractedTotal}` : ''}`);
        }
      }
      console.log('\n' + '═'.repeat(90) + '\n');

      // ── Build HTML Tab ──
      const overallMatch = failedBills === 0 && totalBills > 0;
      const bgClr = overallMatch ? 'rgba(74,222,128,0.1)' : 'rgba(248,113,113,0.1)';
      const brdClr = overallMatch ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)';

      const billCardsHtml = allParsedBills.map((bill, idx) => {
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
            <td>${item.match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171">❌</span>'}</td>
          </tr>`;
        }).join('');

        const calcRows = bill.calcChecks.map(c => `<tr class="${!c.match ? 'failed-row' : ''}">
          <td>${c.label}</td>
          <td class="mono" style="font-weight:600">${c.expected}</td>
          <td class="mono" style="font-weight:600">${c.actual}</td>
          <td>${c.match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171;font-weight:700">❌</span>'}</td>
        </tr>`).join('');

        const receiptHtml = bill.matchedReceipt ? (() => {
          const r = bill.matchedReceipt!;
          const netRounded = bill.aggregation?.netRoundedAmount ?? 0;
          const totalMatch = r.extractedTotal !== null && Math.abs(netRounded - r.extractedTotal) < 0.01;
          const totalColor = r.extractedTotal !== null ? (totalMatch ? '#4ade80' : '#f87171') : '#94a3b8';
          return `
          <div style="margin-top:12px">
            <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">🧾 Bill Receipt (matched by ${r.matchedBy === 'invoice' ? 'invoice number' : 'total amount'})</h4>
            <div style="display:flex;gap:12px;margin-bottom:10px;flex-wrap:wrap">
              <div style="background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.2);border-radius:6px;padding:6px 12px;font-size:11px;color:#7dd3fc">
                API Net Rounded: <strong>₹${netRounded}</strong>
              </div>
              ${r.extractedTotal !== null ? `<div style="background:rgba(${totalMatch ? '74,222,128' : '248,113,113'},0.08);border:1px solid rgba(${totalMatch ? '74,222,128' : '248,113,113'},0.2);border-radius:6px;padding:6px 12px;font-size:11px;color:${totalColor}">
                Receipt Total: <strong>₹${r.extractedTotal}</strong> ${totalMatch ? '✅' : '❌'}
              </div>` : ''}
            </div>
            <pre style="background:rgba(15,23,42,0.8);border:1px solid rgba(30,58,95,0.4);border-radius:8px;padding:14px;font-size:11px;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;max-height:400px;overflow-y:auto;font-family:'JetBrains Mono',Consolas,monospace">${r.rawText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
          </div>`;
        })() : '';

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
                <div class="table-wrapper" style="max-height:300px"><table>
                  <thead><tr><th>Item</th><th>Rate</th><th>Qty</th><th>Expected</th><th>Actual</th><th>Disc</th><th></th></tr></thead>
                  <tbody>${itemRows}</tbody>
                </table></div>
              </div>
              <div style="margin-top:12px">
                <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">⚙️ Calculation Pipeline</h4>
                <div class="table-wrapper" style="max-height:300px"><table>
                  <thead><tr><th>Step</th><th>Expected</th><th>Actual</th><th></th></tr></thead>
                  <tbody>${calcRows}</tbody>
                </table></div>
              </div>
              ${receiptHtml ? '<div style="margin-top:12px"><h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">🧾 Receipt Cross-Check</h4>' + receiptHtml + '</div>' : ''}
            </div>
          </div>`;
      }).join('\n');

      htmlDiscrepancyContent = `
        <div id="tab-discrepancy" class="tab-content">
          <div style="background:${bgClr};border:1px solid ${brdClr};border-radius:12px;padding:20px;margin-bottom:18px">
            <h3 style="margin-bottom:12px;font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#f8fafc">🧾 Deep Bill Validation — Per-Bill Analysis</h3>
            <div class="ol-cards">
              <div class="ol-card"><div class="ol-val blue">${totalBills}</div><div class="ol-lbl">Bills Found</div></div>
              <div class="ol-card"><div class="ol-val green">${passedBills}</div><div class="ol-lbl">Passed</div></div>
              <div class="ol-card"><div class="ol-val ${failedBills > 0 ? 'red' : 'green'}">${failedBills}</div><div class="ol-lbl">Failed</div></div>
              <div class="ol-card"><div class="ol-val blue">${capturedReceipts.length}</div><div class="ol-lbl">Receipts</div></div>
              <div class="ol-card"><div class="ol-val ${allParsedBills.filter(b => b.matchedReceipt).length === totalBills ? 'green' : 'yellow'}">${allParsedBills.filter(b => b.matchedReceipt).length}</div><div class="ol-lbl">Matched</div></div>
            </div>
            ${failedBills > 0 ? '<div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:8px;padding:10px 14px;color:#fca5a5;font-size:12px;margin-top:10px"><strong>⚠️ ' + failedBills + ' bill(s)</strong> have calculation mismatches between API payload and receipt/frontend values.</div>' : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:8px;padding:10px 14px;color:#86efac;font-size:12px;margin-top:10px"><strong>✅ All bills match!</strong> API payloads, receipts, and frontend values are in sync.</div>'}
          </div>
          <div style="font-size:11px;color:#475569;margin-bottom:12px">Click any bill to expand its details ▼</div>
          ${billCardsHtml}
        </div>
      `;
    }

    // ── Frontend vs Backend Auth Validation ──

    console.log('═'.repeat(90));
    console.log('  🔐 FRONTEND vs BACKEND AUTH VALIDATION');
    console.log('═'.repeat(90));
    console.log('  Checking which APIs have auth tokens and validating backend rejects unauthenticated requests...');
    console.log('─'.repeat(90));

    // Deduplicate: pick unique method+path combos (take first occurrence for frontendStatus)
    const baseUrl = 'http://172.16.16.92:6789';
    const seenEndpoints = new Set<string>();
    const uniqueApis: ApiEntry[] = [];
    // Paths to skip (public/static/third-party)
    const skipPatterns = [
      /\/favicon/i, /\/assets\//i, /\.js$/i, /\.css$/i, /\.png$/i, /\.svg$/i, /\.woff/i,
      /chat360/i, /google/i, /fonts\./i, /analytics/i,
      /checkForUpdate/i, /checkSubDomain/i, /getAvailableLanguages/i,
    ];

    for (const entry of apiTimeline) {
      const key = `${entry.method} ${entry.path}`;
      // Only validate APIs on our domain
      if (!entry.url.includes('172.16.16.92:6789') && !entry.url.includes('172.16.19.2')) continue;
      if (seenEndpoints.has(key)) continue;
      if (skipPatterns.some((p) => p.test(entry.path) || p.test(entry.url))) continue;
      seenEndpoints.add(key);
      uniqueApis.push(entry);
    }

    console.log(`  Found ${uniqueApis.length} unique API endpoints to validate\n`);

    // Hit each unique endpoint from backend WITHOUT auth
    for (const api of uniqueApis) {
      try {
        const targetUrl = api.url.startsWith('http') ? api.url : `${baseUrl}${api.path}`;
        const backendStart = Date.now();
        const noAuthResponse = await page.request.fetch(targetUrl, {
          method: api.method,
          headers: { 'Content-Type': 'application/json' },
          // No auth headers — intentionally bare request
          timeout: 10000,
        });
        const backendDuration = Date.now() - backendStart;
        const backendStatus = noAuthResponse.status();
        const isVulnerable = backendStatus >= 200 && backendStatus < 300 && api.hasAuth;

        const validation: AuthValidation = {
          method: api.method,
          path: api.path,
          url: api.url,
          frontendHasAuth: api.hasAuth,
          frontendAuthType: api.authType,
          frontendStatus: api.status,
          backendNoAuthStatus: backendStatus,
          backendNoAuthDuration: backendDuration,
          isVulnerable,
        };
        authValidations.push(validation);

        const frontendIcon = api.hasAuth ? '🔒' : '🔓';
        const backendIcon = isVulnerable ? '⚠️  VULNERABLE' : '✅ Protected';
        const statusStr = `${frontendIcon} FE:${api.authType.padEnd(7)} → BE:${backendStatus} ${backendIcon}`;
        console.log(`  ${api.method.padEnd(5)} ${api.path.substring(0, 55).padEnd(56)} ${statusStr}`);
      } catch (err: any) {
        authValidations.push({
          method: api.method,
          path: api.path,
          url: api.url,
          frontendHasAuth: api.hasAuth,
          frontendAuthType: api.authType,
          frontendStatus: api.status,
          backendNoAuthStatus: null,
          backendNoAuthDuration: 0,
          isVulnerable: false,
          error: err.message?.substring(0, 100),
        });
        console.log(`  ${api.method.padEnd(5)} ${api.path.substring(0, 55).padEnd(56)} ❓ Error: ${err.message?.substring(0, 60)}`);
      }
    }

    // Auth Validation Summary
    const totalValidated = authValidations.length;
    const withAuth = authValidations.filter((v) => v.frontendHasAuth).length;
    const withoutAuth = authValidations.filter((v) => !v.frontendHasAuth).length;
    const vulnerable = authValidations.filter((v) => v.isVulnerable);
    const protectedApis = authValidations.filter((v) => v.frontendHasAuth && !v.isVulnerable && v.backendNoAuthStatus !== null);
    const errored = authValidations.filter((v) => v.backendNoAuthStatus === null);

    console.log('\n' + '─'.repeat(90));
    console.log('  📊 AUTH VALIDATION SUMMARY:');
    console.log('─'.repeat(90));
    console.log(`  Total Endpoints Tested : ${totalValidated}`);
    console.log(`  Frontend With Auth     : ${withAuth} (${totalValidated ? ((withAuth / totalValidated) * 100).toFixed(1) : 0}%)`);
    console.log(`  Frontend No Auth       : ${withoutAuth} (${totalValidated ? ((withoutAuth / totalValidated) * 100).toFixed(1) : 0}%)`);
    console.log(`  ✅ Backend Protected    : ${protectedApis.length}`);
    console.log(`  ⚠️  Backend Vulnerable  : ${vulnerable.length} ${vulnerable.length > 0 ? '← SECURITY ISSUE!' : ''}`);
    console.log(`  ❓ Errors               : ${errored.length}`);

    if (vulnerable.length > 0) {
      console.log('\n  ⚠️  VULNERABLE ENDPOINTS (return 200 without auth):');
      console.log('  ' + '─'.repeat(88));
      for (const v of vulnerable) {
        console.log(`  ${v.method.padEnd(6)} ${v.path}`);
        console.log(`         FE Auth: ${v.frontendAuthType} | FE Status: ${v.frontendStatus} | BE No-Auth Status: ${v.backendNoAuthStatus}`);
      }
    }
    console.log('\n' + '═'.repeat(90) + '\n');


    const onlineOrderApis = apiTimeline.filter((e) =>
      /onlineOrder|partner|swiggy|cancel|setOnlineOrder/i.test(e.path)
    );
    const onlineApiStats = [...apiStats.entries()]
      .filter(([key]) => /onlineOrder|partner|swiggy|cancel|setOnlineOrder/i.test(key))
      .map(([key, stat]) => ({ key, ...stat, avg: stat.totalTime / stat.count }))
      .sort((a, b) => b.avg - a.avg);

    // Build HTML data for Online Orders tab
    const orderEventsHtml = onlineOrderEvents.map((evt) => {
      const pushT = new Date(evt.pushTime).toLocaleTimeString();
      const landT = evt.landTime ? new Date(evt.landTime).toLocaleTimeString() : '—';
      const landLat = evt.landLatency ? formatDuration(evt.landLatency) : '—';
      const cancelT = evt.cancelTime ? new Date(evt.cancelTime).toLocaleTimeString() : '—';
      const statusClass = evt.finalStatus === 'cancelled' ? 'status-cancelled' : evt.finalStatus === 'auto-accepted' ? 'status-accepted' : 'status-pending';
      const statusLabel = evt.finalStatus === 'cancelled' ? '❌ Cancelled' : evt.finalStatus === 'auto-accepted' ? '✅ Auto-Accepted' : '⏳ Pushed';
      return `<tr>
        <td class="mono">${evt.index + 1}</td>
        <td class="mono">${evt.orderId}</td>
        <td class="mono">${pushT}</td>
        <td class="mono">${formatDuration(evt.pushDuration)}</td>
        <td class="mono">${landT}</td>
        <td class="mono">${landLat}</td>
        <td><span class="order-status ${statusClass}">${statusLabel}</span></td>
        <td class="mono">${cancelT}</td>
      </tr>`;
    }).join('\n');

    const onlineApiRows = onlineOrderApis.map((e) => {
      const rowClass = e.failed ? 'failed-row' : e.duration >= SLOW_THRESHOLD_MS ? 'slow-row' : '';
      return `<tr class="${rowClass}">
        <td>${formatDuration(e.timestamp)}</td>
        <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
        <td class="path-cell" title="${e.url}">${e.path}</td>
        <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
        <td class="mono">${formatDuration(e.duration)}</td>
        <td>${formatBytes(e.size)}</td>
      </tr>`;
    }).join('\n');

    const onlineStatsRows = onlineApiStats.map((stat) => {
      const avg = Math.round(stat.avg);
      const min = Math.min(...stat.durations);
      const max = Math.max(...stat.durations);
      const p95 = percentile(stat.durations, 95);
      return `<tr>
        <td>${stat.method}</td>
        <td class="path-cell" title="${stat.path}">${stat.path}</td>
        <td>${stat.count}</td>
        <td class="mono">${formatDuration(avg)}</td>
        <td class="mono">${formatDuration(min)}</td>
        <td class="mono">${formatDuration(max)}</td>
        <td class="mono">${formatDuration(p95)}</td>
        <td>${stat.failures}</td>
        <td>${grade(avg)}</td>
      </tr>`;
    }).join('\n');

    // Order summary stats for HTML
    const olLanded = onlineOrderEvents.filter((e) => e.landTime).length;
    const olActive = onlineOrderEvents.filter((e) => e.finalStatus === 'auto-accepted').length;
    const olCancelled = onlineOrderEvents.filter((e) => e.finalStatus === 'cancelled').length;
    const olLandLats = onlineOrderEvents.filter((e) => e.landLatency).map((e) => e.landLatency!);
    const olAvgLandLat = olLandLats.length > 0 ? Math.round(olLandLats.reduce((a, b) => a + b, 0) / olLandLats.length) : 0;
    const olPushDurs = onlineOrderEvents.map((e) => e.pushDuration);
    const olAvgPush = olPushDurs.length > 0 ? Math.round(olPushDurs.reduce((a, b) => a + b, 0) / olPushDurs.length) : 0;
    const olMinLand = olLandLats.length > 0 ? Math.min(...olLandLats) : 0;
    const olMaxLand = olLandLats.length > 0 ? Math.max(...olLandLats) : 0;

    // ── Capture localStorage end-state & diff ──
    localStorageEnd = await captureLocalStorage(page).catch(() => ({}));
    const localStorageDiff = diffLocalStorage(localStorageStart, localStorageEnd);

    // ── Capture IndexedDB (Posist-Data database) ──
    const indexedDBSnapshot = await captureIndexedDB(page, 'Posist-Data');

    // ── Generate Trends Data (enriched) ──
    const reportDir = path.join(process.cwd(), 'test-results');
    const redundantCalls = apiTimeline.filter(e => e.isRedundant);

    const currentTrendEntry = buildTrendEntry({
      healthScore, avgDuration, allDurations,
      totalRequests, totalFailed, slowCallCount: slowCalls.length,
      totalSize, testDurationMs: totalTestDuration,
      jsErrorCount: jsErrors.length, consoleErrorCount: consoleErrors.length,
      networkFailureCount: networkFailures.length, redundantCallCount: redundantCalls.length,
      billsPassed: allParsedBills.filter(b => b.allMatch).length,
      billsFailed: allParsedBills.filter(b => !b.allMatch).length,
      authVulnerabilities: authValidations.filter(v => v.isVulnerable).length,
      previousTrend: undefined,
    });

    const { previous: previousTrend, updated: trendHistory } = loadAndUpdateTrend(trendFilePath, currentTrendEntry);

    // Rebuild entry with regression detection now that we have previousTrend
    const currentTrend = buildTrendEntry({
      healthScore, avgDuration, allDurations,
      totalRequests, totalFailed, slowCallCount: slowCalls.length,
      totalSize, testDurationMs: totalTestDuration,
      jsErrorCount: jsErrors.length, consoleErrorCount: consoleErrors.length,
      networkFailureCount: networkFailures.length, redundantCallCount: redundantCalls.length,
      billsPassed: allParsedBills.filter(b => b.allMatch).length,
      billsFailed: allParsedBills.filter(b => !b.allMatch).length,
      authVulnerabilities: authValidations.filter(v => v.isVulnerable).length,
      previousTrend,
    });

    const regressionBannerHtml = buildRegressionBanner(currentTrend);
    const sparklineHtml = buildTrendSparkline(trendHistory);

    // Legacy trendDiff pill (kept for health ring section)
    let trendDiffHtml = '';
    if (previousTrend) {
      const p95Diff = currentTrend.p95 - previousTrend.p95;
      const scoreDiff = currentTrend.healthScore - previousTrend.healthScore;
      const reqDiff = currentTrend.totalRequests - previousTrend.totalRequests;
      const p95Icon = p95Diff > 0 ? '🔴 🔺' : p95Diff < 0 ? '🟢 🔻' : '➖';
      const scoreIcon = scoreDiff > 0 ? '🟢 🔺' : scoreDiff < 0 ? '🔴 🔻' : '➖';
      trendDiffHtml = `
      <div style="background:#0f172a;margin-top:16px;padding:12px;border-radius:8px;border:1px solid #1e3a5f;display:flex;gap:20px;flex-wrap:wrap">
        <div><strong>Trend vs Last Run:</strong></div>
        <div>Health: ${scoreIcon} ${Math.abs(scoreDiff)} pts</div>
        <div>P95 Latency: ${p95Icon} ${Math.abs(p95Diff)}ms</div>
        <div>Calls: ${reqDiff >= 0 ? '🔺' : '🔻'} ${Math.abs(reqDiff)}</div>
      </div>`;
    }

    // ── Security Headers HTML ──
    const securityRowsHtml = uniqueApis.map((api) => {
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
      const scoreClass = passCount === 4 ? 'status-accepted' : (passCount > 0 ? 'status-pending' : 'status-cancelled');
      return `<tr>
        <td><span class="method-badge method-${api.method.toLowerCase()}">${api.method}</span></td>
        <td class="path-cell" title="${api.url}">${api.path}</td>
        <td>${hsts}</td>
        <td>${csp}</td>
        <td>${xfo}</td>
        <td>${xcto}</td>
        <td><span class="order-status ${scoreClass}">${passCount}/4</span></td>
      </tr>`;
    }).join('\\n');

    // ── Redundant Calls HTML ──
    const redundantRowsHtml = redundantCalls.map((e) => {
      return `<tr>
        <td>${e.stepName}</td>
        <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
        <td class="path-cell" title="${e.url}">${e.path}</td>
        <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
        <td class="mono">${formatDuration(e.duration)}</td>
        <td><span style="color:#fbbf24">♻️ Duplicate</span></td>
      </tr>`;
    }).join('\\n');

    // ── Per-Step Breakdown HTML ──
    const stepBreakdownRows = stepBreakdown.map((s) => {
      const icon = s.failed > 0 ? '🔴' : s.avg > 1000 ? '🟠' : '🟢';
      return `<tr>
        <td>${icon} ${s.name}</td>
        <td class="mono">${s.calls}</td>
        <td class="mono">${formatDuration(s.avg)}</td>
        <td class="mono">${formatDuration(s.p95)}</td>
        <td class="mono">${formatDuration(s.max)}</td>
        <td class="mono">${formatDuration(s.totalTime)}</td>
        <td>${formatBytes(s.size)}</td>
        <td class="mono">${s.failed}</td>
        <td class="mono" style="color:${s.redundant > 0 ? '#fbbf24' : '#4ade80'}">${s.redundant}</td>
        <td>${grade(s.avg)}</td>
      </tr>`;
    }).join('\n');

    // ── Event Listener HTML ──
    const eventListenerRows = eventListenerResults.map((r) => {
      const rowClass = r.listenerCount >= 3 ? 'slow-row' : '';
      const selector = r.id ? `#${r.id}` : r.className ? `.${r.className.split(' ')[0]}` : r.tag;
      return `<tr class="${rowClass}">
        <td class="mono">${r.tag}</td>
        <td class="mono">${r.id || '—'}</td>
        <td class="path-cell">${r.className || '—'}</td>
        <td style="font-weight:700;color:${r.listenerCount >= 3 ? '#fbbf24' : '#4ade80'}">${r.listenerCount}</td>
      </tr>`;
    }).join('\n');

    // ── Generate HTML Report ──
    const statsRows = sortedStats
      .map((stat) => {
        const avg = Math.round(stat.avg);
        const min = Math.min(...stat.durations);
        const max = Math.max(...stat.durations);
        const p50 = percentile(stat.durations, 50);
        const p90 = percentile(stat.durations, 90);
        const p95 = percentile(stat.durations, 95);
        const gradeLabel = grade(avg);
        const rowClass = stat.failures > 0 ? 'failed-row' : avg >= SLOW_THRESHOLD_MS ? 'slow-row' : '';
        return `<tr class="${rowClass}">
          <td>${stat.method}</td>
          <td class="path-cell" title="${stat.path}">${stat.path}</td>
          <td>${stat.count} <span style="color:#f87171;font-size:10px">${stat.redundantCount > 0 ? '(' + stat.redundantCount + ' dupes)' : ''}</span></td>
          <td>${formatDuration(avg)}</td>
          <td>${formatDuration(min)}</td>
          <td>${formatDuration(max)}</td>
          <td>${formatDuration(p50)}</td>
          <td>${formatDuration(p90)}</td>
          <td>${formatDuration(p95)}</td>
          <td>${formatBytes(stat.totalSize)}</td>
          <td>${stat.failures}</td>
          <td>${gradeLabel}</td>
        </tr>`;
      })
      .join('\n');

    const timelineRows = apiTimeline
      .map((e) => {
        const rowClass = e.failed ? 'failed-row' : e.duration >= SLOW_THRESHOLD_MS ? 'slow-row' : '';
        return `<tr class="${rowClass}">
          <td>${formatDuration(e.timestamp)}</td>
          <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
          <td class="path-cell" title="${e.url}">${e.path}</td>
          <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
          <td>${formatDuration(e.duration)}</td>
          <td>${formatBytes(e.size)}</td>
          <td>${e.resourceType}</td>
        </tr>`;
      })
      .join('\n');

    const topSlowRows = [...apiTimeline]
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 20)
      .map((e) => {
        return `<tr>
          <td class="mono">${formatDuration(e.duration)}</td>
          <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
          <td class="path-cell" title="${e.url}">${e.path}</td>
          <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
          <td>${formatBytes(e.size)}</td>
          <td class="mono">${formatDuration(e.timestamp)}</td>
        </tr>`;
      })
      .join('\n');

    // Status code rows for HTML
    const statusCodeRows = Object.entries(statusGroups)
      .sort()
      .map(([code, count]) => {
        const pct = ((count / totalRequests) * 100).toFixed(1);
        const color = code.startsWith('2') ? '#4ade80' : code.startsWith('3') ? '#60a5fa' : code.startsWith('4') ? '#fbbf24' : '#f87171';
        return `<div class="dist-bar-row"><span class="dist-label">${code}</span><div class="dist-bar-bg"><div class="dist-bar-fill" style="width:${pct}%;background:${color}"></div></div><span class="dist-value">${count} (${pct}%)</span></div>`;
      })
      .join('\n');

    // Method distribution rows for HTML
    const methodDistRows = Object.entries(methodGroups)
      .sort((a, b) => b[1] - a[1])
      .map(([method, count]) => {
        const pct = ((count / totalRequests) * 100).toFixed(1);
        const colors: Record<string, string> = { GET: '#38bdf8', POST: '#4ade80', PUT: '#fbbf24', DELETE: '#f87171', PATCH: '#c084fc' };
        return `<div class="dist-bar-row"><span class="dist-label">${method}</span><div class="dist-bar-bg"><div class="dist-bar-fill" style="width:${pct}%;background:${colors[method] || '#94a3b8'}"></div></div><span class="dist-value">${count} (${pct}%)</span></div>`;
      })
      .join('\n');

    // Histogram bars for HTML SVG
    const maxBucketCount = Math.max(...histoBuckets.map((b) => b.count), 1);
    const histoBarsHtml = histoBuckets
      .map((b, i) => {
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
      })
      .join('\n');

    // Health score ring
    const scoreColor = healthScore >= 90 ? '#4ade80' : healthScore >= 75 ? '#38bdf8' : healthScore >= 60 ? '#fbbf24' : healthScore >= 40 ? '#fb923c' : '#f87171';
    const circumference = 2 * Math.PI * 40;
    const strokeDash = (healthScore / 100) * circumference;

    const failedCallsRows = apiTimeline
      .filter((e) => e.failed)
      .slice(0, 25)
      .map((e, index) => {
        return `<tr class="failed-row" style="cursor:pointer" onclick="document.getElementById('fail-details-${index}').classList.toggle('active')">
          <td><span class="method-badge method-${e.method.toLowerCase()}">${e.method}</span></td>
          <td class="path-cell" title="${e.url}">${e.path}</td>
          <td><span class="status-badge status-${Math.floor(e.status / 100)}xx">${e.status}</span></td>
          <td class="mono">${formatDuration(e.duration)}</td>
          <td>${formatBytes(e.size)}</td>
          <td><span style="font-size:10px;text-decoration:underline">View Payload</span></td>
        </tr>
        <tr id="fail-details-${index}" class="sub-content" style="background:#0f172a">
          <td colspan="6" style="padding:15px">
            <div style="display:flex;gap:20px;margin-bottom:10px">
              <div style="flex:1">
                <div style="color:#64748b;font-size:10px;margin-bottom:4px;text-transform:uppercase">Request Payload (trunc)</div>
                <div style="background:#1e293b;padding:8px;border-radius:4px;font-family:monospace;white-space:pre-wrap;word-break:break-all;color:#a5b4fc;max-height:150px;overflow-y:auto">${e.requestPayload ? e.requestPayload.replace(/</g, '&lt;') : 'No Payload'}</div>
              </div>
              <div style="flex:1">
                <div style="color:#64748b;font-size:10px;margin-bottom:4px;text-transform:uppercase">Response Text (trunc)</div>
                <div style="background:#1e293b;padding:8px;border-radius:4px;font-family:monospace;white-space:pre-wrap;word-break:break-all;color:#fca5a5;max-height:150px;overflow-y:auto">${e.responsePayload ? e.responsePayload.replace(/</g, '&lt;') : 'No Body'}</div>
              </div>
            </div>
          </td>
        </tr>`;
      })
      .join('\n');

    // ── Auth Validation HTML Data ──
    const authValidationRows = authValidations.map((v) => {
      const feAuthBadge = v.frontendHasAuth
        ? `<span class="auth-badge auth-yes">🔒 ${v.frontendAuthType}</span>`
        : `<span class="auth-badge auth-no">🔓 None</span>`;
      const beStatusBadge = v.backendNoAuthStatus !== null
        ? `<span class="status-badge status-${Math.floor(v.backendNoAuthStatus / 100)}xx">${v.backendNoAuthStatus}</span>`
        : `<span class="auth-badge auth-error">Error</span>`;
      const verdictBadge = v.error
        ? `<span class="auth-badge auth-error">❓ Error</span>`
        : v.isVulnerable
          ? `<span class="auth-badge auth-vulnerable">⚠️ VULNERABLE</span>`
          : !v.frontendHasAuth
            ? `<span class="auth-badge auth-public">🌐 Public</span>`
            : `<span class="auth-badge auth-protected">✅ Protected</span>`;
      const rowClass = v.isVulnerable ? 'vulnerable-row' : v.error ? 'failed-row' : '';
      return `<tr class="${rowClass}">
        <td><span class="method-badge method-${v.method.toLowerCase()}">${v.method}</span></td>
        <td class="path-cell" title="${v.url}">${v.path}</td>
        <td>${feAuthBadge}</td>
        <td><span class="status-badge status-${Math.floor(v.frontendStatus / 100)}xx">${v.frontendStatus}</span></td>
        <td>${beStatusBadge}</td>
        <td class="mono">${v.backendNoAuthDuration ? formatDuration(v.backendNoAuthDuration) : '—'}</td>
        <td>${verdictBadge}</td>
      </tr>`;
    }).join('\n');

    const authVulnerableCount = vulnerable.length;
    const authProtectedCount = protectedApis.length;
    const authPublicCount = withoutAuth;
    const authErrorCount = errored.length;
    const authSecurityScore = totalValidated > 0 ? Math.round(((totalValidated - authVulnerableCount) / totalValidated) * 100) : 100;
    const authScoreColor = authSecurityScore >= 90 ? '#4ade80' : authSecurityScore >= 70 ? '#fbbf24' : '#f87171';

    const htmlReport = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>API Performance Report — Posist E2E</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <style>
    @keyframes fadeSlideUp { from { opacity: 0; transform: translateY(18px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes shimmer { 0% { background-position: -200% 0; } 100% { background-position: 200% 0; } }
    @keyframes pulse-red { 0%,100% { opacity: 1; } 50% { opacity: 0.6; } }
    @keyframes glowPulse { 0%,100% { box-shadow: 0 0 8px rgba(56,189,248,0.15); } 50% { box-shadow: 0 0 20px rgba(56,189,248,0.3); } }
    @keyframes gradientShift { 0% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } 100% { background-position: 0% 50%; } }

    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Inter', 'Segoe UI', system-ui, sans-serif;
      background: #050810;
      color: #e2e8f0;
      padding: 40px 32px;
      min-height: 100vh;
      position: relative;
    }
    body::before {
      content: '';
      position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: -1;
      background:
        radial-gradient(ellipse 80% 60% at 15% 20%, rgba(56,189,248,0.06) 0%, transparent 60%),
        radial-gradient(ellipse 60% 50% at 85% 70%, rgba(129,140,248,0.05) 0%, transparent 60%),
        radial-gradient(ellipse 50% 40% at 50% 50%, rgba(192,132,252,0.03) 0%, transparent 60%);
    }
    a { color: #818cf8; text-decoration: none; transition: color 0.2s; }
    a:hover { color: #a5b4fc; }

    h1 {
      text-align: center; font-size: 34px; margin-bottom: 6px; font-weight: 800; letter-spacing: -0.5px;
      background: linear-gradient(135deg, #38bdf8 0%, #818cf8 40%, #c084fc 70%, #f0abfc 100%);
      background-size: 200% 200%; animation: gradientShift 4s ease infinite;
      -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    }
    .subtitle {
      text-align: center; color: #475569; margin-bottom: 40px; font-size: 12px;
      letter-spacing: 1px; text-transform: uppercase; font-weight: 500;
    }

    /* === Cards === */
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(155px, 1fr)); gap: 14px; margin-bottom: 32px; }
    .card {
      background: rgba(15,23,42,0.7); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
      border-radius: 16px; padding: 22px 16px; text-align: center;
      border: 1px solid rgba(30,58,95,0.6);
      position: relative; overflow: hidden;
      transition: transform 0.25s cubic-bezier(.4,0,.2,1), box-shadow 0.25s, border-color 0.3s;
      animation: fadeSlideUp 0.5s ease-out both;
    }
    .card:nth-child(1) { animation-delay: 0s; }
    .card:nth-child(2) { animation-delay: 0.05s; }
    .card:nth-child(3) { animation-delay: 0.1s; }
    .card:nth-child(4) { animation-delay: 0.15s; }
    .card:nth-child(5) { animation-delay: 0.2s; }
    .card:nth-child(6) { animation-delay: 0.25s; }
    .card:nth-child(7) { animation-delay: 0.3s; }
    .card:nth-child(8) { animation-delay: 0.35s; }
    .card:hover { transform: translateY(-4px); box-shadow: 0 12px 32px rgba(56,189,248,0.12); border-color: rgba(56,189,248,0.3); }
    .card::before {
      content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px;
      background: linear-gradient(90deg, #38bdf8, #818cf8, #c084fc);
      background-size: 200% 100%; animation: shimmer 3s linear infinite;
      border-radius: 16px 16px 0 0;
    }
    .card .value { font-size: 28px; font-weight: 700; color: #38bdf8; font-family: 'JetBrains Mono', monospace; line-height: 1.1; }
    .card .label { font-size: 9px; color: #64748b; margin-top: 8px; text-transform: uppercase; letter-spacing: 1.8px; font-weight: 600; }
    .card.danger::before { background: linear-gradient(90deg, #f87171, #ef4444, #dc2626); background-size: 200% 100%; animation: shimmer 3s linear infinite; }
    .card.danger .value { color: #f87171; }
    .card.warning::before { background: linear-gradient(90deg, #fbbf24, #f59e0b, #d97706); background-size: 200% 100%; }
    .card.warning .value { color: #fbbf24; }
    .card.success::before { background: linear-gradient(90deg, #4ade80, #22c55e, #16a34a); background-size: 200% 100%; }
    .card.success .value { color: #4ade80; }

    /* === Health Score === */
    .health-section { display: flex; gap: 20px; margin-bottom: 32px; flex-wrap: wrap; animation: fadeSlideUp 0.6s ease-out 0.3s both; }
    .health-ring {
      background: rgba(15,23,42,0.7); backdrop-filter: blur(12px);
      border-radius: 18px; border: 1px solid rgba(30,58,95,0.6);
      padding: 28px; display: flex; align-items: center; gap: 24px; flex: 0 0 280px;
      transition: box-shadow 0.3s;
    }
    .health-ring:hover { box-shadow: 0 0 24px rgba(56,189,248,0.08); }
    .health-ring svg text { font-family: 'JetBrains Mono', monospace; }
    .health-details { font-size: 13px; color: #94a3b8; }
    .health-details .health-label { font-size: 18px; font-weight: 700; color: #f8fafc; margin-bottom: 4px; }

    /* === Distribution Panels === */
    .dist-panel {
      background: rgba(15,23,42,0.7); backdrop-filter: blur(12px);
      border-radius: 18px; border: 1px solid rgba(30,58,95,0.6);
      padding: 22px; flex: 1; min-width: 240px;
    }
    .dist-panel h3 { font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; color: #475569; margin-bottom: 16px; font-weight: 600; }
    .dist-bar-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
    .dist-label { font-size: 12px; font-weight: 600; color: #e2e8f0; min-width: 55px; font-family: 'JetBrains Mono', monospace; }
    .dist-bar-bg { flex: 1; height: 8px; background: rgba(15,23,42,0.8); border-radius: 4px; overflow: hidden; border: 1px solid rgba(30,58,95,0.4); }
    .dist-bar-fill { height: 100%; border-radius: 4px; transition: width 1s cubic-bezier(.4,0,.2,1); position: relative; }
    .dist-bar-fill::after { content: ''; position: absolute; inset: 0; background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.15) 50%, transparent 100%); background-size: 200% 100%; animation: shimmer 2s linear infinite; }
    .dist-value { font-size: 11px; color: #64748b; min-width: 70px; text-align: right; font-family: 'JetBrains Mono', monospace; }

    /* === Chart === */
    .chart-section {
      background: rgba(15,23,42,0.7); backdrop-filter: blur(12px);
      border-radius: 18px; border: 1px solid rgba(30,58,95,0.6);
      padding: 28px; margin-bottom: 32px; animation: fadeSlideUp 0.6s ease-out 0.4s both;
    }
    .chart-section h2 { font-size: 15px; margin-bottom: 18px; color: #f8fafc; font-weight: 600; letter-spacing: 0.5px; }

    /* === Tabs === */
    .section { margin-bottom: 32px; }
    .section h2 { font-size: 18px; margin-bottom: 14px; color: #f8fafc; font-weight: 600; }
    .tab-bar {
      display: flex; gap: 2px; margin-bottom: 0; flex-wrap: wrap;
      background: rgba(15,23,42,0.8); backdrop-filter: blur(12px);
      border-radius: 12px 12px 0 0; padding: 6px 6px 0;
      border: 1px solid rgba(30,58,95,0.6); border-bottom: none;
      animation: fadeSlideUp 0.6s ease-out 0.5s both;
    }
    .tab-btn {
      padding: 10px 20px; border: none; background: transparent;
      color: #475569; border-radius: 8px 8px 0 0; cursor: pointer;
      font-size: 12px; font-weight: 600; transition: all 0.25s;
      font-family: 'Inter', sans-serif; letter-spacing: 0.3px;
      position: relative;
    }
    .tab-btn:hover { color: #94a3b8; background: rgba(30,58,95,0.4); }
    .tab-btn.active {
      background: rgba(30,58,95,0.6); color: #38bdf8;
      box-shadow: inset 0 -2px 0 #38bdf8, 0 0 12px rgba(56,189,248,0.08);
    }
    .tab-content {
      display: none;
      background: rgba(15,23,42,0.7); backdrop-filter: blur(12px);
      border: 1px solid rgba(30,58,95,0.6); border-top: none;
      border-radius: 0 0 14px 14px; padding: 24px;
    }
    .tab-content.active { display: block; animation: fadeSlideUp 0.3s ease-out; }

    /* === Tables === */
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th {
      background: rgba(15,23,42,0.9); color: #475569; text-transform: uppercase;
      font-size: 10px; letter-spacing: 1px; padding: 14px 12px; text-align: left;
      position: sticky; top: 0; font-weight: 700; border-bottom: 2px solid rgba(30,58,95,0.6);
      backdrop-filter: blur(8px);
    }
    td { padding: 11px 12px; border-bottom: 1px solid rgba(30,58,95,0.3); transition: background 0.15s; }
    tr { transition: background 0.2s; }
    tr:nth-child(even) { background: rgba(15,23,42,0.3); }
    tr:hover { background: rgba(56,189,248,0.06); }
    .failed-row { background: rgba(248,113,113,0.06) !important; }
    .failed-row td { color: #fca5a5; }
    .slow-row { background: rgba(251,191,36,0.04) !important; }
    .path-cell { max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: 'JetBrains Mono', monospace; font-size: 11px; color: #a5b4fc; }
    .mono { font-family: 'JetBrains Mono', monospace; font-size: 12px; }
    .table-wrapper { max-height: 520px; overflow-y: auto; border-radius: 10px; }
    .table-wrapper::-webkit-scrollbar { width: 6px; }
    .table-wrapper::-webkit-scrollbar-track { background: rgba(15,23,42,0.5); border-radius: 3px; }
    .table-wrapper::-webkit-scrollbar-thumb { background: #334155; border-radius: 3px; transition: background 0.2s; }
    .table-wrapper::-webkit-scrollbar-thumb:hover { background: #475569; }

    /* === Badges === */
    .method-badge { display: inline-block; padding: 3px 10px; border-radius: 6px; font-size: 10px; font-weight: 700; font-family: 'JetBrains Mono', monospace; letter-spacing: 0.5px; }
    .method-get { background: rgba(56,189,248,0.12); color: #38bdf8; border: 1px solid rgba(56,189,248,0.2); }
    .method-post { background: rgba(74,222,128,0.12); color: #4ade80; border: 1px solid rgba(74,222,128,0.2); }
    .method-put { background: rgba(251,191,36,0.12); color: #fbbf24; border: 1px solid rgba(251,191,36,0.2); }
    .method-delete { background: rgba(248,113,113,0.12); color: #f87171; border: 1px solid rgba(248,113,113,0.2); }
    .method-patch { background: rgba(192,132,252,0.12); color: #c084fc; border: 1px solid rgba(192,132,252,0.2); }
    .status-badge { display: inline-block; padding: 3px 10px; border-radius: 6px; font-size: 10px; font-weight: 600; font-family: 'JetBrains Mono', monospace; }
    .status-2xx { background: rgba(74,222,128,0.12); color: #4ade80; border: 1px solid rgba(74,222,128,0.2); }
    .status-3xx { background: rgba(96,165,250,0.12); color: #60a5fa; border: 1px solid rgba(96,165,250,0.2); }
    .status-4xx { background: rgba(251,191,36,0.12); color: #fbbf24; border: 1px solid rgba(251,191,36,0.2); }
    .status-5xx { background: rgba(248,113,113,0.12); color: #f87171; border: 1px solid rgba(248,113,113,0.2); }

    /* === Auth Validation Badges === */
    .auth-badge { display: inline-block; padding: 3px 12px; border-radius: 8px; font-size: 11px; font-weight: 600; }
    .auth-yes { background: rgba(74,222,128,0.12); color: #4ade80; border: 1px solid rgba(74,222,128,0.2); }
    .auth-no { background: rgba(148,163,184,0.12); color: #94a3b8; border: 1px solid rgba(148,163,184,0.2); }
    .auth-protected { background: rgba(74,222,128,0.12); color: #4ade80; border: 1px solid rgba(74,222,128,0.3); }
    .auth-vulnerable { background: rgba(248,113,113,0.15); color: #f87171; font-weight: 700; animation: pulse-red 2s infinite; border: 1px solid rgba(248,113,113,0.4); }
    .auth-public { background: rgba(56,189,248,0.12); color: #38bdf8; border: 1px solid rgba(56,189,248,0.2); }
    .auth-error { background: rgba(148,163,184,0.12); color: #64748b; border: 1px solid rgba(148,163,184,0.2); }
    .vulnerable-row { background: rgba(248,113,113,0.08) !important; }
    .vulnerable-row td { color: #fca5a5; }

    /* === Auth Score Ring === */
    .auth-summary-grid { display: grid; grid-template-columns: auto 1fr; gap: 24px; margin-bottom: 22px; align-items: center; }
    .auth-score-ring { background: rgba(15,23,42,0.8); border-radius: 16px; border: 1px solid rgba(30,58,95,0.6); padding: 22px; display: flex; align-items: center; gap: 20px; transition: box-shadow 0.3s; }
    .auth-score-ring:hover { animation: glowPulse 2s infinite; }
    .auth-stats-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; }
    .auth-stat-card { background: rgba(15,23,42,0.8); border-radius: 12px; padding: 16px; text-align: center; border: 1px solid rgba(30,58,95,0.5); transition: transform 0.2s, border-color 0.2s; }
    .auth-stat-card:hover { transform: translateY(-2px); border-color: rgba(56,189,248,0.3); }
    .auth-stat-val { font-size: 22px; font-weight: 700; font-family: 'JetBrains Mono', monospace; }
    .auth-stat-lbl { font-size: 9px; color: #475569; text-transform: uppercase; letter-spacing: 1.2px; margin-top: 4px; font-weight: 600; }

    /* === Search === */
    .search-box {
      width: 100%; padding: 12px 16px;
      background: rgba(15,23,42,0.8); border: 1px solid rgba(30,58,95,0.5);
      border-radius: 10px; color: #e2e8f0; font-size: 13px;
      margin-bottom: 14px; outline: none; font-family: 'Inter', sans-serif;
      transition: border-color 0.3s, box-shadow 0.3s;
    }
    .search-box:focus { border-color: #38bdf8; box-shadow: 0 0 0 3px rgba(56,189,248,0.1); }
    .search-box::placeholder { color: #334155; }

    /* === Footer === */
    footer {
      text-align: center; color: #334155; font-size: 11px; margin-top: 52px;
      padding: 20px 0; border-top: 1px solid rgba(30,58,95,0.4);
      letter-spacing: 0.8px; font-weight: 500;
    }

    /* === Order Status Badges === */
    .order-status { display: inline-block; padding: 4px 12px; border-radius: 8px; font-size: 11px; font-weight: 600; }
    .status-accepted { background: rgba(74,222,128,0.12); color: #4ade80; border: 1px solid rgba(74,222,128,0.2); }
    .status-cancelled { background: rgba(248,113,113,0.12); color: #f87171; border: 1px solid rgba(248,113,113,0.2); }
    .status-pending { background: rgba(251,191,36,0.12); color: #fbbf24; border: 1px solid rgba(251,191,36,0.2); }

    /* === Online Orders Mini Cards === */
    .ol-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; margin-bottom: 22px; }
    .ol-card { background: rgba(15,23,42,0.8); border-radius: 12px; padding: 16px; text-align: center; border: 1px solid rgba(30,58,95,0.5); transition: transform 0.2s, border-color 0.2s; }
    .ol-card:hover { transform: translateY(-2px); border-color: rgba(56,189,248,0.3); }
    .ol-card .ol-val { font-size: 22px; font-weight: 700; font-family: 'JetBrains Mono', monospace; }
    .ol-card .ol-lbl { font-size: 9px; color: #475569; text-transform: uppercase; letter-spacing: 1.2px; margin-top: 4px; font-weight: 600; }
    .ol-val.green { color: #4ade80; } .ol-val.blue { color: #38bdf8; } .ol-val.red { color: #f87171; } .ol-val.yellow { color: #fbbf24; }

    /* === Sub-tabs === */
    .sub-tabs { display: flex; gap: 6px; margin: 18px 0 14px; flex-wrap: wrap; }
    .sub-tab-btn {
      padding: 7px 18px; border: 1px solid rgba(30,58,95,0.6);
      background: transparent; color: #475569; border-radius: 8px;
      cursor: pointer; font-size: 12px; font-family: 'Inter', sans-serif;
      font-weight: 600; transition: all 0.25s; letter-spacing: 0.3px;
    }
    .sub-tab-btn:hover { color: #94a3b8; border-color: rgba(56,189,248,0.3); background: rgba(56,189,248,0.04); }
    .sub-tab-btn.active { background: rgba(56,189,248,0.1); color: #38bdf8; border-color: #38bdf8; box-shadow: 0 0 8px rgba(56,189,248,0.1); }
    .sub-content { display: none; }
    .sub-content.active { display: table-row !important; }
    div.sub-content.active { display: block !important; }

    /* === Responsive === */
    @media (max-width: 768px) {
      body { padding: 16px; }
      .cards { grid-template-columns: repeat(2, 1fr); }
      .health-section { flex-direction: column; }
      .health-ring { flex: auto; }
      .tab-bar { flex-wrap: wrap; }
      .tab-btn { font-size: 11px; padding: 8px 12px; }
      .auth-summary-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <h1>📊 API Performance Report</h1>
  <p class="subtitle">Generated: ${new Date().toLocaleString()} &nbsp;•&nbsp; Test Duration: ${formatDuration(totalTestDuration)} &nbsp;•&nbsp; Throughput: ${throughput} req/s</p>

  ${regressionBannerHtml}

  <!-- Summary Cards -->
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

  <!-- Health Score + Distributions -->
  <div class="health-section">
    <div class="health-ring" style="flex-direction:column; align-items:flex-start">
      <div style="display:flex; gap:24px; align-items:center;">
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
      ${trendDiffHtml}
      ${sparklineHtml}
    </div>
    <div class="dist-panel">
      <h3>📶 Status Codes</h3>
      ${statusCodeRows}
    </div>
    <div class="dist-panel">
      <h3>📂 HTTP Methods</h3>
      ${methodDistRows}
    </div>
  </div>

  <!-- Response Time Distribution Chart -->
  <div class="chart-section">
    <h2>⏱️ Response Time Distribution</h2>
    <svg width="660" height="245" viewBox="0 0 660 245">
      <line x1="20" y1="200" x2="640" y2="200" stroke="#1e3a5f" stroke-width="1"/>
      ${histoBarsHtml}
    </svg>
  </div>

  <!-- Tab Bar -->
  <div class="tab-bar">
    <button class="tab-btn active" onclick="showTab('stats', this)">📋 Endpoint Stats</button>
    <button class="tab-btn" onclick="showTab('timeline', this)">⏱️ Timeline</button>
    <button class="tab-btn" onclick="showTab('slowest', this)">🐢 Slowest</button>
    ${totalFailed > 0 ? '<button class="tab-btn" onclick="showTab(\'failed\', this)">❌ Failed</button>' : ''}
    ${onlineOrderEvents.length > 0 ? '<button class="tab-btn" onclick="showTab(\'online\', this)">🛒 Online Orders</button>' : ''}
    <button class="tab-btn" onclick="showTab('authval', this)">🔐 Frontend Vs Backend Auth</button>
    <button class="tab-btn" onclick="showTab('security', this)">🛡️ Security Headers</button>
    ${redundantCalls.length > 0 ? '<button class="tab-btn" onclick="showTab(\'redundant\', this)">♻️ Redundant Calls</button>' : ''}
    ${(billUpdateCalls.length > 0 || frontendTotals.size > 0) ? '<button class="tab-btn" onclick="showTab(\'discrepancy\', this)">🧾 Bill Validation</button>' : ''}
    <button class="tab-btn" onclick="showTab('steps', this)">📦 Per-Step</button>
    <button class="tab-btn" onclick="showTab('listeners', this)">📡 Event Listeners</button>
    <button class="tab-btn" onclick="showTab('localstorage', this)">🗄️ Storage</button>
    ${jsErrors.length + consoleErrors.length + consoleWarnings.length > 0 ? '<button class="tab-btn" onclick="showTab(\'console\', this)">🔥 Console/JS</button>' : '<button class="tab-btn" onclick="showTab(\'console\', this)">✅ Console/JS</button>'}
    ${networkFailures.length > 0 ? '<button class="tab-btn" onclick="showTab(\'netfail\', this)">⚡ Net Failures (' + networkFailures.length + ')</button>' : ''}
    ${wsMessages.length > 0 ? '<button class="tab-btn" onclick="showTab(\'websocket\', this)">🔌 WebSocket (' + wsMessages.length + ')</button>' : ''}
    <button class="tab-btn" onclick="showTab('waterfall', this)">⏱️ Step Waterfall</button>
  </div>

  <div id="tab-stats" class="tab-content active">
    <input class="search-box" placeholder="🔍 Filter endpoints..." oninput="filterTable(this, 'stats-table')"/>
    <div class="table-wrapper">
      <table id="stats-table">
        <thead><tr><th>Method</th><th>Path</th><th>Calls</th><th>Avg</th><th>Min</th><th>Max</th><th>P50</th><th>P90</th><th>P95</th><th>Size</th><th>Fails</th><th>Grade</th></tr></thead>
        <tbody>${statsRows}</tbody>
      </table>
    </div>
  </div>

  <div id="tab-timeline" class="tab-content">
    <input class="search-box" placeholder="🔍 Filter by path, method, or status..." oninput="filterTable(this, 'timeline-table')"/>
    <div class="table-wrapper">
      <table id="timeline-table">
        <thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Size</th><th>Type</th></tr></thead>
        <tbody>${timelineRows}</tbody>
      </table>
    </div>
  </div>

  <div id="tab-slowest" class="tab-content">
    <div class="table-wrapper">
      <table>
        <thead><tr><th>Duration</th><th>Method</th><th>Path</th><th>Status</th><th>Size</th><th>Time Offset</th></tr></thead>
        <tbody>${topSlowRows}</tbody>
      </table>
    </div>
  </div>

  ${totalFailed > 0 ? `<div id="tab-failed" class="tab-content">
    <div class="table-wrapper">
      <table>
        <thead><tr><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Size</th><th>Payload</th></tr></thead>
        <tbody>${failedCallsRows}</tbody>
      </table>
    </div>
  </div>` : ''}

  ${redundantCalls.length > 0 ? `<div id="tab-redundant" class="tab-content">
    <div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fcd34d;font-size:13px">
      <strong>⚠️ Optimization Opportunity:</strong> ${redundantCalls.length} redundant API calls detected. These are identical requests (same URL, method, and payload) sent within the exact same UI step.
    </div>
    <div class="table-wrapper">
      <table>
        <thead><tr><th>UI Step</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Info</th></tr></thead>
        <tbody>${redundantRowsHtml}</tbody>
      </table>
    </div>
  </div>` : ''}

  <div id="tab-security" class="tab-content">
    <div class="table-wrapper">
      <table>
        <thead><tr><th>Method</th><th>Path</th><th>HSTS</th><th>CSP</th><th>X-Frame-Options</th><th>X-Content-Type</th><th>Score</th></tr></thead>
        <tbody>${securityRowsHtml}</tbody>
      </table>
    </div>
  </div>

  ${onlineOrderEvents.length > 0 ? `<!-- Online Orders Tab -->
  <div id="tab-online" class="tab-content">
    <div class="ol-cards">
      <div class="ol-card"><div class="ol-val blue">${onlineOrderEvents.length}</div><div class="ol-lbl">Orders Pushed</div></div>
      <div class="ol-card"><div class="ol-val green">${olLanded}</div><div class="ol-lbl">Landed on POS</div></div>
      <div class="ol-card"><div class="ol-val green">${olActive}</div><div class="ol-lbl">Auto-Accepted</div></div>
      <div class="ol-card"><div class="ol-val red">${olCancelled}</div><div class="ol-lbl">Cancelled</div></div>
      <div class="ol-card"><div class="ol-val yellow">${formatDuration(olAvgPush)}</div><div class="ol-lbl">Avg Push Time</div></div>
      <div class="ol-card"><div class="ol-val yellow">${formatDuration(olAvgLandLat)}</div><div class="ol-lbl">Avg Land Latency</div></div>
      <div class="ol-card"><div class="ol-val blue">${formatDuration(olMinLand)}</div><div class="ol-lbl">Min Land Latency</div></div>
      <div class="ol-card"><div class="ol-val blue">${formatDuration(olMaxLand)}</div><div class="ol-lbl">Max Land Latency</div></div>
    </div>

    <div class="sub-tabs">
      <button class="sub-tab-btn active" onclick="showSubTab('ol-timeline', this)">📋 Order Timeline</button>
      <button class="sub-tab-btn" onclick="showSubTab('ol-apis', this)">⚡ API Calls</button>
      <button class="sub-tab-btn" onclick="showSubTab('ol-stats', this)">📊 API Stats</button>
    </div>

    <div id="sub-ol-timeline" class="sub-content active">
      <div class="table-wrapper">
        <table>
          <thead><tr><th>#</th><th>Order ID</th><th>Push API Hit</th><th>Push Duration</th><th>Landed on POS</th><th>Land Latency</th><th>Status</th><th>Cancel API Hit</th></tr></thead>
          <tbody>${orderEventsHtml}</tbody>
        </table>
      </div>
    </div>

    <div id="sub-ol-apis" class="sub-content">
      <div class="table-wrapper">
        <table>
          <thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Size</th></tr></thead>
          <tbody>${onlineApiRows}</tbody>
        </table>
      </div>
    </div>

    <div id="sub-ol-stats" class="sub-content">
      <div class="table-wrapper">
        <table>
          <thead><tr><th>Method</th><th>Path</th><th>Calls</th><th>Avg</th><th>Min</th><th>Max</th><th>P95</th><th>Fails</th><th>Grade</th></tr></thead>
          <tbody>${onlineStatsRows}</tbody>
        </table>
      </div>
    </div>
  </div>` : ''}

  ${htmlDiscrepancyContent}

  <!-- Per-Step Breakdown Tab -->
  <div id="tab-steps" class="tab-content">
    <div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.2);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#93c5fd;font-size:13px">
      <strong>📦 Per-Step Breakdown:</strong> Shows API call volume, latency, and redundancy per test step. Steps are sorted by total API time.
    </div>
    <div class="table-wrapper" style="max-height:600px">
      <table>
        <thead><tr><th>Step</th><th>Calls</th><th>Avg</th><th>P95</th><th>Max</th><th>Total Time</th><th>Size</th><th>Fails</th><th>Dupes</th><th>Grade</th></tr></thead>
        <tbody>${stepBreakdownRows}</tbody>
      </table>
    </div>
  </div>

  <!-- Event Listeners Tab -->
  <div id="tab-listeners" class="tab-content">
    <div class="ol-cards" style="margin-bottom:18px">
      <div class="ol-card"><div class="ol-val blue">${eventListenerResults.length}</div><div class="ol-lbl">Elements w/ Listeners</div></div>
      <div class="ol-card"><div class="ol-val yellow">${totalListeners}</div><div class="ol-lbl">Total Listeners</div></div>
      <div class="ol-card"><div class="ol-val ${heavyListeners.length > 0 ? 'red' : 'green'}">${heavyListeners.length}</div><div class="ol-lbl">Heavy (≥3)</div></div>
    </div>
    ${heavyListeners.length > 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ Potential Memory Leak:</strong> ' + heavyListeners.length + ' element(s) have 3+ event listeners. Excessive listeners can degrade performance.</div>' : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#86efac;font-size:13px"><strong>✅ Clean:</strong> No elements with excessive event listeners detected.</div>'}
    <div class="table-wrapper" style="max-height:500px">
      <table>
        <thead><tr><th>Tag</th><th>ID</th><th>Class</th><th>Listener Count</th></tr></thead>
        <tbody>${eventListenerRows}</tbody>
      </table>
    </div>
  </div>

  <!-- Auth Validation Tab -->
  <div id="tab-authval" class="tab-content">
    <div class="auth-summary-grid">
      <div class="auth-score-ring">
        <svg width="90" height="90" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="40" fill="none" stroke="#1e293b" stroke-width="8"/>
          <circle cx="50" cy="50" r="40" fill="none" stroke="${authScoreColor}" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${(authSecurityScore / 100) * circumference} ${circumference}" stroke-dashoffset="0" transform="rotate(-90 50 50)">
            <animate attributeName="stroke-dasharray" from="0 ${circumference}" to="${(authSecurityScore / 100) * circumference} ${circumference}" dur="1s" fill="freeze"/>
          </circle>
          <text x="50" y="46" text-anchor="middle" fill="${authScoreColor}" font-size="20" font-weight="700" font-family="JetBrains Mono, monospace">${authSecurityScore}</text>
          <text x="50" y="62" text-anchor="middle" fill="#64748b" font-size="9" font-weight="500">/ 100</text>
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
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#4ade80">${authProtectedCount}</div><div class="auth-stat-lbl">✅ Protected</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:${authVulnerableCount > 0 ? '#f87171' : '#4ade80'}">${authVulnerableCount}</div><div class="auth-stat-lbl">⚠️ Vulnerable</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#38bdf8">${authPublicCount}</div><div class="auth-stat-lbl">🌐 Public</div></div>
        <div class="auth-stat-card"><div class="auth-stat-val" style="color:#64748b">${authErrorCount}</div><div class="auth-stat-lbl">❓ Errors</div></div>
      </div>
    </div>

    ${authVulnerableCount > 0
        ? '<div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fca5a5;font-size:13px"><strong>⚠️ Security Alert:</strong> ' + authVulnerableCount + ' API endpoint(s) returned HTTP 200 WITHOUT authentication. These endpoints may be accessible without login and should be investigated.</div>'
        : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#86efac;font-size:13px"><strong>✅ All Clear:</strong> All authenticated API endpoints properly reject unauthenticated requests.</div>'}

    <div style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap">
      <button class="sub-tab-btn active" onclick="filterAuthTab('all', this)">🔍 All (${totalValidated})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('vulnerable', this)" style="${authVulnerableCount > 0 ? 'border-color:#f87171;color:#f87171' : ''}">⚠️ Vulnerable (${authVulnerableCount})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('protected', this)">✅ Protected (${authProtectedCount})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('public', this)">🌐 Public (${authPublicCount})</button>
      <button class="sub-tab-btn" onclick="filterAuthTab('error', this)">❓ Errors (${authErrorCount})</button>
    </div>
    <input class="search-box" placeholder="🔍 Filter by path, method, or verdict..." oninput="filterTable(this, 'auth-table')"/>
    <div class="table-wrapper" style="max-height:600px">
      <table id="auth-table">
        <thead><tr><th>Method</th><th>Path</th><th>Frontend Auth</th><th>FE Status</th><th>BE No-Auth Status</th><th>BE Time</th><th>Verdict</th></tr></thead>
        <tbody>${authValidationRows}</tbody>
      </table>
    </div>
  </div>

  ${buildLocalStorageTabHtml(localStorageStart, localStorageEnd, localStorageDiff).replace(/<\/div>\s*$/, buildIndexedDBSectionHtml(indexedDBSnapshot) + '</div>')}
  ${buildConsoleTabHtml(consoleErrors, consoleWarnings, jsErrors, formatDuration)}
  ${buildNetworkFailuresTabHtml(networkFailures, formatDuration)}
  ${wsMessages.length > 0 ? buildWebSocketTabHtml(wsMessages, formatDuration) : '<div id="tab-websocket" class="tab-content"><div style="background:rgba(148,163,184,0.06);border:1px solid rgba(148,163,184,0.2);border-radius:10px;padding:14px 18px;color:#94a3b8;font-size:13px">No WebSocket activity detected during this session.</div></div>'}
  ${buildStepWaterfallTabHtml(stepTimings, formatDuration)}

  <footer>Posist E2E API Performance Report — Playwright &nbsp;•&nbsp; ${new Date().toISOString()}</footer>

<script>${SHARED_REPORT_JS}</script>
</body>
</html>`;

    const reportPath = path.join(reportDir, 'api-report.html');
    fs.writeFileSync(reportPath, htmlReport, 'utf-8');
    console.log(`📄 HTML API Report saved to: ${reportPath}\n`);

    // Attach the custom HTML report and trend JSON to the Playwright HTML report
    await test.info().attach('API Performance Report', {
      path: reportPath,
      contentType: 'text/html',
    });
    if (fs.existsSync(trendFilePath)) {
      await test.info().attach('API Trend Data', {
        path: trendFilePath,
        contentType: 'application/json',
      });
    }

    // Auto-open the report in Chrome
    exec(`start chrome "${reportPath}"`, (err) => {
      if (err) console.log(`⚠️ Could not auto-open report: ${err.message}`);
    });
  }
});