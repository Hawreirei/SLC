// Pengaturan website SLC Upload. Kedua nilai ini BUKAN rahasia, aman disimpan di GitHub.
window.SLC_CONFIG = {
  // OAuth Client ID dari Google Cloud Console (sama dengan CONFIG.CLIENT_ID di Code.gs).
  CLIENT_ID: 'GANTI_DENGAN_CLIENT_ID.apps.googleusercontent.com',

  // URL Web app dari Apps Script (Deploy > Manage deployments), berakhiran /exec.
  SCRIPT_URL: 'https://script.google.com/macros/s/GANTI_DENGAN_ID_DEPLOYMENT/exec',

  // Coba kirim file langsung ke Google Drive (lebih cepat). Jika browser menolak,
  // otomatis pindah ke jalur lewat Apps Script.
  DIRECT_UPLOAD: true
};
