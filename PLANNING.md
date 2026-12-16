# Planning: Scan Barcode → Upload Foto/Video ke Google Drive

Status: **draft, menunggu konfirmasi** (lihat bagian 9, *Pertanyaan Terbuka*)

---

## 1. Tujuan

Sistem sederhana: seseorang **scan barcode/QR code** dengan HP, lalu **login dengan akun Gmail masing-masing**, lalu **memilih atau merekam foto/video**. File **langsung tersimpan ke folder Google Drive** yang terhubung dengan barcode tersebut, tanpa perlu kirim lewat WA atau email.

Hasil yang diharapkan:
- Tidak perlu install aplikasi: cukup kamera HP dan browser.
- Setiap file tercatat: **siapa** yang upload (email), **kapan**, dan **untuk barcode/kegiatan apa**.
- Admin cukup membuka Google Drive untuk melihat semua file yang sudah rapi per folder.

## 2. Alur Pengguna

```
[QR code dicetak / ditempel]
        │  scan dengan kamera HP
        ▼
https://<app>/u/<KODE>                (halaman upload untuk kegiatan tersebut)
        │
        ▼
"Masuk dengan Google"  →  pilih akun Gmail
        │
        ▼
Pilih file dari galeri  /  Ambil foto  /  Rekam video   (bisa banyak sekaligus)
        │
        ▼
Upload + progress bar per file  (otomatis lanjut jika sinyal putus)
        │
        ▼
"✅ 5 file tersimpan"  →  tombol "Upload lagi"
```

Di Google Drive (milik admin):

```
SLC Uploads/
 └── <Nama Kegiatan / Kode>/
      ├── budi@gmail.com/
      │    ├── 20261216_093012_IMG_1234.jpg
      │    └── 20261216_093540_VID_0007.mp4
      └── siti@gmail.com/
           └── ...
```

> Catatan: permintaan awal menyebut "login setelah upload". Di plan ini login dilakukan **sebelum** upload, karena sistem harus tahu siapa pengirimnya sebelum file dikirim ke Drive. Bagi pengguna tetap terasa satu alur: scan, login sekali, lalu upload. Sesi login disimpan, jadi scan berikutnya tidak perlu login ulang.

## 3. Keputusan Arsitektur Utama: File Masuk ke Drive Siapa?

| | **Opsi A: Drive pusat (admin)** ⭐ rekomendasi | Opsi B: Drive masing-masing user |
|---|---|---|
| File tersimpan di | 1 akun Drive admin, rapi per kegiatan/user | Drive pribadi tiap user |
| Admin bisa lihat semua file | ✅ Ya | ❌ Tidak (kecuali user share manual) |
| Login user butuh izin Drive | ❌ Tidak, cukup email/nama | ✅ Ya (izin `drive.file`) |
| Butuh backend | ✅ Ya (kecil, serverless) | Tidak (bisa murni frontend) |
| Kuota penyimpanan | Kuota admin (15 GB gratis, perlu upgrade jika banyak video) | Kuota tiap user |

**Rekomendasi: Opsi A.** Tujuan "semua video/foto langsung tersimpan ke Drive" paling masuk akal jika file terkumpul di satu tempat, sementara login Gmail berfungsi sebagai **identitas pengirim**.

## 4. Arsitektur Teknis (Opsi A)

```
 HP User (browser / PWA)                Backend (serverless)              Google
 ───────────────────────                ────────────────────              ──────
 1. Login Google ─────────────────────────────────────────────────────▶  Google Sign-In
    (scope: email, profile saja)                                         (ID token)
 2. Minta "sesi upload" ──(ID token, kode, nama file, ukuran)──▶  verifikasi token & kode
                                                                  buat folder jika belum ada
                                                                  buat resumable upload ───▶ Drive API
                                                                  (pakai kredensial admin)
                         ◀──────────── upload URL ───────────────
 3. Kirim isi file LANGSUNG ke Google (chunked, bisa resume) ───────────────────────────▶ Drive
 4. Lapor selesai ────────────────────────────────────────────▶  simpan log ke database
```

Poin penting:
- **Isi file tidak lewat backend.** Browser mengirim langsung ke Google Drive lewat *resumable upload URL*, sehingga video besar (ratusan MB) tetap lancar dan backend tetap murah.
- **Token Drive admin tidak pernah sampai ke HP user.** Token disimpan sebagai *secret* di backend.
- User hanya memberi izin dasar (email dan nama), sehingga layar persetujuan Google sederhana dan **tidak perlu verifikasi aplikasi oleh Google**.
- Backend memakai scope `drive.file`: aplikasi hanya bisa mengakses folder/file yang dibuatnya sendiri. Scope ini aman dan termasuk non-sensitif.

### Pilihan Stack

| Komponen | Pilihan | Alasan |
|---|---|---|
| Frontend | HTML + JS (Vite), dijadikan PWA | Ringan, cepat dibuka setelah scan, bisa "Add to Home Screen" |
| Hosting frontend | Netlify | Gratis, HTTPS otomatis (wajib untuk login Google dan kamera) |
| Backend | Supabase Edge Functions | Sudah terhubung, serverless, ada secret storage |
| Database | Supabase Postgres | Simpan data kode/kegiatan dan log upload |
| Login | Google Identity Services (atau Supabase Auth, provider Google) | Login Gmail |
| Penyimpanan | Google Drive API v3 (resumable upload) | Sesuai kebutuhan |
| QR code | Generate di dashboard admin (library `qrcode`) | Bisa dicetak atau di-download PNG |

### Akun Google: Gmail Biasa atau Google Workspace?
- **Gmail biasa (paling mungkin):** admin login sekali di halaman admin untuk menghubungkan Drive-nya. Sistem lalu menyimpan *refresh token*. Aplikasi OAuth harus berstatus **"In production"**, bukan "Testing", karena token mode Testing kedaluwarsa dalam 7 hari.
- **Google Workspace (sekolah/kantor):** bisa memakai *Shared Drive* dan *service account*, tanpa refresh token pribadi.

## 5. Desain Data (Supabase)

**`upload_points`**: satu baris untuk tiap barcode/QR
| kolom | keterangan |
|---|---|
| `id` | uuid |
| `code` | kode unik di QR, misal `K7XQ2M` (acak, tidak mudah ditebak) |
| `name` | nama kegiatan, misal "Lomba 17 Agustus Kelas 5" |
| `drive_folder_id` | folder tujuan di Drive |
| `is_active` | aktif/nonaktif (QR lama bisa dimatikan) |
| `expires_at` | opsional, batas waktu upload |
| `allowed_emails` / `allowed_domain` | opsional, membatasi siapa yang boleh upload |
| `max_file_mb` | batas ukuran per file |

**`uploads`**: log setiap file
| kolom | keterangan |
|---|---|
| `id`, `upload_point_id` | relasi ke kode |
| `user_email`, `user_name` | dari login Google |
| `original_name`, `mime_type`, `size_bytes` | info file |
| `drive_file_id`, `drive_link` | hasil di Drive |
| `status` | `pending` / `done` / `failed` |
| `created_at` | waktu upload |

## 6. Fitur per Tahap

### Tahap 0: Setup (± 0,5 hari)
- [ ] Buat Google Cloud project, aktifkan **Google Drive API**
- [ ] OAuth consent screen (External, status *In production*) dan OAuth Client ID (Web)
- [ ] Siapkan project Supabase (tabel, RLS) dan site Netlify
- [ ] **Spike teknis:** buktikan resumable upload dari browser ke Drive memakai sesi yang dibuat backend (cek CORS). Ini risiko teknis terbesar, jadi dicek paling awal.

### Tahap 1: MVP (± 2–3 hari)
- [ ] Halaman `/u/<kode>`: validasi kode, tombol "Masuk dengan Google"
- [ ] Pilih banyak file (`accept="image/*,video/*"`) dan opsi langsung buka kamera
- [ ] Edge function `create-upload`: verifikasi ID token Google, cek kode aktif, buat folder, buat resumable session
- [ ] Upload chunked dengan progress bar per file
- [ ] Edge function `finish-upload`: tandai selesai, simpan `drive_file_id`
- [ ] Penamaan file otomatis: `YYYYMMDD_HHMMSS_<nama asli>`

### Tahap 2: Dashboard Admin (± 2 hari)
- [ ] Login admin (email tertentu saja) dan tombol "Hubungkan Google Drive"
- [ ] Buat, edit, dan nonaktifkan kode; **generate QR** (PNG atau siap cetak dengan nama kegiatan)
- [ ] Daftar upload per kegiatan: siapa, kapan, ukuran, link ke Drive
- [ ] Export daftar upload ke CSV/Sheets

### Tahap 3: Penyempurnaan (± 2 hari)
- [ ] Resume otomatis jika sinyal putus atau tab tertutup (simpan status di IndexedDB)
- [ ] PWA: bisa di-install, dengan antrean upload
- [ ] Opsional: kompres foto sebelum upload untuk menghemat kuota
- [ ] Batas ukuran, validasi tipe file, rate limit per user
- [ ] Notifikasi ke admin (email harian ringkasan upload), opsional

### Tahap 4: Uji Coba & Rilis (± 1 hari)
- [ ] Uji di Android (Chrome) dan iPhone (Safari), termasuk video > 500 MB lewat jaringan seluler
- [ ] Uji kasus gagal: kode nonaktif, sinyal putus, kuota Drive penuh, login dibatalkan
- [ ] Panduan singkat untuk admin dan contoh poster QR

**Perkiraan total: ± 7–9 hari kerja** untuk versi lengkap. MVP yang sudah bisa dipakai (Tahap 0 dan 1) bisa selesai dalam ± 3 hari.

## 7. Keamanan & Privasi
- Kode QR berupa string acak, dan setiap kode bisa dinonaktifkan atau diberi tanggal kedaluwarsa.
- Wajib login Google: tidak ada upload anonim, dan setiap file tercatat pemiliknya.
- Opsional: batasi upload hanya untuk domain sekolah atau daftar email tertentu.
- Refresh token admin hanya disimpan di secret backend, tidak pernah dikirim ke browser.
- Folder Drive **tidak** dibagikan publik. User tidak bisa melihat file user lain.
- Validasi tipe file (hanya gambar/video) dan ukuran maksimum di backend.
- Jika ada data anak/murid, tampilkan pemberitahuan singkat tentang penggunaan foto/video di halaman upload.

## 8. Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| **Kuota Drive penuh** (video cepat menghabiskan 15 GB) | Upload gagal | Pantau kuota di dashboard, upgrade Google One/Workspace, opsi kompres |
| CORS pada upload langsung ke Drive | Upload dari browser gagal | Dicek di spike Tahap 0; cadangan: upload lewat proxy chunk di backend |
| Refresh token admin dicabut atau kedaluwarsa | Semua upload berhenti | App OAuth status *production*, alert ke admin, tombol "hubungkan ulang" |
| Video sangat besar di jaringan lemah | Upload lama atau gagal | Resumable upload, chunk 8 MB, retry otomatis |
| Browser di dalam aplikasi (misal scan lewat WA/IG) memblokir login Google | User tidak bisa login | Deteksi in-app browser dan tampilkan tombol "Buka di Chrome/Safari" |
| Batas API Google | Upload ditolak sementara | Retry dengan backoff (jarang terjadi untuk skala sekolah/acara) |

## 9. Pertanyaan Terbuka (perlu dijawab sebelum mulai coding)

1. **Drive tujuan:** file dikumpulkan di **satu Drive pusat** (Opsi A) atau masuk ke **Drive masing-masing user** (Opsi B)?
2. **Barcode mewakili apa?** Kegiatan/acara, kelas, lokasi, atau tiap murid/barang? Siapa yang scan: user dengan HP sendiri, atau operator dengan alat scanner di satu perangkat?
3. **Jenis akun admin:** Gmail biasa atau Google Workspace (domain sekolah/kantor)?
4. **Skala:** kira-kira berapa user, berapa file per kegiatan, dan berapa ukuran video maksimum?
5. **Siapa saja yang boleh upload:** semua pemilik akun Gmail, atau hanya email/domain tertentu?
6. **Struktur folder** di Drive: per kegiatan lalu per user (seperti contoh di atas), atau langsung semua dalam satu folder?
7. Perlukah user **melihat atau menghapus** file yang sudah mereka upload?

---

### Langkah Berikutnya
Setelah pertanyaan di atas dijawab:
1. Finalisasi arsitektur (Opsi A/B) dan struktur folder.
2. Kerjakan **Tahap 0** (setup dan spike upload) untuk memastikan jalur teknis aman.
3. Lanjut ke **Tahap 1 (MVP)** agar bisa langsung dicoba dengan satu QR code.
