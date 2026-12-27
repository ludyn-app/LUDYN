const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 400, height: 300 });
  window.loadURL('data:text/html,' + encodeURIComponent('<button id="b">press</button><script>function spinForAWhile(){const t=Date.now();while(Date.now()-t<15000){}}</script>'));
});
