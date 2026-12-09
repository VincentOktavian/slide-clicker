#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const QRCode = require('qrcode');
const { KeySender, SCHEMES } = require('../src/keys');
const { QuickTunnel } = require('../src/tunnel');
const { createServer, listen } = require('../src/server');
const pkg = require('../package.json');

const HELP = `
slide-clicker ${pkg.version}
Ubah HP jadi clicker presentasi. Scan QR, tekan tombol, slide pindah.

Pemakaian:
  npx github:VincentOktavian/slide-clicker [opsi]

Opsi:
  --port <n>        Port lokal (default 8765, otomatis cari port kosong)
  --keys <skema>    arrows (default) | pagedown | space
  --no-tunnel       Hanya Wi-Fi lokal, tanpa Cloudflare Tunnel
  --no-open         Jangan buka dashboard di browser
  --token <teks>    Pakai token sendiri (default: acak tiap kali jalan)
  --dry-run         Tes tanpa menekan tombol sungguhan
  -h, --help        Bantuan ini
  -v, --version     Versi
`;

function parseArgs(argv) {
  const o = { port: Number(process.env.PORT) || 8765, keys: 'arrows', tunnel: true, open: true, token: process.env.CLICKER_TOKEN || null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) { console.error(`Opsi ${a} butuh nilai.`); process.exit(2); } return v; };
    if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
    else if (a === '-v' || a === '--version') { console.log(pkg.version); process.exit(0); }
    else if (a === '--port') o.port = Number(val());
    else if (a.startsWith('--port=')) o.port = Number(a.slice(7));
    else if (a === '--keys') o.keys = val();
    else if (a.startsWith('--keys=')) o.keys = a.slice(7);
    else if (a === '--no-tunnel') o.tunnel = false;
    else if (a === '--no-open') o.open = false;
    else if (a === '--token') o.token = val();
    else if (a.startsWith('--token=')) o.token = a.slice(8);
    else if (a === '--dry-run') o.dryRun = true;
    else { console.error(`Opsi tidak dikenal: ${a}\n${HELP}`); process.exit(2); }
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) { console.error('--port harus angka 1–65535.'); process.exit(2); }
  if (!SCHEMES[o.keys]) { console.error(`--keys harus salah satu dari: ${Object.keys(SCHEMES).join(', ')}`); process.exit(2); }
  if (o.token && !/^[A-Za-z0-9_-]{6,64}$/.test(o.token)) { console.error('--token: 6–64 karakter huruf, angka, - atau _.'); process.exit(2); }
  if (process.env.CI || !process.stdout.isTTY) o.open = o.open && !!process.stdout.isTTY;
  return o;
}

function randomToken() {
  const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(10);
  let t = '';
  for (const b of bytes) t += abc[b % abc.length];
  return t;
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, windowsHide: true }).unref(); } catch (_) {}
}

function checkMacPermission(log) {
  if (process.platform !== 'darwin') return;
  execFile('osascript', ['-e', 'tell application "System Events" to get UI elements enabled'], { timeout: 5000 }, (err, out, stderr) => {
    if (err && /-1743|not authori[sz]ed/i.test(String(stderr || err.message))) {
      log('');
      log('  ! macOS: izinkan aplikasi terminal ini mengontrol "System Events" di');
      log('    System Settings > Privacy & Security > Automation, lalu jalankan ulang.');
    } else if (err || String(out).trim() !== 'true') {
      log('');
      log('  ! macOS: izinkan aplikasi terminal ini di System Settings > Privacy & Security > Accessibility,');
      log('    lalu jalankan ulang. Tanpa izin ini tombol tidak sampai ke slide.');
    }
  });
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  const log = (s) => console.log(s);
  const ctx = {
    token: opt.token || randomToken(),
    scheme: opt.keys,
    sender: new KeySender({ dryRun: opt.dryRun }),
    tunnel: null,
    port: opt.port,
    log,
    version: pkg.version,
  };
  ctx.sender.warmup();
  const { server, urls } = createServer(ctx);
  ctx.port = await listen(server, opt.port);
  const dashboard = `http://localhost:${ctx.port}`;
  const u = urls();

  log('');
  log(`  slide-clicker ${pkg.version}  ·  tombol: ${ctx.scheme}  ·  ${ctx.sender.describe()}`);
  log('');
  log(`  Dashboard (QR besar):  ${dashboard}`);
  if (u.lan[0]) log(`  Wi-Fi yang sama:       ${u.lan[0]}`);
  if (!opt.dryRun) checkMacPermission(log);

  const announce = async (label, link) => {
    log('');
    log(`  ${label}  ${link}`);
    log(await QRCode.toString(link, { type: 'terminal', small: true, errorCorrectionLevel: 'L' }));
    log('  Scan QR di atas dengan kamera HP. Klik sekali jendela slide (mode Present) supaya tombol masuk ke sana.');
    log('  Ctrl+C untuk berhenti.');
    log('SLIDE_CLICKER_READY ' + JSON.stringify({ dashboard, remote: link, lan: u.lan[0] || null, token: ctx.token }));
    log('');
  };
  // No link a phone can reach. Still print the ready line so agents waiting on it don't hang.
  const noLink = () => {
    log('  Tidak ada link untuk HP: tunnel tidak jalan dan laptop tidak terhubung ke Wi-Fi/LAN.');
    log('  Sambungkan laptop ke Wi-Fi atau hotspot HP, lalu jalankan ulang.');
    log('SLIDE_CLICKER_READY ' + JSON.stringify({ dashboard, remote: null, lan: null, token: ctx.token }));
  };

  if (opt.tunnel) {
    log('  Menyiapkan Cloudflare Tunnel (biar jalan walau Wi-Fi memblokir antar perangkat)...');
    const t = new QuickTunnel(ctx.port, log);
    ctx.tunnel = t;
    let done = false;
    t.on('change', async () => {
      if (done) return;
      if (t.status === 'ready') { done = true; await announce('Link HP (internet):', `${t.url}/${ctx.token}`); }
      else if (t.status === 'error') {
        done = true;
        log(`  Tunnel gagal: ${t.error}`);
        if (u.lan[0]) await announce('Link HP (Wi-Fi):', u.lan[0]);
        else noLink();
      }
    });
    t.start();
  } else if (u.lan[0]) {
    await announce('Link HP (Wi-Fi):', u.lan[0]);
  } else {
    noLink();
  }

  if (opt.open) openBrowser(dashboard);

  const shutdown = () => {
    log('\n  Berhenti. Sampai jumpa.');
    if (ctx.tunnel) ctx.tunnel.stop();
    ctx.sender.stop();
    server.close();
    setTimeout(() => process.exit(0), 300).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => { console.error('slide-clicker gagal jalan:', e.message); process.exit(1); });
