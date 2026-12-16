# Chat Acak

Website chat teks anonim 1 lawan 1 tanpa akun, terenkripsi end-to-end (E2EE) menggunakan Web Crypto API, dan berjalan di Cloudflare Workers Free Tier (Workers Static Assets + Durable Objects SQLite WebSocket Hibernation + D1 + Turnstile).

## Fitur Utama

- **Anonim & Tanpa Akun**: persetujuan aturan komunitas dan konfirmasi usia 18+ sebelum mulai.
- **Matchmaking & Skip**: pasangan acak 1 lawan 1 (menghindari 3 pasangan terakhir), skip lewat tombol atau `Esc`, indikator mengetik, status koneksi, dan reconnect otomatis.
- **Enkripsi End-to-End (E2EE)**: ECDH P-256 (*private key* non-extractable) + HKDF-SHA-256 + AES-GCM 256-bit dengan IV acak 12 byte per pesan; pesan tidak pernah disimpan server dan dirender hanya dengan `textContent`.
- **Moderasi & Anti-Abuse**:
  - Blokir lawan bicara selama sesi (`block`).
  - Laporan (`report`) yang langsung memutus obrolan; bukti (maks. 20 pesan) opsional dan hanya dikirim jika pelapor setuju.
  - Ban otomatis: 3 pelapor berbeda dalam 24 jam = ban 24 jam; pelanggaran berulang = ban 7 hari.
  - Cron harian (`0 0 * * *`) menghapus laporan berumur > 30 hari.
  - Rate limit server: 5 pesan / 5 detik, 1 skip / 2 detik; batas klien 1.000 karakter.
  - Verifikasi Cloudflare Turnstile di server.
  - Filter link dan kata kasar di browser penerima.
- **Negara & Jumlah Online**: bendera + nama negara lawan dari `request.cf.country` (ikon globe jika tidak diketahui) dan penghitung online yang di-throttle paling sering tiap 10 detik tanpa menghalangi hibernasi Durable Objects.
- **GIF/Reaksi Animasi & Mini-Game E2EE**: 8 reaksi animasi bawaan (tanpa API pihak ketiga / nol kebocoran IP) serta mini-game **Tic-Tac-Toe** dan **Batu-Gunting-Kertas (Suit)** dengan skema *commit-reveal* SHA-256 yang dikirim lewat kanal E2EE yang sama.
- **Bilingual Mobile-First**: antarmuka Bahasa Indonesia dan Inggris (`ID | EN`), lengkap dengan halaman Aturan, Privasi, dan Kontak Aduan.

## Struktur Proyek

```text
src/client/     index.html main.ts ws.ts crypto.ts ui.ts style.css
src/worker/     index.ts chat-hub.ts moderation.ts
src/shared/     protocol.ts
migrations/     0001_init.sql
test/           protocol.test.ts moderation.test.ts crypto.test.ts chat-hub.test.ts phase2.test.ts phase3.test.ts
wrangler.jsonc
```

## Prasyarat

- Node.js 22+
- Akun Cloudflare (kuota gratis mendukung Workers, Workers Static Assets, Durable Objects SQLite, D1, dan Turnstile).

## Setup Lokal

1. Pasang dependensi:

```bash
npm install
```

2. Jalankan migrasi D1 lokal:

```bash
npx wrangler d1 migrations apply chat-db --local
```

3. (Opsional) Buat file `.dev.vars` di root proyek untuk menguji secrets secara lokal (file ini sudah diabaikan oleh `.gitignore`):

```env
IP_HASH_SECRET=ganti-dengan-string-acak-minimal-32-karakter
ADMIN_TOKEN=ganti-dengan-token-admin-rahasia
# Opsional: gunakan dummy key Turnstile jika ingin menguji widget Turnstile secara lokal
# TURNSTILE_SECRET=1x0000000000000000000000000000000AA
# TURNSTILE_SITE_KEY=1x00000000000000000000AA
# CONTACT_EMAIL=abuse@domain-anda.com
```

4. Jalankan server pengembangan (build client + `wrangler dev`):

```bash
npm run dev
```

Aplikasi tersedia di `http://127.0.0.1:8787`. Buka dua tab browser untuk menguji chat 1 lawan 1 secara lokal.

## Pengujian & Build

```bash
# Typecheck strict (client, worker, test) + Vite production build
npm run build

# Jalankan seluruh test suite di runtime Cloudflare workerd
npm test
```

## Setup Produksi & Deploy

### 1. Login Wrangler & Buat Database D1

```bash
npx wrangler login
npx wrangler d1 create chat-db
```

Salin `database_id` yang dihasilkan dan ganti `"ISI_ID"` pada `wrangler.jsonc`:

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "chat-db",
    "database_id": "<PASTE_DATABASE_ID_ANDA>"
  }
]
```

### 2. Terapkan Migrasi D1 ke Produksi

```bash
npx wrangler d1 migrations apply chat-db --remote
```

### 3. Konfigurasi Secrets

Set ketiga secret wajib di Cloudflare Workers:

```bash
npx wrangler secret put IP_HASH_SECRET
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put ADMIN_TOKEN
```

Untuk menampilkan widget Turnstile di halaman awal dan email aduan di halaman kontak, tambahkan variabel publik berikut pada bagian `"vars"` di `wrangler.jsonc` (bukan secret):

```jsonc
"vars": {
  "TURNSTILE_SITE_KEY": "<TURNSTILE_SITE_KEY_ANDA>",
  "CONTACT_EMAIL": "abuse@domain-anda.com"
}
```

### 4. Deploy ke Cloudflare Workers

```bash
npm run build
npx wrangler deploy
```

> **Catatan `compatibility_date`**: Jika Anda menjalankan Node `>= 22.19.0` dengan Wrangler terbaru, Anda dapat menaikkan `compatibility_date` di `wrangler.jsonc` sesuai tanggal rilis terbaru Cloudflare.

## Admin API

Semua endpoint admin memerlukan header `Authorization: Bearer <ADMIN_TOKEN>`.

- **Lihat daftar laporan** (laporan `underage` otomatis diprioritaskan paling atas):

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  "https://<domain-anda>/api/admin/reports?limit=50&offset=0"
```

Parameter opsional: `reason` (`harassment` | `sexual` | `underage` | `spam` | `other`), `limit` (1–100), `offset`.

- **Hapus ban berdasarkan `ipHash`**:

```bash
curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" \
  "https://<domain-anda>/api/admin/bans/<64-hex-ip-hash>"
```

## Catatan Privasi & Sebelum Rilis Publik

- **Keterbatasan E2EE**: server yang berniat buruk atau diretas dapat menukar public key (*man-in-the-middle*), metadata koneksi (IP, negara, waktu, ukuran paket) tetap terlihat oleh server, dan lawan bicara tetap dapat menyalin atau mengambil tangkapan layar percakapan.
- Centang konfirmasi 18+ tidak memverifikasi usia secara hukum; prioritaskan peninjauan laporan dugaan anak di bawah umur (`reason=underage`).
- Ban berbasis hash IP dapat dihindari melalui VPN dan dapat berdampak pada pengguna lain di jaringan/Wi-Fi yang sama.
- Pastikan memeriksa kewajiban pendaftaran PSE di Komdigi sebelum rilis publik di Indonesia.
