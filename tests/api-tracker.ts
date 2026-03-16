/**
 * api-tracker.ts
 *
 * Shared tracking module imported by flow.spec.ts and manual.spec.ts.
 * Provides: types, utility functions, tracker factory, localStorage helpers,
 * trend helpers, and HTML section builders for all new report tabs.
 */

import { type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

/* ══════════════════════════════════════════════════════════
   TYPES
══════════════════════════════════════════════════════════ */

export interface ApiEntry {
  method: string;
  url: string;
  path: string;
  status: number;
  duration: number;
  size: number;
  requestSize: number;
  timestamp: number;
  failed: boolean;
  resourceType: string;
  hasAuth: boolean;
  authType: string;
  stepName: string;
  requestPayload?: string;
  responsePayload?: string;
  securityHeaders?: Record<string, string>;
  isRedundant?: boolean;
  cacheStatus?: string;
}

export interface ApiStat {
  method: string;
  path: string;
  count: number;
  totalTime: number;
  durations: number[];
  statuses: number[];
  totalSize: number;
  failures: number;
  redundantCount: number;
}

export interface OnlineOrderEvent {
  orderId: string;
  index: number;
  pushTime: number;
  pushStatus: number;
  pushDuration: number;
  landTime?: number;
  landLatency?: number;
  cancelTime?: number;
  cancelStatus?: number;
  cancelDuration?: number;
  finalStatus: 'pushed' | 'landed' | 'auto-accepted' | 'cancelled';
}

export interface AuthValidation {
  method: string;
  path: string;
  url: string;
  frontendHasAuth: boolean;
  frontendAuthType: string;
  frontendStatus: number;
  backendNoAuthStatus: number | null;
  backendNoAuthDuration: number;
  isVulnerable: boolean;
  error?: string;
}

export interface NetworkFailure {
  method: string;
  url: string;
  path: string;
  errorText: string;
  timestamp: number;
  stepName: string;
}

export interface JsError {
  message: string;
  stack: string;
  timestamp: number;
  stepName: string;
}

export interface WsMessage {
  url: string;
  direction: 'sent' | 'received';
  payload: string;
  timestamp: number;
  stepName: string;
}

export interface LocalStorageSnapshot {
  [key: string]: string;
}

export interface LocalStorageDiffEntry {
  key: string;
  status: 'added' | 'removed' | 'changed';
  before?: string;
  after?: string;
}

export interface StepTiming {
  name: string;
  durationMs: number;
  apiCallCount: number;
  apiFailedCount: number;
  screenshot?: string; // base64 JPEG captured at end of step
}

export interface IndexedDBSnapshot {
  databaseName: string;
  version: number;
  objectStores: Array<{
    name: string;
    keyPath: string | null;
    recordCount: number;
    sampleRecords: any[];
  }>;
}

export interface TrendEntry {
  timestamp: string;
  healthScore: number;
  avgDuration: number;
  p95: number;
  p99: number;
  totalRequests: number;
  failed: number;
  slowCalls: number;
  totalSizeBytes: number;
  throughput: number;
  successRate: number;
  jsErrors: number;
  consoleErrors: number;
  networkFailures: number;
  redundantCalls: number;
  billsPassed?: number;
  billsFailed?: number;
  authVulnerabilities?: number;
  regressions: string[];
}

export interface ApiTracker {
  apiTimeline: ApiEntry[];
  apiStats: Map<string, ApiStat>;
  networkFailures: NetworkFailure[];
  jsErrors: JsError[];
  wsMessages: WsMessage[];
  consoleErrors: string[];
  consoleWarnings: string[];
  capturedReceipts: string[];
  capturedKots: string[];
  capturedMasterKots: string[];
  capturedBillPayloads: Array<{ path: string; payload: string; timestamp: number }>;
  getCurrentStep: () => string;
  setCurrentStep: (name: string) => void;
}

/* ══════════════════════════════════════════════════════════
   UTILITY FUNCTIONS
══════════════════════════════════════════════════════════ */

export function percentile(arr: number[], p: number): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function grade(avgMs: number): string {
  if (avgMs < 200) return '🟢 Excellent';
  if (avgMs < 500) return '🟡 Good';
  if (avgMs < 1000) return '🟠 Moderate';
  if (avgMs < 2000) return '🔴 Slow';
  return '⛔ Critical';
}

/* ══════════════════════════════════════════════════════════
   TRACKER FACTORY
══════════════════════════════════════════════════════════ */

export function createApiTracker(page: Page, testStartTime: number): ApiTracker {
  const apiTimeline: ApiEntry[] = [];
  const apiStats = new Map<string, ApiStat>();
  const requestStartTimes = new Map<string, {
    time: number; method: string; hasAuth: boolean;
    authType: string; postData: string | null; postDataSize: number;
  }>();
  const networkFailures: NetworkFailure[] = [];
  const jsErrors: JsError[] = [];
  const wsMessages: WsMessage[] = [];
  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];
  const capturedReceipts: string[] = [];
  const capturedKots: string[] = [];
  const capturedMasterKots: string[] = [];
  const capturedBillPayloads: Array<{ path: string; payload: string; timestamp: number }> = [];

  let currentStep = '/';

  // ── Navigation step tracking ──
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      try {
        const url = new URL(frame.url());
        currentStep = url.pathname || '/';
      } catch { /* ignore */ }
    }
  });

  // ── Shared print classifier — used by console, request, and response handlers ──
  const classifyAndCapturePrint = (printData: string, source: string) => {
    if (printData.length < 50) return;
    // Strip HTML tags for text-based matching
    const cleanText = printData.replace(/<[^>]+>/g, ' ');

    // Bill detection: payment/invoice/total patterns
    const isBill = /bill\s*no[.:]|invoice\s*(?:no\.?|:)|total\s*invoice\s*value|payment\s*detail|sub\s*total|PAY\s*:|net\s*amount|total\s*amount|SubTotal|grand\s*total|payable\s*amount/i.test(cleanText) &&
      // Require at least a total or amount pattern alongside the bill identifier
      /total|amount|subtotal|pay\b/i.test(cleanText);

    // Master KOT: require "MASTER KOT" as a title/heading, not just any mention
    // Check both raw HTML (in headings/bold) and clean text (at start of line or standalone)
    const isMasterKot = !isBill && (
      // "MASTER KOT" directly inside any HTML tag (div, p, span, headings, bold, etc.)
      /<(?:h[1-6]|b|strong|th|td|div|p|span)[^>]*>\s*master\s*kot\b/i.test(printData) ||
      // At start of line in clean text (after stripping HTML)
      /^\s*master\s*kot\b/im.test(cleanText) ||
      // After a separator line (===, ---)
      /[-=]{3,}\s*\n\s*master\s*kot\b/im.test(cleanText) ||
      // Bold or centered "MASTER KOT" in HTML
      /(?:text-align:\s*center|font-weight:\s*bold)[^>]*>[\s\S]{0,20}master\s*kot/i.test(printData) ||
      // "MASTER KOT" as direct text content between HTML tags: >MASTER KOT<
      (/<[^>]+>/.test(printData) && />\s*master\s+kot\s*</i.test(printData))
    );

    // Normal KOT: has kot-related keywords but is NOT a bill or master KOT
    const isKot = !isBill && !isMasterKot && (
      /kot\s*(number|no)[.:]?/i.test(cleanText) ||
      /bill\s*number/i.test(cleanText) ||
      /\bkot\b/i.test(cleanText) ||
      // Item list pattern: "Qty  Item" header or numbered items with names
      (/qty\s+item|item\s+qty/i.test(cleanText) && cleanText.length > 80)
    );

    const printType = isBill ? 'BILL' : isMasterKot ? 'MASTER-KOT' : isKot ? 'KOT' : 'UNKNOWN';
    console.log(`  🖨️ Print classified: ${printType} (${printData.length} chars) from ${source}`);

    if (isBill) {
      capturedReceipts.push(printData);
    } else if (isMasterKot) {
      capturedMasterKots.push(printData);
    } else if (isKot) {
      capturedKots.push(printData);
    } else if (/qty\s+item|item\s+qty/i.test(cleanText) && cleanText.length > 80) {
      // Fallback: UNKNOWN print with item-list header → treat as KOT
      capturedKots.push(printData);
      console.log(`  🖨️ ↳ Reclassified UNKNOWN → KOT (has item list)`);
    }
  };

  // ── Console: split errors/warnings, capture receipts/KOTs/bills ──
  page.on('console', async (msg) => {
    const text = msg.text();
    const type = msg.type();
    if (type === 'error') {
      consoleErrors.push(`[${new Date().toLocaleTimeString()}] ${text}`);
    } else if (type === 'warning') {
      consoleWarnings.push(`[${new Date().toLocaleTimeString()}] ${text}`);
    }

    // Skip short messages and our own logging
    if (text.length < 50 || text.startsWith('  🖨️') || text.startsWith('  💰') || text.startsWith('  🧾')) return;

    // 1. Check for bill JSON data in console (POS may log bill payloads)
    if (text.length > 100 && /billData|"_kots"|billNumber|aggregation/i.test(text)) {
      try {
        // Try parsing as JSON directly
        const parsed = JSON.parse(text);
        if (parsed && (parsed.billData || parsed._kots || parsed.billNumber)) {
          capturedBillPayloads.push({ path: 'console', payload: text, timestamp: Date.now() - testStartTime });
          console.log(`  💰 Console bill payload captured (${text.length} chars)`);
        }
      } catch {
        // Try extracting JSON from the console text (e.g., "billUpdate: {...}")
        const jsonMatch = text.match(/\{[\s\S]*"(?:billData|_kots|billNumber)"[\s\S]*\}/);
        if (jsonMatch) {
          try {
            JSON.parse(jsonMatch[0]); // validate it's valid JSON
            capturedBillPayloads.push({ path: 'console', payload: jsonMatch[0], timestamp: Date.now() - testStartTime });
            console.log(`  💰 Console bill payload extracted (${jsonMatch[0].length} chars)`);
          } catch { /* not valid JSON */ }
        }
      }
    }

    // 2. Check for KOT-related structured console messages (POS logs kot objects)
    // When POS logs objects like {type: "MASTER KOT", dataSend: <HTML>}, extract the actual print data from args
    if (/(?:type:\s*(?:MASTER\s+)?KOT|dataSend|checkAndPrint.*[Kk]ot|Master.*Print.*For.*[Kk]ot)/i.test(text) && !/<[^>]+>/.test(text)) {
      // This is a POS debug/log message, not actual print data — try extracting from args
      try {
        const args = msg.args();
        for (const arg of args) {
          try {
            const val = await arg.jsonValue();
            if (typeof val === 'object' && val !== null) {
              // Look for print HTML in common properties
              const candidates = [val.dataSend, val.printData, val.data, val.html, val.content, val.receiptHtml];
              for (const c of candidates) {
                if (typeof c === 'string' && c.length > 50) {
                  classifyAndCapturePrint(c, 'console (kot-arg)');
                  break;
                }
                // dataSend could be a nested object with its own data/html property
                if (typeof c === 'object' && c !== null) {
                  const nested = c.data || c.html || c.content || c.printData;
                  if (typeof nested === 'string' && nested.length > 50) {
                    classifyAndCapturePrint(nested, 'console (kot-arg-nested)');
                    break;
                  }
                }
              }
            }
          } catch { /* arg not serializable or page navigated */ }
        }
      } catch { /* args not available */ }
      return; // Don't process the text representation of debug messages as print data
    }

    // 3. Check for print-like content (HTML or text receipts/KOTs)
    if (text.length > 80) {
      const hasHtml = /<[^>]+>/.test(text);
      const hasPrintIndicators = /bill\s*no|invoice|total\s*amount|payment\s*detail|\bkot\b|master\s*kot|subtotal|sub\s*total/i.test(text);
      const hasReceiptStructure =
        (text.includes('─') || text.includes('═') || text.includes('====') || /^-{3,}/m.test(text)) &&
        (/₹|Rs\.?\s*\d|total|amount/i.test(text));

      if (hasHtml && hasPrintIndicators) {
        classifyAndCapturePrint(text, 'console (HTML)');
      } else if (hasReceiptStructure) {
        classifyAndCapturePrint(text, 'console (text)');
      } else if (hasPrintIndicators && text.length > 150) {
        // Longer console message with bill/KOT keywords — likely a print
        classifyAndCapturePrint(text, 'console');
      }
    }
  });

  // ── JavaScript runtime exceptions ──
  page.on('pageerror', (err) => {
    jsErrors.push({
      message: err.message,
      stack: err.stack || '',
      timestamp: Date.now() - testStartTime,
      stepName: currentStep,
    });
  });

  // ── WebSocket frame tracking ──
  // Socket.IO message format: "42["eventName", {data}]" where 42 = MESSAGE type
  const parseSocketIOBillData = (raw: string, direction: string) => {
    try {
      // Socket.IO message frames start with "42" (message type)
      if (!raw.startsWith('42')) return;
      const jsonPart = raw.substring(2);
      const parsed = JSON.parse(jsonPart);
      if (!Array.isArray(parsed) || parsed.length < 2) return;
      const eventName = parsed[0];
      const data = parsed[1];
      if (typeof data !== 'object' || !data) return;

      // Check if this WS frame contains bill data
      const hasBillData = data.billData || data._kots || data.billNumber ||
        (data.aggregation && data.aggregation.totalAmount) ||
        (typeof data === 'object' && JSON.stringify(data).includes('"billData"'));
      if (hasBillData) {
        const fullPayload = JSON.stringify(data);
        capturedBillPayloads.push({ path: `ws:${eventName}`, payload: fullPayload, timestamp: Date.now() - testStartTime });
        console.log(`  💰 WS bill payload captured: event="${eventName}" (${direction}, ${fullPayload.length} chars)`);
      }

      // Check nested: data might wrap billData inside a property
      for (const key of Object.keys(data)) {
        const val = data[key];
        if (typeof val === 'object' && val && (val.billData || val._kots || val.aggregation)) {
          const fullPayload = JSON.stringify(val);
          capturedBillPayloads.push({ path: `ws:${eventName}/${key}`, payload: fullPayload, timestamp: Date.now() - testStartTime });
          console.log(`  💰 WS nested bill payload: event="${eventName}/${key}" (${direction}, ${fullPayload.length} chars)`);
        }
      }
    } catch { /* not parseable Socket.IO frame */ }
  };

  page.on('websocket', (ws) => {
    ws.on('framesent', (frame) => {
      const raw = String(frame.payload);
      wsMessages.push({
        url: ws.url(),
        direction: 'sent',
        payload: raw.substring(0, 500),
        timestamp: Date.now() - testStartTime,
        stepName: currentStep,
      });
      parseSocketIOBillData(raw, 'sent');
    });
    ws.on('framereceived', (frame) => {
      const raw = String(frame.payload);
      wsMessages.push({
        url: ws.url(),
        direction: 'received',
        payload: raw.substring(0, 500),
        timestamp: Date.now() - testStartTime,
        stepName: currentStep,
      });
      parseSocketIOBillData(raw, 'received');
    });
  });

  // ── Helper to extract print data from JSON payload (printer API or any POST) ──
  const extractPrintFromJson = (jsonStr: string, source: string) => {
    try {
      const parsed = JSON.parse(jsonStr);
      const candidates = [parsed.data, parsed.printData, parsed.content, parsed.body, parsed.html, parsed.receiptHtml, parsed.printHtml, parsed.template];
      for (const c of candidates) {
        if (typeof c === 'string' && c.length > 50) {
          classifyAndCapturePrint(c, source);
          return true;
        }
      }
    } catch { /* not JSON */ }
    return false;
  };

  // ── Capture prints at REQUEST time (before response) ──
  // The POS sends print data to a local printer service (e.g., localhost:65505/api/printer)
  // These requests may fail (CORS/connection) and never reach the response handler,
  // so we capture the print data from the request body directly.
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const url = req.url();
    const postData = req.postData();
    if (!postData || postData.length < 50) return;

    // Match printer service endpoints: localhost with high port, or any /printer or /print path
    const isPrinterUrl = /localhost:\d{4,5}.*\/(?:api\/)?printer/i.test(url) ||
      /\/api\/printer|\/printer\b/i.test(url);

    if (isPrinterUrl) {
      extractPrintFromJson(postData, `printer-req:${url.substring(url.lastIndexOf('/'))}`);
    }
  });

  // ── Request start timing ──
  page.on('request', (req) => {
    const type = req.resourceType();
    if (type !== 'fetch' && type !== 'xhr') return;
    const url = req.url();
    if (url.includes('favicon')) return;

    const headers = req.headers();
    const authHeader = headers['authorization'] || '';
    const cookie = headers['cookie'] || '';
    const hasBearer = /bearer\s+\S+/i.test(authHeader);
    const hasBasic = /basic\s+\S+/i.test(authHeader);
    const hasSessionCookie = /connect\.sid|session|token/i.test(cookie);
    const hasAuth = hasBearer || hasBasic || hasSessionCookie || authHeader.length > 0;
    const authType = hasBearer ? 'Bearer' : hasBasic ? 'Basic' : hasSessionCookie ? 'Cookie' : authHeader ? 'Other' : 'None';
    const postData = req.postData();
    const postDataSize = postData ? postData.length : 0;

    requestStartTimes.set(url + '|' + req.method(), {
      time: Date.now(),
      method: req.method(),
      hasAuth,
      authType,
      postData,
      postDataSize,
    });
  });

  // ── Network-level failures (DNS, TCP, CORS abort, etc.) ──
  page.on('requestfailed', (req) => {
    const type = req.resourceType();
    if (type !== 'fetch' && type !== 'xhr') return;
    const url = req.url();
    let apiPath = url;
    try { apiPath = new URL(url).pathname; } catch { /* ignore */ }
    networkFailures.push({
      method: req.method(),
      url,
      path: apiPath,
      errorText: req.failure()?.errorText || 'Unknown network error',
      timestamp: Date.now() - testStartTime,
      stepName: currentStep,
    });
  });

  // ── Response capture ──
  page.on('response', async (response) => {
    const req = response.request();
    const type = req.resourceType();
    if (type !== 'fetch' && type !== 'xhr') return;
    const url = req.url();
    const key = url + '|' + req.method();
    const startInfo = requestStartTimes.get(key);
    if (!startInfo) return;
    requestStartTimes.delete(key);

    const duration = Date.now() - startInfo.time;
    let size = 0;
    let responsePayload: string | undefined;
    const status = response.status();
    const failed = status >= 400;

    const parsedUrl = new URL(url);
    const apiPath = parsedUrl.pathname;

    try {
      const isBillOrPrinterApi = /billUpdate|bill.*update|order.*update|settle|printer|print\b/i.test(apiPath);
      if (failed || isBillOrPrinterApi) {
        const text = await response.text();
        responsePayload = text.substring(0, 4000);
      }
      const body = await response.body();
      size = body.length;
    } catch { size = 0; }

    const headers = response.headers();
    const securityHeaders: Record<string, string> = {};
    for (const k of ['strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options']) {
      if (headers[k]) securityHeaders[k] = headers[k];
    }

    // Cache status detection
    const xCache = headers['x-cache'] || headers['cf-cache-status'] || headers['x-cache-status'] || '';
    const cacheControl = headers['cache-control'] || '';
    let cacheStatus = 'unknown';
    if (xCache.toLowerCase().includes('hit')) cacheStatus = 'hit';
    else if (xCache.toLowerCase().includes('miss')) cacheStatus = 'miss';
    else if (cacheControl.includes('no-store') || cacheControl.includes('no-cache')) cacheStatus = 'bypass';
    else if (cacheControl.includes('max-age') || cacheControl.includes('s-maxage')) cacheStatus = 'cacheable';

    let isRedundant = false;
    if (startInfo.method !== 'OPTIONS') {
      isRedundant = apiTimeline.some(e =>
        e.stepName === currentStep &&
        e.url === url &&
        e.method === startInfo.method &&
        e.requestPayload === startInfo.postData
      );
    }

    const entry: ApiEntry = {
      method: startInfo.method, url, path: apiPath,
      status, duration, size, requestSize: startInfo.postDataSize,
      timestamp: Date.now() - testStartTime,
      failed, resourceType: req.resourceType(),
      hasAuth: startInfo.hasAuth, authType: startInfo.authType,
      stepName: currentStep,
      requestPayload: startInfo.postData || undefined,
      responsePayload, securityHeaders, isRedundant, cacheStatus,
    };
    apiTimeline.push(entry);

    // ── Capture prints from printer API (using shared classifier) ──
    if (startInfo.method === 'POST' && startInfo.postData) {
      try {
        // Method 1: Dedicated printer endpoints
        if (/\/printer|\/print\b|\/api\/printer/i.test(apiPath)) {
          extractPrintFromJson(startInfo.postData, apiPath);
        }
        // Method 2: Any POST body containing HTML with receipt/KOT-like content
        if (startInfo.postData.length > 200) {
          const raw = startInfo.postData;
          const hasPrintHtml = /<[^>]+>/.test(raw) && (/bill\s*no|total\s*amount|invoice|payment\s*detail|kot\b|master\s*kot/i.test(raw));
          if (hasPrintHtml) {
            if (!extractPrintFromJson(raw, `${apiPath} (json field)`)) {
              if (/<[^>]+>/.test(raw) && raw.length > 100) {
                classifyAndCapturePrint(raw, `${apiPath} (raw body)`);
              }
            }
          }
        }
      } catch { /* not JSON or malformed — skip */ }
    }

    // ── Scan response payload for print-like content ──
    if (responsePayload && responsePayload.length > 200) {
      try {
        const hasPrintContent = /<[^>]+>/.test(responsePayload) &&
          (/bill\s*no|total\s*amount|invoice|payment\s*detail/i.test(responsePayload) ||
           /kot\b|master\s*kot/i.test(responsePayload));
        if (hasPrintContent) {
          if (!extractPrintFromJson(responsePayload, `${apiPath} (response)`)) {
            classifyAndCapturePrint(responsePayload, `${apiPath} (response raw)`);
          }
        }
      } catch { /* skip */ }
    }

    // ── Capture bill payloads from any POST containing billData ──
    // Broadened: catch bill-related data from any API path, not just billUpdate
    if (startInfo.method === 'POST' && startInfo.postData && startInfo.postData.length > 100) {
      try {
        if (/billData|"_kots"|billNumber|aggregation.*totalAmount/i.test(startInfo.postData)) {
          capturedBillPayloads.push({ path: apiPath, payload: startInfo.postData, timestamp: Date.now() - testStartTime });
          console.log(`  💰 Bill payload captured from: ${apiPath} (${startInfo.postData.length} chars)`);
        }
      } catch { /* skip */ }
    }

    const statKey = `${startInfo.method} ${apiPath}`;
    const existing = apiStats.get(statKey);
    if (existing) {
      existing.count++;
      existing.totalTime += duration;
      existing.durations.push(duration);
      existing.statuses.push(status);
      existing.totalSize += size;
      if (failed) existing.failures++;
      if (isRedundant) existing.redundantCount++;
    } else {
      apiStats.set(statKey, {
        method: startInfo.method, path: apiPath,
        count: 1, totalTime: duration, durations: [duration],
        statuses: [status], totalSize: size,
        failures: failed ? 1 : 0, redundantCount: isRedundant ? 1 : 0,
      });
    }
  });

  return {
    apiTimeline, apiStats, networkFailures, jsErrors, wsMessages,
    consoleErrors, consoleWarnings, capturedReceipts, capturedKots, capturedMasterKots, capturedBillPayloads,
    getCurrentStep: () => currentStep,
    setCurrentStep: (name: string) => { currentStep = name; },
  };
}

/* ══════════════════════════════════════════════════════════
   LOCALSTORAGE HELPERS
══════════════════════════════════════════════════════════ */

export async function captureLocalStorage(page: Page): Promise<LocalStorageSnapshot> {
  try {
    return await page.evaluate(() => {
      const snap: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) snap[k] = localStorage.getItem(k) || '';
      }
      return snap;
    });
  } catch { return {}; }
}

export function diffLocalStorage(
  before: LocalStorageSnapshot,
  after: LocalStorageSnapshot,
): LocalStorageDiffEntry[] {
  const diffs: LocalStorageDiffEntry[] = [];
  const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of allKeys) {
    if (!(key in before)) diffs.push({ key, status: 'added', after: after[key] });
    else if (!(key in after)) diffs.push({ key, status: 'removed', before: before[key] });
    else if (before[key] !== after[key]) diffs.push({ key, status: 'changed', before: before[key], after: after[key] });
  }
  return diffs.sort((a, b) => a.status.localeCompare(b.status));
}

/* ══════════════════════════════════════════════════════════
   INDEXEDDB HELPERS
══════════════════════════════════════════════════════════ */

export async function captureIndexedDB(
  page: Page,
  dbName: string = 'Posist-Data',
): Promise<IndexedDBSnapshot | null> {
  try {
    return await page.evaluate(async (targetDb: string) => {
      return new Promise<any>((resolve) => {
        const request = indexedDB.open(targetDb);

        request.onerror = () => resolve(null);

        // If the database doesn't exist, upgradeneeded fires — close without creating
        request.onupgradeneeded = () => {
          request.result.close();
          // Delete the accidentally-created empty database
          indexedDB.deleteDatabase(targetDb);
          resolve(null);
        };

        request.onsuccess = async () => {
          const db = request.result;
          const storeNames = Array.from(db.objectStoreNames);
          const stores: any[] = [];

          for (const storeName of storeNames) {
            try {
              const tx = db.transaction(storeName, 'readonly');
              const store = tx.objectStore(storeName);

              // Get record count
              const count = await new Promise<number>((res) => {
                const cr = store.count();
                cr.onsuccess = () => res(cr.result);
                cr.onerror = () => res(0);
              });

              // Get first 5 records as samples
              const samples: any[] = [];
              await new Promise<void>((res) => {
                const cur = store.openCursor();
                let i = 0;
                cur.onsuccess = () => {
                  const cursor = cur.result;
                  if (cursor && i < 5) {
                    // Truncate large values to keep payload small
                    const truncated = JSON.parse(
                      JSON.stringify(cursor.value, (_key, v) => {
                        if (typeof v === 'string' && v.length > 200) return v.substring(0, 200) + '…';
                        if (Array.isArray(v) && v.length > 10) return [...v.slice(0, 10), `…${v.length - 10} more`];
                        return v;
                      }),
                    );
                    samples.push(truncated);
                    i++;
                    cursor.continue();
                  } else {
                    res();
                  }
                };
                cur.onerror = () => res();
              });

              stores.push({
                name: storeName,
                keyPath: store.keyPath ? String(store.keyPath) : null,
                recordCount: count,
                sampleRecords: samples,
              });
            } catch { /* skip inaccessible store */ }
          }

          db.close();
          resolve({
            databaseName: targetDb,
            version: db.version,
            objectStores: stores,
          });
        };
      });
    }, dbName);
  } catch {
    return null;
  }
}

/* ══════════════════════════════════════════════════════════
   TREND HELPERS
══════════════════════════════════════════════════════════ */

export function buildTrendEntry(data: {
  healthScore: number; avgDuration: number; allDurations: number[];
  totalRequests: number; totalFailed: number; slowCallCount: number;
  totalSize: number; testDurationMs: number; jsErrorCount: number;
  consoleErrorCount: number; networkFailureCount: number; redundantCallCount: number;
  billsPassed?: number; billsFailed?: number; authVulnerabilities?: number;
  previousTrend?: TrendEntry | null;
}): TrendEntry {
  const p95 = data.allDurations.length ? percentile(data.allDurations, 95) : 0;
  const p99 = data.allDurations.length ? percentile(data.allDurations, 99) : 0;
  const throughput = data.testDurationMs > 0
    ? parseFloat((data.totalRequests / (data.testDurationMs / 1000)).toFixed(2)) : 0;
  const successRate = data.totalRequests > 0
    ? parseFloat(((data.totalRequests - data.totalFailed) / data.totalRequests * 100).toFixed(1)) : 100;

  const regressions: string[] = [];
  const prev = data.previousTrend;
  if (prev) {
    if (data.healthScore < prev.healthScore - 10)
      regressions.push(`Health dropped: ${prev.healthScore} → ${data.healthScore}`);
    if (p95 > prev.p95 * 1.2 && prev.p95 > 0)
      regressions.push(`P95 regressed: ${formatDuration(prev.p95)} → ${formatDuration(p95)}`);
    if (data.totalFailed > prev.failed + 2)
      regressions.push(`Failed calls increased: ${prev.failed} → ${data.totalFailed}`);
    if (data.avgDuration > prev.avgDuration * 1.3 && prev.avgDuration > 0)
      regressions.push(`Avg latency regressed: ${formatDuration(prev.avgDuration)} → ${formatDuration(data.avgDuration)}`);
    if (data.jsErrorCount > 0 && prev.jsErrors === 0)
      regressions.push(`New JS exceptions appeared: ${data.jsErrorCount}`);
  }

  return {
    timestamp: new Date().toISOString(),
    healthScore: data.healthScore, avgDuration: data.avgDuration,
    p95, p99, totalRequests: data.totalRequests, failed: data.totalFailed,
    slowCalls: data.slowCallCount, totalSizeBytes: data.totalSize,
    throughput, successRate, jsErrors: data.jsErrorCount,
    consoleErrors: data.consoleErrorCount, networkFailures: data.networkFailureCount,
    redundantCalls: data.redundantCallCount, billsPassed: data.billsPassed,
    billsFailed: data.billsFailed, authVulnerabilities: data.authVulnerabilities,
    regressions,
  };
}

export function loadAndUpdateTrend(
  trendFilePath: string,
  currentEntry: TrendEntry,
): { previous: TrendEntry | null; updated: TrendEntry[] } {
  let trendData: TrendEntry[] = [];
  let previous: TrendEntry | null = null;
  const reportDir = path.dirname(trendFilePath);
  if (!fs.existsSync(reportDir)) fs.mkdirSync(reportDir, { recursive: true });
  if (fs.existsSync(trendFilePath)) {
    try {
      trendData = JSON.parse(fs.readFileSync(trendFilePath, 'utf-8'));
      if (trendData.length > 0) previous = trendData[trendData.length - 1];
    } catch { /* start fresh */ }
  }
  trendData.push(currentEntry);
  const updated = trendData.slice(-50);
  fs.writeFileSync(trendFilePath, JSON.stringify(updated, null, 2), 'utf-8');
  return { previous, updated };
}

/* ══════════════════════════════════════════════════════════
   HTML SECTION BUILDERS
══════════════════════════════════════════════════════════ */

export function buildTrendSparkline(trendData: TrendEntry[]): string {
  if (trendData.length < 2) return '';
  const scores = trendData.map(t => t.healthScore);
  const maxS = Math.max(...scores);
  const minS = Math.min(...scores);
  const range = maxS - minS || 1;
  const w = 300; const h = 60;
  const pts = scores.map((s, i) => {
    const x = Math.round((i / (scores.length - 1)) * w);
    const y = Math.round(h - ((s - minS) / range) * (h - 10) - 5);
    return `${x},${y}`;
  }).join(' ');
  const last = scores[scores.length - 1];
  const color = last >= 80 ? '#4ade80' : last >= 60 ? '#fbbf24' : '#f87171';
  return `
    <div style="margin-top:14px">
      <div style="font-size:10px;color:#475569;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">Last ${scores.length} Runs — Health Score</div>
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:visible">
        <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        ${scores.map((s, i) => {
    const x = Math.round((i / (scores.length - 1)) * w);
    const y = Math.round(h - ((s - minS) / range) * (h - 10) - 5);
    return `<circle cx="${x}" cy="${y}" r="3" fill="${color}"><title>Run ${i + 1}: ${s}</title></circle>`;
  }).join('')}
      </svg>
    </div>`;
}

export function buildRegressionBanner(entry: TrendEntry): string {
  if (!entry.regressions.length) return '';
  const items = entry.regressions.map(r => `<li>${r}</li>`).join('');
  return `
    <div style="background:rgba(248,113,113,0.1);border:1px solid rgba(248,113,113,0.4);border-radius:12px;padding:16px 20px;margin-bottom:24px;animation:pulse-red 2s infinite">
      <div style="font-weight:700;color:#f87171;font-size:14px;margin-bottom:8px">⚠️ Regressions Detected vs Previous Run</div>
      <ul style="color:#fca5a5;font-size:12px;padding-left:18px;line-height:1.8">${items}</ul>
    </div>`;
}

export function buildLocalStorageTabHtml(
  before: LocalStorageSnapshot,
  after: LocalStorageSnapshot,
  diffs: LocalStorageDiffEntry[],
): string {
  const beforeCount = Object.keys(before).length;
  const afterCount = Object.keys(after).length;
  const added = diffs.filter(d => d.status === 'added').length;
  const removed = diffs.filter(d => d.status === 'removed').length;
  const changed = diffs.filter(d => d.status === 'changed').length;

  const trunc = (s: string | undefined, max = 200): string => {
    if (!s) return '—';
    return (s.length <= max ? s : s.substring(0, max) + '…').replace(/</g, '&lt;');
  };

  const diffRows = diffs.map(d => {
    const col = d.status === 'added' ? '#4ade80' : d.status === 'removed' ? '#f87171' : '#fbbf24';
    const icon = d.status === 'added' ? '➕' : d.status === 'removed' ? '➖' : '✏️';
    return `<tr>
      <td style="color:${col};font-weight:700">${icon} ${d.status.toUpperCase()}</td>
      <td class="mono" style="color:#a5b4fc">${d.key.replace(/</g, '&lt;')}</td>
      <td class="mono" style="color:#94a3b8;font-size:10px">${trunc(d.before)}</td>
      <td class="mono" style="color:#e2e8f0;font-size:10px">${trunc(d.after)}</td>
    </tr>`;
  }).join('\n');

  const finalRows = Object.entries(after).map(([k, v]) => {
    const isNew = !(k in before);
    const isChanged = !isNew && before[k] !== v;
    const bg = isNew ? 'rgba(74,222,128,0.05)' : isChanged ? 'rgba(251,191,36,0.05)' : '';
    const badge = isNew
      ? '<span class="auth-badge auth-yes">NEW</span>'
      : isChanged
        ? '<span class="auth-badge" style="background:rgba(251,191,36,0.12);color:#fbbf24;border:1px solid rgba(251,191,36,0.3)">CHANGED</span>'
        : '';
    return `<tr style="background:${bg}">
      <td class="mono" style="color:#a5b4fc">${k.replace(/</g, '&lt;')}</td>
      <td class="mono" style="color:#e2e8f0;font-size:10px;word-break:break-all">${trunc(v, 300)}</td>
      <td>${badge}</td>
    </tr>`;
  }).join('\n');

  const noChange = diffs.length === 0
    ? '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#86efac;font-size:13px"><strong>✅ No Changes:</strong> localStorage was unchanged during the session.</div>'
    : `<div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.2);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#93c5fd;font-size:13px"><strong>📦 ${diffs.length} key(s)</strong> changed during the session.</div>`;

  return `
  <div id="tab-localstorage" class="tab-content">
    <div class="ol-cards" style="margin-bottom:18px">
      <div class="ol-card"><div class="ol-val blue">${beforeCount}</div><div class="ol-lbl">Keys at Start</div></div>
      <div class="ol-card"><div class="ol-val blue">${afterCount}</div><div class="ol-lbl">Keys at End</div></div>
      <div class="ol-card"><div class="ol-val green">${added}</div><div class="ol-lbl">Added</div></div>
      <div class="ol-card"><div class="ol-val ${removed > 0 ? 'red' : 'green'}">${removed}</div><div class="ol-lbl">Removed</div></div>
      <div class="ol-card"><div class="ol-val yellow">${changed}</div><div class="ol-lbl">Changed</div></div>
    </div>
    ${noChange}
    ${diffs.length > 0 ? `
    <h3 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Changes (Start → End)</h3>
    <div class="table-wrapper" style="margin-bottom:24px">
      <table>
        <thead><tr><th>Status</th><th>Key</th><th>Before</th><th>After</th></tr></thead>
        <tbody>${diffRows}</tbody>
      </table>
    </div>` : ''}
    <h3 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Final localStorage State (${afterCount} keys)</h3>
    <div class="table-wrapper" style="max-height:520px">
      <table>
        <thead><tr><th>Key</th><th>Value</th><th>Change</th></tr></thead>
        <tbody>${finalRows}</tbody>
      </table>
    </div>
  </div>`;
}

export function buildIndexedDBSectionHtml(snapshot: IndexedDBSnapshot | null): string {
  if (!snapshot) {
    return `
    <div style="margin-top:28px;padding:20px;background:rgba(148,163,184,0.06);border:1px solid rgba(148,163,184,0.15);border-radius:12px;text-align:center">
      <div style="font-size:28px;margin-bottom:8px">🗃️</div>
      <div style="color:#94a3b8;font-size:13px">No IndexedDB data captured</div>
    </div>`;
  }

  const totalRecords = snapshot.objectStores.reduce((sum, s) => sum + s.recordCount, 0);

  const storeRows = snapshot.objectStores.map(s => {
    const sampleHtml = s.sampleRecords.length > 0
      ? `<pre style="margin:0;font-size:10px;color:#cbd5e1;max-height:120px;overflow:auto;white-space:pre-wrap;word-break:break-all;background:rgba(0,0,0,0.3);padding:6px 8px;border-radius:6px">${JSON.stringify(s.sampleRecords[0], null, 2).replace(/</g, '&lt;').substring(0, 500)}</pre>`
      : '<span style="color:#64748b;font-size:11px">Empty</span>';
    return `<tr>
      <td class="mono" style="color:#a5b4fc;font-weight:600">${s.name.replace(/</g, '&lt;')}</td>
      <td class="mono" style="color:#94a3b8">${s.keyPath ?? '—'}</td>
      <td style="text-align:center"><span style="background:rgba(99,102,241,0.15);color:#818cf8;padding:2px 10px;border-radius:8px;font-weight:700;font-size:12px">${s.recordCount}</span></td>
      <td>${sampleHtml}</td>
    </tr>`;
  }).join('\n');

  return `
  <div style="margin-top:32px;border-top:1px solid rgba(148,163,184,0.1);padding-top:24px">
    <h3 style="color:#a5b4fc;font-size:14px;font-weight:700;margin-bottom:14px">🗃️ IndexedDB — ${snapshot.databaseName.replace(/</g, '&lt;')}</h3>
    <div class="ol-cards" style="margin-bottom:18px">
      <div class="ol-card"><div class="ol-val blue">${snapshot.databaseName.replace(/</g, '&lt;')}</div><div class="ol-lbl">Database</div></div>
      <div class="ol-card"><div class="ol-val blue">${snapshot.version}</div><div class="ol-lbl">Version</div></div>
      <div class="ol-card"><div class="ol-val green">${snapshot.objectStores.length}</div><div class="ol-lbl">Object Stores</div></div>
      <div class="ol-card"><div class="ol-val yellow">${totalRecords}</div><div class="ol-lbl">Total Records</div></div>
    </div>
    ${snapshot.objectStores.length > 0 ? `
    <div class="table-wrapper" style="max-height:600px">
      <table>
        <thead><tr><th>Store Name</th><th>Key Path</th><th style="text-align:center">Records</th><th>Sample Record</th></tr></thead>
        <tbody>${storeRows}</tbody>
      </table>
    </div>` : '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px">No object stores found in this database.</div>'}
  </div>`;
}

export function buildConsoleTabHtml(
  consoleErrors: string[],
  consoleWarnings: string[],
  jsErrors: JsError[],
  fmtDuration: (ms: number) => string,
): string {
  const jsRows = jsErrors.map(e => `<tr class="failed-row">
    <td class="mono" style="font-size:11px;color:#fca5a5;word-break:break-all">${e.message.replace(/</g, '&lt;')}</td>
    <td class="mono" style="color:#64748b">${fmtDuration(e.timestamp)}</td>
    <td style="color:#94a3b8;font-size:11px">${e.stepName}</td>
  </tr>`).join('\n');

  const errRows = consoleErrors.map(e => `<tr class="failed-row">
    <td style="color:#f87171;font-weight:700;white-space:nowrap">ERROR</td>
    <td class="mono" style="font-size:11px;word-break:break-all">${e.replace(/</g, '&lt;')}</td>
  </tr>`).join('\n');

  const warnRows = consoleWarnings.map(w => `<tr class="slow-row">
    <td style="color:#fbbf24;font-weight:700;white-space:nowrap">WARN</td>
    <td class="mono" style="font-size:11px;word-break:break-all">${w.replace(/</g, '&lt;')}</td>
  </tr>`).join('\n');

  const allClean = jsErrors.length === 0 && consoleErrors.length === 0 && consoleWarnings.length === 0;

  return `
  <div id="tab-console" class="tab-content">
    <div class="ol-cards" style="margin-bottom:18px">
      <div class="ol-card"><div class="ol-val ${jsErrors.length > 0 ? 'red' : 'green'}">${jsErrors.length}</div><div class="ol-lbl">JS Exceptions</div></div>
      <div class="ol-card"><div class="ol-val ${consoleErrors.length > 0 ? 'red' : 'green'}">${consoleErrors.length}</div><div class="ol-lbl">Console Errors</div></div>
      <div class="ol-card"><div class="ol-val ${consoleWarnings.length > 0 ? 'yellow' : 'green'}">${consoleWarnings.length}</div><div class="ol-lbl">Warnings</div></div>
    </div>
    ${allClean
      ? '<div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;color:#86efac;font-size:13px"><strong>✅ Clean:</strong> No JS exceptions, console errors, or warnings detected.</div>'
      : ''}
    ${jsErrors.length > 0 ? `
    <h3 style="color:#f87171;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">🔥 JavaScript Exceptions (${jsErrors.length})</h3>
    <div class="table-wrapper" style="margin-bottom:24px">
      <table><thead><tr><th>Error</th><th>Time</th><th>Step</th></tr></thead><tbody>${jsRows}</tbody></table>
    </div>` : ''}
    ${consoleErrors.length > 0 || consoleWarnings.length > 0 ? `
    <h3 style="color:#94a3b8;font-size:11px;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px">Console Messages (${consoleErrors.length + consoleWarnings.length})</h3>
    <div class="table-wrapper" style="max-height:480px">
      <table><thead><tr><th>Level</th><th>Message</th></tr></thead><tbody>${errRows}${warnRows}</tbody></table>
    </div>` : ''}
  </div>`;
}

export function buildNetworkFailuresTabHtml(
  failures: NetworkFailure[],
  fmtDuration: (ms: number) => string,
): string {
  if (failures.length === 0) {
    return `
  <div id="tab-netfail" class="tab-content">
    <div style="background:rgba(74,222,128,0.08);border:1px solid rgba(74,222,128,0.3);border-radius:10px;padding:14px 18px;color:#86efac;font-size:13px">
      <strong>✅ No Network Failures:</strong> All requests completed at the TCP/DNS level.
    </div>
  </div>`;
  }
  const rows = failures.map(f => `<tr class="failed-row">
    <td><span class="method-badge method-${f.method.toLowerCase()}">${f.method}</span></td>
    <td class="path-cell" title="${f.url}">${f.path}</td>
    <td style="color:#f87171;font-size:11px">${f.errorText.replace(/</g, '&lt;')}</td>
    <td class="mono" style="color:#64748b">${fmtDuration(f.timestamp)}</td>
    <td style="color:#94a3b8;font-size:11px">${f.stepName}</td>
  </tr>`).join('\n');

  return `
  <div id="tab-netfail" class="tab-content">
    <div style="background:rgba(248,113,113,0.08);border:1px solid rgba(248,113,113,0.3);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#fca5a5;font-size:13px">
      <strong>⚠️ ${failures.length} Network Failure(s):</strong> These failed at TCP/DNS level (not HTTP errors).
    </div>
    <div class="table-wrapper">
      <table>
        <thead><tr><th>Method</th><th>Path</th><th>Error</th><th>Time</th><th>Step</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

export function buildWebSocketTabHtml(
  wsMessages: WsMessage[],
  fmtDuration: (ms: number) => string,
): string {
  if (wsMessages.length === 0) {
    return `
  <div id="tab-websocket" class="tab-content">
    <div style="background:rgba(148,163,184,0.06);border:1px solid rgba(148,163,184,0.2);border-radius:10px;padding:14px 18px;color:#94a3b8;font-size:13px">
      No WebSocket activity detected during this session.
    </div>
  </div>`;
  }
  const urls = [...new Set(wsMessages.map(m => m.url))];
  const rows = wsMessages.map(m => {
    const dirColor = m.direction === 'sent' ? '#38bdf8' : '#4ade80';
    const dirBg = m.direction === 'sent' ? 'rgba(56,189,248,0.12)' : 'rgba(74,222,128,0.12)';
    const dirLabel = m.direction === 'sent' ? '↑ SENT' : '↓ RECV';
    return `<tr>
      <td><span style="font-size:10px;padding:2px 8px;border-radius:4px;font-weight:700;background:${dirBg};color:${dirColor}">${dirLabel}</span></td>
      <td class="mono" style="font-size:10px;color:#64748b;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${m.url.replace(/</g, '&lt;')}</td>
      <td class="mono" style="font-size:10px;word-break:break-all;max-width:300px">${m.payload.replace(/</g, '&lt;')}</td>
      <td class="mono" style="color:#64748b">${fmtDuration(m.timestamp)}</td>
      <td style="color:#94a3b8;font-size:11px">${m.stepName}</td>
    </tr>`;
  }).join('\n');

  return `
  <div id="tab-websocket" class="tab-content">
    <div class="ol-cards" style="margin-bottom:18px">
      <div class="ol-card"><div class="ol-val blue">${wsMessages.length}</div><div class="ol-lbl">WS Messages</div></div>
      <div class="ol-card"><div class="ol-val blue">${urls.length}</div><div class="ol-lbl">Connections</div></div>
      <div class="ol-card"><div class="ol-val">${wsMessages.filter(m => m.direction === 'sent').length}</div><div class="ol-lbl">Sent</div></div>
      <div class="ol-card"><div class="ol-val">${wsMessages.filter(m => m.direction === 'received').length}</div><div class="ol-lbl">Received</div></div>
    </div>
    <div class="table-wrapper" style="max-height:600px">
      <table>
        <thead><tr><th>Dir</th><th>URL</th><th>Payload</th><th>Time</th><th>Step</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

export function buildStepWaterfallTabHtml(
  stepTimings: StepTiming[],
  fmtDuration: (ms: number) => string,
): string {
  if (stepTimings.length === 0) return '<div id="tab-waterfall" class="tab-content"></div>';
  const maxDur = Math.max(...stepTimings.map(s => s.durationMs), 1);
  const rows = stepTimings.map(s => {
    const barW = Math.round((s.durationMs / maxDur) * 100);
    const color = s.durationMs > 10_000 ? '#f87171' : s.durationMs > 5_000 ? '#fbbf24' : '#4ade80';
    return `<tr>
      <td style="min-width:180px;color:#e2e8f0">${s.name}</td>
      <td style="min-width:260px">
        <div style="background:rgba(15,23,42,0.8);border-radius:4px;height:18px;overflow:hidden">
          <div style="width:${barW}%;height:100%;background:${color};border-radius:4px;opacity:0.8"></div>
        </div>
      </td>
      <td class="mono" style="color:${color};font-weight:700">${fmtDuration(s.durationMs)}</td>
      <td class="mono" style="color:#64748b">${s.apiCallCount}</td>
      <td class="mono" style="color:${s.apiFailedCount > 0 ? '#f87171' : '#4ade80'}">${s.apiFailedCount}</td>
    </tr>`;
  }).join('\n');

  return `
  <div id="tab-waterfall" class="tab-content">
    <div style="background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.2);border-radius:10px;padding:14px 18px;margin-bottom:18px;color:#93c5fd;font-size:13px">
      <strong>⏱️ Step Duration Waterfall:</strong> End-to-end wall-clock time per test step, including UI waits and interactions.
    </div>
    <div class="table-wrapper">
      <table>
        <thead><tr><th>Step</th><th>Duration Bar</th><th>Duration</th><th>API Calls</th><th>Failures</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

/* ══════════════════════════════════════════════════════════
   SHARED CSS + JS
══════════════════════════════════════════════════════════ */

export const SHARED_REPORT_CSS = `
  @keyframes fadeSlideUp{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:translateY(0)}}
  @keyframes shimmer{0%{background-position:-200% 0}100%{background-position:200% 0}}
  @keyframes pulse-red{0%,100%{opacity:1}50%{opacity:0.6}}
  @keyframes gradientShift{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}
  @keyframes glowPulse{0%,100%{box-shadow:0 0 8px rgba(56,189,248,.15)}50%{box-shadow:0 0 20px rgba(56,189,248,.3)}}
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:'Inter','Segoe UI',system-ui,sans-serif;background:#000000;color:#e2e8f0;padding:40px 32px;min-height:100vh}
  body::before{content:'';position:fixed;inset:0;z-index:-1;background:
    radial-gradient(ellipse 80% 60% at 15% 20%,rgba(99,102,241,.04) 0%,transparent 60%),
    radial-gradient(ellipse 60% 50% at 85% 70%,rgba(139,92,246,.03) 0%,transparent 60%)}
  a{color:#818cf8;text-decoration:none}a:hover{color:#a5b4fc}
  .rw-logo{display:flex;align-items:center;gap:10px;position:absolute;top:16px;left:24px}
  .rw-logo img{height:40px;filter:drop-shadow(0 0 12px rgba(99,102,241,0.3))}
  .rw-logo-text{font-family:Georgia,'Times New Roman',serif;font-size:28px;font-weight:700;color:#fff;letter-spacing:-1px}
  h1{text-align:center;font-size:34px;margin-bottom:6px;font-weight:800;letter-spacing:-.5px;
    background:linear-gradient(135deg,#38bdf8 0%,#818cf8 40%,#c084fc 70%,#f0abfc 100%);
    background-size:200% 200%;animation:gradientShift 4s ease infinite;
    -webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .subtitle{text-align:center;color:#475569;margin-bottom:40px;font-size:12px;letter-spacing:1px;text-transform:uppercase;font-weight:500}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:14px;margin-bottom:32px}
  .card{background:#0a0a0a;backdrop-filter:blur(12px);border-radius:16px;padding:22px 16px;text-align:center;border:1px solid #1a1a1e;position:relative;overflow:hidden;transition:transform .25s,box-shadow .25s;animation:fadeSlideUp .5s ease-out both}
  .card:hover{transform:translateY(-4px);box-shadow:0 12px 32px rgba(99,102,241,.1);border-color:rgba(99,102,241,.4)}
  .card::before{content:'';position:absolute;top:0;left:0;right:0;height:3px;background:linear-gradient(90deg,#6366f1,#a78bfa,#c084fc);background-size:200% 100%;animation:shimmer 3s linear infinite;border-radius:16px 16px 0 0}
  .card .value{font-size:28px;font-weight:700;color:#38bdf8;font-family:'JetBrains Mono',monospace;line-height:1.1}
  .card .label{font-size:9px;color:#64748b;margin-top:8px;text-transform:uppercase;letter-spacing:1.8px;font-weight:600}
  .card.danger::before{background:linear-gradient(90deg,#f87171,#ef4444,#dc2626);background-size:200% 100%}.card.danger .value{color:#f87171}
  .card.warning::before{background:linear-gradient(90deg,#fbbf24,#f59e0b,#d97706)}.card.warning .value{color:#fbbf24}
  .card.success::before{background:linear-gradient(90deg,#4ade80,#22c55e,#16a34a)}.card.success .value{color:#4ade80}
  .health-section{display:flex;gap:20px;margin-bottom:32px;flex-wrap:wrap}
  .health-ring{background:rgba(10,10,10,.9);backdrop-filter:blur(12px);border-radius:18px;border:1px solid rgba(38,38,38,.6);padding:28px;display:flex;flex-direction:column;gap:16px;flex:0 0 300px}
  .health-details{font-size:13px;color:#94a3b8}.health-label{font-size:18px;font-weight:700;color:#f8fafc;margin-bottom:4px}
  .dist-panel{background:rgba(10,10,10,.9);backdrop-filter:blur(12px);border-radius:18px;border:1px solid rgba(38,38,38,.6);padding:22px;flex:1;min-width:240px}
  .dist-panel h3{font-size:11px;text-transform:uppercase;letter-spacing:1.5px;color:#475569;margin-bottom:16px;font-weight:600}
  .dist-bar-row{display:flex;align-items:center;gap:10px;margin-bottom:10px}
  .dist-label{font-size:12px;font-weight:600;color:#e2e8f0;min-width:55px;font-family:'JetBrains Mono',monospace}
  .dist-bar-bg{flex:1;height:8px;background:rgba(10,10,10,.95);border-radius:4px;overflow:hidden}
  .dist-bar-fill{height:100%;border-radius:4px}
  .dist-value{font-size:11px;color:#64748b;min-width:70px;text-align:right;font-family:'JetBrains Mono',monospace}
  .chart-section{background:rgba(10,10,10,.9);backdrop-filter:blur(12px);border-radius:18px;border:1px solid rgba(38,38,38,.6);padding:28px;margin-bottom:32px}
  .chart-section h2{font-size:15px;margin-bottom:18px;color:#f8fafc;font-weight:600}
  .tab-bar{display:flex;gap:2px;flex-wrap:wrap;background:rgba(10,10,10,.95);backdrop-filter:blur(12px);border-radius:12px 12px 0 0;padding:6px 6px 0;border:1px solid rgba(38,38,38,.6);border-bottom:none}
  .tab-btn{padding:10px 20px;border:none;background:transparent;color:#475569;border-radius:8px 8px 0 0;cursor:pointer;font-size:12px;font-weight:600;transition:all .25s;font-family:'Inter',sans-serif}
  .tab-btn:hover{color:#94a3b8;background:rgba(38,38,38,.4)}
  .tab-btn.active{background:rgba(38,38,38,.6);color:#38bdf8;box-shadow:inset 0 -2px 0 #38bdf8}
  .tab-content{display:none;background:rgba(10,10,10,.9);backdrop-filter:blur(12px);border:1px solid rgba(38,38,38,.6);border-top:none;border-radius:0 0 14px 14px;padding:24px}
  .tab-content.active{display:block;animation:fadeSlideUp .3s ease-out}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th{background:rgba(8,8,8,.95);color:#475569;text-transform:uppercase;font-size:10px;letter-spacing:1px;padding:14px 12px;text-align:left;position:sticky;top:0;font-weight:700;border-bottom:2px solid rgba(38,38,38,.6);backdrop-filter:blur(8px)}
  td{padding:11px 12px;border-bottom:1px solid rgba(38,38,38,.3)}
  tr:nth-child(even){background:rgba(20,20,20,.5)}tr:hover{background:rgba(56,189,248,.06)}
  .failed-row{background:rgba(248,113,113,.06)!important}.failed-row td{color:#fca5a5}
  .slow-row{background:rgba(251,191,36,.04)!important}
  .path-cell{max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:'JetBrains Mono',monospace;font-size:11px;color:#a5b4fc}
  .mono{font-family:'JetBrains Mono',monospace;font-size:12px}
  .table-wrapper{max-height:520px;overflow-y:auto;border-radius:10px}
  .table-wrapper::-webkit-scrollbar{width:6px}.table-wrapper::-webkit-scrollbar-track{background:rgba(15,23,42,.5);border-radius:3px}
  .table-wrapper::-webkit-scrollbar-thumb{background:#334155;border-radius:3px}
  .method-badge{display:inline-block;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace}
  .method-get{background:rgba(56,189,248,.12);color:#38bdf8;border:1px solid rgba(56,189,248,.2)}
  .method-post{background:rgba(74,222,128,.12);color:#4ade80;border:1px solid rgba(74,222,128,.2)}
  .method-put{background:rgba(251,191,36,.12);color:#fbbf24;border:1px solid rgba(251,191,36,.2)}
  .method-delete{background:rgba(248,113,113,.12);color:#f87171;border:1px solid rgba(248,113,113,.2)}
  .method-patch{background:rgba(192,132,252,.12);color:#c084fc;border:1px solid rgba(192,132,252,.2)}
  .status-badge{display:inline-block;padding:3px 10px;border-radius:6px;font-size:10px;font-weight:600;font-family:'JetBrains Mono',monospace}
  .status-2xx{background:rgba(74,222,128,.12);color:#4ade80;border:1px solid rgba(74,222,128,.2)}
  .status-3xx{background:rgba(96,165,250,.12);color:#60a5fa;border:1px solid rgba(96,165,250,.2)}
  .status-4xx{background:rgba(251,191,36,.12);color:#fbbf24;border:1px solid rgba(251,191,36,.2)}
  .status-5xx{background:rgba(248,113,113,.12);color:#f87171;border:1px solid rgba(248,113,113,.2)}
  .auth-badge{display:inline-block;padding:3px 12px;border-radius:8px;font-size:11px;font-weight:600}
  .auth-yes{background:rgba(74,222,128,.12);color:#4ade80;border:1px solid rgba(74,222,128,.2)}
  .auth-no{background:rgba(148,163,184,.12);color:#94a3b8;border:1px solid rgba(148,163,184,.2)}
  .auth-protected{background:rgba(74,222,128,.12);color:#4ade80;border:1px solid rgba(74,222,128,.3)}
  .auth-vulnerable{background:rgba(248,113,113,.15);color:#f87171;font-weight:700;animation:pulse-red 2s infinite;border:1px solid rgba(248,113,113,.4)}
  .auth-public{background:rgba(56,189,248,.12);color:#38bdf8;border:1px solid rgba(56,189,248,.2)}
  .auth-error{background:rgba(148,163,184,.12);color:#64748b;border:1px solid rgba(148,163,184,.2)}
  .vulnerable-row{background:rgba(248,113,113,.08)!important}.vulnerable-row td{color:#fca5a5}
  .auth-summary-grid{display:grid;grid-template-columns:auto 1fr;gap:24px;margin-bottom:22px;align-items:center}
  .auth-score-ring{background:rgba(10,10,10,.95);border-radius:16px;border:1px solid rgba(38,38,38,.6);padding:22px;display:flex;align-items:center;gap:20px}
  .auth-stats-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px}
  .auth-stat-card{background:rgba(10,10,10,.95);border-radius:12px;padding:16px;text-align:center;border:1px solid rgba(30,58,95,.5)}
  .auth-stat-val{font-size:22px;font-weight:700;font-family:'JetBrains Mono',monospace}
  .auth-stat-lbl{font-size:9px;color:#475569;text-transform:uppercase;letter-spacing:1.2px;margin-top:4px;font-weight:600}
  .search-box{width:100%;padding:12px 16px;background:rgba(10,10,10,.95);border:1px solid rgba(30,58,95,.5);border-radius:10px;color:#e2e8f0;font-size:13px;margin-bottom:14px;outline:none;font-family:'Inter',sans-serif;transition:border-color .3s}
  .search-box:focus{border-color:#38bdf8}.search-box::placeholder{color:#334155}
  footer{text-align:center;color:#334155;font-size:11px;margin-top:52px;padding:20px 0;border-top:1px solid rgba(38,38,38,.4);letter-spacing:.8px}
  .order-status{display:inline-block;padding:4px 12px;border-radius:8px;font-size:11px;font-weight:600}
  .status-accepted{background:rgba(74,222,128,.12);color:#4ade80;border:1px solid rgba(74,222,128,.2)}
  .status-cancelled{background:rgba(248,113,113,.12);color:#f87171;border:1px solid rgba(248,113,113,.2)}
  .status-pending{background:rgba(251,191,36,.12);color:#fbbf24;border:1px solid rgba(251,191,36,.2)}
  .ol-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-bottom:22px}
  .ol-card{background:rgba(10,10,10,.95);border-radius:12px;padding:16px;text-align:center;border:1px solid rgba(30,58,95,.5);transition:transform .2s}
  .ol-card:hover{transform:translateY(-2px)}.ol-card .ol-val{font-size:22px;font-weight:700;font-family:'JetBrains Mono',monospace}
  .ol-card .ol-lbl{font-size:9px;color:#475569;text-transform:uppercase;letter-spacing:1.2px;margin-top:4px;font-weight:600}
  .ol-val.green{color:#4ade80}.ol-val.blue{color:#38bdf8}.ol-val.red{color:#f87171}.ol-val.yellow{color:#fbbf24}
  .sub-content{display:none}.sub-content.active{display:table-row!important}div.sub-content.active{display:block!important}
  .sub-tab-btn{padding:7px 18px;border:1px solid rgba(38,38,38,.6);background:transparent;color:#475569;border-radius:8px;cursor:pointer;font-size:12px;font-family:'Inter',sans-serif;font-weight:600;transition:all .25s;margin:4px 4px 12px 0}
  .sub-tab-btn:hover{color:#94a3b8;border-color:rgba(56,189,248,.3)}
  .sub-tab-btn.active{background:rgba(56,189,248,.1);color:#38bdf8;border-color:#38bdf8}
  @media(max-width:768px){body{padding:16px}.cards{grid-template-columns:repeat(2,1fr)}.health-section{flex-direction:column}.tab-btn{font-size:11px;padding:8px 12px}.auth-summary-grid{grid-template-columns:1fr}}`;

export const SHARED_REPORT_JS = `
  function showTab(id,btn){
    document.querySelectorAll('.tab-content').forEach(el=>el.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach(el=>el.classList.remove('active'));
    document.getElementById('tab-'+id).classList.add('active');
    btn.classList.add('active');
  }
  function showSubTab(id,btn){
    const parent=btn.closest('.tab-content');
    parent.querySelectorAll('.sub-content').forEach(el=>el.classList.remove('active'));
    parent.querySelectorAll('.sub-tab-btn').forEach(el=>el.classList.remove('active'));
    document.getElementById('sub-'+id).classList.add('active');
    btn.classList.add('active');
  }
  function filterAuthTab(type,btn){
    const tab=document.getElementById('tab-authval');if(!tab)return;
    tab.querySelectorAll('.sub-tab-btn').forEach(b=>b.classList.remove('active'));btn.classList.add('active');
    tab.querySelectorAll('#auth-table tbody tr').forEach(row=>{
      const t=row.textContent.toLowerCase();
      if(type==='all'){row.style.display='';return;}
      row.style.display=t.includes(type)?'':'none';
    });
  }
  function filterTable(input,tableId){
    const q=input.value.toLowerCase();
    const table=document.getElementById(tableId);if(!table)return;
    table.querySelectorAll('tbody tr:not(.sub-content)').forEach(row=>{
      const show=row.textContent.toLowerCase().includes(q);
      row.style.display=show?'':'none';
      if(!show){const next=row.nextElementSibling;if(next&&next.classList.contains('sub-content'))next.classList.remove('active');}
    });
  }`;
