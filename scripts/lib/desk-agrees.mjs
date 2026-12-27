// The number beside My Desk and what the desk holds once opened: the same list.
import assert from 'node:assert/strict';

/** With the desk open. Returns the number. */
export async function deskAgrees(page) {
  let rail = 0;
  let piles = [];
  // The desk reads its papers once it is drawn.
  for (let tries = 0; tries < 50; tries++) {
    const shown = page.locator('[data-testid="desk-count"]');
    rail = (await shown.count()) > 0 ? Number(await shown.first().innerText()) : 0;
    piles = (await page.locator('[data-testid="desk-pile-papers"] b, [data-testid="desk-pile-notes"] b').allInnerTexts()).map(Number);
    if (piles.length === 2 && piles[0] + piles[1] === rail) return rail;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`the number beside My Desk is ${rail}, the desk holds ${piles.join(' + ')}`);
}
