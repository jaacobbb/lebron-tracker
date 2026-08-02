// lebron-tracker — Electron main process: widget window + Express hook server + Cursor focusing.
const { app, BrowserWindow, ipcMain, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const express = require('express');

const PORT = 3939;
const EVICT_MS = 2 * 60 * 60 * 1000; // 2 hours
const COLLAPSED = { width: 96, height: 96 };

// ---------------------------------------------------------------------------
// Single instance lock
// ---------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  console.log('[lebron] another instance is already running, quitting.');
  app.quit();
} else {
  boot();
}

function boot() {
  let win = null;

  // sessions: session_id -> { project, cwd, status, lastUpdate }
  const sessions = new Map();

  // -------------------------------------------------------------------------
  // Persisted widget settings (position + mute)
  // -------------------------------------------------------------------------
  const settingsPath = () => path.join(app.getPath('userData'), 'lebron-settings.json');
  let settings = { x: null, y: null, muted: false };

  function loadSettings() {
    try {
      settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) };
    } catch (_) { /* first launch */ }
  }

  function saveSettings() {
    try {
      fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
    } catch (err) {
      console.warn('[lebron] failed to save settings:', err.message);
    }
  }

  function savePosition() {
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    settings.x = x;
    settings.y = y;
    saveSettings();
  }

  // -------------------------------------------------------------------------
  // State -> renderer
  // -------------------------------------------------------------------------
  function serialize() {
    return [...sessions.entries()].map(([id, s]) => ({ id, ...s }));
  }

  function pushState() {
    if (!win || win.isDestroyed()) return;
    // if hidden, reappear when something needs attention
    if (!win.isVisible() && [...sessions.values()].some((s) => s.status === 'done' || s.status === 'needs-input')) {
      win.showInactive();
    }
    win.webContents.send('state', serialize());
  }

  function sendPrefs() {
    if (win && !win.isDestroyed()) {
      win.webContents.send('prefs', {
        muted: settings.muted,
        launchAtLogin: app.getLoginItemSettings().openAtLogin,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Express server for Claude Code hooks
  // -------------------------------------------------------------------------
  const STATUS_BY_EVENT = {
    UserPromptSubmit: 'working',
    Stop: 'done',
    Notification: 'needs-input',
  };

  function handleEvent(body) {
    if (!body || typeof body !== 'object') return;
    const { session_id, cwd, hook_event_name } = body;
    const status = STATUS_BY_EVENT[hook_event_name];
    if (!session_id || !status) return;
    const project = cwd ? path.basename(cwd) : 'unknown';
    sessions.set(session_id, { project, cwd: cwd || '', status, lastUpdate: Date.now() });
    console.log(`[event] ${hook_event_name} :: ${project} (${session_id.slice(0, 8)}) -> ${status}`);
    pushState();
    updateWatcher();
  }

  const server = express();
  server.use(express.json({ limit: '1mb' }));
  server.post('/event', (req, res) => {
    handleEvent(req.body);
    res.json({ ok: true });
  });
  server.get('/health', (_req, res) => {
    res.json({ ok: true, sessions: sessions.size });
  });
  // malformed hook payloads: respond quietly, never crash
  server.use((err, _req, res, _next) => {
    res.status(400).json({ ok: false, error: err.message });
  });
  server
    .listen(PORT, '127.0.0.1', () => console.log(`[lebron] hook server listening on http://localhost:${PORT}`))
    .on('error', (err) => console.error('[lebron] server error:', err.message));

  // Evict stale sessions
  setInterval(() => {
    const cutoff = Date.now() - EVICT_MS;
    let changed = false;
    for (const [id, s] of sessions) {
      if (s.lastUpdate < cutoff) {
        sessions.delete(id);
        changed = true;
      }
    }
    if (changed) pushState();
  }, 10 * 60 * 1000);

  // -------------------------------------------------------------------------
  // Auto-acknowledge: if the user visits the alerting project's Cursor window
  // themselves (not via the widget), clear its alert. We poll the frontmost
  // window title, but only while at least one session is alerting.
  // -------------------------------------------------------------------------
  const FRONT_WINDOW_SCRIPT = `
tell application "System Events"
  set frontProc to first application process whose frontmost is true
  if name of frontProc is "Cursor" then
    try
      return name of front window of frontProc
    end try
  end if
end tell
return ""`;

  let watchTimer = null;
  let watchBusy = false;
  let watchErrorLogged = false;

  function anyAlerting() {
    return [...sessions.values()].some((s) => s.status === 'done' || s.status === 'needs-input');
  }

  function checkFrontWindow() {
    if (watchBusy) return;
    watchBusy = true;
    execFile('osascript', ['-e', FRONT_WINDOW_SCRIPT], { timeout: 3000 }, (err, stdout) => {
      watchBusy = false;
      if (err) {
        // no permission or transient failure: log once, stay quiet (focusing flow surfaces the notice)
        if (!watchErrorLogged) {
          watchErrorLogged = true;
          console.warn('[watch] front-window check failed (Accessibility permission?):', String(err.message).trim());
        }
        return;
      }
      const title = String(stdout).trim();
      if (process.env.LEBRON_DEBUG) console.log(`[watch] front title: "${title}"`);
      if (!title) return;
      let changed = false;
      for (const s of sessions.values()) {
        if ((s.status === 'done' || s.status === 'needs-input') && title.includes(s.project)) {
          s.status = 'acknowledged';
          s.lastUpdate = Date.now();
          changed = true;
          console.log(`[watch] user visited "${s.project}" — auto-acknowledged`);
        }
      }
      if (changed) {
        pushState();
        updateWatcher();
      }
    });
  }

  function updateWatcher() {
    if (anyAlerting()) {
      if (!watchTimer) watchTimer = setInterval(checkFrontWindow, 2000);
    } else if (watchTimer) {
      clearInterval(watchTimer);
      watchTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Focus the right Cursor window via AppleScript
  // -------------------------------------------------------------------------
  function focusCursorWindow(projectName) {
    const esc = String(projectName).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = `
tell application "Cursor" to activate
delay 0.25
tell application "System Events"
  tell process "Cursor"
    set theMenu to menu 1 of menu bar item "Window" of menu bar 1
    set itemNames to name of every menu item of theMenu
    repeat with i from 1 to count of itemNames
      set n to item i of itemNames
      if n is not missing value then
        if n contains "${esc}" then
          click menu item i of theMenu
          return "focused"
        end if
      end if
    end repeat
  end tell
end tell
return "activated-only"`;

    execFile('osascript', ['-e', script], (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message);
        console.warn('[focus] osascript failed:', msg.trim());
        if (/assistive access|accessibility|not authorized|-25211|1002/i.test(msg)) {
          if (win && !win.isDestroyed()) win.webContents.send('permission-needed');
          execFile('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility']);
        }
        return;
      }
      if (stdout.trim() !== 'focused') {
        console.warn(`[focus] no Cursor Window-menu item matched "${projectName}"; Cursor activated only.`);
      } else {
        console.log(`[focus] focused Cursor window for "${projectName}"`);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Widget window
  // -------------------------------------------------------------------------
  function clampToDisplays(x, y) {
    const displays = screen.getAllDisplays();
    const inside = displays.some(
      (d) =>
        x >= d.bounds.x - 20 &&
        x <= d.bounds.x + d.bounds.width - 40 &&
        y >= d.bounds.y - 20 &&
        y <= d.bounds.y + d.bounds.height - 40
    );
    if (inside) return { x, y };
    const wa = screen.getPrimaryDisplay().workArea;
    return { x: wa.x + wa.width - COLLAPSED.width - 24, y: wa.y + 24 };
  }

  function createWindow() {
    let pos;
    if (Number.isFinite(settings.x) && Number.isFinite(settings.y)) {
      pos = clampToDisplays(settings.x, settings.y);
    } else {
      const wa = screen.getPrimaryDisplay().workArea;
      pos = { x: wa.x + wa.width - COLLAPSED.width - 24, y: wa.y + 24 };
    }

    win = new BrowserWindow({
      width: COLLAPSED.width,
      height: COLLAPSED.height,
      x: pos.x,
      y: pos.y,
      frame: false,
      transparent: true,
      resizable: false,
      hasShadow: false,
      skipTaskbar: true,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

    win.on('moved', savePosition);
    win.webContents.on('did-finish-load', () => {
      pushState();
      sendPrefs();
    });
  }

  // -------------------------------------------------------------------------
  // IPC
  // -------------------------------------------------------------------------
  ipcMain.handle('init', () => ({
    sessions: serialize(),
    muted: settings.muted,
    launchAtLogin: app.getLoginItemSettings().openAtLogin,
  }));

  ipcMain.on('set-size', (_e, { width, height }) => {
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    win.setResizable(true);
    win.setBounds({ x, y, width: Math.round(width), height: Math.round(height) });
    win.setResizable(false);
  });

  ipcMain.on('row-click', (_e, { id }) => {
    const s = sessions.get(id);
    if (!s) return;
    s.status = 'acknowledged';
    s.lastUpdate = Date.now();
    pushState();
    updateWatcher();
    focusCursorWindow(s.project);
  });

  // Manual window dragging: main polls the cursor so the window follows even
  // during fast drags (DOM drag regions swallow click/contextmenu events).
  let dragTimer = null;
  ipcMain.on('drag-start', () => {
    if (!win || win.isDestroyed() || dragTimer) return;
    const cursor = screen.getCursorScreenPoint();
    const [wx, wy] = win.getPosition();
    const offX = cursor.x - wx;
    const offY = cursor.y - wy;
    dragTimer = setInterval(() => {
      const c = screen.getCursorScreenPoint();
      win.setPosition(c.x - offX, c.y - offY);
    }, 16);
  });
  ipcMain.on('drag-end', () => {
    if (dragTimer) {
      clearInterval(dragTimer);
      dragTimer = null;
      savePosition();
    }
  });

  ipcMain.on('set-muted', (_e, muted) => {
    settings.muted = !!muted;
    saveSettings();
    sendPrefs();
  });

  ipcMain.on('set-login', (_e, enabled) => {
    app.setLoginItemSettings({ openAtLogin: !!enabled });
    sendPrefs();
  });

  ipcMain.on('hide-widget', () => {
    if (win && !win.isDestroyed()) win.hide();
  });

  ipcMain.on('show-context-menu', () => {
    const menu = Menu.buildFromTemplate([
      {
        label: 'Clear all',
        click: () => {
          sessions.clear();
          pushState();
          updateWatcher();
        },
      },
      {
        label: 'Launch at login',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (mi) => {
          app.setLoginItemSettings({ openAtLogin: mi.checked });
          sendPrefs();
        },
      },
      {
        label: 'Mute sound',
        type: 'checkbox',
        checked: settings.muted,
        click: (mi) => {
          settings.muted = mi.checked;
          saveSettings();
          sendPrefs();
        },
      },
      { type: 'separator' },
      { label: 'Hide until next alert', click: () => win && !win.isDestroyed() && win.hide() },
      { label: 'Quit', click: () => app.quit() },
    ]);
    menu.popup({ window: win });
  });

  // -------------------------------------------------------------------------
  // App lifecycle
  // -------------------------------------------------------------------------
  app.whenReady().then(() => {
    if (app.dock) app.dock.hide(); // pure widget: no dock icon, floats over fullscreen apps
    loadSettings();
    createWindow();
  });

  app.on('before-quit', savePosition);
  app.on('window-all-closed', () => app.quit());
}
