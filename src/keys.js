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
  constructor({ dryRun = false, platform = process.platform, psCommand = ['powershell.exe'] } = {}) {
    this.dryRun = dryRun;
    this.platform = platform;
    this.psCommand = psCommand; // overridable only so tests can fake PowerShell
    this.lastError = null; // { code, message }
    this.ps = null;
    this.pending = []; // Windows: presses waiting for PowerShell's "ok"
    this.stopping = false;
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
        if (/-1743|not authori[sz]ed/i.test(msg)) {
          this.lastError = {
            code: 'mac-automation',
            message: 'macOS belum mengizinkan aplikasi terminal ini mengontrol "System Events". Buka System Settings > Privacy & Security > Automation, nyalakan "System Events" di bawah aplikasi terminal yang menjalankan slide-clicker, lalu jalankan ulang.',
          };
        } else if (/not allowed|1002|-1719|assistive/i.test(msg)) {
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

  // Windows: start the PowerShell helper ahead of the first click. Add-Type compiles C#,
  // which takes 1–3 s, so warming up keeps the first "Berikutnya" instant.
  warmup() {
    if (!this.dryRun && this.platform === 'win32') this._startWin();
  }

  _startWin() {
    if (this.ps) return;
    // The script goes in via -EncodedCommand so stdin carries only "<vk> <flags>" lines.
    // (With `-Command -`, PowerShell itself reads stdin and a multi-line block may never run.)
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -Namespace SC -Name K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'",
      'while ($true) {',
      '  $l = [Console]::In.ReadLine()',
      '  if ($l -eq $null) { break }',
      '  $p = $l.Split(" "); $vk = [byte]$p[0]; $f = [uint32]$p[1]',
      '  [SC.K]::keybd_event($vk, 0, $f, [System.UIntPtr]::Zero)',
      '  [SC.K]::keybd_event($vk, 0, ($f -bor 2), [System.UIntPtr]::Zero)',
      '  [Console]::Out.WriteLine("ok"); [Console]::Out.Flush()',
      '}',
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const [cmd, ...pre] = this.psCommand;
    const ps = spawn(cmd, [...pre, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.ps = ps;
    let out = '';
    let errText = '';
    const fail = (message) => {
      this.lastError = { code: 'win-powershell', message };
      for (const p of this.pending.splice(0)) { clearTimeout(p.timer); p.reject(new Error(message)); }
    };
    ps.stdout.on('data', (d) => {
      out += d;
      let i;
      while ((i = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, i).trim();
        out = out.slice(i + 1);
        if (line !== 'ok') continue;
        const p = this.pending.shift();
        if (p) { clearTimeout(p.timer); this.lastError = null; p.resolve(); }
      }
    });
    // PowerShell 5 wraps errors in CLIXML on a redirected stderr; keep only readable text.
    ps.stderr.on('data', (d) => { errText = (errText + d).slice(-4000); });
    const readable = () => errText.replace(/#< CLIXML/g, '').replace(/<[^>]+>/g, ' ').replace(/_x000D__x000A_/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
    // Without this, a dead PowerShell (EPIPE on write) would crash the whole server.
    ps.stdin.on('error', () => {});
    ps.on('error', (e) => {
      if (this.ps === ps) this.ps = null;
      fail(e.code === 'ENOENT' ? 'PowerShell tidak ditemukan. slide-clicker butuh powershell.exe (bawaan Windows 10/11).' : 'PowerShell tidak bisa dijalankan: ' + e.message);
    });
    ps.on('exit', (code) => {
      if (this.ps === ps) this.ps = null;
      if (this.stopping) return;
      const why = readable();
      fail('Penekan tombol Windows (PowerShell) berhenti' + (code != null ? ` (kode ${code})` : '') + (why ? ': ' + why : '.') +
        (/language mode|ConstrainedLanguage|Add-Type/i.test(why) ? ' Laptop kantor mungkin membatasi PowerShell; coba laptop lain atau minta IT.' : ''));
    });
  }

  _win(key) {
    this._startWin();
    const ps = this.ps;
    if (!ps) return Promise.reject(new Error(this.lastError ? this.lastError.message : 'PowerShell tidak jalan.'));
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      entry.timer = setTimeout(() => {
        const i = this.pending.indexOf(entry);
        if (i >= 0) this.pending.splice(i, 1);
        this.lastError = { code: 'win-powershell', message: 'PowerShell tidak merespons. Tutup slide-clicker lalu jalankan ulang.' };
        reject(new Error(this.lastError.message));
      }, 8000);
      this.pending.push(entry);
      ps.stdin.write(`${WIN[key]} ${WIN_EXTENDED.has(key) ? 1 : 0}\n`);
    });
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
    this.stopping = true;
    if (this.ps) { try { this.ps.stdin.end(); this.ps.kill(); } catch (_) {} }
  }
}

module.exports = { KeySender, keyFor, SCHEMES };
