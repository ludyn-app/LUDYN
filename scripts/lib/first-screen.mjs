// Since the first run without setup a project with nobody in it seats one member by itself (once per project) and the
// first screen only flashes by. A smoke written for "a new project has nobody" first waits for the work area, then
// removes that member through the API, so the first screen comes back and stays (LUDYN does not seat anyone a second
// time in the same project). The smokes follow the new flow; the member LUDYN seated is handled openly, not hidden.

/**
 * Waits for the work area of the project just added, removes the member LUDYN seated there by itself, and waits for the
 * first screen. Returns that member's name (for the smoke's log), or null when nobody had been seated.
 */
export async function backToFirstScreen(page, timeout = 30_000) {
  await page.locator('[data-testid="workspace"]').waitFor({ timeout });
  const seated = await page.evaluate(async () => {
    const access = await window.ludynShell.getApiAccess();
    const call = async (method, route) => {
      const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}` } });
      return response.status === 204 ? null : response.json();
    };
    const projectId = document.querySelector('[data-testid="workspace"]')?.getAttribute('data-project');
    if (!projectId) return null;
    // It comes in a moment after the work area shows (the window asks for it): looked for until it is there. A smoke with no
    // CLI to find gets nobody, and goes on after 10 s.
    let members = [];
    for (let tries = 0; tries < 100 && members.length === 0; tries++) {
      if (tries > 0) await new Promise((resolve) => setTimeout(resolve, 100));
      const listed = await call('GET', `/projects/${projectId}/members`);
      members = listed.items ?? listed;
    }
    // Only a member that never ran: the one LUDYN seated (a smoke's own members are added after this).
    const lone = members.length === 1 && members[0].session === null ? members[0] : null;
    if (lone) await call('DELETE', `/members/${lone.id}`);
    return lone ? lone.name : null;
  });
  await page.locator('[data-testid="first-screen"]').waitFor({ timeout });
  return seated;
}
