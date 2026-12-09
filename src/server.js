'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const QRCode = require('qrcode');
const { keyFor } = require('./keys');

const PUBLIC = path.join(__dirname, '..', 'public');
const ACTIONS = new Set(['next', 'prev', 'black', 'first', 'last']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      if (/^(utun|docker|br-|veth(?!ernet)|vmnet|vboxnet|zt|tailscale|awdl|llw)/i.test(name)) continue;
      // Windows virtual adapters ("vEthernet (WSL)", VirtualBox, VMware) go last, not out:
      // with a Hyper-V external switch the real Wi-Fi address lives on a vEthernet adapter.
      out.push({ ip: a.address, virtual: /^(vethernet|virtualbox|vmware)/i.test(name) });
    }
  }
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => (a.virtual - b.virtual) || (rank(a.ip) - rank(b.ip))).map((x) => x.ip);
}

function isLocalAdmin(req) {
  if (req.headers['cf-ray'] || req.headers['cf-connecting-ip']) return false; // came through the tunnel
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) return false;
  const ra = req.socket.remoteAddress || '';
  return ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
}

// Browsers send Origin on POST; if present it must be this dashboard on a loopback host.
function sameOrigin(req) {
  if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return LOOPBACK_HOSTS.has(new URL(origin).hostname.toLowerCase()); } catch (_) { return false; }
}

function clientId(req) {
  return String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?').replace('::ffff:', '');
}

function createServer(ctx) {
  // ctx: { token, scheme, sender, tunnel, port, log, version }
  const state = {
    presses: [],          // newest first: { t, action, via, ok }
    clients: new Map(),   // id -> lastSeen ms
    lastPressAt: 0,
    count: 0,
  };

  const readPublic = (f) => fs.readFileSync(path.join(PUBLIC, f));

  function send(res, code, body, type = 'application/json; charset=utf-8') {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(code, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  }

  function urls() {
    const lan = lanAddresses().map((ip) => `http://${ip}:${ctx.port}/${ctx.token}`);
    const t = ctx.tunnel;
    return {
      local: `http://localhost:${ctx.port}/${ctx.token}`,
      lan,
      tunnel: t && t.url ? `${t.url}/${ctx.token}` : null,
      tunnelStatus: t ? t.status : 'off',
      tunnelError: t ? t.error : null,
    };
  }

  async function press(action, via, req) {
    const now = Date.now();
    if (now - state.lastPressAt < 70) return { ok: true, action, skipped: true }; // debounce double taps
    state.lastPressAt = now;
    const key = keyFor(action, ctx.scheme);
    let ok = true;
    let error = null;
    try { await ctx.sender.press(key); } catch (e) { ok = false; error = ctx.sender.lastError || { code: 'unknown', message: e.message }; }
    state.count++;
    state.presses.unshift({ t: now, action, via, ok, who: req ? clientId(req) : 'dashboard' });
    state.presses.length = Math.min(state.presses.length, 40);
    ctx.log(`${new Date(now).toTimeString().slice(0, 8)}  ${action.padEnd(5)}  ${via}${ok ? '' : '  GAGAL: ' + (error && error.message)}`);
    return { ok, action, error };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').filter(Boolean);
      const admin = isLocalAdmin(req);

      // ---------- dashboard (this computer only) ----------
      if (admin && parts.length === 0) return send(res, 200, readPublic('dashboard.html'), 'text/html; charset=utf-8');
      if (admin && parts[0] === 'api') {
        if (parts[1] === 'state') {
          const now = Date.now();
          let phones = 0;
          for (const [, seen] of state.clients) if (now - seen < 15000) phones++;
          return send(res, 200, {
            version: ctx.version, token: ctx.token, scheme: ctx.scheme, keys: ctx.sender.describe(), platform: process.platform,
            urls: urls(), phones, count: state.count, presses: state.presses.slice(0, 12), keyError: ctx.sender.lastError,
          });
        }
        if (parts[1] === 'qr') {
          const u = url.searchParams.get('u') || '';
          const ok = u.endsWith('/' + ctx.token) && /^https?:\/\//.test(u);
          if (!ok) return send(res, 400, { ok: false });
          const svg = await QRCode.toString(u, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0E0F1A', light: '#FFFFFF' } });
          return send(res, 200, svg, 'image/svg+xml');
        }
        if (parts[1] === 'press' && req.method === 'POST' && ACTIONS.has(parts[2])) {
          // Block other websites open in this laptop's browser from pressing keys (CSRF):
          // the custom header forces a CORS preflight, which this server never approves.
          if (req.headers['x-slide-clicker'] !== 'dashboard' || !sameOrigin(req)) return send(res, 403, { ok: false });
          return send(res, 200, await press(parts[2], 'dashboard', null));
        }
        return send(res, 404, { ok: false });
      }

      // ---------- remote + webhook (token required) ----------
      if (parts[0] !== ctx.token) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      if (parts.length === 1) return send(res, 200, readPublic('remote.html'), 'text/html; charset=utf-8');
      if (parts[1] === 'ping') {
        state.clients.set(clientId(req), Date.now());
        return send(res, 200, { ok: true, scheme: ctx.scheme, keyError: ctx.sender.lastError && ctx.sender.lastError.message });
      }
      if (ACTIONS.has(parts[1]) && (req.method === 'POST' || req.method === 'GET')) {
        const via = req.headers['x-slide-clicker'] === 'remote' ? 'HP' : 'webhook';
        if (via === 'HP') state.clients.set(clientId(req), Date.now());
        return send(res, 200, await press(parts[1], via, req));
      }
      return send(res, 404, { ok: false });
    } catch (e) {
      ctx.log('Error: ' + e.message);
      try { send(res, 500, { ok: false, error: 'internal' }); } catch (_) {}
    }
  });

  return { server, urls, state };
}

// Listens on the first free port from `port` upward and resolves with the port actually bound.
// Each attempt removes its own listeners, so a failed try can never resolve with a stale port.
function listen(server, port, { host = '0.0.0.0', tries = 15 } = {}) {
  return new Promise((resolve, reject) => {
    const attempt = (p, left) => {
      const onError = (e) => {
        server.off('listening', onListening);
        if (e.code === 'EADDRINUSE' && left > 0) attempt(p + 1, left - 1);
        else reject(e);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, host);
    };
    attempt(port, tries);
  });
}

module.exports = { createServer, lanAddresses, listen };
