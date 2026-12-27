// Checks the click timeout diagnostic of scripts/lib/electron.mjs: a page stuck in a JavaScript loop, a click with a 3
// s limit. Expected: the click fails as before, and the diagnostic names the loop's function.
//   node scripts/diagnostics/click-watch.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.join(import.meta.dirname, 'click-watch-app', 'main.cjs')] });
try {
  const page = await app.firstWindow();
  await page.locator('#b').waitFor();
  await page.evaluate(() => setTimeout(() => window.spinForAWhile(), 50));
  await new Promise((resolve) => setTimeout(resolve, 300));
  await page.locator('#b').click({ timeout: 3000 }).then(
    () => console.log('the click went through (not expected)'),
    (error) => console.log(`the click failed as before: ${error.name}`),
  );
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
