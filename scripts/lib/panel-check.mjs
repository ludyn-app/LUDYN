// One resizable panel checked on its own page: where its splitter is, a real drag, the keyboard, and the double
// click back. Called by smoke-panels and by the smokes that already have the page's data on the screen (the design
// doc, art references, the style book, the play window).

import assert from 'node:assert/strict';

const DRAG = 40;
const KEY = 16;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param page the window
 * @param one.panel the panel's id (data-panel)
 * @param one.box a selector of the panel itself
 * @param one.side which side of the filling column the panel is on
 * @param one.def its default width, or null where it depends on the room
 */
export async function checkPanel(page, { panel, box, side, def }) {
  const root = page.locator(`[data-testid="splitter"][data-panel="${panel}"]`);
  const hit = root.locator('[data-testid="splitter-hit"]');
  await hit.waitFor({ timeout: 10_000 });
  const rect = () => page.evaluate((selector) => {
    const found = document.querySelector(selector)?.getBoundingClientRect();
    return found ? { left: found.left, right: found.right, width: Math.round(found.width) } : null;
  }, box);
  const becomes = async (want, what) => {
    let now;
    for (let i = 0; i < 40; i += 1) {
      now = (await rect())?.width;
      if (now === want) return;
      await sleep(100);
    }
    throw new Error(`${panel}: ${what}: ${now}, not ${want}`);
  };
  const before = await rect();
  assert.ok(before, `${panel}: ${box} is on the screen`);
  if (def !== null) assert.equal(before.width, def, `${panel}: its default`);

  // The splitter is at the panel's edge that faces the page (at most half a 20 px gap away), and nothing lies over it.
  const at = await hit.evaluate((button) => {
    const area = button.getBoundingClientRect();
    const x = button.parentElement.getBoundingClientRect().left;
    const y = area.top + Math.min(area.height, innerHeight - area.top) / 2;
    return { x, y, free: document.elementFromPoint(x, y) === button };
  });
  const edge = side === 'left' ? before.right : before.left;
  assert.ok(Math.abs(at.x - edge) <= 10, `${panel}: the splitter at ${Math.round(at.x)}, the panel's edge at ${Math.round(edge)}`);
  assert.ok(at.free, `${panel}: nothing over the splitter at ${Math.round(at.x)},${Math.round(at.y)}`);

  // A real drag, the way the panel grows.
  const sign = side === 'left' ? 1 : -1;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + sign * DRAG, at.y, { steps: 5 });
  assert.equal(await root.getAttribute('data-drag'), 'true', `${panel}: dragging`);
  await page.mouse.up();
  await becomes(before.width + DRAG, `dragged by ${DRAG}`);

  await hit.focus();
  await page.keyboard.press(side === 'left' ? 'ArrowRight' : 'ArrowLeft');
  await becomes(before.width + DRAG + KEY, `the arrow key by ${KEY}`);
  await hit.dblclick();
  await becomes(before.width, 'a double click back');
  await page.mouse.move(2, 2);
  await hit.evaluate((button) => button.blur());
  return `${panel} ${before.width} → ${before.width + DRAG} dragged → ${before.width + DRAG + KEY} by key → ${before.width} by double click`;
}
