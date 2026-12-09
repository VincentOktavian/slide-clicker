'use strict';
// Cloudflare Quick Tunnel: no account, no open ports. Uses a cloudflared already on PATH
// (e.g. brew install cloudflared); otherwise the binary from the `cloudflared` npm package,
// downloading it on first use.

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

function onPath(cmd) {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: ['ignore', 'pipe', 'ignore'] });
    const first = String(out).split(/\r?\n/).find(Boolean);
    return first || null;
  } catch (_) { return null; }
}

async function findBinary(log) {
  const sys = onPath('cloudflared');
  if (sys) return sys;
  let pkg;
  try { pkg = require('cloudflared'); } catch (_) { return null; }
  if (!fs.existsSync(pkg.bin)) {
    log('Mengunduh cloudflared (sekali saja)...');
    try { await pkg.install(pkg.bin); } catch (e) { log('Gagal mengunduh cloudflared: ' + e.message); return null; }
  }
  return pkg.bin;
}

class QuickTunnel extends EventEmitter {
  constructor(port, log = () => {}) {
    super();
    this.port = port;
    this.log = log;
    this.url = null;
    this.status = 'off'; // off | starting | ready | error
    this.error = null;
    this.child = null;
    this.stopped = false;
  }

  async start() {
    this.status = 'starting';
    this.emit('change');
    const bin = await findBinary(this.log);
    if (!bin) {
      this._fail('cloudflared tidak tersedia. Pakai alamat Wi-Fi, atau pasang cloudflared (brew install cloudflared / winget install Cloudflare.cloudflared).');
      return;
    }
    const args = ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`];
    this.child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const onData = (buf) => {
      const text = String(buf);
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !this.url) { this.url = m[0]; this.emit('change'); }
      if (/Registered tunnel connection|Connection [a-f0-9-]+ registered/i.test(text) && this.status !== 'ready') {
        // DNS for a fresh quick-tunnel name needs a moment before phones can resolve it.
        setTimeout(() => { if (this.url && this.status !== 'ready') { this.status = 'ready'; this.emit('change'); } }, 2500);
      }
      if (/failed to (request|unmarshal) quick Tunnel/i.test(text)) {
        if (/no such host|dial tcp|i\/o timeout|connection refused|network is unreachable|proxyconnect/i.test(text)) {
          this._fail('Tidak bisa menghubungi Cloudflare. Internet atau firewall jaringan ini memblokir tunnel.');
        } else if (/429|Too Many/i.test(text)) {
          this._fail('Cloudflare sedang membatasi pembuatan tunnel. Tunggu 1 menit lalu jalankan ulang.');
        } else {
          this._fail('Cloudflare gagal membuat tunnel: ' + text.trim().split('\n').pop().slice(0, 160));
        }
      }
    };
    this.child.stdout.on('data', onData);
    this.child.stderr.on('data', onData);
    this.child.on('error', (e) => this._fail('cloudflared gagal jalan: ' + e.message));
    this.child.on('exit', (code) => {
      if (this.stopped) return;
      this._fail(`cloudflared berhenti (kode ${code}).`);
    });
    // If no URL after 40 s, report it instead of spinning forever.
    this.timer = setTimeout(() => { if (!this.url && this.status === 'starting') this._fail('Tunnel belum dapat alamat setelah 40 detik. Cek koneksi internet.'); }, 40000);
  }

  _fail(msg) {
    if (this.status === 'error' || this.stopped) return; // keep the first, most specific reason
    this.status = 'error';
    this.error = msg;
    this.emit('change');
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.child) { try { this.child.kill(); } catch (_) {} }
  }
}

module.exports = { QuickTunnel };
