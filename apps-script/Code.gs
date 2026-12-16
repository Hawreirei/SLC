/**
 * SLC Upload: jembatan antara website (GitHub Pages) dan Google Drive admin.
 *
 * Cara pakai singkat (lengkapnya di README.md):
 *   1. Buat Google Sheet, buka Extensions > Apps Script, tempel seluruh file ini.
 *   2. Isi CONFIG di bawah.
 *   3. Jalankan fungsi `setup` sekali dari editor (untuk memberi izin).
 *   4. Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 */

var CONFIG = {
  // OAuth Client ID dari Google Cloud Console (sama dengan docs/config.js).
  CLIENT_ID: '45265975568-meg5p35qfpugrme07h2i4l888eml93o2.apps.googleusercontent.com',

  // Alamat website di GitHub Pages (dipakai untuk membuat link QR).
  SITE_URL: 'https://hawreirei.github.io/SLC/',

  // ID folder Google Drive tujuan, diambil dari link:
  // https://drive.google.com/drive/folders/17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F
  // Kosongkan ('') bila ingin folder "SLC Uploads" dibuat otomatis.
  ROOT_FOLDER_ID: '17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F',
  ROOT_FOLDER_NAME: 'SLC Uploads',

  // Batas ukuran per file (MB).
  MAX_FILE_MB: 1024,

  // true = nama file diawali tanggal & jam upload (20261216_093012_nama.jpg).
  // false = nama file persis seperti yang diketik pengguna; bila nama sudah ada
  // di folder yang sama, ditambah (2), (3), dst.
  ADD_DATE_PREFIX: false,

  // Subfolder di dalam folder tujuan. false = semua file langsung di folder tujuan
  // (kelas & pengirim tetap tercatat di tab Log dan di keterangan file).
  USE_CLASS_FOLDER: false, // true → folder per kelas, mis. "Kelas 5A/"
  USE_USER_FOLDER: false   // true → folder per email pengirim di dalamnya
};

var VERSION = '2026-12-16.2';

var SHEET_KELAS = 'Kelas';
var SHEET_LOG = 'Log';
var KELAS_HEADER = ['Kode', 'Nama Kelas', 'Aktif', 'Link QR'];
var LOG_HEADER = ['Waktu', 'Kelas', 'Kode', 'Email', 'Nama', 'Nama File', 'Tipe', 'Ukuran (MB)', 'Link File'];
var DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
var TICKET_TTL_MS = 24 * 60 * 60 * 1000;

var ACTIONS = {
  getClass: actionGetClass_,
  start: actionStart_,
  chunk: actionChunk_,
  status: actionStatus_,
  finish: actionStatus_
};

// ---------------------------------------------------------------------------
// Web app
// ---------------------------------------------------------------------------

function doGet() {
  return json_({ ok: true, service: 'SLC Upload', version: VERSION, configured: isConfigured_() });
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var fn = ACTIONS[req.action];
    if (!fn) throw userError_('Aksi tidak dikenal.');
    out = fn(req) || {};
    out.ok = true;
  } catch (err) {
    if (err && err.userMessage) {
      out = { ok: false, error: err.userMessage, code: err.code };
    } else {
      console.error(err && err.stack ? err.stack : err);
      out = {
        ok: false,
        error: 'Terjadi gangguan di server. Mencoba lagi…',
        code: 'SERVER',
        detail: String((err && err.message) || err)
      };
    }
  }
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Aksi
// ---------------------------------------------------------------------------

function actionGetClass_(req) {
  var cls = findClass_(req.k);
  return { name: cls.name, maxFileMb: CONFIG.MAX_FILE_MB };
}

function actionStart_(req) {
  requireConfigured_();
  var user = verifyUser_(req.idToken);
  var cls = findClass_(req.k);

  var size = Number(req.size);
  var name = sanitizeName_(req.name);
  var mime = String(req.mime || '') || guessMime_(name);
  if (!(size > 0)) throw userError_('File kosong atau tidak terbaca.');
  if (size > CONFIG.MAX_FILE_MB * 1024 * 1024) {
    throw userError_('Ukuran file melebihi batas ' + CONFIG.MAX_FILE_MB + ' MB.');
  }
  if (!/^(image|video)\//i.test(mime)) throw userError_('Hanya foto dan video yang bisa diupload.');

  var limit = DriveApp.getStorageLimit();
  if (limit > 0 && limit - DriveApp.getStorageUsed() < size) {
    throw userError_('Penyimpanan Google Drive admin sudah penuh. Hubungi admin.', 'FULL');
  }

  var folderId = getTargetFolderId_(cls.name, user.email);
  var fileName = CONFIG.ADD_DATE_PREFIX
    ? Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd_HHmmss') + '_' + name
    : uniqueName_(folderId, name);
  var metadata = {
    name: fileName,
    parents: [folderId],
    description: 'Diupload oleh ' + user.name + ' <' + user.email + '> untuk ' + cls.name + ' lewat SLC Upload.'
  };

  var origin = allowedOrigin_(req.origin);
  var session = null;
  if (origin && req.direct !== false) {
    try {
      session = createSession_(metadata, mime, size, origin);
    } catch (err) {
      console.warn('Sesi dengan Origin gagal, pakai mode proxy: ' + err);
    }
  }
  var direct = !!session;
  if (!session) session = createSession_(metadata, mime, size, null);

  var ticket = makeTicket_({
    u: session,
    s: size,
    m: mime,
    n: fileName,
    c: cls.name,
    k: cls.code,
    e: user.email,
    un: user.name,
    exp: Date.now() + TICKET_TTL_MS
  });
  return { ticket: ticket, uploadUrl: direct ? session : null, fileName: fileName };
}

function actionChunk_(req) {
  var t = readTicket_(req.ticket);
  var offset = Number(req.offset);
  var bytes = Utilities.base64Decode(String(req.data || ''));
  if (!(offset >= 0) || bytes.length === 0) throw userError_('Potongan file tidak valid.');
  var end = offset + bytes.length - 1;
  if (end >= t.s) throw userError_('Potongan file melebihi ukuran file.');
  var res = UrlFetchApp.fetch(t.u, {
    method: 'put',
    contentType: 'application/octet-stream',
    payload: bytes,
    headers: { 'Content-Range': 'bytes ' + offset + '-' + end + '/' + t.s },
    muteHttpExceptions: true
  });
  return handleDriveResponse_(t, res);
}

function actionStatus_(req) {
  var t = readTicket_(req.ticket);
  var res = UrlFetchApp.fetch(t.u, {
    method: 'put',
    contentType: 'application/octet-stream',
    payload: '',
    headers: { 'Content-Range': 'bytes */' + t.s },
    muteHttpExceptions: true
  });
  return handleDriveResponse_(t, res);
}

// ---------------------------------------------------------------------------
// Google Drive (resumable upload)
// ---------------------------------------------------------------------------

function createSession_(metadata, mime, size, origin) {
  var headers = {
    Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
    'X-Upload-Content-Type': mime,
    'X-Upload-Content-Length': String(size)
  };
  if (origin) headers.Origin = origin;
  var res = UrlFetchApp.fetch(DRIVE_UPLOAD_URL + '?uploadType=resumable&supportsAllDrives=true&fields=id,name,webViewLink', {
    method: 'post',
    contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify(metadata),
    headers: headers,
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    var text = res.getContentText();
    if (/storageQuotaExceeded/.test(text)) {
      throw userError_('Penyimpanan Google Drive admin sudah penuh. Hubungi admin.', 'FULL');
    }
    if (code === 404 || code === 403) {
      throw userError_('Folder Drive tujuan tidak bisa diakses oleh akun admin. Hubungi admin.', 'SETUP');
    }
    throw new Error('Gagal membuat sesi upload (' + code + '): ' + text.slice(0, 300));
  }
  var location = header_(res, 'Location');
  if (!location) throw new Error('Drive tidak mengembalikan alamat sesi upload.');
  return location;
}

function handleDriveResponse_(t, res) {
  var code = res.getResponseCode();
  if (code === 200 || code === 201) {
    var file = {};
    try {
      file = JSON.parse(res.getContentText() || '{}');
    } catch (e) {}
    var link = file.webViewLink || (file.id ? 'https://drive.google.com/file/d/' + file.id + '/view' : '');
    logUpload_(t, file.id || t.u, file.name || t.n, link);
    return { done: true, offset: t.s, fileId: file.id || null, link: link };
  }
  if (code === 308) {
    var range = header_(res, 'Range');
    var m = range && /bytes=0-(\d+)/.exec(range);
    return { done: false, offset: m ? Number(m[1]) + 1 : 0 };
  }
  if (code === 404 || code === 410) {
    throw userError_('Sesi upload sudah kedaluwarsa. File akan diupload ulang.', 'EXPIRED');
  }
  throw new Error('Drive menolak potongan file (' + code + '): ' + res.getContentText().slice(0, 300));
}

function header_(res, name) {
  var headers = res.getAllHeaders ? res.getAllHeaders() : res.getHeaders();
  var lower = name.toLowerCase();
  for (var key in headers) {
    if (key.toLowerCase() === lower) {
      var v = headers[key];
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return null;
}

function allowedOrigin_(origin) {
  var m = /^https?:\/\/[^\/]+/i.exec(CONFIG.SITE_URL);
  if (!m || !origin) return null;
  return String(origin).toLowerCase() === m[0].toLowerCase() ? m[0] : null;
}

// ---------------------------------------------------------------------------
// Folder
// ---------------------------------------------------------------------------

function getTargetFolderId_(className, email) {
  if (!CONFIG.USE_CLASS_FOLDER && !CONFIG.USE_USER_FOLDER) return getRootFolder_().getId();
  var cache = CacheService.getScriptCache();
  var parts = [CONFIG.USE_CLASS_FOLDER ? className : '', CONFIG.USE_USER_FOLDER ? email : ''];
  var key = 'folder:' + Utilities.base64EncodeWebSafe(parts.join('|'), Utilities.Charset.UTF_8);
  var cached = cache.get(key);
  if (cached) return cached;

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    cached = cache.get(key);
    if (cached) return cached;
    var folder = getRootFolder_();
    if (CONFIG.USE_CLASS_FOLDER) folder = getOrCreateChild_(folder, className);
    if (CONFIG.USE_USER_FOLDER) folder = getOrCreateChild_(folder, email);
    cache.put(key, folder.getId(), 3600);
    return folder.getId();
  } finally {
    lock.releaseLock();
  }
}

/** "foto.jpg" → "foto (2).jpg" bila nama itu sudah dipakai di folder yang sama. */
function uniqueName_(folderId, name) {
  var folder = DriveApp.getFolderById(folderId);
  var dot = name.lastIndexOf('.');
  var base = dot > 0 ? name.slice(0, dot) : name;
  var ext = dot > 0 ? name.slice(dot) : '';
  var candidate = name;
  for (var n = 2; n < 1000 && existsIn_(folder, candidate); n++) candidate = base + ' (' + n + ')' + ext;
  return candidate;
}

function existsIn_(folder, name) {
  var it = folder.getFilesByName(name);
  while (it.hasNext()) {
    if (!it.next().isTrashed()) return true;
  }
  return false;
}

function getRootFolder_() {
  if (CONFIG.ROOT_FOLDER_ID) {
    try {
      var f = DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID);
      if (!f.isTrashed()) return f;
    } catch (e) {}
    throw userError_('Folder Drive tujuan tidak bisa dibuka oleh akun admin. Periksa ROOT_FOLDER_ID.', 'SETUP');
  }
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('ROOT_FOLDER_ID');
  if (id) {
    try {
      var existing = DriveApp.getFolderById(id);
      if (!existing.isTrashed()) return existing;
    } catch (e) {}
  }
  var created = DriveApp.createFolder(CONFIG.ROOT_FOLDER_NAME);
  props.setProperty('ROOT_FOLDER_ID', created.getId());
  return created;
}

function getOrCreateChild_(parent, name) {
  var it = parent.getFoldersByName(name);
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed()) return f;
  }
  return parent.createFolder(name);
}

// ---------------------------------------------------------------------------
// Kelas & log (Google Sheet)
// ---------------------------------------------------------------------------

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  throw userError_('Admin belum menjalankan setup() di Apps Script.', 'SETUP');
}

function loadClasses_() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('classes');
  if (cached) return JSON.parse(cached);
  var sheet = getSpreadsheet_().getSheetByName(SHEET_KELAS);
  if (!sheet) throw userError_('Tab "Kelas" tidak ditemukan di Google Sheet admin.', 'SETUP');
  var rows = sheet.getDataRange().getValues();
  var list = [];
  for (var i = 1; i < rows.length; i++) {
    var code = normalizeCode_(rows[i][0]);
    var name = String(rows[i][1] || '').trim();
    var active = rows[i][2];
    var isActive = active === true || /^(true|ya|yes|1|aktif)$/i.test(String(active).trim());
    if (code && name && isActive) list.push({ code: code, name: name });
  }
  cache.put('classes', JSON.stringify(list), 60);
  return list;
}

function findClass_(code) {
  var c = normalizeCode_(code);
  if (!c) throw userError_('Kode kelas tidak ada. Scan ulang QR kelas.', 'CLASS');
  var list = loadClasses_();
  for (var i = 0; i < list.length; i++) {
    if (list[i].code === c) return list[i];
  }
  throw userError_('QR kelas tidak dikenal atau sudah tidak aktif.', 'CLASS');
}

function normalizeCode_(code) {
  return String(code || '').trim().toUpperCase();
}

function logUpload_(t, fileKey, fileName, link) {
  var cache = CacheService.getScriptCache();
  var key = 'logged:' + Utilities.base64EncodeWebSafe(String(fileKey)).slice(0, 200);
  if (cache.get(key)) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (cache.get(key)) return;
    var sheet = getSpreadsheet_().getSheetByName(SHEET_LOG);
    if (sheet) {
      sheet.appendRow([new Date(), t.c, t.k, t.e, t.un, fileName, t.m, Math.round((t.s / 1048576) * 100) / 100, link]);
    }
    cache.put(key, '1', 21600);
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Login Google
// ---------------------------------------------------------------------------

function verifyUser_(idToken) {
  if (!idToken) throw userError_('Silakan login dengan Google terlebih dahulu.', 'AUTH');
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), {
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw userError_('Sesi login sudah habis. Silakan login ulang.', 'AUTH');
  var info = JSON.parse(res.getContentText());
  if (info.aud !== CONFIG.CLIENT_ID) throw userError_('Login tidak valid untuk aplikasi ini.', 'AUTH');
  if (info.iss !== 'accounts.google.com' && info.iss !== 'https://accounts.google.com') {
    throw userError_('Login tidak valid.', 'AUTH');
  }
  if (String(info.email_verified) !== 'true') throw userError_('Email Google belum terverifikasi.', 'AUTH');
  if (Number(info.exp) * 1000 < Date.now()) throw userError_('Sesi login sudah habis. Silakan login ulang.', 'AUTH');
  var email = String(info.email).toLowerCase();
  return { email: email, name: info.name || email };
}

// ---------------------------------------------------------------------------
// Tiket upload (ditandatangani HMAC supaya tidak bisa dipalsukan)
// ---------------------------------------------------------------------------

function makeTicket_(obj) {
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify(obj), Utilities.Charset.UTF_8);
  return payload + '.' + sign_(payload);
}

function readTicket_(ticket) {
  var parts = String(ticket || '').split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) throw userError_('Data upload tidak valid.', 'EXPIRED');
  var obj = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
  if (!(obj.exp > Date.now())) throw userError_('Sesi upload sudah kedaluwarsa. File akan diupload ulang.', 'EXPIRED');
  return obj;
}

function sign_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, getSecret_()));
}

function getSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('TICKET_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('TICKET_SECRET', s);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Utilitas
// ---------------------------------------------------------------------------

function userError_(message, code) {
  var err = new Error(message);
  err.userMessage = message;
  err.code = code || 'APP';
  return err;
}

function isConfigured_() {
  return CONFIG.CLIENT_ID.indexOf('GANTI_') !== 0;
}

function requireConfigured_() {
  if (!isConfigured_()) throw userError_('Admin belum mengisi CLIENT_ID di Apps Script.', 'SETUP');
}

function sanitizeName_(name) {
  var s = String(name || '')
    .replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim();
  if (!s) s = 'file';
  if (s.length > 120) {
    var dot = s.lastIndexOf('.');
    var ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : '';
    s = s.slice(0, 120 - ext.length) + ext;
  }
  return s;
}

function guessMime_(name) {
  var ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
  var map = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp',
    mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm',
    '3gp': 'video/3gpp', mkv: 'video/x-matroska', avi: 'video/x-msvideo'
  };
  return (ext && map[ext.toLowerCase()]) || '';
}

function randomCode_(prefix) {
  var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var s = '';
  for (var i = 0; i < 6; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  var p = String(prefix || '')
    .replace(/^kelas\s*/i, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
  return p ? p + '-' + s : s;
}

// ---------------------------------------------------------------------------
// Fungsi untuk admin (dijalankan dari editor atau menu Sheet)
// ---------------------------------------------------------------------------

/** Jalankan SEKALI dari editor Apps Script: menyiapkan tab Kelas & Log. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Buka Apps Script lewat menu Extensions > Apps Script di Google Sheet, lalu jalankan setup lagi.');
  }
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());

  var kelas = ss.getSheetByName(SHEET_KELAS) || ss.insertSheet(SHEET_KELAS);
  if (kelas.getLastRow() === 0) {
    kelas.appendRow(KELAS_HEADER);
    kelas.appendRow(['', 'Kelas 5A', true, '']);
    kelas.setFrozenRows(1);
    kelas.getRange(1, 1, 1, KELAS_HEADER.length).setFontWeight('bold');
    kelas.getRange('C2:C200').insertCheckboxes();
  }
  var log = ss.getSheetByName(SHEET_LOG) || ss.insertSheet(SHEET_LOG);
  if (log.getLastRow() === 0) {
    log.appendRow(LOG_HEADER);
    log.setFrozenRows(1);
    log.getRange(1, 1, 1, LOG_HEADER.length).setFontWeight('bold');
  }
  getSecret_();
  var root = getRootFolder_();
  fillCodes();
  Logger.log('Setup selesai. Folder tujuan: ' + root.getName() + ' (' + root.getUrl() + ')');
}

/** Mengisi kode acak & link QR untuk baris kelas yang kodenya masih kosong. */
function fillCodes() {
  var sheet = getSpreadsheet_().getSheetByName(SHEET_KELAS);
  var rows = sheet.getDataRange().getValues();
  var base = CONFIG.SITE_URL.replace(/\/?$/, '/');
  for (var i = 1; i < rows.length; i++) {
    var name = String(rows[i][1] || '').trim();
    if (!name) continue;
    var code = normalizeCode_(rows[i][0]);
    if (!code) {
      code = randomCode_(name);
      sheet.getRange(i + 1, 1).setValue(code);
    }
    if (rows[i][2] === '' || rows[i][2] === null) sheet.getRange(i + 1, 3).setValue(true);
    sheet.getRange(i + 1, 4).setValue(base + '?k=' + encodeURIComponent(code));
  }
  CacheService.getScriptCache().remove('classes');
}

/** Menampilkan sisa penyimpanan Drive admin. */
function showStorage() {
  var used = DriveApp.getStorageUsed() / 1073741824;
  var limit = DriveApp.getStorageLimit() / 1073741824;
  var msg = 'Terpakai ' + used.toFixed(2) + ' GB dari ' + (limit > 0 ? limit.toFixed(0) + ' GB' : 'tak terbatas') + '.';
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    Logger.log(msg);
  }
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('SLC Upload')
    .addItem('Isi kode & link QR', 'fillCodes')
    .addItem('Cek penyimpanan Drive', 'showStorage')
    .addToUi();
}
