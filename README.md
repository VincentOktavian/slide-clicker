# slide-clicker

Ubah HP jadi clicker presentasi. Satu perintah, QR langsung muncul, scan, tekan **Berikutnya →**, slide pindah.

```bash
npx github:OWNER/slide-clicker
```

- **Tanpa install aplikasi di HP.** Cukup kamera dan browser.
- **Jalan di Wi-Fi venue yang ketat.** Otomatis bikin Cloudflare Quick Tunnel (gratis, tanpa akun), jadi HP tidak perlu satu jaringan dengan laptop.
- **Dashboard di laptop** dengan QR besar, status HP, dan log klik.
- **Semua aplikasi slide**: Google Slides, Keynote, PowerPoint, Canva, PDF, reveal.js, Claude Slides. Yang ditekan hanyalah tombol keyboard (→ ←).
- **Webhook**: Shortcuts iPhone, jam Garmin, Stream Deck, atau apa pun yang bisa memanggil URL.

---

## Cara tercepat: lewat Claude Code

Buka Claude Code di laptop yang dipakai presentasi, lalu tempel:

> Jalankan slide clicker dari https://github.com/OWNER/slide-clicker

Claude Code akan menjalankannya di background, membuka dashboard, dan memberi tahu link + QR untuk discan.

<details>
<summary><b>For AI coding agents (Claude Code, Cursor, Codex)</b></summary>

1. Check `node -v` is 18 or newer.
2. Run `npx -y github:OWNER/slide-clicker` as a **background** process. It is a long-running server; do not wait for it to exit.
3. Watch its output for a line starting with `SLIDE_CLICKER_READY ` followed by JSON: `{"dashboard","remote","lan","token"}`. It usually appears within 5–20 s (Cloudflare tunnel); if the tunnel fails, the line still appears with the Wi-Fi link.
4. Tell the user: open `dashboard` on this computer (it opens automatically) and scan the QR there with their phone, or open `remote` on the phone. Then enter Present mode and click the slide window once.
5. On macOS, if output or the dashboard says Accessibility permission is missing, tell the user to enable the app that runs you (Terminal, iTerm, VS Code, Cursor, Claude) in System Settings → Privacy & Security → Accessibility, then restart the process.
6. To stop: kill the background process.

Never paste the `remote` URL or token into public places; anyone with it can change slides.
</details>

## Cara manual

Butuh [Node.js](https://nodejs.org) 18 ke atas.

```bash
npx github:OWNER/slide-clicker
```

1. Dashboard terbuka otomatis di `http://localhost:8765`. QR juga muncul di terminal.
2. Scan QR dengan kamera HP.
3. Buka slide, masuk mode **Present**, lalu **klik sekali** jendela slide supaya tombol masuk ke sana.
4. Tekan **Berikutnya →** di HP.

Berhenti dengan `Ctrl+C`.

### Sekali saja di macOS: izin Accessibility

macOS butuh izin supaya aplikasi terminal boleh menekan tombol.
**System Settings → Privacy & Security → Accessibility**, nyalakan aplikasi yang menjalankan slide-clicker (Terminal, iTerm, Warp, VS Code, Cursor, atau Claude). Setelah itu jalankan ulang. Dashboard dan HP akan menampilkan peringatan merah kalau izin ini belum ada.

### Windows

Langsung jalan. Kalau slide di PowerPoint dibuka sebagai admin, jalankan terminal sebagai admin juga.

### Linux

Butuh `xdotool` (sesi X11): `sudo apt install xdotool`.

---

## Opsi

```
--keys <skema>   arrows (default) | pagedown | space
--no-tunnel      Hanya Wi-Fi lokal, tanpa Cloudflare Tunnel
--port <n>       Port lokal (default 8765, otomatis cari yang kosong)
--no-open        Jangan buka dashboard otomatis
--token <teks>   Token tetap (default: acak tiap kali jalan)
--dry-run        Tes tanpa menekan tombol sungguhan
```

Contoh: `npx github:OWNER/slide-clicker --keys pagedown` untuk aplikasi yang lebih suka Page Down.

## Webhook

Setiap aksi adalah URL. GET atau POST:

```
https://<tunnel>.trycloudflare.com/<token>/next
https://<tunnel>.trycloudflare.com/<token>/prev
https://<tunnel>.trycloudflare.com/<token>/black
https://<tunnel>.trycloudflare.com/<token>/first
https://<tunnel>.trycloudflare.com/<token>/last
```

URL lengkapnya ada di dashboard, bagian **Pakai webhook**.

- **iPhone Shortcuts**: aksi *Get Contents of URL* → tempel URL `/next`. Pasang ke Back Tap atau Action Button.
- **Garmin**: aplikasi Connect IQ yang bisa memanggil URL (mis. *API Request*), arahkan ke `/next`.
- **Stream Deck**: plugin *Website* / *API Ninja* ke URL yang sama.

Token berganti tiap kali dijalankan. Untuk webhook yang disimpan permanen, pakai `--token namaRahasiaKamu`. Alamat tunnel `trycloudflare.com` juga berganti tiap kali jalan. Kalau perlu alamat tetap, pakai jaringan lokal (`--no-tunnel`) atau named tunnel Cloudflare milik sendiri.

## Keamanan

- Link HP berisi token acak. Tanpa token, server menjawab 404.
- Dashboard dan endpoint `/api` hanya bisa dibuka dari laptop itu sendiri, tidak lewat tunnel atau Wi-Fi.
- Yang bisa dilakukan lewat link HP hanya 5 tombol: berikutnya, sebelumnya, layar hitam, awal, akhir.
- Jangan bagikan link HP di layar presentasi. Kalau bocor, `Ctrl+C` lalu jalankan ulang untuk token baru.

## Kalau ada masalah

| Gejala | Penyebab | Solusi |
|---|---|---|
| HP tidak bisa membuka link Wi-Fi | Wi-Fi venue memblokir antar perangkat (client isolation) | Pakai tab **Internet** di dashboard, atau sambungkan laptop ke hotspot HP |
| Tunnel tidak muncul | Internet diblokir firewall kantor, atau Cloudflare membatasi | Tunggu sebentar lalu jalankan ulang, atau pakai Wi-Fi/hotspot |
| HP bilang tersambung tapi slide tidak pindah | Jendela slide tidak sedang aktif | Klik sekali jendela slide. Di macOS cek izin Accessibility |
| Peringatan merah "Perlu izin" | Izin Accessibility macOS belum aktif | Lihat bagian macOS di atas, lalu jalankan ulang |
| Google Slides tidak pindah | Fokus ada di panel speaker notes / address bar | Klik di area slide saat mode Present |

## Pengembangan

```bash
git clone https://github.com/OWNER/slide-clicker && cd slide-clicker
npm install
npm test                        # smoke test, tanpa menekan tombol
node bin/cli.js --dry-run       # coba dashboard tanpa efek ke keyboard
```

Tidak ada native module. Penekan tombol memakai `osascript` (macOS), PowerShell `keybd_event` (Windows), dan `xdotool` (Linux). Tunnel memakai `cloudflared` dari PATH kalau ada, kalau tidak diunduh otomatis lewat paket npm `cloudflared`.

## Lisensi

MIT © Vincent Oktavian
