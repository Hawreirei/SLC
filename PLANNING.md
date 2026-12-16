# Planning: Scan Barcode Kelas → Upload Foto/Video ke Google Drive

Status: **v2 (diperbarui: file langsung di folder utama, tanpa subfolder & tanpa awalan tanggal), Tahap 1 & 2 selesai, setup produksi selesai, upload pertama berhasil (16 Des 2026)** (lihat README.md untuk panduan setup)

## 1. Keputusan yang Sudah Disepakati

| Hal | Keputusan |
|---|---|
| Tempat sistem | **GitHub**: kode di repo ini, website di **GitHub Pages** (gratis, tanpa server sewa) |
| Barcode mewakili | **Kelas**. Satu QR untuk satu kelas |
| Yang scan | Pengguna, dengan **HP masing-masing** |
| Akun admin | **Gmail biasa** (bukan Workspace) |
| Yang boleh upload | **Siapa saja yang bisa scan QR**, asal login Gmail |
| Drive tujuan | **Folder Drive admin** `17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F`. File semua murid terkumpul di satu tempat |

## 2. Alur Pengguna

```
QR Kelas 5A ditempel di kelas / dibagikan
        │  scan dengan kamera HP
        ▼
https://hawreirei.github.io/SLC/?k=5A-X7Q2      (GitHub Pages)
        │
        ▼
Halaman "Upload ke Kelas 5A"  →  [Masuk dengan Google]   (cukup sekali, tersimpan di HP)
        │
        ▼
[📷 Ambil Foto] [🎥 Rekam Video] [🖼️ Pilih dari Galeri]   (bisa banyak file)
        │
        ▼
Progress bar per file  →  "✅ 4 file tersimpan ke Kelas 5A"
```

Struktur di Google Drive admin:
```
SLC Uploads/
 ├── Kelas 5A/
 │    ├── budi@gmail.com/
 │    │    ├── 20261216_093012_IMG_1234.jpg
 │    │    └── 20261216_093540_VID_0007.mp4
 │    └── siti@gmail.com/ ...
 └── Kelas 6B/ ...
```

## 3. Arsitektur "GitHub Saja"

GitHub Pages hanya bisa menyimpan **file statis** (HTML/JS). File statis tidak bisa menyimpan "kunci" Drive admin dengan aman, karena semua orang bisa membuka kodenya. Karena itu perlu satu **jembatan kecil** yang berjalan di akun Google admin sendiri:

> **Google Apps Script**: gratis, tanpa server, tanpa kartu kredit. Script ini berjalan atas nama admin, jadi bisa menulis ke Drive admin tanpa kunci apa pun keluar ke HP pengguna. **Kodenya tetap disimpan di repo GitHub ini.** Yang dilakukan di Google hanya copy-paste dan klik "Deploy" sekali.

```
 HP Pengguna                         GitHub Pages              Apps Script (akun admin)        Google Drive admin
 ───────────                         ────────────              ────────────────────────        ──────────────────
 buka link QR ─────────────────────▶ index.html + app.js
 login Google (email & nama saja) ──▶ dapat ID token
 pilih file
   │  1. "mulai upload" (token, kode kelas, nama file, ukuran) ─▶ cek token & kode kelas
   │                                                              buat folder kelas/email ───▶ folder
   │                                                              buat sesi resumable ───────▶ sesi upload
   │  2. kirim file per potongan (chunk 8 MB) ──────────────────▶ teruskan ke Drive ─────────▶ file tersimpan
   │  3. "selesai" ─────────────────────────────────────────────▶ catat ke Sheet log
   ▼
 ✅ berhasil
```

### Komponen

| Komponen | Isi | Disimpan di |
|---|---|---|
| `docs/index.html`, `docs/app.js`, `docs/style.css` | Halaman upload (mobile-first) | GitHub, tampil di GitHub Pages |
| `docs/qr.html` | Generator QR siap cetak untuk tiap kelas | GitHub Pages |
| `apps-script/Code.gs` | Jembatan: cek login, cek kelas, buat folder, teruskan upload, tulis log | Kode di GitHub, dijalankan di Apps Script |
| Google Sheet **"SLC Admin"** | Tab `Kelas` (daftar kelas & kode) dan tab `Log` (riwayat upload) | Drive admin |
| `docs/config.js` | Client ID Google dan URL Apps Script (keduanya **bukan rahasia**) | GitHub |
| `README.md` | Panduan setup langkah demi langkah | GitHub |

### Admin Cukup Pakai Google Sheet (tanpa dashboard)
Tab **`Kelas`**:
| kode | nama_kelas | aktif |
|---|---|---|
| 5A-X7Q2 | Kelas 5A | TRUE |
| 6B-M3KD | Kelas 6B | TRUE |

- Menambah kelas cukup dengan menambah baris. Folder Drive dibuat otomatis saat upload pertama.
- Untuk mematikan QR lama, ubah `aktif` menjadi FALSE.
- Kode memakai akhiran acak supaya link tidak bisa ditebak orang luar.

Tab **`Log`** terisi otomatis: waktu, kelas, email, nama, nama file, ukuran, link Drive.

## 4. Login Gmail
- Memakai **Google Identity Services** (tombol "Sign in with Google").
- Izin yang diminta hanya **email & nama**, tanpa akses ke Drive pengguna. Layar izin bersih dan **tidak perlu verifikasi Google**.
- Apps Script memverifikasi token login di setiap permintaan, jadi email pengirim tidak bisa dipalsukan.
- Perlu **OAuth Client ID** gratis dari Google Cloud Console, dengan origin `https://hawreirei.github.io`.

## 5. Upload Video Besar
- File dipotong menjadi potongan **8 MB** dan dikirim berurutan. Video 500 MB tetap bisa dikirim.
- Kalau sinyal putus, potongan yang gagal diulang otomatis dan upload lanjut dari posisi terakhir.
- **Spike di awal:** coba kirim potongan **langsung ke Drive**. Kalau berhasil, upload lebih cepat dan beban Apps Script lebih ringan. Kalau terblokir CORS, jalur cadangannya potongan diteruskan lewat Apps Script (sudah pasti jalan).

## 6. Tahapan Kerja

**Tahap 0: Setup (dikerjakan admin dengan panduan README, ± 30 menit)**
- [x] Buat Google Sheet "SLC Admin" dan tempel `Code.gs` ke Apps Script, lalu Deploy sebagai *Web app* (Execute as: **Me**, Access: **Anyone**)
- [x] Buat OAuth Client ID di Google Cloud Console
- [x] Isi `docs/config.js`, lalu aktifkan GitHub Pages dari folder `/docs`

**Tahap 1: MVP (± 2 hari coding)**
- [x] Halaman upload: baca kode kelas dari link, tampilkan nama kelas, tombol login
- [x] Pilih/ambil foto & video (multi-file), upload ber-chunk dengan progress bar
- [x] Apps Script: `getClass`, `startUpload`, `uploadChunk`, `finishUpload`, verifikasi token, folder otomatis, log ke Sheet
- [x] Generator QR siap cetak (`qr.html`)

**Tahap 2: Penyempurnaan (± 1–2 hari)**
- [x] Retry otomatis dan lanjut upload setelah sinyal putus
- [x] Peringatan jika dibuka dari browser dalam aplikasi (WA/IG). Login Google diblokir di sana, jadi tampilkan tombol "Buka di Chrome/Safari"
- [x] Batas ukuran per file, hanya menerima gambar/video
- [x] Opsi kompres foto sebelum upload (hemat kuota)
- [x] PWA: bisa "Tambahkan ke Layar Utama"

**Tahap 3: Uji coba (± 1 hari)**
- [ ] Android (Chrome) dan iPhone (Safari), video besar lewat data seluler
- [ ] Uji kelas nonaktif, kode salah, login dibatalkan, beberapa murid upload bersamaan

## 7. Batasan & Risiko

| Risiko | Mitigasi |
|---|---|
| **Repo ini masih private.** GitHub Pages gratis hanya untuk repo **public** (private butuh GitHub Pro) | Jadikan repo public. Aman, karena tidak ada rahasia di kode (Client ID & URL Apps Script memang publik) |
| **Kuota Drive gratis 15 GB** cepat habis oleh video | Pantau kuota, opsi kompres foto, upgrade Google One bila perlu |
| Batas Apps Script akun Gmail biasa (± 30 proses bersamaan, 20.000 request/hari) | Cukup untuk skala kelas. Jika banyak murid upload serentak, permintaan yang ditolak dicoba ulang otomatis |
| Upload lewat Apps Script lebih lambat daripada langsung ke Drive | Spike upload langsung (bagian 5) |
| Siapa pun yang memegang link/QR bisa upload | Sesuai keputusan. Setiap file tercatat emailnya, dan QR bisa dimatikan dari Sheet |

## 8. Yang Perlu Disiapkan Admin
1. Akun Gmail admin, yang Drive-nya menjadi tempat penyimpanan
2. Izin menjadikan repo **Hawreirei/SLC public** (atau punya GitHub Pro)
3. Daftar kelas yang akan dibuatkan QR

---

### Langkah Berikutnya
Setelah disetujui, saya mulai **Tahap 1**: menulis halaman upload, Apps Script, generator QR, dan README panduan setup, lalu push ke branch ini.
