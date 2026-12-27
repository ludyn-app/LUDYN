import { randomBytes } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BrowserWindow } from 'electron';

// Saving a document as PDF (page 9): main draws the HTML the window gives it in a hidden window and prints it to PDF.
// The HTML is LUDYN's own export (everything in a chapter already escaped, styles in the file, no address of its own);
// the hidden window still runs no script, has no preload and never navigates anywhere else, so nothing in the file can
// reach LUDYN. The HTML goes through a temporary file (loadFile), not a data: address, which Chromium caps at about 2
// MB, so a long design doc printed nothing. The file is deleted once printed, whatever happens.

export async function htmlToPdf(html: string): Promise<Buffer> {
  const file = path.join(os.tmpdir(), `ludyn-export-${randomBytes(8).toString('hex')}.html`);
  await writeFile(file, html, { encoding: 'utf8', flag: 'wx' });
  const page = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  try {
    page.webContents.on('will-navigate', (event) => event.preventDefault());
    page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await page.loadFile(file);
    return await page.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
  } finally {
    page.destroy();
    await rm(file, { force: true });
  }
}
