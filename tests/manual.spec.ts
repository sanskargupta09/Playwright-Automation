import { test } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import { exec } from 'child_process';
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
  type AuthValidation,
  type LocalStorageSnapshot,
} from './api-tracker';

/**
 * Manual Testing Session
 *
 * Opens the POS URL so you can test everything manually.
 * While you test, ALL network calls (Fetch/XHR) are traced and measured.
 * When you close the browser tab, a full HTML API Performance Report is generated
 * — identical to the one produced by the automated flow.spec.ts test.
 *
 * Run with:
 *   npx playwright test manual --headed --project=chromium
 */

test('Manual Testing Session', async ({ page, request: apiRequest }) => {
  // No timeout — wait indefinitely until the user closes the browser
  test.setTimeout(0);

  /* ──────── Tracking State (via shared api-tracker module) ──────── */

  const SLOW_THRESHOLD_MS = 1000;
  const testStartTime = Date.now();
  const authValidations: AuthValidation[] = [];
  const frontendTotals = new Map<string, number>();
  const trendFilePath = path.join(process.cwd(), 'test-results', 'manual-trend.json');

  // Attach all page-level tracking (request, response, pageerror, websocket, console, requestfailed)
  // framenavigated is handled inside createApiTracker — currentStep = URL pathname automatically
  const tracker = createApiTracker(page, testStartTime);
  const { apiTimeline, apiStats, networkFailures, jsErrors, wsMessages, consoleErrors, consoleWarnings } = tracker;
  const capturedReceipts = tracker.capturedReceipts;
  const capturedKots = tracker.capturedKots;
  const capturedMasterKots = tracker.capturedMasterKots;
  const capturedBillPayloads = tracker.capturedBillPayloads;

  // localStorage snapshots
  let localStorageStart: LocalStorageSnapshot = {};
  let localStorageEnd: LocalStorageSnapshot = {};
  // IndexedDB snapshot (must be captured before page closes)
  let indexedDBSnapshot: any = null;

  /* ──────── Login Performance Tracking ──────── */
  interface LoginEvent {
    index: number;
    loginStartTime: number;   // relative to testStartTime
    loginEndTime: number;
    duration: number;         // ms
    hasCacheAtStart: boolean;
    localStorageKeysAtStart: number;
    apiCallsDuringLogin: Array<{ method: string; path: string; duration: number; status: number }>;
    totalApiTime: number;
    label: string;            // 'No Cache (Fresh)' or 'With Cache (Re-login)'
  }
  const loginEvents: LoginEvent[] = [];
  let loginPhaseActive = false;
  let loginPhaseStartTime = 0;
  let loginPhaseStartIndex = 0; // apiTimeline index at login start
  let loginPhaseCacheState = false;
  let loginPhaseLsKeys = 0;
  let isFirstLogin = true;

  // Detect login page: URL path is '/' or contains 'login'
  const isLoginUrl = (url: string): boolean => {
    try {
      const u = new URL(url);
      const p = u.pathname + u.hash;
      return p === '/' || /login|signin|auth/i.test(p);
    } catch { return false; }
  };

  // Detect dashboard / post-login page
  const isDashboardUrl = (url: string): boolean => {
    try {
      const u = new URL(url);
      const p = u.pathname + u.hash;
      return !isLoginUrl(url) && p.length > 1;
    } catch { return false; }
  };

  /* ──────────────────────────────────────────────────────────
     OPEN THE URL AND WAIT FOR MANUAL CLOSE
  ────────────────────────────────────────────────────────── */

  try {
    await page.goto('http://172.16.16.92:6789', { waitUntil: 'domcontentloaded' });
    // Capture localStorage baseline before any session state is written
    localStorageStart = await captureLocalStorage(page).catch(() => ({}));

    // Mark first login phase start
    loginPhaseActive = true;
    loginPhaseStartTime = Date.now() - testStartTime;
    loginPhaseStartIndex = apiTimeline.length;
    loginPhaseCacheState = Object.keys(localStorageStart).length > 0;
    loginPhaseLsKeys = Object.keys(localStorageStart).length;

    // Watch for navigation changes to detect login→dashboard and dashboard→login transitions
    page.on('framenavigated', async (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();

      if (loginPhaseActive && isDashboardUrl(url)) {
        // Login phase completed — user reached dashboard
        const endTime = Date.now() - testStartTime;
        const duration = endTime - loginPhaseStartTime;
        const apisDuringLogin = apiTimeline.slice(loginPhaseStartIndex).map(e => ({
          method: e.method, path: e.path, duration: e.duration, status: e.status,
        }));
        const totalApiTime = apisDuringLogin.reduce((s, a) => s + a.duration, 0);

        loginEvents.push({
          index: loginEvents.length,
          loginStartTime: loginPhaseStartTime,
          loginEndTime: endTime,
          duration,
          hasCacheAtStart: loginPhaseCacheState,
          localStorageKeysAtStart: loginPhaseLsKeys,
          apiCallsDuringLogin: apisDuringLogin,
          totalApiTime,
          label: isFirstLogin ? 'No Cache (Fresh)' : loginPhaseCacheState ? 'With Cache (Re-login)' : 'No Cache (Re-login)',
        });

        console.log(`  🔑 Login #${loginEvents.length} completed: ${duration}ms (${isFirstLogin ? 'fresh/no cache' : loginPhaseCacheState ? 'with cache' : 'no cache'}) — ${apisDuringLogin.length} API calls`);
        loginPhaseActive = false;
        isFirstLogin = false;
      } else if (!loginPhaseActive && isLoginUrl(url)) {
        // User navigated back to login page (logout detected)
        console.log('  🔓 Logout detected — tracking new login...');
        loginPhaseActive = true;
        loginPhaseStartTime = Date.now() - testStartTime;
        loginPhaseStartIndex = apiTimeline.length;
        // Check current cache state
        try {
          const ls = await captureLocalStorage(page).catch(() => ({}));
          loginPhaseCacheState = Object.keys(ls).length > 0;
          loginPhaseLsKeys = Object.keys(ls).length;
        } catch {
          loginPhaseCacheState = false;
          loginPhaseLsKeys = 0;
        }
      }
    });

    console.log('\n' + '═'.repeat(70));
    console.log('  🔵 MANUAL TESTING SESSION STARTED');
    console.log('═'.repeat(70));
    console.log('  URL   : http://172.16.16.92:6789');
    console.log('  Status: Recording all API calls...');
    console.log('  To end: Close the browser tab/window');
    console.log('═'.repeat(70) + '\n');

    // Periodically capture IndexedDB + localStorage while the page is alive
    // (can't capture on 'close' because page.evaluate() fails after close)
    const captureInterval = setInterval(async () => {
      try {
        if (!page.isClosed()) {
          indexedDBSnapshot = await captureIndexedDB(page, 'Posist-Data');
          localStorageEnd = await captureLocalStorage(page).catch(() => ({}));
        }
      } catch { /* page may have closed between check and capture */ }
    }, 10_000); // every 10 seconds

    // Wait indefinitely until the user closes the page
    await new Promise<void>((resolve) => {
      page.once('close', () => resolve());
      page.context().once('close', () => resolve());
    });

    clearInterval(captureInterval);

    console.log('\n🔴 Browser closed — generating report...\n');
  } catch {
    // Errors from page close are expected — fall through to report generation
  } finally {

    /* ══════════════════════════════════════════════════════════
       REPORT GENERATION
    ══════════════════════════════════════════════════════════ */

    // localStorage end-state (may have been captured before page closed)
    if (Object.keys(localStorageEnd).length === 0) {
      localStorageEnd = await captureLocalStorage(page).catch(() => ({}));
    }
    const localStorageDiff = diffLocalStorage(localStorageStart, localStorageEnd);

    // IndexedDB fallback (if not captured before page closed)
    if (!indexedDBSnapshot) {
      indexedDBSnapshot = await captureIndexedDB(page, 'Posist-Data').catch(() => null);
    }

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
    console.log('  📊 API PERFORMANCE REPORT — MANUAL SESSION');
    console.log('═'.repeat(90));
    console.log(`  🏥 Health Score      : ${healthScore}/100 ${healthGrade}`);
    console.log('─'.repeat(90));
    console.log(`  ⏱️  Total Session     : ${formatDuration(totalTestDuration)}`);
    console.log(`  📡 Total API Calls   : ${totalRequests}`);
    console.log(`  ✅ Successful        : ${totalSuccess} (${totalRequests ? ((totalSuccess / totalRequests) * 100).toFixed(1) : 0}%)`);
    console.log(`  ❌ Failed Calls      : ${totalFailed} (${totalRequests ? ((totalFailed / totalRequests) * 100).toFixed(1) : 0}%)`);
    console.log(`  📦 Total Data        : ${formatBytes(totalSize)}`);
    console.log(`  🚀 Throughput        : ${throughput} req/s`);
    console.log('─'.repeat(90));

    if (allDurations.length > 0) {
      console.log('  ⏱️  LATENCY PERCENTILES:');
      console.log(`     Min : ${formatDuration(Math.min(...allDurations))}  |  Avg : ${formatDuration(avgDuration)}  |  Max : ${formatDuration(Math.max(...allDurations))}`);
      console.log(`     P50 : ${formatDuration(percentile(allDurations, 50))}  |  P75 : ${formatDuration(percentile(allDurations, 75))}  |  P90 : ${formatDuration(percentile(allDurations, 90))}  |  P95 : ${formatDuration(percentile(allDurations, 95))}  |  P99 : ${formatDuration(percentile(allDurations, 99))}`);
      console.log('─'.repeat(90));
    }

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

    console.log('\n  📋 PER-ENDPOINT BREAKDOWN (sorted by avg time):');
    console.log('─'.repeat(90));
    for (const stat of sortedStats.slice(0, 25)) {
      const avg = Math.round(stat.avg);
      const p95 = percentile(stat.durations, 95);
      console.log(`  ${grade(avg).padEnd(14)} ${stat.key}`);
      console.log(`    Calls: ${stat.count} | Avg: ${formatDuration(avg)} | P95: ${formatDuration(p95)} | Size: ${formatBytes(stat.totalSize)} | Fails: ${stat.failures}`);
    }

    if (slowCalls.length > 0) {
      console.log('\n  🐢 TOP 10 SLOWEST CALLS:');
      console.log('─'.repeat(90));
      const topSlow = [...slowCalls].sort((a, b) => b.duration - a.duration).slice(0, 10);
      for (const call of topSlow) {
        console.log(`  ${formatDuration(call.duration).padEnd(10)} ${call.method.padEnd(5)} ${call.path} → ${call.status}`);
      }
    }

    if (totalFailed > 0) {
      console.log('\n  ❌ FAILED API CALLS:');
      console.log('─'.repeat(90));
      for (const call of apiTimeline.filter((e) => e.failed).slice(0, 15)) {
        console.log(`  ${call.status} ${call.method.padEnd(5)} ${call.path} (${formatDuration(call.duration)})`);
      }
    }

    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Per-Step (URL Path) Breakdown ──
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

    console.log('═'.repeat(90));
    console.log('  📦 PER-PAGE API BREAKDOWN (by URL path)');
    console.log('═'.repeat(90));
    console.log('  ' + 'Path'.padEnd(40) + 'Calls'.padEnd(7) + 'Avg'.padEnd(9) + 'P95'.padEnd(9) + 'Max'.padEnd(9) + 'Total'.padEnd(9) + 'Fails'.padEnd(6) + 'Dupes');
    console.log('  ' + '─'.repeat(88));
    for (const s of stepBreakdown) {
      const icon = s.failed > 0 ? '🔴' : s.avg > 1000 ? '🟠' : '🟢';
      console.log(`  ${icon} ${s.name.substring(0, 38).padEnd(38)} ${String(s.calls).padEnd(7)}${formatDuration(s.avg).padEnd(9)}${formatDuration(s.p95).padEnd(9)}${formatDuration(s.max).padEnd(9)}${formatDuration(s.totalTime).padEnd(9)}${String(s.failed).padEnd(6)}${s.redundant}`);
    }
    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Event Listener Audit ──
    let eventListenerResults: Array<{ tag: string; id: string; className: string; listenerCount: number }> = [];
    try {
      eventListenerResults = await page.evaluate(() => {
        const results: Array<{ tag: string; id: string; className: string; listenerCount: number }> = [];
        const allElements = document.querySelectorAll('*');
        for (const el of Array.from(allElements)) {
          let count = 0;
          const attrs = el.attributes;
          for (let i = 0; i < attrs.length; i++) {
            if (attrs[i].name.startsWith('on')) count++;
          }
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
    } catch {
      console.log('  ⚠️ Could not audit event listeners (page was closed before audit)');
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
      for (const r of heavyListeners.slice(0, 15)) {
        const selector = r.id ? `#${r.id}` : r.className ? `.${r.className.split(' ')[0]}` : r.tag;
        console.log(`  ${String(r.listenerCount).padEnd(4)} ${r.tag.padEnd(12)} ${selector.substring(0, 60)}`);
      }
    }
    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Bill Validation (receipts + API payloads) ──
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
    // Source 3: Scan WebSocket messages for bill data (POS may send bill updates via Socket.IO)
    for (const wm of wsMessages) {
      if (wm.direction !== 'sent' || wm.payload.length < 50) continue;
      try {
        // Socket.IO format: "42[\"eventName\", {data}]"
        const raw = wm.payload;
        if (!raw.startsWith('42')) continue;
        const parsed = JSON.parse(raw.substring(2));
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
    console.log(`  📊 Bill sources: ${billUpdateCalls.length} total (HTTP: ${apiTimeline.filter(e => e.requestPayload && /billData|_kots/i.test(e.requestPayload)).length}, capturedPayloads: ${capturedBillPayloads.length}, WS: ${billUpdateCalls.length - capturedBillPayloads.length - apiTimeline.filter(e => e.requestPayload && /billData|_kots/i.test(e.requestPayload)).length})`);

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

    // ── Receipt helpers (template-agnostic) ──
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

    // Receipt pool — raw strings, matched dynamically to bills below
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
              name: item.name || item.displayName || 'Unknown',
              rate, quantity: qty, expectedSubtotal: expectedSub, actualSubtotal: actualSub,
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
          const disc = agg.billDiscount || 0;
          const tax = agg.totalTax || 0;
          const expectedNet = apiTotal - disc + tax;
          const ro = agg.roundOff || 0;
          calcChecks.push(
            { label: 'Items Subtotal (Σ rate×qty)', expected: gross, actual: apiTotal, match: Math.abs(gross - apiTotal) < 0.01 },
            { label: 'Total Tax', expected: tax, actual: tax, match: true },
            { label: 'Bill Discount', expected: disc, actual: disc, match: true },
            { label: 'Net Amount (Total - Disc + Tax)', expected: expectedNet, actual: agg.netAmount || 0, match: Math.abs(expectedNet - (agg.netAmount || 0)) < 0.01 },
            { label: 'Round Off', expected: ro, actual: ro, match: true },
            { label: 'Net Rounded Amount', expected: expectedNet + ro, actual: agg.netRoundedAmount || 0, match: Math.abs(expectedNet + ro - (agg.netRoundedAmount || 0)) < 0.01 },
          );
          if (printAmt !== null) calcChecks.push({ label: 'Print Amount (rePrint)', expected: agg.netRoundedAmount || 0, actual: printAmt, match: Math.abs((agg.netRoundedAmount || 0) - printAmt) < 0.01 });
          if (outer.totalBill != null) calcChecks.push({ label: 'totalBill (payload)', expected: agg.netRoundedAmount || 0, actual: outer.totalBill, match: Math.abs((agg.netRoundedAmount || 0) - outer.totalBill) < 0.01 });
        }

        // ── Match receipt to bill (raw text search — template-agnostic) ──
        let matchedReceipt: MatchedReceipt | null = null;
        let matchedReceiptIdx = -1;

        const invoicePatterns: string[] = [];
        if (prefix && billNum) {
          invoicePatterns.push(`${prefix}-${billNum}`, `${prefix} ${billNum}`, `${prefix}${billNum}`);
        }

        // Strategy 1: Match by invoice number in raw text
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

        // Strategy 2: Fallback — match by total amount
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

        // Single best-effort receipt total check
        if (matchedReceipt && matchedReceipt.extractedTotal !== null && agg) {
          calcChecks.push({
            label: '🧾 Receipt Total vs API netRounded',
            expected: agg.netRoundedAmount || 0,
            actual: matchedReceipt.extractedTotal,
            match: Math.abs((agg.netRoundedAmount || 0) - matchedReceipt.extractedTotal) < 0.01,
          });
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
    let htmlDiscrepancyContent = '';

    if (totalBills > 0) {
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
        for (const item of bill.items) {
          const ic = item.match ? '✓' : '✗';
          console.log(`    ${ic} ${item.name.substring(0, 25).padEnd(26)} ${item.rate}×${item.quantity}=${item.expectedSubtotal} (actual:${item.actualSubtotal}) disc:${item.discountAmount}`);
        }
        const failedCalcs = bill.calcChecks.filter(c => !c.match);
        if (failedCalcs.length > 0) {
          console.log('    ⚠️ MISMATCHES:');
          for (const c of failedCalcs) console.log(`      ❌ ${c.label}: expected ${c.expected} vs actual ${c.actual}`);
        }
        if (bill.matchedReceipt) {
          console.log(`    📄 Receipt: matched by ${bill.matchedReceipt.matchedBy}${bill.matchedReceipt.extractedTotal !== null ? `, total=${bill.matchedReceipt.extractedTotal}` : ''}`);
        }
      }
      console.log('\n' + '═'.repeat(90) + '\n');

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
            <td>${item.match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171">❌</span>'}</td>
          </tr>`;
        }).join('');
        const calcRows = bill.calcChecks.map(c => `<tr class="${!c.match ? 'failed-row' : ''}">
          <td>${c.label}</td>
          <td class="mono" style="font-weight:600">${c.expected}</td>
          <td class="mono" style="font-weight:600">${c.actual}</td>
          <td>${c.match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171;font-weight:700">❌</span>'}</td>
        </tr>`).join('');
        // Build receipt display — show raw receipt with match info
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
              ${receiptHtml ? '<div style="margin-top:12px">' + receiptHtml + '</div>' : ''}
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

    // ── KOT Validation (Normal KOT vs Master KOT) ──
    interface ParsedKot {
      type: 'KOT' | 'MASTER-KOT';
      brandName: string;
      orderType: string;
      tableNo: string;
      billNumber: string;
      steward: string;
      date: string;
      kotNumber: string;
      kitchen: string;
      items: Array<{ name: string; qty: number }>;
      rawText: string;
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

      // Parse items — support multiple KOT formats
      const items: Array<{ name: string; qty: number }> = [];
      const lines = clean.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
      let inItems = false;
      for (const line of lines) {
        // Start of items section: various header formats
        if (/Qty\s+Item|Item\s+Qty|S\.?No\.\s+Item|Sr\.?\s+Item/i.test(line)) { inItems = true; continue; }
        // Separator lines end the items section
        if (inItems && /^[-=]{3,}$/.test(line)) { inItems = false; continue; }
        // Skip total/summary lines
        if (/total\s*qty|total\s*items|grand\s*total/i.test(line)) { inItems = false; continue; }
        if (inItems) {
          // Format 1: "1   * Mint Sauce Full" or "1    Mint Sauce Full"
          const m1 = line.match(/^\s*(\d+)\s+\*?\s*(.+?)\s*$/);
          if (m1 && m1[2].length > 1) {
            items.push({ name: m1[2].trim(), qty: parseInt(m1[1]) });
            continue;
          }
          // Format 2: "Mint Sauce Full  x1" or "Mint Sauce Full  1"
          const m2 = line.match(/^\s*(.+?)\s{2,}x?(\d+)\s*$/);
          if (m2 && m2[1].length > 1) {
            items.push({ name: m2[1].trim(), qty: parseInt(m2[2]) });
            continue;
          }
        }
        // Outside items section: try matching standalone item patterns
        // Format 3: "1 Black Dog" (qty followed by item name, no header needed)
        if (!inItems && items.length === 0) {
          const m3 = line.match(/^\s*(\d+)\s+([A-Z][a-zA-Z\s]+(?:Full|Half|Qtr|Large|Small|Regular|Medium)?)\s*$/);
          if (m3 && m3[2].length > 2 && !/kot|bill|type|date|steward|table|order/i.test(m3[2])) {
            items.push({ name: m3[2].trim(), qty: parseInt(m3[1]) });
          }
        }
      }

      // If no items found with header-based parsing, try more aggressive pattern matching
      if (items.length === 0) {
        for (const line of lines) {
          // Skip metadata lines
          if (/kot|bill|type|date|steward|table|order|brand|kitchen|master|total|^-|^=/i.test(line)) continue;
          // Match "qty  item-name" pattern (number followed by text)
          const m = line.match(/^\s*(\d+)\s+\*?\s*([A-Za-z][\w\s.'-]+)\s*$/);
          if (m && m[2].trim().length > 1) {
            items.push({ name: m[2].trim(), qty: parseInt(m[1]) });
          }
        }
      }

      // Extract kitchen name (last non-empty line before trailing whitespace)
      let kitchen = '';
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i].trim();
        if (l && !l.startsWith('-') && !l.startsWith('=') && l.length > 2 && !/total/i.test(l)) {
          kitchen = l;
          break;
        }
      }

      return {
        type,
        brandName: lines[0] || '',
        orderType: extractStr(['Type']),
        tableNo: extractStr(['T No', 'Table']),
        billNumber: extractStr(['Bill Number', 'Bill No']),
        steward: extractStr(['Steward']),
        date: extractStr(['Date']),
        kotNumber: extractStr(['Kot Number', 'Kot No']),
        kitchen,
        items,
        rawText: text,
      };
    }

    const allParsedKots: ParsedKot[] = capturedKots.map(t => parseKotText(t, 'KOT'));
    const allParsedMasterKots: ParsedKot[] = capturedMasterKots.map(t => parseKotText(t, 'MASTER-KOT'));
    const totalKots = allParsedKots.length;
    const totalMasterKots = allParsedMasterKots.length;

    // Group KOTs and Master KOTs by bill number for comparison
    interface KotValidationGroup {
      billNumber: string;
      kots: ParsedKot[];
      masterKot: ParsedKot | null;
      // Aggregated items from all normal KOTs
      kotItems: Map<string, number>;
      masterItems: Map<string, number>;
      itemsMatch: boolean;
      mismatches: string[];
    }

    const kotGroupMap = new Map<string, KotValidationGroup>();
    for (const kot of [...allParsedKots, ...allParsedMasterKots]) {
      const bn = kot.billNumber || 'unknown';
      if (!kotGroupMap.has(bn)) {
        kotGroupMap.set(bn, {
          billNumber: bn, kots: [], masterKot: null,
          kotItems: new Map(), masterItems: new Map(),
          itemsMatch: true, mismatches: [],
        });
      }
      const group = kotGroupMap.get(bn)!;
      if (kot.type === 'MASTER-KOT') {
        group.masterKot = kot;
        for (const item of kot.items) {
          group.masterItems.set(item.name, (group.masterItems.get(item.name) || 0) + item.qty);
        }
      } else {
        group.kots.push(kot);
        for (const item of kot.items) {
          group.kotItems.set(item.name, (group.kotItems.get(item.name) || 0) + item.qty);
        }
      }
    }

    // Cross-validate items between Normal KOTs and Master KOT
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

    // Console output for KOT validation
    if (totalKots > 0 || totalMasterKots > 0) {
      console.log('═'.repeat(90));
      console.log('  📋 KOT VALIDATION: Normal KOT vs Master KOT');
      console.log('═'.repeat(90));
      console.log(`  Normal KOTs: ${totalKots} | Master KOTs: ${totalMasterKots} | Bill Groups: ${kotGroups.length}`);
      console.log(`  ✅ Matched: ${kotGroupsPassed} | ❌ Mismatched: ${kotGroupsFailed}`);
      console.log('─'.repeat(90));
      for (const group of kotGroups) {
        const icon = group.itemsMatch ? '✅' : '❌';
        const masterTag = group.masterKot ? '📋' : '⚠️ No Master';
        console.log(`\n  ${icon} Bill: ${group.billNumber} | KOTs: ${group.kots.length} | ${masterTag}`);
        if (group.kots.length > 0) {
          console.log(`    KOT Items: ${[...group.kotItems.entries()].map(([n, q]) => `${n}(${q})`).join(', ')}`);
        }
        if (group.masterKot) {
          console.log(`    Master Items: ${[...group.masterItems.entries()].map(([n, q]) => `${n}(${q})`).join(', ')}`);
        }
        if (group.mismatches.length > 0) {
          console.log('    ⚠️ MISMATCHES:');
          for (const m of group.mismatches) console.log(`      ❌ ${m}`);
        }
      }
      console.log('\n' + '═'.repeat(90) + '\n');
    }

    // Build KOT Validation HTML tab
    let htmlKotContent = '';
    const totalKotPrints = totalKots + totalMasterKots;
    {
      const kotCardsHtml = kotGroups.map((group) => {
        const icon = group.itemsMatch ? '✅' : '❌';
        const borderCol = group.itemsMatch ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)';
        const bgCard = group.itemsMatch ? 'rgba(74,222,128,0.04)' : 'rgba(248,113,113,0.04)';
        const masterBadge = group.masterKot
          ? '<span class="auth-badge auth-yes">📋 Master KOT</span>'
          : '<span class="auth-badge auth-no">⚠️ No Master</span>';

        // Items comparison table — different display for with/without master KOT
        const allItems = new Set([...group.kotItems.keys(), ...group.masterItems.keys()]);
        let compRows = '';
        let compHeader = '';
        if (group.masterKot) {
          // Has master KOT — show side-by-side comparison
          compHeader = '<thead><tr><th>Item</th><th>Normal KOT Qty</th><th>Master KOT Qty</th><th>Match</th></tr></thead>';
          compRows = [...allItems].map(name => {
            const kq = group.kotItems.get(name) || 0;
            const mq = group.masterItems.get(name) || 0;
            const match = kq === mq;
            return `<tr class="${!match ? 'failed-row' : ''}">
              <td>${name}</td>
              <td class="mono" style="font-weight:600">${kq}</td>
              <td class="mono" style="font-weight:600">${mq}</td>
              <td>${match ? '<span style="color:#4ade80">✅</span>' : '<span style="color:#f87171;font-weight:700">❌</span>'}</td>
            </tr>`;
          }).join('');
        } else {
          // No master KOT — show normal KOT items only with a note
          compHeader = '<thead><tr><th>Item</th><th>Normal KOT Qty</th><th>Status</th></tr></thead>';
          compRows = [...group.kotItems.entries()].map(([name, qty]) => `<tr>
              <td>${name}</td>
              <td class="mono" style="font-weight:600">${qty}</td>
              <td><span style="color:#fbbf24;font-size:11px">No Master KOT to compare</span></td>
            </tr>`).join('');
        }

        // Individual KOT details with raw receipt text
        const kotdetails = group.kots.map((kot, ki) => `
          <div style="background:rgba(15,23,42,0.6);border:1px solid rgba(30,58,95,0.4);border-radius:8px;padding:10px 14px;margin-top:8px">
            <div style="font-size:11px;color:#94a3b8;margin-bottom:6px">
              <strong>KOT #${kot.kotNumber || (ki + 1)}</strong> — ${kot.kitchen || 'Unknown Kitchen'} — ${kot.date}
              ${!group.masterKot ? '<span style="color:#fbbf24;margin-left:8px">(No Master KOT header)</span>' : ''}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px">${kot.items.map(i => `<span style="background:rgba(56,189,248,0.1);border:1px solid rgba(56,189,248,0.2);border-radius:4px;padding:2px 8px;font-size:11px;color:#e2e8f0">${i.qty}× ${i.name}</span>`).join('')}</div>
            <div style="margin-top:8px">
              <div style="font-size:10px;color:#64748b;cursor:pointer" onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none'">▶ Show KOT Receipt</div>
              <pre style="display:none;background:rgba(15,23,42,0.9);border:1px solid rgba(30,58,95,0.5);border-radius:6px;padding:10px;font-size:10px;color:#cbd5e1;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow-y:auto;font-family:'JetBrains Mono',Consolas,monospace;margin-top:4px">${kot.rawText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
            </div>
          </div>`).join('');

        // Master KOT detail with raw receipt text
        const masterDetail = group.masterKot ? `
          <div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.2);border-radius:8px;padding:10px 14px;margin-top:8px">
            <div style="font-size:11px;color:#38bdf8;margin-bottom:6px"><strong>MASTER KOT #${group.masterKot.kotNumber}</strong> — ${group.masterKot.kitchen || 'All Kitchens'} — ${group.masterKot.date}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px">${group.masterKot.items.map(i => `<span style="background:rgba(74,222,128,0.1);border:1px solid rgba(74,222,128,0.2);border-radius:4px;padding:2px 8px;font-size:11px;color:#e2e8f0">${i.qty}× ${i.name}</span>`).join('')}</div>
            <div style="margin-top:8px">
              <div style="font-size:10px;color:#64748b;cursor:pointer" onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none'">▶ Show Master KOT Receipt</div>
              <pre style="display:none;background:rgba(15,23,42,0.9);border:1px solid rgba(56,189,248,0.15);border-radius:6px;padding:10px;font-size:10px;color:#cbd5e1;white-space:pre-wrap;word-break:break-word;max-height:300px;overflow-y:auto;font-family:'JetBrains Mono',Consolas,monospace;margin-top:4px">${group.masterKot.rawText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
            </div>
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
                <h4 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px">🔄 Items Cross-Check ${group.masterKot ? '(Normal KOT vs Master KOT)' : '(Normal KOT — No Master)'}</h4>
                <div class="table-wrapper"><table>
                  ${compHeader}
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
          : kotGroupsFailed > 0 ? '<div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:8px;padding:10px 14px;color:#fca5a5;font-size:12px;margin-top:10px"><strong>⚠️ ' + kotGroupsFailed + ' bill(s)</strong> have KOT item mismatches between Normal and Master KOTs.</div>'
            : '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:8px;padding:10px 14px;color:#86efac;font-size:12px;margin-top:10px"><strong>✅ All KOTs match!</strong> Normal KOT items align with Master KOTs.</div>'}
          </div>
          ${totalKotPrints > 0 ? '<div style="font-size:11px;color:#475569;margin-bottom:12px">Click any bill group to expand ▼</div>' : ''}
          ${kotCardsHtml}
        </div>`;
    }

    // ── Login Performance: Cached vs Non-Cached ──
    const cachedLogins = loginEvents.filter(e => e.hasCacheAtStart);
    const noCacheLogins = loginEvents.filter(e => !e.hasCacheAtStart);

    if (loginEvents.length > 0) {
      console.log('═'.repeat(90));
      console.log('  🔑 LOGIN PERFORMANCE: Cached vs Non-Cached');
      console.log('═'.repeat(90));
      console.log(`  Total Logins: ${loginEvents.length} | No Cache: ${noCacheLogins.length} | With Cache: ${cachedLogins.length}`);
      console.log('─'.repeat(90));
      for (const le of loginEvents) {
        const icon = le.hasCacheAtStart ? '📦' : '🆕';
        console.log(`  ${icon} Login #${le.index + 1} [${le.label}]`);
        console.log(`    Duration: ${formatDuration(le.duration)} | API Calls: ${le.apiCallsDuringLogin.length} | API Time: ${formatDuration(le.totalApiTime)} | LS Keys: ${le.localStorageKeysAtStart}`);
      }
      if (cachedLogins.length > 0 && noCacheLogins.length > 0) {
        const avgCached = Math.round(cachedLogins.reduce((s, e) => s + e.duration, 0) / cachedLogins.length);
        const avgNoCache = Math.round(noCacheLogins.reduce((s, e) => s + e.duration, 0) / noCacheLogins.length);
        const diff = avgNoCache - avgCached;
        const pctFaster = avgNoCache > 0 ? ((diff / avgNoCache) * 100).toFixed(1) : '0';
        console.log('─'.repeat(90));
        console.log(`  📊 COMPARISON:`);
        console.log(`    Avg No-Cache Login : ${formatDuration(avgNoCache)}`);
        console.log(`    Avg Cached Login   : ${formatDuration(avgCached)}`);
        console.log(`    Difference         : ${diff > 0 ? '🟢' : '🔴'} ${formatDuration(Math.abs(diff))} (${diff > 0 ? pctFaster + '% faster' : 'slower'} with cache)`);
      }
      console.log('\n' + '═'.repeat(90) + '\n');
    }

    // Build Login Performance HTML
    let htmlLoginContent = '';
    {
      const loginRowsHtml = loginEvents.map((le) => {
        const icon = le.hasCacheAtStart ? '📦' : '🆕';
        const labelBadge = le.hasCacheAtStart
          ? '<span class="auth-badge auth-yes">📦 With Cache</span>'
          : '<span class="auth-badge" style="background:rgba(251,191,36,0.12);color:#fbbf24;border:1px solid rgba(251,191,36,0.3)">🆕 No Cache</span>';
        return `<tr>
          <td style="font-weight:700">${icon} #${le.index + 1}</td>
          <td>${labelBadge}</td>
          <td class="mono" style="font-weight:700;color:${le.duration < 3000 ? '#4ade80' : le.duration < 8000 ? '#fbbf24' : '#f87171'}">${formatDuration(le.duration)}</td>
          <td class="mono">${le.apiCallsDuringLogin.length}</td>
          <td class="mono">${formatDuration(le.totalApiTime)}</td>
          <td class="mono">${le.localStorageKeysAtStart}</td>
          <td class="mono" style="color:#64748b">${formatDuration(le.loginStartTime)}</td>
        </tr>`;
      }).join('');

      // Comparison banner
      let comparisonHtml = '';
      if (cachedLogins.length > 0 && noCacheLogins.length > 0) {
        const avgCached = Math.round(cachedLogins.reduce((s, e) => s + e.duration, 0) / cachedLogins.length);
        const avgNoCache = Math.round(noCacheLogins.reduce((s, e) => s + e.duration, 0) / noCacheLogins.length);
        const avgCachedApi = Math.round(cachedLogins.reduce((s, e) => s + e.totalApiTime, 0) / cachedLogins.length);
        const avgNoCacheApi = Math.round(noCacheLogins.reduce((s, e) => s + e.totalApiTime, 0) / noCacheLogins.length);
        const diff = avgNoCache - avgCached;
        const pctFaster = avgNoCache > 0 ? ((diff / avgNoCache) * 100).toFixed(1) : '0';
        const cacheWins = diff > 0;
        comparisonHtml = `
          <div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.3);border-radius:12px;padding:20px;margin:18px 0">
            <h4 style="color:#38bdf8;font-size:13px;text-transform:uppercase;letter-spacing:1px;margin-bottom:14px">📊 Cache vs No-Cache Comparison</h4>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px;text-align:center">
              <div style="background:rgba(15,23,42,0.8);border-radius:10px;padding:16px;border:1px solid rgba(251,191,36,0.3)">
                <div style="font-size:9px;color:#fbbf24;text-transform:uppercase;letter-spacing:1px;font-weight:600">🆕 Avg No-Cache Login</div>
                <div style="font-size:24px;font-weight:700;font-family:'JetBrains Mono',monospace;color:#fbbf24;margin-top:6px">${formatDuration(avgNoCache)}</div>
                <div style="font-size:10px;color:#64748b;margin-top:4px">${noCacheLogins.length} login(s) · API: ${formatDuration(avgNoCacheApi)}</div>
              </div>
              <div style="background:rgba(15,23,42,0.8);border-radius:10px;padding:16px;border:1px solid rgba(74,222,128,0.3)">
                <div style="font-size:9px;color:#4ade80;text-transform:uppercase;letter-spacing:1px;font-weight:600">📦 Avg Cached Login</div>
                <div style="font-size:24px;font-weight:700;font-family:'JetBrains Mono',monospace;color:#4ade80;margin-top:6px">${formatDuration(avgCached)}</div>
                <div style="font-size:10px;color:#64748b;margin-top:4px">${cachedLogins.length} login(s) · API: ${formatDuration(avgCachedApi)}</div>
              </div>
              <div style="background:rgba(15,23,42,0.8);border-radius:10px;padding:16px;border:1px solid ${cacheWins ? 'rgba(74,222,128,0.3)' : 'rgba(248,113,113,0.3)'}">
                <div style="font-size:9px;color:${cacheWins ? '#4ade80' : '#f87171'};text-transform:uppercase;letter-spacing:1px;font-weight:600">${cacheWins ? '🟢' : '🔴'} Difference</div>
                <div style="font-size:24px;font-weight:700;font-family:'JetBrains Mono',monospace;color:${cacheWins ? '#4ade80' : '#f87171'};margin-top:6px">${formatDuration(Math.abs(diff))}</div>
                <div style="font-size:10px;color:#64748b;margin-top:4px">${cacheWins ? pctFaster + '% faster with cache' : 'Cache was slower'}</div>
              </div>
            </div>
          </div>`;
      }

      // Per-login API breakdown
      const loginApiDetailsHtml = loginEvents.map((le) => {
        const apiRows = le.apiCallsDuringLogin.map(a => `<tr>
          <td><span class="method-badge method-${a.method.toLowerCase()}">${a.method}</span></td>
          <td class="path-cell">${a.path}</td>
          <td class="mono">${formatDuration(a.duration)}</td>
          <td><span class="status-badge status-${Math.floor(a.status / 100)}xx">${a.status}</span></td>
        </tr>`).join('');
        return `
          <div style="border:1px solid rgba(30,58,95,0.4);border-radius:10px;margin-top:12px;overflow:hidden">
            <div style="padding:12px 16px;cursor:pointer;background:rgba(15,23,42,0.6);display:flex;justify-content:space-between;align-items:center" onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none'">
              <span style="font-weight:600;color:#e2e8f0">${le.hasCacheAtStart ? '📦' : '🆕'} Login #${le.index + 1} — ${le.label} — ${formatDuration(le.duration)}</span>
              <span style="color:#64748b;font-size:12px">${le.apiCallsDuringLogin.length} APIs ▼</span>
            </div>
            <div style="display:none;padding:12px 16px">
              <div class="table-wrapper" style="max-height:300px"><table>
                <thead><tr><th>Method</th><th>Path</th><th>Duration</th><th>Status</th></tr></thead>
                <tbody>${apiRows}</tbody>
              </table></div>
            </div>
          </div>`;
      }).join('');

      htmlLoginContent = `
        <div id="tab-loginperf" class="tab-content">
          <div style="background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.3);border-radius:12px;padding:20px;margin-bottom:18px">
            <h3 style="margin-bottom:12px;font-size:14px;text-transform:uppercase;letter-spacing:1px;color:#f8fafc">🔑 Login Performance: Cached vs Non-Cached</h3>
            <div class="ol-cards">
              <div class="ol-card"><div class="ol-val blue">${loginEvents.length}</div><div class="ol-lbl">Total Logins</div></div>
              <div class="ol-card"><div class="ol-val" style="color:#fbbf24">${noCacheLogins.length}</div><div class="ol-lbl">🆕 No Cache</div></div>
              <div class="ol-card"><div class="ol-val green">${cachedLogins.length}</div><div class="ol-lbl">📦 With Cache</div></div>
            </div>
            ${loginEvents.length === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:8px;padding:14px 18px;color:#fde68a;font-size:13px;margin-top:10px"><strong>⚠️ No login events captured.</strong><br><span style="font-size:12px;color:#94a3b8">Login tracking detects when you navigate from the login page to the dashboard. Make sure to complete the login flow. For cache comparison, logout and re-login during the session.</span></div>' : ''}
          </div>
          ${comparisonHtml}
          ${loginEvents.length > 0 ? `
            <div class="table-wrapper"><table>
              <thead><tr><th>#</th><th>Cache State</th><th>Login Duration</th><th>API Calls</th><th>API Time</th><th>LS Keys</th><th>Time Offset</th></tr></thead>
              <tbody>${loginRowsHtml}</tbody>
            </table></div>` : ''}
          ${loginApiDetailsHtml}
        </div>`;
    }

    console.log('═'.repeat(90));
    console.log('  🔐 FRONTEND vs BACKEND AUTH VALIDATION');
    console.log('═'.repeat(90));

    const baseUrl = 'http://172.16.16.92:6789';
    const seenEndpoints = new Set<string>();
    const uniqueApis: typeof apiTimeline = [];
    const skipPatterns = [
      /\/favicon/i, /\/assets\//i, /\.js$/i, /\.css$/i, /\.png$/i, /\.svg$/i, /\.woff/i,
      /chat360/i, /google/i, /fonts\./i, /analytics/i,
    ];
    for (const entry of apiTimeline) {
      const key = `${entry.method} ${entry.path}`;
      if (seenEndpoints.has(key)) continue;
      if (skipPatterns.some((p) => p.test(entry.path) || p.test(entry.url))) continue;
      seenEndpoints.add(key);
      uniqueApis.push(entry);
    }
    console.log(`  Found ${uniqueApis.length} unique API endpoints to validate\n`);

    for (const api of uniqueApis) {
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

    const totalValidated = authValidations.length;
    const withAuth = authValidations.filter(v => v.frontendHasAuth).length;
    const withoutAuth = authValidations.filter(v => !v.frontendHasAuth).length;
    const vulnerable = authValidations.filter(v => v.isVulnerable);
    const protectedApis = authValidations.filter(v => v.frontendHasAuth && !v.isVulnerable && v.backendNoAuthStatus !== null);
    const errored = authValidations.filter(v => v.backendNoAuthStatus === null);
    const authSecurityScore = totalValidated > 0 ? Math.round(((totalValidated - vulnerable.length) / totalValidated) * 100) : 100;
    const authScoreColor = authSecurityScore >= 90 ? '#4ade80' : authSecurityScore >= 70 ? '#fbbf24' : '#f87171';

    console.log('\n' + '─'.repeat(90));
    console.log(`  Total Tested: ${totalValidated} | With Auth: ${withAuth} | Protected: ${protectedApis.length} | Vulnerable: ${vulnerable.length} | Errors: ${errored.length}`);
    if (vulnerable.length > 0) {
      console.log('\n  ⚠️  VULNERABLE ENDPOINTS:');
      for (const v of vulnerable) console.log(`  ${v.method.padEnd(6)} ${v.path}`);
    }
    console.log('\n' + '═'.repeat(90) + '\n');

    // ── Generate Trends (enriched) ──
    const reportDir = path.join(process.cwd(), 'test-results');
    if (!fs.existsSync(reportDir)) fs.mkdirSync(reportDir, { recursive: true });

    const redundantCalls = apiTimeline.filter(e => e.isRedundant);

    const currentTrendEntry = buildTrendEntry({
      healthScore, avgDuration, allDurations,
      totalRequests, totalFailed, slowCallCount: slowCalls.length,
      totalSize, testDurationMs: totalTestDuration,
      jsErrorCount: jsErrors.length, consoleErrorCount: consoleErrors.length,
      networkFailureCount: networkFailures.length, redundantCallCount: redundantCalls.length,
      billsPassed: allParsedBills.filter(b => b.allMatch).length,
      billsFailed: allParsedBills.filter(b => !b.allMatch).length,
      authVulnerabilities: vulnerable.length,
      previousTrend: undefined,
    });

    const { previous: previousTrend, updated: trendHistory } = loadAndUpdateTrend(trendFilePath, currentTrendEntry);

    // Rebuild with regression detection now that we have previousTrend
    const currentTrend = buildTrendEntry({
      healthScore, avgDuration, allDurations,
      totalRequests, totalFailed, slowCallCount: slowCalls.length,
      totalSize, testDurationMs: totalTestDuration,
      jsErrorCount: jsErrors.length, consoleErrorCount: consoleErrors.length,
      networkFailureCount: networkFailures.length, redundantCallCount: redundantCalls.length,
      billsPassed: allParsedBills.filter(b => b.allMatch).length,
      billsFailed: allParsedBills.filter(b => !b.allMatch).length,
      authVulnerabilities: vulnerable.length,
      previousTrend,
    });

    const regressionBannerHtml = buildRegressionBanner(currentTrend);
    const sparklineHtml = buildTrendSparkline(trendHistory);

    // Legacy trendDiff pill for health ring
    let trendDiffHtml = '';
    if (previousTrend) {
      const p95Diff = currentTrend.p95 - previousTrend.p95;
      const scoreDiff = currentTrend.healthScore - previousTrend.healthScore;
      const reqDiff = currentTrend.totalRequests - previousTrend.totalRequests;
      trendDiffHtml = `<div style="background:#0f172a;margin-top:16px;padding:12px;border-radius:8px;border:1px solid #1e3a5f;display:flex;gap:20px">
        <div><strong>vs Last Session:</strong></div>
        <div>Health: ${scoreDiff >= 0 ? '🟢 🔺' : '🔴 🔻'} ${Math.abs(scoreDiff)} pts</div>
        <div>P95: ${p95Diff > 0 ? '🔴 🔺' : '🟢 🔻'} ${Math.abs(p95Diff)}ms</div>
        <div>Calls: ${reqDiff >= 0 ? '🔺' : '🔻'} ${Math.abs(reqDiff)}</div>
      </div>`;
    }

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

    const eventListenerRows = eventListenerResults.map((r) => {
      const selector = r.id ? `#${r.id}` : r.className ? `.${r.className.split(' ')[0]}` : r.tag;
      return `<tr class="${r.listenerCount >= 3 ? 'slow-row' : ''}">
        <td class="mono">${r.tag}</td><td class="mono">${r.id || '—'}</td>
        <td class="path-cell">${r.className || '—'}</td>
        <td style="font-weight:700;color:${r.listenerCount >= 3 ? '#fbbf24' : '#4ade80'}">${r.listenerCount}</td></tr>`;
    }).join('\n');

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
      const scoreClass = passCount === 4 ? 'status-accepted' : passCount > 0 ? 'status-pending' : 'status-cancelled';
      return `<tr><td><span class="method-badge method-${api.method.toLowerCase()}">${api.method}</span></td>
        <td class="path-cell" title="${api.url}">${api.path}</td>
        <td>${hsts}</td><td>${csp}</td><td>${xfo}</td><td>${xcto}</td>
        <td><span class="order-status ${scoreClass}">${passCount}/4</span></td></tr>`;
    }).join('\n');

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

    // ── Generate HTML Report ──
    const htmlReport = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Manual Session Report — Posist</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
  <style>${SHARED_REPORT_CSS}/*
    @keyframes fadeSlideUp { from { opacity:0;transform:translateY(18px); } to { opacity:1;transform:translateY(0); } }
    @keyframes shimmer { 0%{background-position:-200% 0}100%{background-position:200% 0} }
    @keyframes pulse-red { 0%,100%{opacity:1}50%{opacity:0.6} }
    @keyframes gradientShift { 0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%} }
    *{margin:0;padding:0;box-sizing:border-box;}
    body{font-family:'Inter','Segoe UI',system-ui,sans-serif;background:#050810;color:#e2e8f0;padding:40px 32px;min-height:100vh;}
    body::before{content:'';position:fixed;top:0;left:0;right:0;bottom:0;z-index:-1;background:
      radial-gradient(ellipse 80% 60% at 15% 20%,rgba(56,189,248,0.06) 0%,transparent 60%),
      radial-gradient(ellipse 60% 50% at 85% 70%,rgba(129,140,248,0.05) 0%,transparent 60%);}
    a{color:#818cf8;text-decoration:none;}a:hover{color:#a5b4fc;}
    h1{text-align:center;font-size:34px;margin-bottom:6px;font-weight:800;letter-spacing:-0.5px;
      background:linear-gradient(135deg,#38bdf8 0%,#818cf8 40%,#c084fc 70%,#f0abfc 100%);
      background-size:200% 200%;animation:gradientShift 4s ease infinite;
      -webkit-background-clip:text;-webkit-text-fill-color:transparent;}
    .subtitle{text-align:center;color:#475569;margin-bottom:40px;font-size:12px;letter-spacing:1px;text-transform:uppercase;font-weight:500;}
    .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:14px;margin-bottom:32px;}
    .card{background:rgba(15,23,42,0.7);backdrop-filter:blur(12px);border-radius:16px;padding:22px 16px;text-align:center;border:1px solid rgba(30,58,95,0.6);position:relative;overflow:hidden;transition:transform 0.25s,box-shadow 0.25s;animation:fadeSlideUp 0.5s ease-out both;}
    .card:hover{transform:translateY(-4px);box-shadow:0 12px 32px rgba(56,189,248,0.12);border-color:rgba(56,189,248,0.3);}
    .card::before{content:'';position:absolute;top:0;left:0;right:0;height:3px;background:linear-gradient(90deg,#38bdf8,#818cf8,#c084fc);background-size:200% 100%;animation:shimmer 3s linear infinite;border-radius:16px 16px 0 0;}
    .card .value{font-size:28px;font-weight:700;color:#38bdf8;font-family:'JetBrains Mono',monospace;line-height:1.1;}
    .card .label{font-size:9px;color:#64748b;margin-top:8px;text-transform:uppercase;letter-spacing:1.8px;font-weight:600;}
    .card.danger::before{background:linear-gradient(90deg,#f87171,#ef4444,#dc2626);background-size:200% 100%;}.card.danger .value{color:#f87171;}
    .card.warning::before{background:linear-gradient(90deg,#fbbf24,#f59e0b,#d97706);}.card.warning .value{color:#fbbf24;}
    .card.success::before{background:linear-gradient(90deg,#4ade80,#22c55e,#16a34a);}.card.success .value{color:#4ade80;}
    .health-section{display:flex;gap:20px;margin-bottom:32px;flex-wrap:wrap;}
    .health-ring{background:rgba(15,23,42,0.7);backdrop-filter:blur(12px);border-radius:18px;border:1px solid rgba(30,58,95,0.6);padding:28px;display:flex;flex-direction:column;gap:16px;flex:0 0 300px;}
    .health-details{font-size:13px;color:#94a3b8;}.health-label{font-size:18px;font-weight:700;color:#f8fafc;margin-bottom:4px;}
    .dist-panel{background:rgba(15,23,42,0.7);backdrop-filter:blur(12px);border-radius:18px;border:1px solid rgba(30,58,95,0.6);padding:22px;flex:1;min-width:240px;}
    .dist-panel h3{font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:#475569;margin-bottom:16px;font-weight:600;}
    .dist-bar-row{display:flex;align-items:center;gap:10px;margin-bottom:10px;}
    .dist-label{font-size:12px;font-weight:600;color:#e2e8f0;min-width:55px;font-family:'JetBrains Mono',monospace;}
    .dist-bar-bg{flex:1;height:8px;background:rgba(15,23,42,0.8);border-radius:4px;overflow:hidden;}
    .dist-bar-fill{height:100%;border-radius:4px;}
    .dist-value{font-size:11px;color:#64748b;min-width:70px;text-align:right;font-family:'JetBrains Mono',monospace;}
    .chart-section{background:rgba(15,23,42,0.7);backdrop-filter:blur(12px);border-radius:18px;border:1px solid rgba(30,58,95,0.6);padding:28px;margin-bottom:32px;}
    .chart-section h2{font-size:15px;margin-bottom:18px;color:#f8fafc;font-weight:600;}
    .tab-bar{display:flex;gap:2px;flex-wrap:wrap;background:rgba(15,23,42,0.8);backdrop-filter:blur(12px);border-radius:12px 12px 0 0;padding:6px 6px 0;border:1px solid rgba(30,58,95,0.6);border-bottom:none;}
    .tab-btn{padding:10px 20px;border:none;background:transparent;color:#475569;border-radius:8px 8px 0 0;cursor:pointer;font-size:12px;font-weight:600;transition:all 0.25s;font-family:'Inter',sans-serif;}
    .tab-btn:hover{color:#94a3b8;background:rgba(30,58,95,0.4);}
    .tab-btn.active{background:rgba(30,58,95,0.6);color:#38bdf8;box-shadow:inset 0 -2px 0 #38bdf8;}
    .tab-content{display:none;background:rgba(15,23,42,0.7);backdrop-filter:blur(12px);border:1px solid rgba(30,58,95,0.6);border-top:none;border-radius:0 0 14px 14px;padding:24px;}
    .tab-content.active{display:block;animation:fadeSlideUp 0.3s ease-out;}
    table{width:100%;border-collapse:collapse;font-size:12px;}
    th{background:rgba(15,23,42,0.9);color:#475569;text-transform:uppercase;font-size:10px;letter-spacing:1px;padding:14px 12px;text-align:left;position:sticky;top:0;font-weight:700;border-bottom:2px solid rgba(30,58,95,0.6);backdrop-filter:blur(8px);}
    td{padding:11px 12px;border-bottom:1px solid rgba(30,58,95,0.3);}
    tr:nth-child(even){background:rgba(15,23,42,0.3);}tr:hover{background:rgba(56,189,248,0.06);}
    .failed-row{background:rgba(248,113,113,0.06) !important;}.failed-row td{color:#fca5a5;}
    .slow-row{background:rgba(251,191,36,0.04) !important;}
    .path-cell{max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:'JetBrains Mono',monospace;font-size:11px;color:#a5b4fc;}
    .mono{font-family:'JetBrains Mono',monospace;font-size:12px;}
    .table-wrapper{max-height:520px;overflow-y:auto;border-radius:10px;}
    .table-wrapper::-webkit-scrollbar{width:6px;}.table-wrapper::-webkit-scrollbar-track{background:rgba(15,23,42,0.5);border-radius:3px;}
    .table-wrapper::-webkit-scrollbar-thumb{background:#334155;border-radius:3px;}
    .method-badge{display:inline-block;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace;}
    .method-get{background:rgba(56,189,248,0.12);color:#38bdf8;border:1px solid rgba(56,189,248,0.2);}
    .method-post{background:rgba(74,222,128,0.12);color:#4ade80;border:1px solid rgba(74,222,128,0.2);}
    .method-put{background:rgba(251,191,36,0.12);color:#fbbf24;border:1px solid rgba(251,191,36,0.2);}
    .method-delete{background:rgba(248,113,113,0.12);color:#f87171;border:1px solid rgba(248,113,113,0.2);}
    .method-patch{background:rgba(192,132,252,0.12);color:#c084fc;border:1px solid rgba(192,132,252,0.2);}
    .status-badge{display:inline-block;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:600;font-family:'JetBrains Mono',monospace;}
    .status-2xx{background:rgba(74,222,128,0.12);color:#4ade80;border:1px solid rgba(74,222,128,0.2);}
    .status-3xx{background:rgba(96,165,250,0.12);color:#60a5fa;border:1px solid rgba(96,165,250,0.2);}
    .status-4xx{background:rgba(251,191,36,0.12);color:#fbbf24;border:1px solid rgba(251,191,36,0.2);}
    .status-5xx{background:rgba(248,113,113,0.12);color:#f87171;border:1px solid rgba(248,113,113,0.2);}
    .auth-badge{display:inline-block;padding:3px 12px;border-radius:8px;font-size:11px;font-weight:600;}
    .auth-yes{background:rgba(74,222,128,0.12);color:#4ade80;border:1px solid rgba(74,222,128,0.2);}
    .auth-no{background:rgba(148,163,184,0.12);color:#94a3b8;border:1px solid rgba(148,163,184,0.2);}
    .auth-protected{background:rgba(74,222,128,0.12);color:#4ade80;border:1px solid rgba(74,222,128,0.3);}
    .auth-vulnerable{background:rgba(248,113,113,0.15);color:#f87171;font-weight:700;animation:pulse-red 2s infinite;border:1px solid rgba(248,113,113,0.4);}
    .auth-public{background:rgba(56,189,248,0.12);color:#38bdf8;border:1px solid rgba(56,189,248,0.2);}
    .auth-error{background:rgba(148,163,184,0.12);color:#64748b;border:1px solid rgba(148,163,184,0.2);}
    .vulnerable-row{background:rgba(248,113,113,0.08) !important;}.vulnerable-row td{color:#fca5a5;}
    .auth-summary-grid{display:grid;grid-template-columns:auto 1fr;gap:24px;margin-bottom:22px;align-items:center;}
    .auth-score-ring{background:rgba(15,23,42,0.8);border-radius:16px;border:1px solid rgba(30,58,95,0.6);padding:22px;display:flex;align-items:center;gap:20px;}
    .auth-stats-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;}
    .auth-stat-card{background:rgba(15,23,42,0.8);border-radius:12px;padding:16px;text-align:center;border:1px solid rgba(30,58,95,0.5);transition:transform 0.2s;}
    .auth-stat-card:hover{transform:translateY(-2px);}
    .auth-stat-val{font-size:22px;font-weight:700;font-family:'JetBrains Mono',monospace;}
    .auth-stat-lbl{font-size:9px;color:#475569;text-transform:uppercase;letter-spacing:1.2px;margin-top:4px;font-weight:600;}
    .search-box{width:100%;padding:12px 16px;background:rgba(15,23,42,0.8);border:1px solid rgba(30,58,95,0.5);border-radius:10px;color:#e2e8f0;font-size:13px;margin-bottom:14px;outline:none;font-family:'Inter',sans-serif;transition:border-color 0.3s;}
    .search-box:focus{border-color:#38bdf8;}.search-box::placeholder{color:#334155;}
    footer{text-align:center;color:#334155;font-size:11px;margin-top:52px;padding:20px 0;border-top:1px solid rgba(30,58,95,0.4);letter-spacing:0.8px;}
    .order-status{display:inline-block;padding:4px 12px;border-radius:8px;font-size:11px;font-weight:600;}
    .status-accepted{background:rgba(74,222,128,0.12);color:#4ade80;border:1px solid rgba(74,222,128,0.2);}
    .status-cancelled{background:rgba(248,113,113,0.12);color:#f87171;border:1px solid rgba(248,113,113,0.2);}
    .status-pending{background:rgba(251,191,36,0.12);color:#fbbf24;border:1px solid rgba(251,191,36,0.2);}
    .ol-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:22px;}
    .ol-card{background:rgba(15,23,42,0.8);border-radius:12px;padding:16px;text-align:center;border:1px solid rgba(30,58,95,0.5);transition:transform 0.2s;}
    .ol-card:hover{transform:translateY(-2px);}.ol-card .ol-val{font-size:22px;font-weight:700;font-family:'JetBrains Mono',monospace;}
    .ol-card .ol-lbl{font-size:9px;color:#475569;text-transform:uppercase;letter-spacing:1.2px;margin-top:4px;font-weight:600;}
    .ol-val.green{color:#4ade80;}.ol-val.blue{color:#38bdf8;}.ol-val.red{color:#f87171;}.ol-val.yellow{color:#fbbf24;}
    .sub-content{display:none;}.sub-content.active{display:table-row !important;}div.sub-content.active{display:block !important;}
    .sub-tab-btn{padding:7px 18px;border:1px solid rgba(30,58,95,0.6);background:transparent;color:#475569;border-radius:8px;cursor:pointer;font-size:12px;font-family:'Inter',sans-serif;font-weight:600;transition:all 0.25s;margin:4px 4px 12px 0;}
    .sub-tab-btn:hover{color:#94a3b8;border-color:rgba(56,189,248,0.3);}
    .sub-tab-btn.active{background:rgba(56,189,248,0.1);color:#38bdf8;border-color:#38bdf8;}
    @media(max-width:768px){body{padding:16px;}.cards{grid-template-columns:repeat(2,1fr);}.health-section{flex-direction:column;}.tab-btn{font-size:11px;padding:8px 12px;}.auth-summary-grid{grid-template-columns:1fr;}}
  */</style>
</head>
<body style="position:relative">
  <div class="rw-logo"><img src="data:image/png;base64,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" alt="Restroworks"><span class="rw-logo-text">Restroworks</span></div>
  <h1>Manual Session Report</h1>
  <p class="subtitle">Generated: ${new Date().toLocaleString()} &nbsp;•&nbsp; Session Duration: ${formatDuration(totalTestDuration)} &nbsp;•&nbsp; Throughput: ${throughput} req/s &nbsp;•&nbsp; <span style="color:#4ade80">🔵 Manual Testing Mode</span></p>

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
      ${trendDiffHtml}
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
    <button class="tab-btn" onclick="showTab('authval',this)">🔐 Auth Validation${totalValidated === 0 ? ' (0)' : ''}</button>
    <button class="tab-btn" onclick="showTab('security',this)">🛡️ Security Headers${uniqueApis.length === 0 ? ' (0)' : ''}</button>
    ${redundantCalls.length > 0 ? '<button class="tab-btn" onclick="showTab(\'redundant\',this)">♻️ Redundant</button>' : ''}
    <button class="tab-btn" onclick="showTab('discrepancy',this)">🧾 Bill Validation${totalBills === 0 ? ' (0)' : ''}</button>
    <button class="tab-btn" onclick="showTab('kotval',this)">📋 KOT Validation${totalKotPrints === 0 ? ' (0)' : ''}</button>
    <button class="tab-btn" onclick="showTab('loginperf',this)">🔑 Login Perf${loginEvents.length === 0 ? ' (0)' : ` (${loginEvents.length})`}</button>
    <button class="tab-btn" onclick="showTab('steps',this)">📦 Per-Page</button>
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
    <input class="search-box" placeholder="🔍 Filter by path, method, status, or page..." oninput="filterTable(this,'timeline-table')"/>
    <div class="table-wrapper"><table id="timeline-table">
      <thead><tr><th>Time</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Size</th><th>Page</th></tr></thead>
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
      <thead><tr><th>Page</th><th>Method</th><th>Path</th><th>Status</th><th>Duration</th><th>Info</th></tr></thead>
      <tbody>${redundantRowsHtml}</tbody>
    </table></div>
  </div>` : ''}

  <div id="tab-security" class="tab-content">
    ${uniqueApis.length === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:18px 22px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ No API data available for security header analysis.</strong><br><span style="font-size:12px;color:#94a3b8">Security headers are captured from API responses during your manual session. Ensure you interact with the app (login, navigate, place orders, etc.) before closing the browser so that API calls are recorded.</span></div>' : `${(() => { const totalSecurityHeaders = uniqueApis.reduce((sum, api) => sum + Object.keys(api.securityHeaders || {}).length, 0); return totalSecurityHeaders === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ No security headers found on any endpoint.</strong> This is common for internal/dev servers (HTTP). Security headers like HSTS, CSP, X-Frame-Options are typically set on production HTTPS servers.</div>' : ''; })()}`}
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
          <span style="font-size:12px;color:#94a3b8">Bill validation requires: (1) POST API calls containing <code>billData</code> or <code>_kots</code> in the payload — place/settle an order during your session. (2) Receipt data printed via printer API. Ensure you complete a full billing flow before closing.<br><br><strong>Debug:</strong> Check the Timeline tab for POST calls to bill/order endpoints. If you see them but no data here, the API path may need to be added to the capture pattern.</span>
        </div>
      </div>
    </div>`}

  ${htmlKotContent}

  ${htmlLoginContent}

  <div id="tab-steps" class="tab-content">
    <div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.2);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#93c5fd;font-size:13px">
      <strong>📦 Per-Page Breakdown:</strong> Steps are derived from the URL path you visited. Sorted by total API time.
    </div>
    <div class="table-wrapper" style="max-height:600px"><table>
      <thead><tr><th>Page / Path</th><th>Calls</th><th>Avg</th><th>P95</th><th>Max</th><th>Total Time</th><th>Size</th><th>Fails</th><th>Dupes</th><th>Grade</th></tr></thead>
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

  <div id="tab-authval" class="tab-content">
    ${totalValidated === 0 ? '<div style="background:rgba(251,191,36,0.08);border:1px solid rgba(251,191,36,0.3);border-radius:10px;padding:18px 22px;margin-bottom:18px;color:#fde68a;font-size:13px"><strong>⚠️ No API endpoints available for auth validation.</strong><br><span style="font-size:12px;color:#94a3b8">Auth validation tests each captured API endpoint by replaying it without authentication. Ensure you interact with the app (login, navigate, place orders, etc.) before closing the browser so that API calls are recorded and can be validated.</span></div>' : ''}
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

  ${buildLocalStorageTabHtml(localStorageStart, localStorageEnd, localStorageDiff).replace(/<\/div>\s*$/, buildIndexedDBSectionHtml(indexedDBSnapshot) + '</div>')}
  ${buildConsoleTabHtml(consoleErrors, consoleWarnings, jsErrors, formatDuration)}
  ${buildNetworkFailuresTabHtml(networkFailures, formatDuration)}
  ${wsMessages.length > 0 ? buildWebSocketTabHtml(wsMessages, formatDuration) : '<div id="tab-websocket" class="tab-content"><div style="background:rgba(148,163,184,0.06);border:1px solid rgba(148,163,184,0.2);border-radius:10px;padding:14px 18px;color:#94a3b8;font-size:13px">No WebSocket activity detected during this session.</div></div>'}

  <footer>Posist Manual Testing Session Report — Playwright &nbsp;•&nbsp; ${new Date().toISOString()}</footer>

<script>${SHARED_REPORT_JS}</script>
</body>
</html>`;

    const reportPath = path.join(reportDir, 'manual-report.html');
    fs.writeFileSync(reportPath, htmlReport, 'utf-8');
    console.log(`\n📄 HTML Report saved to: ${reportPath}\n`);

    // ── Upload to Central Report Server ──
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

          // No trackedStep in manual mode
          stepTimings: [],
          stepScreenshots: [],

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
            objectStores: indexedDBSnapshot.objectStores.slice(0, 30).map((store: any) => ({
              name: store.name, keyPath: store.keyPath,
              recordCount: store.recordCount,
              sampleRecords: store.sampleRecords.slice(0, 3),
            })),
          } : null,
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
            console.log(`📡 Report uploaded to central server (${centralUrl}) — HTTP ${res.statusCode}`);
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

    // Attach report and trend JSON to Playwright HTML report
    await test.info().attach('Manual Session Report', {
      path: reportPath,
      contentType: 'text/html',
    });
    if (fs.existsSync(trendFilePath)) {
      await test.info().attach('Manual Trend Data', {
        path: trendFilePath,
        contentType: 'application/json',
      });
    }

    // Auto-open in default browser (cross-platform)
    const openCmd = process.platform === 'darwin'
      ? `open "${reportPath}"`
      : `start "" "${reportPath}"`;
    exec(openCmd, (err) => {
      if (err) console.log(`⚠️ Could not auto-open report: ${err.message}`);
    });
  }
});
