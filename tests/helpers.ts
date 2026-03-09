import { type Page, expect } from '@playwright/test';

/* ──────────────── Centralized Timeouts ──────────────── */

export const TIMEOUTS = {
    /** Short waits — toasts, quick modals (10 s) */
    SHORT: 10_000,
    /** Default Playwright action timeout (30 s) */
    DEFAULT: 30_000,
    /** Page loads, navigations, initial data sync (60 s) */
    LONG: 60_000,
    /** Heavy background sync such as deployment settings (180 s) */
    EXTRA_LONG: 180_000,
} as const;

/* ──────────────── Reusable Helpers ──────────────── */

/**
 * Click the "Login & Rock" button once it is visible.
 */
export async function clickLoginAndRock(page: Page): Promise<void> {
    const loginBtn = page.getByRole('button', { name: /login/i });
    await loginBtn.waitFor({ state: 'visible', timeout: TIMEOUTS.LONG });
    await loginBtn.click();
}

/**
 * Click the Login button if it appears
 * (some environments prompt a second time after instance selection).
 */
export async function clickLoginIfVisible(page: Page): Promise<void> {
    const loginBtn = page.getByRole('button', { name: /login/i });
    if (
        await loginBtn.isVisible({ timeout: TIMEOUTS.SHORT }).catch(() => false)
    ) {
        await loginBtn.click();
    }
}

/**
 * Wait for the "Syncing, please wait" overlay to disappear.
 */
export async function waitForSyncingToComplete(page: Page): Promise<void> {
    const syncingDialog = page.getByRole('heading', {
        name: /syncing, please wait/i,
    });

    if (await syncingDialog.isVisible().catch(() => false)) {
        await expect(syncingDialog).toBeHidden({ timeout: TIMEOUTS.EXTRA_LONG });
    }
}

/**
 * Dismiss the generic "OK" modal if it is visible.
 */
export async function dismissOkModalIfVisible(page: Page): Promise<void> {
    const okButton = page.getByRole('button', { name: /^ok$/i });
    if (await okButton.isVisible().catch(() => false)) {
        await okButton.click();
        await expect(okButton).toBeHidden();
    }
}

/**
 * Generate a random 10-digit numeric order ID.
 */
export function generateRandomOrderId(): string {
    let orderId = '';
    for (let i = 0; i < 10; i++) {
        orderId += Math.floor(Math.random() * 10);
    }
    return orderId;
}
