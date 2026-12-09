'use strict';
// Sends one keystroke to whatever window is in front (the presentation).
// macOS: osascript + System Events. Windows: one long-lived PowerShell that calls keybd_event.
// Linux: xdotool. No native modules, so `npx` works without a compiler.

const { spawn, execFile } = require('node:child_process');

// Logical keys -> per-OS codes.
const MAC = { right: 124, left: 123, pagedown: 121, pageup: 116, home: 115, end: 119, b: 11, space: 49 };
const WIN = { right: 0x27, left: 0x25, pagedown: 0x22, pageup: 0x21, home: 0x24, end: 0x23, b: 0x42, space: 0x20 };
const WIN_EXTENDED = new Set(['right', 'left', 'pagedown', 'pageup', 'home', 'end']);
const X11 = { right: 'Right', left: 'Left', pagedown: 'Next', pageup: 'Prior', home: 'Home', end: 'End', b: 'b', space: 'space' };

// What each action presses, per key scheme.
const SCHEMES = {
  arrows: { next: 'right', prev: 'left' },
  pagedown: { next: 'pagedown', prev: 'pageup' },
  space: { next: 'space', prev: 'left' },
};
const FIXED = { black: 'b', first: 'home', last: 'end' };

function keyFor(action, scheme) {
  return (SCHEMES[scheme] || SCHEMES.arrows)[action] || FIXED[action];
}

class KeySender {
  constructor({ dryRun = false } = {}) {
    this.dryRun = dryRun;
    this.platform = process.platform;
    this.lastError = null; // { code, message }
    this.ps = null;
  }

  describe() {
    if (this.dryRun) return 'dry-run (tidak menekan tombol)';
    return { darwin: 'macOS (System Events)', win32: 'Windows (keybd_event)', linux: 'Linux (xdotool)' }[this.platform] || this.platform;
  }

  press(key) {
    if (this.dryRun) return Promise.resolve();
    if (this.platform === 'darwin') return this._mac(key);
    if (this.platform === 'win32') return this._win(key);
    return this._linux(key);
  }

  _mac(key) {
    const code = MAC[key];
    return new Promise((resolve, reject) => {
      execFile('osascript', ['-e', `tell application "System Events" to key code ${code}`], { timeout: 4000 }, (err, _o, stderr) => {
        if (!err) { this.lastError = null; return resolve(); }
        const msg = String(stderr || err.message);
        if (/not allowed|1002|-1719|assistive/i.test(msg)) {
          this.lastError = {
            code: 'mac-accessibility',
            message: 'macOS belum mengizinkan aplikasi terminal ini menekan tombol. Buka System Settings > Privacy & Security > Accessibility, nyalakan aplikasi terminal yang menjalankan slide-clicker (Terminal, iTerm, VS Code, dll), lalu jalankan ulang.',
          };
        } else {
          this.lastError = { code: 'mac-osascript', message: msg.trim() };
        }
        reject(new Error(this.lastError.message));
      });
    });
  }

  _win(key) {
    if (!this.ps) {
      const script = [
        "$ErrorActionPreference='Stop'",
        "Add-Type -Namespace SC -Name K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'",
        'while ($true) { $l = [Console]::In.ReadLine(); if ($l -eq $null) { break }; $p = $l.Split(" "); $vk = [byte]$p[0]; $f = [uint32]$p[1];',
        '  [SC.K]::keybd_event($vk, 0, $f, [System.UIntPtr]::Zero); [SC.K]::keybd_event($vk, 0, ($f -bor 2), [System.UIntPtr]::Zero); [Console]::Out.WriteLine("ok") }',
      ].join('\n');
      this.ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      this.ps.stdin.write(script + '\n');
      this.ps.on('exit', () => { this.ps = null; });
      this.ps.on('error', (e) => { this.lastError = { code: 'win-powershell', message: 'PowerShell tidak bisa dijalankan: ' + e.message }; this.ps = null; });
    }
    const vk = WIN[key];
    const flags = WIN_EXTENDED.has(key) ? 1 : 0;
    try {
      this.ps.stdin.write(`${vk} ${flags}\n`);
      this.lastError = null;
      return Promise.resolve();
    } catch (e) {
      this.lastError = { code: 'win-powershell', message: e.message };
      return Promise.reject(e);
    }
  }

  _linux(key) {
    return new Promise((resolve, reject) => {
      execFile('xdotool', ['key', X11[key]], { timeout: 4000 }, (err) => {
        if (!err) { this.lastError = null; return resolve(); }
        this.lastError = err.code === 'ENOENT'
          ? { code: 'linux-xdotool', message: 'xdotool belum terpasang. Pasang dengan: sudo apt install xdotool (butuh sesi X11; di Wayland pakai ydotool).' }
          : { code: 'linux-xdotool', message: err.message };
        reject(new Error(this.lastError.message));
      });
    });
  }

  stop() {
    if (this.ps) { try { this.ps.stdin.end(); this.ps.kill(); } catch (_) {} }
  }
}

module.exports = { KeySender, keyFor, SCHEMES };
