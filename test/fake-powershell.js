'use strict';
// Stands in for powershell.exe in tests. Checks the -EncodedCommand script, then answers
// each "<vk> <flags>" line on stdin with "ok", like the real helper in src/keys.js.
// FAKE_PS=die: exit at once with a CLIXML error, like Add-Type blocked by policy.
// FAKE_PS=silent: read but never answer.
const args = process.argv.slice(2);
const i = args.indexOf('-EncodedCommand');
const script = i >= 0 ? Buffer.from(args[i + 1], 'base64').toString('utf16le') : '';
if (!/keybd_event/.test(script) || !/\[Console\]::In\.ReadLine\(\)/.test(script)) {
  process.stderr.write('bad script');
  process.exit(3);
}
if (process.env.FAKE_PS === 'die') {
  process.stderr.write('#< CLIXML\r\n<Objs><S S="Error">Cannot add type. Definition of new types is not supported in this language mode._x000D__x000A_</S></Objs>');
  process.exit(1);
}
const log = [];
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let n;
  while ((n = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, n);
    buf = buf.slice(n + 1);
    log.push(line);
    if (process.env.FAKE_PS !== 'silent') process.stdout.write('ok\r\n');
  }
});
process.stdin.on('end', () => process.exit(0));
