# Agent instructions: slide-clicker

slide-clicker turns a phone into a presentation clicker. The user usually wants it **running**, not edited.

## Run it for the user

1. Check `node -v` is 18 or newer. If missing, point them to https://nodejs.org.
2. From this folder run `npm install` once, then `node bin/cli.js` as a **background** process (it is a long-running server). Without a clone: `npx -y github:VincentOktavian/slide-clicker`.
3. Wait for a stdout line starting with `SLIDE_CLICKER_READY ` followed by JSON `{"dashboard","remote","lan","token"}` (usually 5–20 s while the Cloudflare quick tunnel starts; if the tunnel fails the line still appears with the Wi-Fi link).
4. Tell the user, in their language:
   - The dashboard (`dashboard`, opens automatically) shows a big QR. Scan it with the phone camera.
   - Open the slides, enter Present mode, click the slide window once so key presses land there.
   - Press "Berikutnya →" on the phone.
5. macOS: if output or the dashboard reports missing Accessibility permission, tell them to enable the app that runs you (Terminal, iTerm, Warp, VS Code, Cursor, Claude) under System Settings → Privacy & Security → Accessibility, then restart the process. If it reports Automation / System Events instead, the same app needs System Events enabled under Privacy & Security → Automation.
6. Windows: in PowerShell use `npx.cmd` instead of `npx` (execution policy often blocks `npx.ps1`). If a Windows Firewall prompt appears, tell them to allow Node.js on Private networks (needed for the Wi-Fi link only). If PowerPoint runs as administrator, the terminal must too. Linux needs `xdotool` (X11).
7. Stop by killing the background process.

Useful flags: `--keys pagedown|space`, `--no-tunnel`, `--port N`, `--no-open`, `--token NAME`, `--dry-run`.

Do not post the `remote` URL or token anywhere public: anyone holding it can change slides.

## Code map

- `bin/cli.js` – argument parsing, startup banner, terminal QR, `SLIDE_CLICKER_READY` line.
- `src/server.js` – HTTP server. `/` and `/api/*` are local-only (loopback host + loopback socket + no Cloudflare headers). `/<token>` serves the phone remote, `/<token>/<action>` presses keys.
- `src/keys.js` – per-OS key injection without native modules.
- `src/tunnel.js` – Cloudflare quick tunnel via system `cloudflared` or the `cloudflared` npm package.
- `public/remote.html`, `public/dashboard.html` – UI (Indonesian copy).
- `npm test` – smoke test in dry-run mode, no real key presses.
