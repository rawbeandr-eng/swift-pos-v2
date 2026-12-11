// Desktop shell: runs the SwiftPOS server inside the app (fully offline) and opens the register.
// Other devices on the same network (tablets, a second register, the back office) can connect to it too.
const path = require('path');
const { app, BrowserWindow, screen, ipcMain, shell, dialog } = require('electron');

process.env.DATA_DIR = process.env.DATA_DIR || path.join(app.getPath('userData'), 'data');
const { start } = require('../server');
const db = require('../server/db');

let mainWin, port;
const preload = path.join(__dirname, 'preload.js');
const winPrefs = { preload, contextIsolation: true, nodeIntegration: false };

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });

// Customer display goes full-screen on the second monitor when one is connected.
function openDisplay(url) {
  const primary = screen.getPrimaryDisplay();
  const external = screen.getAllDisplays().find(d => d.id !== primary.id);
  const b = (external || primary).bounds;
  const win = new BrowserWindow({ x: b.x + 40, y: b.y + 40, width: 1024, height: 700, backgroundColor: '#0c0d10', autoHideMenuBar: true, title: 'Customer display' });
  win.loadURL(url);
  if (external) win.once('ready-to-show', () => win.setFullScreen(true));
}

function handleWindowOpen(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    const local = url.startsWith(`http://localhost:${port}`);
    if (local && url.includes('/display.html')) { openDisplay(url); return { action: 'deny' }; }
    if (local) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#0c0d10', webPreferences: winPrefs } };
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(async () => {
  try {
    ({ port } = await start({ port: Number(process.env.PORT) || 3000 }));
  } catch (e) {
    dialog.showErrorBox('SwiftPOS could not start', e.code === 'EADDRINUSE'
      ? 'Port 3000 is already in use (is SwiftPOS already running?). Close the other program or start with PORT=3001.'
      : String(e.stack || e));
    return app.quit();
  }
  app.on('web-contents-created', (_e, contents) => handleWindowOpen(contents));
  mainWin = new BrowserWindow({ width: 1366, height: 860, minWidth: 900, minHeight: 600, backgroundColor: '#0c0d10', autoHideMenuBar: true, title: 'SwiftPOS', webPreferences: winPrefs });
  handleWindowOpen(mainWin.webContents);
  mainWin.loadURL(`http://localhost:${port}`);
});

ipcMain.handle('print-silent', (e, opts = {}) => new Promise(resolve => {
  e.sender.print({ silent: true, printBackground: true, deviceName: opts.deviceName || undefined, margins: { marginType: 'none' } },
    (ok, err) => resolve({ ok, err }));
}));
ipcMain.handle('list-printers', e => e.sender.getPrintersAsync());

app.on('before-quit', () => db.saveNow());
app.on('window-all-closed', () => app.quit());
