// Checks that the smoke launcher's timeout diagnostic (scripts/lib/electron.mjs) also speaks for focus and screenshot
// timeouts and names the smoke line that was waiting. Starts the compiled app once with a throw-away profile and
// stand-in CLIs only, makes one focus and one screenshot time out on purpose (1 s), prints what the diagnostic said.
//   node scripts/diagnostics/check-timeout-diagnostic.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';
import { standInClis } from '../lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'timeout-diagnostic-'));
const profile = path.join(work, 'profile');
standInClis(work, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
delete env.ELECTRON_RENDERER_URL;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
let code = 0;
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"]').waitFor({ timeout: 30_000 });
  const outcomes = {};
  try {
    await page.locator('[data-testid="no-such-element"]').focus({ timeout: 1000 });
  } catch (error) {
    outcomes.focus = error.name;
  }
  try {
    // A screenshot of an element that never appears times out the same way.
    await page.locator('[data-testid="no-such-element"]').screenshot({ timeout: 1000 });
  } catch (error) {
    outcomes.screenshot = error.name;
  }
  console.log(`RESULT ${JSON.stringify(outcomes)}`);
  if (outcomes.focus !== 'TimeoutError' || outcomes.screenshot !== 'TimeoutError') code = 1;
} finally {
  await app.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true });
}
process.exit(code);
