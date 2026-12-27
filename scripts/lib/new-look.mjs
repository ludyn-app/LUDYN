// How the smokes find what the sticker look (2026-12-19) put one press further away. Only the way there: what a smoke
// checks stays in the smoke.

const $ = (page, id) => page.locator(`[data-testid="${id}"]`);

/** The projects are in the top bar's menu (they were tabs there before). */
export async function openProjectMenu(page) {
  if (!(await $(page, 'tab-project-menu-items').isVisible())) await $(page, 'tab-project-menu').click();
  await $(page, 'tab-project-menu-items').waitFor();
}
export async function closeProjectMenu(page) {
  if (await $(page, 'tab-project-menu-items').isVisible()) await $(page, 'tab-project-menu').click();
  await $(page, 'tab-project-menu-items').waitFor({ state: 'detached' });
}
/** To the project list. */
export async function toProjects(page) {
  await openProjectMenu(page);
  await $(page, 'tab-projects').click();
}
/** To an open project: the one with this name, or the first. */
export async function toProject(page, name) {
  await openProjectMenu(page);
  const rows = $(page, 'tab-project');
  await (name === undefined ? rows.first() : rows.filter({ hasText: name })).click();
}
/** The name on the menu's button: the project in front, or the list. */
export const projectInFront = async (page) => (await $(page, 'tab-project-menu').locator('.tab__name').innerText()).trim();
/** The open projects in the menu, in its order, and which one is marked as in front. */
export async function openProjectsNow(page) {
  await openProjectMenu(page);
  const rows = await $(page, 'tab-project').evaluateAll((all) => all.map((one) => ({ name: one.querySelector('strong').textContent.trim(), current: one.getAttribute('aria-current') === 'true' })));
  await closeProjectMenu(page);
  return rows;
}

/** Whose settings are shown: 'global', 'project:<id>' or 'member:<id>'; only 'project' or 'member' leaves its list where it is.
    A project with no list to pick from is the only one open. */
export async function setScope(page, scope) {
  const kind = scope.split(':')[0];
  await $(page, 'settings-scope-kind').locator(`input[value="${kind}"]`).check({ force: true });
  if (kind === 'global' || !scope.includes(':')) return;
  const list = $(page, 'settings-scope');
  if (kind === 'member' || (await list.count()) > 0) await list.selectOption(scope);
}
/** A setting with a few choices: a row of segments, or a list when the words are long. */
export async function choose(control, value) {
  await control.waitFor();
  if ((await control.evaluate((one) => one.tagName)) === 'SELECT') await control.selectOption(value);
  // A press, not check(): the choice shows once LUDYN has kept it, a moment after the press.
  else await control.locator(`input[value="${value}"]`).click({ force: true });
}
/** The value such a setting shows now. */
export const chosen = (control) => control.evaluate((one) => (one.tagName === 'SELECT' ? one.value : one.dataset.value));

/** Presses the rail's My Desk. Opened by it, the desk is turned to its list: there every paper is on screen at once, as it
    was in the side panel. (What the desk view itself does is in smoke-new-look.mjs.) */
export async function pressDesk(page) {
  await $(page, 'open-desk').first().click();
  // Opening and closing are both drawn at once; which of the two it was is read after the press.
  await page.waitForFunction(() => document.querySelector('[data-testid="open-desk"]').getAttribute('aria-current') === (document.querySelector('[data-testid="desk-panel"]') ? 'page' : null));
  if ((await $(page, 'desk-panel').count()) > 0) await deskAsList(page);
}
export async function deskAsList(page) {
  await $(page, 'desk-view-list').click();
  await page.locator('[data-testid="desk-panel"][data-view="list"]').waitFor();
}
/** The shelf's four filters are folded into one button; used where they are. */
export async function filterShelf(page, id, value) {
  const list = $(page, id);
  if (!(await list.isVisible())) await $(page, 'filter-fold').click();
  await list.selectOption(value);
  await $(page, 'filter-fold').click();
}
