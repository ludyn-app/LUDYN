// A window that covers the whole primary screen for the full-screen watch measurement (scripts/diagnostics/
// fullscreen-watch.mjs). Nearly invisible (opacity 1%), never activated, mouse passes through: it does not take the
// keyboard or the mouse from whatever the user is doing. Prints its window handle, covers the screen for 4 s, then
// shrinks to 200×200 in a corner for 4 s ("shrunk" is printed), then quits by itself. (Electron's main process does not
// read standard input on Windows, so it is timed rather than told.)
const { app, BrowserWindow, screen } = require('electron');
app.whenReady().then(() => {
  const area = screen.getPrimaryDisplay().bounds;
  const window = new BrowserWindow({ ...area, show: false, frame: false, focusable: false, skipTaskbar: true, transparent: true, opacity: 0.01, webPreferences: { sandbox: true } });
  window.setIgnoreMouseEvents(true);
  window.loadURL('data:text/html,<body style="margin:0;background:transparent"></body>');
  window.once('ready-to-show', () => {
    window.showInactive();
    window.setBounds(area);
    const handle = window.getNativeWindowHandle();
    process.stdout.write(`handle ${handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0))}\n`);
    setTimeout(() => {
      window.setBounds({ x: area.x, y: area.y, width: 200, height: 200 });
      process.stdout.write('shrunk\n');
    }, 4000);
    setTimeout(() => app.quit(), 8000);
  });
  setTimeout(() => app.quit(), 30_000);
});
