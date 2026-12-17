# SLC Upload

Scan QR kelas dengan HP, login Gmail, lalu foto/video langsung tersimpan ke Google Drive admin, langsung ke folder Drive admin. Kelas dan pengirim tiap file tercatat di Google Sheet.

```
Folder Drive admin (17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F)
 ├── Upacara Senin 1.jpg
 ├── Upacara Senin 2.jpg
 ├── IMG_1234.jpg
 ├── IMG_1234 (2).jpg        ← nama sama otomatis diberi (2), (3), …
 └── VID_0007.mp4
```

| Bagian | File | Berjalan di |
|---|---|---|
| Halaman upload (untuk murid/orang tua) | `docs/index.html`, `docs/app.js`, `docs/style.css` | GitHub Pages |
| Halaman cetak QR (untuk admin) | `docs/qr.html` | GitHub Pages |
| Pengaturan website | `docs/config.js` | GitHub Pages |
| Aplikasi layar utama (PWA) | `docs/manifest.webmanifest`, `docs/sw.js`, `docs/icons/` | GitHub Pages |
| Jembatan ke Google Drive | `apps-script/Code.gs` | Google Apps Script (akun admin) |
| Daftar kelas & log upload | Google Sheet "SLC Admin" | Google Drive admin |

Rencana lengkap ada di [PLANNING.md](PLANNING.md).

---

## Panduan Setup (± 30 menit, sekali saja)

> Lakukan semua langkah dengan **akun Gmail admin**, yaitu pemilik folder Drive tujuan (atau akun yang punya akses **Editor** ke folder itu). File yang diupload memakai kuota penyimpanan akun ini.

### Langkah 1: Buat OAuth Client ID (untuk tombol "Login dengan Google")

1. Buka <https://console.cloud.google.com/> lalu buat project baru, misalnya **SLC Upload**.
2. Menu **APIs & Services → OAuth consent screen** (atau **Google Auth Platform**):
   - User type: **External**
   - App name: `SLC Upload`, isi email dukungan dan email developer
   - Scopes: **tidak perlu menambah apa pun** (cukup email & profil)
   - Di bagian **Audience / Publishing status**, klik **Publish app** supaya statusnya **In production**. Dengan begitu semua akun Gmail bisa login.
3. Menu **Credentials (Clients) → Create credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized JavaScript origins**: `https://hawreirei.github.io`
   - Klik **Create**, lalu salin **Client ID** (berakhiran `.apps.googleusercontent.com`).

### Langkah 2: Buat Google Sheet + Apps Script

1. Buat Google Sheet baru di akun admin, beri nama **SLC Admin**.
2. Menu **Extensions → Apps Script**. Hapus isi `Code.gs` bawaan, lalu tempel seluruh isi [`apps-script/Code.gs`](apps-script/Code.gs).
3. Di bagian atas file, isi `CONFIG`:
   ```js
   CLIENT_ID: '1234567890-abc...apps.googleusercontent.com',   // dari Langkah 1
   SITE_URL: 'https://hawreirei.github.io/SLC/',
   ROOT_FOLDER_ID: '17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F',          // folder Drive tujuan
   ```
4. Di panel kiri, klik **Services (+)** → pilih **Drive API** → **Add**. Langkah ini mengaktifkan Drive API untuk script.
5. Klik **Save** (ikon disket). Pilih fungsi **`setup`** di toolbar lalu klik **Run**.
   - Google akan meminta izin. Pilih akun admin. Jika muncul *"Google hasn't verified this app"*, klik **Advanced → Go to SLC Upload (unsafe)**. Ini aman karena script tersebut milik Anda sendiri.
   - Setelah selesai, Sheet akan memiliki tab **Kelas** dan **Log**.
6. Klik **Deploy → New deployment**:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Klik **Deploy**, lalu salin **Web app URL** (berakhiran `/exec`).

> Setiap kali `Code.gs` diubah, buka **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**. URL tidak berubah.

### Langkah 3: Isi `docs/config.js` dan aktifkan GitHub Pages

1. Di GitHub, buka file [`docs/config.js`](docs/config.js), klik ✏️, lalu isi:
   ```js
   CLIENT_ID: '1234567890-abc...apps.googleusercontent.com',   // sama dengan Code.gs
   SCRIPT_URL: 'https://script.google.com/macros/s/AKfy.../exec', // dari Langkah 2.6
   ```
   Lalu klik **Commit changes**. Kedua nilai ini **bukan rahasia**.
2. Repo harus **public** agar GitHub Pages gratis: **Settings → General → Danger Zone → Change visibility → Public**.
3. **Settings → Pages**:
   - Source: **Deploy from a branch**
   - Branch: pilih branch yang berisi kode ini, folder **`/docs`** → **Save**
4. Tunggu 1–2 menit. Website aktif di **https://hawreirei.github.io/SLC/**

### Langkah 4: Daftarkan kelas & cetak QR

1. Di Google Sheet, tab **Kelas**, tulis nama kelas di kolom **Nama Kelas** (satu baris per kelas). Kolom Kode boleh dikosongkan.
2. Muat ulang Sheet. Akan muncul menu **SLC Upload → Isi kode & link QR**. Kode acak dan link QR terisi otomatis.
3. Blok kolom **Kode** dan **Nama Kelas**, salin, lalu buka **https://hawreirei.github.io/SLC/qr.html**, tempel, klik **Buat QR → Cetak / Simpan PDF**.
4. Tempel QR di kelas atau bagikan. Selesai! 🎉

---

## Fitur untuk Pengguna

- **Kamera di dalam halaman (Ambil Foto / Rekam Video)**: foto dan video diambil langsung di halaman, **tidak disimpan di galeri HP**, dan hanya ada di memori sampai terkirim ke Drive. Bisa ganti kamera depan/belakang, berpindah FOTO/VIDEO, dan memotret beberapa kali sebelum menekan **Selesai**. Durasi video maksimal 5 menit (`MAX_VIDEO_SEC`), kualitas ± 19 MB per menit (`VIDEO_BITRATE`). Jika browser tidak mendukung atau izin kamera ditolak, tersedia tombol **Pakai kamera bawaan HP**, yang mungkin ikut menyimpan salinan di galeri.
  > **Landscape**: bila rotasi otomatis HP aktif, seluruh tampilan ikut berputar dan tombol kamera pindah ke sisi kanan. Bila rotasi otomatis dimatikan, halaman membaca sensor posisi HP seperti kamera bawaan: ikon ikut berputar, dan foto/video yang diambil saat HP dimiringkan tetap tersimpan landscape. Di iPhone, izinkan akses **Gerakan & Orientasi** saat diminta.
  > Karena foto/video dari kamera belum tersimpan di mana pun, upload dulu sebelum menutup halaman. Halaman akan memperingatkan bila masih ada yang belum terupload.
- **Pilih dari Galeri**: bisa banyak file sekaligus, dengan progress bar per file.
- **Ganti nama sebelum upload**: setelah memilih file, setiap file muncul dengan kolom nama yang bisa diubah. Isian **"Nama untuk semua"** memberi nama berurutan sekaligus (misalnya *Upacara Senin 1, 2, 3…*), dan tombol ✕ menghapus file yang salah pilih. Upload baru berjalan setelah tombol **⬆ Upload** ditekan. Ekstensi file (.jpg/.mp4) tidak bisa diubah, dan karakter terlarang (`/ \ : * ? " < > |`) dibuang otomatis. Di Drive, nama file persis seperti yang diketik. Kalau nama itu sudah ada di folder, otomatis ditambah *(2)*, *(3)*, dan seterusnya, supaya tidak tertimpa atau tertukar.
- **Kompres foto otomatis** (bisa dimatikan pengguna): foto JPG/PNG/WebP di atas 500 KB diperkecil ke sisi terpanjang 2560 px. Biasanya 4–10 MB menjadi ± 1–2 MB, tetap tajam untuk dilihat dan dicetak. Video tidak dikompres.
  > Foto hasil kompres tidak membawa data EXIF (lokasi, tanggal kamera). Jika data itu dibutuhkan, ubah `COMPRESS_PHOTOS: false` di `docs/config.js`.
- **Tahan sinyal putus**: jika internet mati, muncul tanda *"Tidak ada internet"*, lalu upload lanjut sendiri dari posisi terakhir saat tersambung lagi.
- **Cek file sebelum upload**: file selain foto/video dan file yang melebihi batas ukuran langsung ditandai ✕ tanpa membuang kuota internet.
- **Ingat kelas terakhir**: membuka `https://hawreirei.github.io/SLC/` tanpa QR langsung menuju kelas terakhir yang di-scan.
- **Pasang di layar utama**: di Android muncul tombol *📲 Pasang di layar utama*. Di iPhone, buka lewat Safari, lalu ketuk **Bagikan → Tambah ke Layar Utama**.
- **Layar tetap menyala** selama upload (di browser yang mendukung).

Pengaturan di `docs/config.js`:

| Pengaturan | Default | Arti |
|---|---|---|
| `COMPRESS_PHOTOS` | `true` | Kompres foto aktif saat pertama kali dibuka (pengguna bisa mengubah, pilihannya diingat) |
| `PHOTO_MAX_PX` | `2560` | Sisi terpanjang foto setelah kompres |
| `PHOTO_QUALITY` | `0.85` | Kualitas JPEG 0–1 |
| `DIRECT_UPLOAD` | `true` | Coba upload langsung ke Drive (lebih cepat), dengan jalur Apps Script sebagai cadangan |

## Pengelolaan Sehari-hari

| Ingin… | Caranya |
|---|---|
| Menambah kelas | Tambah baris di tab **Kelas**, lalu **SLC Upload → Isi kode & link QR**, lalu cetak QR-nya |
| Mematikan QR kelas | Hilangkan centang di kolom **Aktif** (berlaku ±1 menit) |
| Mengganti QR yang tersebar | Hapus isi kolom **Kode**, jalankan **Isi kode & link QR**, lalu cetak QR baru (QR lama tidak berlaku) |
| Melihat siapa upload apa | Tab **Log** (waktu, kelas, email, nama file, ukuran, link) |
| Cek sisa penyimpanan | **SLC Upload → Cek penyimpanan Drive** |
| Mengubah batas ukuran file | `MAX_FILE_MB` di `Code.gs` (default 1024 MB), lalu deploy versi baru |
| Memisah file per kelas / per pengirim | Di `Code.gs`, ubah `USE_CLASS_FOLDER: true` (folder per kelas) dan/atau `USE_USER_FOLDER: true` (folder per email), lalu deploy versi baru |
| Menambah tanggal & jam di depan nama file | `ADD_DATE_PREFIX: true` di `Code.gs`, lalu deploy versi baru |

## Masalah yang Sering Terjadi

| Gejala | Penyebab & solusi |
|---|---|
| "Admin belum mengisi docs/config.js" | `CLIENT_ID`/`SCRIPT_URL` di `docs/config.js` belum diisi |
| Tombol login tidak muncul / error `origin_mismatch` | Tambahkan `https://hawreirei.github.io` di *Authorized JavaScript origins* (Langkah 1.3) |
| "Balasan server tidak valid…" | Web app belum di-deploy dengan **Who has access: Anyone**, atau URL bukan yang berakhiran `/exec` |
| "Login tidak valid untuk aplikasi ini" | `CLIENT_ID` di `Code.gs` berbeda dengan di `docs/config.js` |
| "Folder Drive tujuan tidak bisa diakses…" | Akun yang men-deploy Apps Script tidak punya akses Editor ke folder `ROOT_FOLDER_ID` |
| "QR kelas tidak dikenal atau sudah tidak aktif" | Kode salah, belum ada di tab Kelas, atau kolom Aktif tidak dicentang |
| Login gagal saat link dibuka dari WhatsApp/Instagram | Halaman menampilkan tombol **Buka di Chrome** / **Salin link**. Buka di Chrome atau Safari |
| "Penyimpanan Google Drive admin sudah penuh" | Kosongkan Drive atau upgrade Google One |

## Cara Kerja Singkat

1. Halaman membaca kode kelas dari link QR (`?k=KODE`) dan menanyakan nama kelas ke Apps Script.
2. Pengguna login dengan Google. Halaman hanya menerima **email & nama**, tanpa akses ke Drive pengguna.
3. Untuk tiap file, Apps Script memverifikasi login, menentukan nama file (ditambah *(2)* bila sudah ada), lalu membuka sesi *resumable upload* di Drive admin.
4. Browser mengirim file per potongan (8 MB langsung ke Drive). Jika browser menolak, potongan 4 MB dikirim lewat Apps Script. Kalau sinyal putus, upload dilanjutkan dari posisi terakhir.
5. Setelah selesai, Apps Script mencatat upload di tab **Log**.

Keamanan: token Drive admin tidak pernah dikirim ke HP pengguna. Setiap sesi upload dilindungi tiket bertanda tangan HMAC, dan email pengirim diambil dari token Google yang diverifikasi server, sehingga tidak bisa dipalsukan.

## Pengujian Lokal (untuk developer)

Uji otomatis menjalankan `Code.gs` dengan tiruan layanan Google, lalu menguji halaman di browser Chromium (Playwright):

```bash
node test/e2e.js
```

Skenario yang diuji: upload langsung ke Drive, fallback saat CORS ditolak, koneksi putus-putus (isi file tetap utuh dan log tidak dobel), internet mati lalu hidup lagi, kompres foto (ukuran & resolusi) dan saat kompres dimatikan, batas ukuran file, file non-foto/video ditolak, kode QR salah/nonaktif, token login palsu, PWA (manifest, service worker, kelas terakhir diingat), dan halaman cetak QR.

Default memakai tampilan Android (Pixel 7). Untuk tampilan iPhone: `DEVICE='iPhone 13' node test/e2e.js`. Ini tetap memakai mesin Chromium, jadi Safari asli perlu dicoba langsung di iPhone.

Untuk mencoba manual: `node test/mock-server.js`, lalu buka link yang tercetak di terminal.
