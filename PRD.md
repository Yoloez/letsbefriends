# PRD: Chat Acak 1 lawan 1

## 0. Instruksi untuk AI agent

- Kerjakan **satu fase per giliran**. Setelah semua checklist fase lulus, berhenti dan minta persetujuan.
- TypeScript strict, dependensi seminimal mungkin.
- Cek dokumentasi Cloudflare terbaru sebelum menulis konfigurasi.
- Jangan mengaktifkan layanan berbayar tanpa persetujuan.
- Jangan mencatat isi pesan, kunci, atau IP mentah ke log.
- Jika ada yang ambigu atau bertentangan, tanyakan dulu.

## 1. Produk

Website chat teks anonim yang memasangkan dua orang acak dari berbagai negara, bisa skip, tanpa akun.

Target:
- JavaScript halaman utama < 30 KB gzip (di luar Turnstile)
- Pesan terkirim < 500 ms pada koneksi normal
- Hosting Rp0 selama dalam kuota gratis
- Teks chat terenkripsi end-to-end (E2EE)
- Tampilan mobile-first, bahasa antarmuka Indonesia dan Inggris

Di luar cakupan fase 1-3: akun, riwayat chat, gambar, suara, video, aplikasi mobile.

## 2. Tech stack

| Bagian | Pilihan |
|---|---|
| Frontend | Vite + TypeScript + CSS biasa (tanpa framework) |
| Hosting statis | Cloudflare Workers Static Assets |
| Backend | Cloudflare Workers |
| Real-time | Durable Objects (SQLite) + WebSocket Hibernation API |
| Database | Cloudflare D1 |
| Enkripsi | Web Crypto API |
| Anti-bot | Cloudflare Turnstile |
| Test | Vitest, `@cloudflare/vitest-pool-workers` |

Jangan pakai Socket.IO, Redis, atau VPS.

Kuota gratis (dicek Desember 2026, verifikasi ulang): 100.000 request/hari, 13.000 GB-s durasi Durable Objects/hari, 100.000 baris ditulis/hari. 20 pesan WebSocket masuk dihitung 1 request. Jika habis, layanan error sampai 00.00 UTC.

## 3. Struktur dan konfigurasi

```
src/client/   index.html main.ts ws.ts crypto.ts ui.ts style.css
src/worker/   index.ts chat-hub.ts moderation.ts
src/shared/   protocol.ts
migrations/   0001_init.sql
test/
wrangler.jsonc
```

```jsonc
{
  "name": "chat-acak",
  "main": "src/worker/index.ts",
  "compatibility_date": "2026-12-01",
  "assets": { "directory": "./dist", "binding": "ASSETS" },
  "durable_objects": {
    "bindings": [{ "name": "HUB", "class_name": "ChatHub" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["ChatHub"] }],
  "d1_databases": [
    { "binding": "DB", "database_name": "chat-db", "database_id": "ISI_ID" }
  ],
  "triggers": { "crons": ["0 0 * * *"] }
}
```

Secrets: `IP_HASH_SECRET`, `TURNSTILE_SECRET`, `ADMIN_TOKEN`.

## 4. Arsitektur

- `GET /ws?token=<turnstile>`: Worker memeriksa Origin, Turnstile, dan ban, lalu meneruskan ke satu instance `ChatHub`.
- Status koneksi disimpan dengan `serializeAttachment`: `{ id, ipHash, country, state, partnerId, blocked, recentPartners, rate }`.
- `state`: `idle | waiting | matched`.
- Antrean dibangun ulang dari attachment setelah hibernasi, jangan hanya mengandalkan memori.
- Pesan chat tidak pernah disimpan.
- `country` berasal dari `request.cf.country`, bukan dari klien.

## 5. Protokol WebSocket (JSON)

```ts
type ClientMsg =
  | { type: "find" | "skip" | "block" }
  | { type: "key"; publicKey: string }
  | { type: "msg"; iv: string; ciphertext: string }
  | { type: "typing"; active: boolean }
  | { type: "report";
      reason: "harassment" | "sexual" | "underage" | "spam" | "other";
      evidence?: { from: "me" | "partner"; text: string }[] };

type ServerMsg =
  | { type: "waiting" | "partner_left" }
  | { type: "matched"; country: string | null }
  | { type: "key"; publicKey: string }
  | { type: "msg"; iv: string; ciphertext: string }
  | { type: "typing"; active: boolean }
  | { type: "online"; count: number }
  | { type: "error"; code: "rate_limit" | "banned" | "bad_request" };
```

Server memvalidasi skema dan `state` untuk setiap paket. Ukuran paket maksimal 8 KB, kecuali `report` maksimal 32 KB.

## 6. E2EE

1. Setiap `matched`, kedua klien membuat kunci ECDH P-256 baru (private key non-extractable) dan mengirim `key`.
2. Turunkan kunci AES-GCM 256-bit dengan HKDF-SHA-256.
3. Setiap pesan memakai IV acak 12 byte.
4. Input chat nonaktif sampai kunci siap.
5. Buang kunci saat skip atau terputus.
6. Render pesan hanya dengan `textContent`.

Tulis di halaman privasi: server yang berniat buruk atau diretas bisa menukar public key (man-in-the-middle), metadata (IP, negara, waktu, ukuran) tetap terlihat server, dan lawan bicara bisa menyalin chat.

## 7. Database

```sql
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_hash TEXT NOT NULL,
  target_hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_reports_target ON reports(target_hash, created_at);

CREATE TABLE bans (
  ip_hash TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  strike_count INTEGER NOT NULL DEFAULT 1
);
```

IP disimpan hanya sebagai HMAC-SHA-256. Cron menghapus laporan berumur > 30 hari.

## 8. Fase dan kriteria penerimaan

### Fase 1: chat dan skip
- [ ] Halaman awal: tombol Mulai, persetujuan aturan, konfirmasi usia 18+
- [ ] Dua pengguna menunggu langsung dipasangkan, hindari 3 pasangan terakhir
- [ ] Skip (tombol atau Esc): penekan masuk antrean lagi, lawan mendapat tombol Cari lagi
- [ ] Menutup tab membubarkan pasangan
- [ ] Indikator mengetik dan status koneksi, reconnect otomatis
- [ ] E2EE sesuai bagian 6; frame WebSocket tidak memuat teks terbaca
- [ ] Koneksi tetap benar setelah hibernasi

### Fase 2: report, ban, rate limit
- [ ] Report memutus chat; bukti (maks. 20 pesan) hanya dikirim jika pelapor setuju
- [ ] 3 pelapor berbeda dalam 24 jam = ban 24 jam; pelanggaran berulang = 7 hari
- [ ] Block mencegah dipasangkan lagi selama sesi
- [ ] Di server: 5 pesan/5 detik, 1 skip/2 detik; klien membatasi 1.000 karakter
- [ ] Turnstile diverifikasi di server
- [ ] `GET /api/admin/reports` dan `DELETE /api/admin/bans/:ipHash` dengan Bearer `ADMIN_TOKEN`
- [ ] Filter link dan kata kasar di browser penerima
- [ ] Halaman aturan, privasi, dan kontak aduan

### Fase 3: negara dan jumlah online
- [ ] Bendera dan nama negara lawan, ikon globe jika tidak diketahui
- [ ] Jumlah online diperbarui paling sering tiap 10 detik tanpa menghalangi hibernasi

### Fase 4: tambahan (rencanakan ulang sebelum dikerjakan)
- [ ] GIF dan game lewat kanal terenkripsi yang sama
- [ ] Terjemahan hanya di perangkat, jika browser mendukung
- [ ] Video WebRTC: cek biaya TURN dan rancang moderasi dulu

## 9. Definition of done

- Semua test lulus, termasuk rate limit dan ban terhadap klien yang dimodifikasi
- `wrangler deploy` berhasil
- README menjelaskan setup lokal, migrasi D1, secrets, dan deploy

## 10. Catatan sebelum rilis publik

- Centang 18+ tidak memverifikasi usia. Prioritaskan laporan dugaan anak di bawah umur.
- Ban IP bisa diakali VPN dan bisa mengenai pengguna lain di jaringan yang sama.
- Bukti laporan bisa dipalsukan.
- Cek kewajiban pendaftaran PSE di Komdigi.
