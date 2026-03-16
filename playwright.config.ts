import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
dotenv.config();

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests',

  /* Global test timeout — 10 minutes per test */
  timeout: 600_000,

  /* Run tests in files in parallel */
  fullyParallel: true,

  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,

  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,

  /* Use single worker to avoid conflicts on shared server */
  workers: 1,

  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: [
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
    ['junit', { outputFile: 'test-results/results.xml' }],
    ['list'],
  ],

  /* Shared settings for all the projects below. */
  use: {
    baseURL: process.env.POSIST_BASE_URL || 'http://172.16.16.92:6789',

    /* Global action timeout — prevents any click/fill/etc from hanging forever */
    actionTimeout: 10_000,

    /* Collect trace on every run for full step-level replay */
    trace: 'on',

    /* Screenshot on failure for quick triage */
    screenshot: 'only-on-failure',

    /* Retain video on failure so you can replay exactly what happened */
    video: 'retain-on-failure',

    /* Allow HTTP (non-HTTPS) connections */
    ignoreHTTPSErrors: true,
  },

  /* Configure projects */
  projects: [
    /* Auth setup — runs login.spec.ts and saves session state */
    {
      name: 'auth-setup',
      testMatch: /login\.spec\.ts/,
      use: {
        ...devices['Desktop Edge'],
        channel: 'msedge',
        ignoreHTTPSErrors: true,
        launchOptions: {
          args: [
            '--unsafely-treat-insecure-origin-as-secure=http://172.16.16.92:6789',
            '--enable-features=UnsafelyTreatInsecureOriginAsSecure',
            '--allow-running-insecure-content',
            '--disable-web-security',
          ],
        },
      },
    },

    /* Tests that require an authenticated session (depends on auth-setup) */
    {
      name: 'authenticated',
      testMatch: /billing\.spec\.ts/,
      use: {
        ...devices['Desktop Edge'],
        channel: 'msedge',
        storageState: 'storageState.json',
        ignoreHTTPSErrors: true,
        launchOptions: {
          args: [
            '--unsafely-treat-insecure-origin-as-secure=http://172.16.16.92:6789',
            '--enable-features=UnsafelyTreatInsecureOriginAsSecure',
            '--allow-running-insecure-content',
            '--disable-web-security',
          ],
        },
      },
      dependencies: ['auth-setup'],
    },

    /* Full end-to-end flows (handle their own auth) */
    {
      name: 'e2e',
      testMatch: /flow\.spec\.ts/,
      use: {
        ...devices['Desktop Edge'],
        channel: 'msedge',
        ignoreHTTPSErrors: true,
        launchOptions: {
          args: [
            '--unsafely-treat-insecure-origin-as-secure=http://172.16.16.92:6789',
            '--enable-features=UnsafelyTreatInsecureOriginAsSecure',
            '--allow-running-insecure-content',
            '--disable-web-security',
          ],
        },
      },
    },

    /* AutoTask — automated POS testing with full reporting */
    {
      name: 'autoTask',
      testMatch: /autoTask\.spec\.ts/,
      use: {
        ...(() => { const { deviceScaleFactor, viewport, ...rest } = devices['Desktop Edge']; return rest; })(),
        channel: 'msedge',
        viewport: null,
        ignoreHTTPSErrors: true,
        launchOptions: {
          args: [
            '--start-maximized',
            '--unsafely-treat-insecure-origin-as-secure=http://172.16.16.92:6789',
            '--enable-features=UnsafelyTreatInsecureOriginAsSecure',
            '--allow-running-insecure-content',
            '--disable-web-security',
          ],
        },
      },
    },

    /* Manual testing session project */
    {
      name: 'manual',
      testMatch: /manual\.spec\.ts/,
      use: {
        ...(() => { const { deviceScaleFactor, viewport, ...rest } = devices['Desktop Edge']; return rest; })(),
        channel: 'msedge',
        viewport: null,
        ignoreHTTPSErrors: true,
        launchOptions: {
          args: [
            '--start-maximized',
            '--unsafely-treat-insecure-origin-as-secure=http://172.16.16.92:6789',
            '--enable-features=UnsafelyTreatInsecureOriginAsSecure',
            '--allow-running-insecure-content',
            '--disable-web-security',
          ],
        },
      },
    },

    /* Deployment Side Panel — uses Google Chrome */
    {
      name: 'deploymentPanel',
      testMatch: /deploymentPanel\.spec\.ts/,
      use: {
        ...(() => { const { deviceScaleFactor, viewport, ...rest } = devices['Desktop Chrome']; return rest; })(),
        channel: 'chrome',
        viewport: null,
        ignoreHTTPSErrors: true,
        launchOptions: {
          args: [
            '--start-maximized',
            '--unsafely-treat-insecure-origin-as-secure=http://172.16.16.92:6789',
            '--enable-features=UnsafelyTreatInsecureOriginAsSecure',
            '--allow-running-insecure-content',
            '--disable-web-security',
          ],
        },
      },
    },
  ],
});
