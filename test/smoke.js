'use strict';
// Smoke test: starts the server with a dry-run key sender and no tunnel, then checks routes and access rules.
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer, listen } = require('../src/server');
const { KeySender, keyFor } = require('../src/keys');

function req(port, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
}

(async () => {
  const pressed = [];
  const sender = new KeySender({ dryRun: true });
  const orig = sender.press.bind(sender);
  sender.press = (k) => { pressed.push(k); return orig(k); };
  const ctx = { token: 'testtoken123', scheme: 'arrows', sender, tunnel: null, port: 0, log: () => {}, version: 'test' };
  const { server } = createServer(ctx);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  ctx.port = port;
  const T = '/' + ctx.token;
  let n = 0;
  const ok = (name) => { n++; console.log('  ok  ' + name); };

  assert.equal(keyFor('next', 'arrows'), 'right');
  assert.equal(keyFor('prev', 'pagedown'), 'pageup');
  assert.equal(keyFor('black', 'space'), 'b');
  ok('key schemes');

  let r = await req(port, '/', { headers: { host: 'localhost:' + port } });
  assert.equal(r.status, 200); assert.match(r.body, /slide<span>·<\/span>clicker/);
  ok('dashboard served on localhost');

  r = await req(port, '/', { headers: { host: 'abc.trycloudflare.com', 'cf-ray': 'x' } });
  assert.equal(r.status, 404);
  r = await req(port, '/api/state', { headers: { host: 'localhost', 'cf-connecting-ip': '1.2.3.4' } });
  assert.equal(r.status, 404);
  r = await req(port, '/api/state', { headers: { host: '192.168.1.5:' + port } });
  assert.equal(r.status, 404);
  ok('dashboard + api hidden from tunnel and LAN');

  r = await req(port, '/api/state', { headers: { host: 'localhost' } });
  const s = JSON.parse(r.body);
  assert.equal(s.token, ctx.token); assert.equal(s.urls.tunnelStatus, 'off'); assert.ok(s.urls.local.endsWith(T));
  assert.equal(r.headers['cache-control'], 'no-store');
  ok('state json');

  r = await req(port, '/api/qr?u=' + encodeURIComponent('http://localhost:' + port + T), { headers: { host: 'localhost' } });
  assert.equal(r.status, 200); assert.match(r.headers['content-type'], /svg/); assert.match(r.body, /<svg/);
  r = await req(port, '/api/qr?u=' + encodeURIComponent('https://evil.example/phish'), { headers: { host: 'localhost' } });
  assert.equal(r.status, 400);
  ok('qr only for our own links');

  r = await req(port, '/wrongtoken'); assert.equal(r.status, 404);
  r = await req(port, '/wrongtoken/next'); assert.equal(r.status, 404);
  assert.equal(pressed.length, 0);
  ok('bad token rejected, no key pressed');

  r = await req(port, T, { headers: { host: 'abc.trycloudflare.com', 'cf-ray': 'x' } });
  assert.equal(r.status, 200); assert.match(r.body, /Berikutnya/);
  ok('remote served through tunnel');

  r = await req(port, T + '/next', { method: 'POST', headers: { 'x-slide-clicker': 'remote' } });
  assert.deepEqual(JSON.parse(r.body).ok, true);
  await new Promise((res) => setTimeout(res, 90));
  r = await req(port, T + '/prev');
  assert.equal(JSON.parse(r.body).ok, true);
  await new Promise((res) => setTimeout(res, 90));
  r = await req(port, T + '/black', { method: 'POST' });
  assert.deepEqual(pressed, ['right', 'left', 'b']);
  ok('next / prev / black press the right keys');

  r = await req(port, T + '/ping');
  assert.equal(JSON.parse(r.body).ok, true);
  r = await req(port, '/api/state', { headers: { host: 'localhost' } });
  const s2 = JSON.parse(r.body);
  assert.equal(s2.count, 3); assert.equal(s2.phones, 1); assert.equal(s2.presses[0].action, 'black'); assert.equal(s2.presses[2].via, 'HP');
  ok('state tracks phones and presses');

  r = await req(port, T + '/next', { method: 'POST' });
  const r2 = await req(port, T + '/next', { method: 'POST' });
  assert.equal(JSON.parse(r2.body).skipped, true);
  ok('double tap debounced');

  r = await req(port, T + '/rm -rf'.replace(' ', '%20'));
  assert.equal(r.status, 404);
  ok('unknown action 404');

  await new Promise((res) => setTimeout(res, 90));
  const before = pressed.length;
  r = await req(port, '/api/press/next', { method: 'POST', headers: { host: 'localhost', origin: 'https://evil.example', 'x-slide-clicker': 'dashboard' } });
  assert.equal(r.status, 403);
  r = await req(port, '/api/press/next', { method: 'POST', headers: { host: 'localhost' } });
  assert.equal(r.status, 403);
  r = await req(port, '/api/press/next', { method: 'POST', headers: { host: 'localhost', 'sec-fetch-site': 'cross-site', 'x-slide-clicker': 'dashboard' } });
  assert.equal(r.status, 403);
  assert.equal(pressed.length, before);
  r = await req(port, '/api/press/next', { method: 'POST', headers: { host: 'localhost:' + port, origin: 'http://localhost:' + port, 'sec-fetch-site': 'same-origin', 'x-slide-clicker': 'dashboard' } });
  assert.equal(r.status, 200); assert.equal(pressed.length, before + 1);
  ok('dashboard press blocked from other websites (CSRF)');

  // Port fallback must report the port it really got, not the busy one it tried first.
  const other = createServer({ ...ctx }).server;
  const got = await listen(other, port, { host: '127.0.0.1' });
  assert.notEqual(got, port);
  assert.equal(got, other.address().port);
  other.close();
  ok('busy port: falls back and reports the real port');

  server.close();

  // Windows key path, with a fake PowerShell (the real one only exists on Windows).
  const fake = [process.execPath, require('node:path').join(__dirname, 'fake-powershell.js')];
  const win = new KeySender({ platform: 'win32', psCommand: fake });
  win.warmup();
  await win.press('right');
  await win.press('b');
  await Promise.all([win.press('left'), win.press('pagedown')]);
  assert.equal(win.lastError, null);
  win.stop();
  ok('windows: helper answers each key press');

  process.env.FAKE_PS = 'die';
  const winDead = new KeySender({ platform: 'win32', psCommand: fake });
  await assert.rejects(winDead.press('right'), /\(PowerShell\) berhenti \(kode 1\).*language mode.*minta IT/);
  assert.equal(winDead.lastError.code, 'win-powershell');
  assert.doesNotMatch(winDead.lastError.message, /CLIXML|<Objs>/);
  ok('windows: blocked PowerShell reported, not silently "ok"');

  const winMissing = new KeySender({ platform: 'win32', psCommand: ['definitely-not-powershell-xyz'] });
  await assert.rejects(winMissing.press('right'), /tidak ditemukan/);
  ok('windows: missing PowerShell reported');
  delete process.env.FAKE_PS;

  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
