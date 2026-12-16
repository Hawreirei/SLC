// Pengaturan website SLC Upload. Kedua nilai ini BUKAN rahasia, aman disimpan di GitHub.
window.SLC_CONFIG = {
  // OAuth Client ID dari Google Cloud Console (sama dengan CONFIG.CLIENT_ID di Code.gs).
  CLIENT_ID: '45265975568-meg5p35qfpugrme07h2i4l888eml93o2.apps.googleusercontent.com',

  // URL Web app dari Apps Script (Deploy > Manage deployments), berakhiran /exec.
  SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbzkZmyKDJ88Igq4OGP8luIIVScLNO4TvD5F2kx4TQGIMoF2nR6yRdrFl0YHcDmx9Rdl/exec',

  // Coba kirim file langsung ke Google Drive (lebih cepat). Jika browser menolak,
  // otomatis pindah ke jalur lewat Apps Script.
  DIRECT_UPLOAD: true,

  // Kompres foto sebelum upload (hemat kuota Drive). Pengguna tetap bisa mematikannya.
  COMPRESS_PHOTOS: true,
  PHOTO_MAX_PX: 2560,   // sisi terpanjang foto setelah dikompres
  PHOTO_QUALITY: 0.85,  // kualitas JPEG (0–1)

  // Kamera di dalam halaman (hasil tidak tersimpan di galeri HP).
  MAX_VIDEO_SEC: 300,        // batas durasi rekam per video (detik)
  VIDEO_BITRATE: 2500000     // ± 19 MB per menit; turunkan untuk menghemat kuota
};
