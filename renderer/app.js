// lebron-tracker renderer
const { ipcRenderer } = require('electron');

const COLLAPSED = { width: 96, height: 96 };
const EXPANDED_WIDTH = 280;

const el = {
  lebron: document.getElementById('lebron'),
  figureWrap: document.getElementById('figure-wrap'),
  badge: document.getElementById('badge'),
  panel: document.getElementById('panel'),
  rows: document.getElementById('rows'),
  notice: document.getElementById('notice'),
  gear: document.getElementById('gear'),
  settingsArea: document.getElementById('settings-area'),
  muteToggle: document.getElementById('mute-toggle'),
  loginToggle: document.getElementById('login-toggle'),
  hideBtn: document.getElementById('hide-btn'),
};

let sessions = [];
let prevStatuses = new Map(); // id -> status, for detecting transitions
let muted = false;
let expanded = false;
let pinned = false; // click on LeBron pins the panel open
let collapseTimer = null;
let noticeTimer = null;

// ---------------------------------------------------------------------------
// State handling
// ---------------------------------------------------------------------------
function alerting(s) {
  return s.status === 'done' || s.status === 'needs-input';
}

function onState(next) {
  // swish on any transition to "done"
  const becameDone = next.some((s) => s.status === 'done' && prevStatuses.get(s.id) !== 'done');
  if (becameDone && !muted) playSwish();

  prevStatuses = new Map(next.map((s) => [s.id, s.status]));
  sessions = next;
  render();
}

function render() {
  const alerts = sessions.filter(alerting);
  const doneCount = alerts.filter((s) => s.status === 'done').length;

  // figure
  if (alerts.length > 0) {
    el.lebron.src = '../assets/lebron-alert.svg';
    el.lebron.className = 'alert';
    el.badge.textContent = String(alerts.length);
    el.badge.className = doneCount > 0 ? 'gold' : 'orange';
  } else {
    el.lebron.src = '../assets/lebron-idle.svg';
    el.lebron.className = 'idle';
    el.badge.className = 'hidden';
  }

  renderRows();
  if (expanded) requestResize();
}

const STATUS_ORDER = { 'needs-input': 0, done: 1, working: 2, acknowledged: 3 };

function renderRows() {
  el.rows.innerHTML = '';
  if (sessions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No Claude instances yet';
    el.rows.appendChild(empty);
    return;
  }
  const sorted = [...sessions].sort(
    (a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || b.lastUpdate - a.lastUpdate
  );
  for (const s of sorted) {
    const row = document.createElement('div');
    row.className = 'row';
    row.title = s.cwd || s.project;

    const dot = document.createElement('span');
    dot.className = `dot ${s.status}`;

    const name = document.createElement('span');
    name.className = 'project';
    name.textContent = s.project;

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = relTime(s.lastUpdate);

    row.append(dot, name, time);
    row.addEventListener('click', () => ipcRenderer.send('row-click', { id: s.id }));
    el.rows.appendChild(row);
  }
}

function relTime(ts) {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m ago`;
}

setInterval(() => {
  if (expanded) renderRows();
}, 15000);

// ---------------------------------------------------------------------------
// Expand / collapse
// ---------------------------------------------------------------------------
function requestResize() {
  requestAnimationFrame(() => {
    const rect = document.getElementById('root').getBoundingClientRect();
    ipcRenderer.send('set-size', {
      width: EXPANDED_WIDTH,
      height: Math.ceil(rect.height) + 8,
    });
  });
}

function expand() {
  if (collapseTimer) {
    clearTimeout(collapseTimer);
    collapseTimer = null;
  }
  if (expanded) return;
  expanded = true;
  el.panel.classList.remove('hidden');
  renderRows();
  requestResize();
}

function collapse() {
  if (!expanded || pinned) return;
  expanded = false;
  el.panel.classList.add('hidden');
  el.settingsArea.classList.add('hidden');
  ipcRenderer.send('set-size', COLLAPSED);
}

document.body.addEventListener('mouseenter', expand);
document.body.addEventListener('mouseleave', () => {
  if (collapseTimer) clearTimeout(collapseTimer);
  collapseTimer = setTimeout(collapse, 300);
});

// ---------------------------------------------------------------------------
// Dragging (manual, so click/contextmenu still work on the figure)
// ---------------------------------------------------------------------------
let dragStart = null;

el.figureWrap.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  dragStart = { x: e.screenX, y: e.screenY, moved: false };
  ipcRenderer.send('drag-start');
});

window.addEventListener('mousemove', (e) => {
  if (dragStart && (Math.abs(e.screenX - dragStart.x) > 4 || Math.abs(e.screenY - dragStart.y) > 4)) {
    dragStart.moved = true;
  }
});

window.addEventListener('mouseup', () => {
  if (!dragStart) return;
  const wasClick = !dragStart.moved;
  dragStart = null;
  ipcRenderer.send('drag-end');
  if (wasClick) {
    // click on LeBron toggles a pinned-open panel
    if (!expanded) {
      pinned = true;
      expand();
    } else if (pinned) {
      pinned = false;
      collapse();
    } else {
      pinned = true; // was hover-expanded; keep it open
    }
  }
});

el.figureWrap.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  ipcRenderer.send('show-context-menu');
});

// ---------------------------------------------------------------------------
// Settings (gear)
// ---------------------------------------------------------------------------
el.gear.addEventListener('click', () => {
  el.settingsArea.classList.toggle('hidden');
  requestResize();
});

el.muteToggle.addEventListener('change', () => ipcRenderer.send('set-muted', el.muteToggle.checked));
el.loginToggle.addEventListener('change', () => ipcRenderer.send('set-login', el.loginToggle.checked));

el.hideBtn.addEventListener('click', () => {
  // collapse first so the window is its small size when it reappears
  pinned = false;
  collapse();
  ipcRenderer.send('hide-widget');
});

ipcRenderer.on('prefs', (_e, prefs) => {
  muted = prefs.muted;
  el.muteToggle.checked = prefs.muted;
  el.loginToggle.checked = prefs.launchAtLogin;
});

// ---------------------------------------------------------------------------
// Permission notice
// ---------------------------------------------------------------------------
ipcRenderer.on('permission-needed', () => {
  el.notice.textContent =
    'Cannot control Cursor windows. Grant Accessibility permission: System Settings > Privacy & Security > Accessibility (pane opened for you), then add/enable this app (Electron / lebron-tracker).';
  el.notice.classList.remove('hidden');
  pinned = true;
  expand();
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    el.notice.classList.add('hidden');
    pinned = false;
    requestResize();
  }, 15000);
});

// ---------------------------------------------------------------------------
// WebAudio swish (no asset needed)
// ---------------------------------------------------------------------------
let audioCtx = null;

function playSwish() {
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    const ctx = audioCtx;
    const dur = 0.35;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(5200, ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(900, ctx.currentTime + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);

    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    src.stop(ctx.currentTime + dur);
  } catch (err) {
    console.warn('swish failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
ipcRenderer.on('state', (_e, next) => onState(next));

ipcRenderer.invoke('init').then(({ sessions: s, muted: m, launchAtLogin }) => {
  muted = m;
  el.muteToggle.checked = m;
  el.loginToggle.checked = launchAtLogin;
  prevStatuses = new Map(s.map((x) => [x.id, x.status]));
  sessions = s;
  render();
});
