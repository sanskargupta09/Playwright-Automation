const fs = require('fs');

try {
    const content = fs.readFileSync('tests/flow.spec.ts', 'utf8');
    const lines = content.split('\n');

    // Find insertion point before finally block
    const finallyIndex = lines.findIndex(l => l.includes('  } finally {'));
    if (finallyIndex === -1) throw new Error("Could not find finally block");

    // Extract Block 1: Take Away to Offers
    const startTakeAway = lines.findIndex(l => l.includes("await trackedStep('Select Take Away', async () => {"));
    const endOffers = lines.findIndex((l, i) => i > startTakeAway && l.includes("await trackedStep('Print Bill & Settle', async () => {"));
    const block1 = lines.slice(startTakeAway - 2, endOffers - 1).join('\n');

    // Extract Block 2: Cash Settle to finding bills and voiding
    const cashModeBtn = lines.findIndex(l => l.includes("const cashModeBtn = page.getByRole('button', { name: /^Cash$/ });"));
    // Find where wait for order to land on POS finishes? Wait, the user said "from line 534 to 954"
    // The line number 954 is just before "BACK TO BILLING & PUSH 10 ONLINE ORDERS". So "Navigate back to Billing"
    const endVoid = lines.findIndex((l, i) => i > cashModeBtn && l.includes("await trackedStep('Navigate back to Billing', async () => {"));
    // Wait! The user actually wants to reuse all the code up to that point. The original string from lines 534 to 954 was EXACTLY from 'cashModeBtn' to the end of the void step.
    const block2 = lines.slice(cashModeBtn, endVoid - 2).join('\n');

    const newFlow = `
    /* ══════════════ FLOW VARIATION: SETTLE_BILL_ON_PRINT DISABLED ══════════════ */
    
    await trackedStep('Disable settle_bill_on_print and Reload', async () => {
      // Toggle setting to false
      await toggleSetting(page, 'settle_bill_on_print', false);
      
      // Reload page and wait for sync
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);
      await waitForSyncingToComplete(page);
    });

${block1}

    /* ══════════════ PRINT BILL (NO AUTO-SETTLE) ══════════════ */
    
    await trackedStep('Print Bill', async () => {
      const printBillBtn = page.locator('div[ng-click="doBilling()"]');
      await expect(printBillBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await printBillBtn.click();
      
      // wait for print
      await page.waitForTimeout(3000);
    });
    
    /* ══════════════ SELECT PRINTED TILE & SETTLE ══════════════ */
    
    await trackedStep('Select Printed Tile & Settle', async () => {
      // Go back to Take Away tab
      await ensureTab(page, /take\\s*away/i);
      
      // Click on the table tile which has been printed (not 'New')
      const printedTile = page.locator("//strong[not(normalize-space()='New')]/ancestor::div[contains(@class,'ng-scope')][1]").first();
      await expect(printedTile).toBeVisible({ timeout: TIMEOUTS.LONG });
      await printedTile.click();
      
      // Enter passcode 555555
      await expect(page.locator('input[type="password"]')).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await page.locator('input[type="password"]').fill('555555');
      
      // Wait for bill loading
      await page.waitForTimeout(3000);
      
      // Click Settle
      const settleBtn = page.getByRole('button', { name: /Settle/i }).first();
      await expect(settleBtn).toBeVisible({ timeout: TIMEOUTS.SHORT });
      await settleBtn.click();
      await page.waitForTimeout(2000);
    });

    await trackedStep('Settle Bill with Cash', async () => {
${block2}
`;

    lines.splice(finallyIndex, 0, newFlow);
    fs.writeFileSync('tests/flow.spec.ts', lines.join('\n'));
    console.log("Successfully added flow variation");
} catch (e) {
    console.error(e);
}
