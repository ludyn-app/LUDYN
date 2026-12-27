// Keys for a member's terminal, as a person gives them: a folded terminal takes none (they are the message box's), so it
// is lifted first, and folded again after when it was folded before. `pane` is the member's own pane.

const toggle = (pane) => pane.locator('[data-testid="terminal-drawer-toggle"]');

/** The terminal lifted, with the keyboard in it. Returns whether it was folded before. */
export async function keysIn(pane) {
  const folded = (await toggle(pane).count()) > 0 && (await toggle(pane).getAttribute('aria-expanded')) !== 'true';
  if (folded) await toggle(pane).click();
  await pane.locator('.xterm-helper-textarea').focus();
  return folded;
}

/** One line typed and entered; the terminal is left folded or lifted as it was. */
export async function enterIn(page, pane, text) {
  const folded = await keysIn(pane);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  if (folded) await toggle(pane).click();
}

/** Everything the terminal holds, folded or lifted, with wrapped lines as one. */
export const terminalText = (pane) =>
  pane.locator('[data-testid="terminal"]').evaluate((element) => {
    const buffer = element.terminal.buffer.active;
    let text = '';
    for (let index = 0; index < buffer.length; index++) {
      const line = buffer.getLine(index);
      text += (line.isWrapped || index === 0 ? '' : '\n') + line.translateToString(true);
    }
    return text;
  });
