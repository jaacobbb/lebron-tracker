#!/usr/bin/env node
// Safely install (or uninstall with --uninstall) the lebron-tracker hooks into
// ~/.claude/settings.json. Never removes unrelated hooks or settings.
// A timestamped backup is written before any change.

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK_COMMAND =
  "curl -s -X POST http://localhost:3939/event -H 'Content-Type: application/json' -d @- --max-time 2 || true";
const EVENTS = ['UserPromptSubmit', 'Stop', 'Notification'];

// Override for testing: LEBRON_CLAUDE_DIR=/tmp/fake-claude node install-hooks.js
const claudeDir = process.env.LEBRON_CLAUDE_DIR || path.join(os.homedir(), '.claude');
const settingsFile = path.join(claudeDir, 'settings.json');
const uninstall = process.argv.includes('--uninstall');

function readSettings() {
  if (!fs.existsSync(settingsFile)) return { existed: false, settings: {} };
  const raw = fs.readFileSync(settingsFile, 'utf8');
  if (!raw.trim()) return { existed: true, settings: {} };
  try {
    return { existed: true, settings: JSON.parse(raw) };
  } catch (err) {
    console.error(`ERROR: ${settingsFile} contains invalid JSON (${err.message}).`);
    console.error('Refusing to touch it. Fix the file manually and re-run.');
    process.exit(1);
  }
}

function backup() {
  if (!fs.existsSync(settingsFile)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = `${settingsFile}.backup-${stamp}`;
  fs.copyFileSync(settingsFile, backupFile);
  return backupFile;
}

function isOurHook(h) {
  return h && h.type === 'command' && h.command === HOOK_COMMAND;
}

function installHooks(settings) {
  if (typeof settings.hooks !== 'object' || settings.hooks === null) settings.hooks = {};
  const changes = [];
  for (const event of EVENTS) {
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    const already = settings.hooks[event].some(
      (group) => Array.isArray(group && group.hooks) && group.hooks.some(isOurHook)
    );
    if (already) {
      console.log(`  = ${event}: already installed, skipped`);
    } else {
      settings.hooks[event].push({ hooks: [{ type: 'command', command: HOOK_COMMAND }] });
      changes.push(`  + ${event}: hook added`);
    }
  }
  return changes;
}

function uninstallHooks(settings) {
  const changes = [];
  if (typeof settings.hooks !== 'object' || settings.hooks === null) return changes;
  for (const event of EVENTS) {
    const groups = settings.hooks[event];
    if (!Array.isArray(groups)) continue;
    let removed = 0;
    const kept = [];
    for (const group of groups) {
      if (group && Array.isArray(group.hooks)) {
        const before = group.hooks.length;
        group.hooks = group.hooks.filter((h) => !isOurHook(h));
        removed += before - group.hooks.length;
        if (group.hooks.length === 0 && Object.keys(group).every((k) => k === 'hooks')) {
          continue; // drop group that only contained our hook
        }
      }
      kept.push(group);
    }
    if (removed > 0) {
      changes.push(`  - ${event}: removed ${removed} hook(s)`);
      if (kept.length === 0) delete settings.hooks[event];
      else settings.hooks[event] = kept;
    }
  }
  if (settings.hooks && Object.keys(settings.hooks).length === 0) delete settings.hooks;
  return changes;
}

function main() {
  const { existed, settings } = readSettings();
  const changes = uninstall ? uninstallHooks(settings) : installHooks(settings);

  if (changes.length === 0) {
    console.log(uninstall ? 'No lebron-tracker hooks found; nothing to do.' : 'All hooks already installed; nothing to do.');
    return;
  }

  if (existed) {
    const b = backup();
    if (b) console.log(`Backup written: ${b}`);
  } else {
    fs.mkdirSync(claudeDir, { recursive: true });
    console.log(`Created ${claudeDir}`);
  }

  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  console.log(`${uninstall ? 'Uninstalled from' : 'Installed into'} ${settingsFile}:`);
  for (const c of changes) console.log(c);
  if (!uninstall) {
    console.log('\nHooks fail silently (--max-time 2 || true) so Claude Code is never blocked.');
  }
}

main();
