/*
 * Uji end-to-end: browser sungguhan (Playwright/Chromium) dan server tiruan.
 *   node test/e2e.js
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const { chromium, devices } = require('playwright');
const { start } = require('./mock-server');

const GIS_STUB = `
  window.__fakeToken = function (exp) {
    var claims = { aud: 'test-client.apps.googleusercontent.com', iss: 'accounts.google.com', email: 'Budi.Siswa@gmail.com',
      email_verified: true, name: 'Budi Siswa', picture: '', exp: exp || Math.floor(Date.now() / 1000) + 3600 };
    var b64 = btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\\+/g, '-').replace(/\\//g, '_');
    return 'hdr.' + b64 + '.sig';
  };
  window.google = { accounts: { id: {
    initialize: function (o) { window.__gis = o; },
    renderButton: function (el) {
      var b = document.createElement('button'); b.id = 'fake-google'; b.textContent = 'Sign in with Google';
      b.onclick = function () { window.__gis.callback({ credential: window.__fakeToken() }); };
      el.appendChild(b);
    },
    prompt: function () {}, disableAutoSelect: function () {}
  } } };
  if (window.onGoogleLibraryLoad) window.onGoogleLibraryLoad();
`;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const rand = (n) => crypto.randomBytes(n);

async function scenario(name, serverOpts, fn) {
  const server = await start(Object.assign({ port: 8100, drivePort: 8101 }, serverOpts));
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const context = await browser.newContext(Object.assign({}, devices[serverOpts.device || process.env.DEVICE || 'Pixel 7']));
  await context.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: GIS_STUB }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await fn(page, server);
    assert.deepStrictEqual(errors, [], 'error JavaScript di halaman');
    console.log('✔ ' + name);
  } catch (e) {
    console.error('✘ ' + name);
    await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', 'gagal-' + name.replace(/\W+/g, '_') + '.png') }).catch(() => {});
    throw e;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function loginAndUpload(page, server, files) {
  await page.goto(server.siteOrigin + '/?k=' + server.classCode().toLowerCase());
  await page.getByRole('heading', { name: 'Kelas 5A' }).waitFor();
  await page.click('#fake-google');
  await page.getByText('Budi.Siswa@gmail.com').waitFor();
  await addFiles(page, files);
}

async function addFiles(page, files) {
  await page.setInputFiles('input[multiple]', files);
  if (await page.isVisible('#upload-all')) await page.click('#upload-all');
}

const ROOT_ID = '17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F';

function checkDrive(server, files) {
  // default: semua file langsung di folder utama, tanpa subfolder
  assert.strictEqual(server.drive.folders.size, 1, 'tidak ada subfolder yang dibuat');
  const userFolder = { id: ROOT_ID };
  assert.strictEqual(server.drive.files.length, files.length, 'jumlah file di Drive');
  for (const f of files) {
    const saved = server.drive.files.find((x) => x.name === f.name);
    assert(saved, 'file tersimpan: ' + f.name);
    assert.strictEqual(saved.parent, userFolder.id);
    assert.strictEqual(sha(saved.data), sha(f.buffer), 'isi file utuh: ' + f.name);
    assert.strictEqual(saved.mime, f.mimeType);
  }
  const log = server.sheets.get('Log');
  assert.strictEqual(log.length - 1, files.length, 'jumlah baris log (tanpa duplikat)');
  assert(log.slice(1).every((r) => r[3] === 'budi.siswa@gmail.com' && r[1] === 'Kelas 5A' && /^https:\/\/drive/.test(r[8])));
}

async function makeJpeg(page, w, h) {
  const b64 = await page.evaluate(async ([w, h]) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    let seed = 7;
    for (let i = 0; i < img.data.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      img.data[i] = (x * 255 / w + (seed & 63)) & 255;
      img.data[i + 1] = (y * 255 / h + ((seed >> 6) & 63)) & 255;
      img.data[i + 2] = ((seed >> 12) & 255);
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.97));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, [w, h]);
  return Buffer.from(b64, 'base64');
}

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

const PHOTO = { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: rand(300 * 1024) };
const VIDEO = { name: 'VID_0002.mp4', mimeType: 'video/mp4', buffer: rand(13 * 1024 * 1024 + 12345) };

(async () => {
  await scenario('upload langsung ke Drive (CORS diizinkan)', { cors: true }, async (page, server) => {
    await loginAndUpload(page, server, [PHOTO, VIDEO]);
    await page.getByText('✅ 2 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    checkDrive(server, [PHOTO, VIDEO]);
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'upload-selesai.png') });
  });

  await scenario('CORS ditolak → otomatis lewat Apps Script', { cors: false }, async (page, server) => {
    await loginAndUpload(page, server, [VIDEO, PHOTO]);
    await page.getByText('✅ 2 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    checkDrive(server, [VIDEO, PHOTO]);
  });

  await scenario('koneksi putus-putus (proxy) → lanjut tanpa file rusak', { direct: false, flaky: true }, async (page, server) => {
    await page.addInitScript(() => { window.setTimeout = ((orig) => (fn, ms) => orig(fn, Math.min(ms, 50)))(window.setTimeout); });
    await loginAndUpload(page, server, [VIDEO]);
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    checkDrive(server, [VIDEO]);
  });

  await scenario('koneksi putus-putus (langsung) → lanjut tanpa file rusak', { cors: true, flaky: true }, async (page, server) => {
    await page.addInitScript(() => { window.setTimeout = ((orig) => (fn, ms) => orig(fn, Math.min(ms, 50)))(window.setTimeout); });
    await loginAndUpload(page, server, [VIDEO]);
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    checkDrive(server, [VIDEO]);
  });

  await scenario('foto besar dikompres, video terlalu besar ditolak', { maxFileMb: 5 }, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    const big = await makeJpeg(page, 4032, 3024);
    assert(big.length > 5 * 1024 * 1024, 'foto uji harus > batas 5 MB, ukuran: ' + big.length);
    await page.click('#fake-google');
    await addFiles(page, [{ name: 'FOTO_BESAR.JPG', mimeType: 'image/jpeg', buffer: big }, VIDEO]);
    await page.getByText('Ukuran file melebihi batas 5 MB.').waitFor();
    await page.getByText('1 dari 2 file tersimpan, 1 gagal.').waitFor({ timeout: 60000 });
    assert.strictEqual(server.drive.files.length, 1);
    const saved = server.drive.files[0];
    assert.strictEqual(saved.name, 'FOTO_BESAR.jpg');
    assert.strictEqual(saved.mime, 'image/jpeg');
    assert(saved.data.length < big.length, 'foto lebih kecil setelah kompres');
    const dim = jpegSize(saved.data);
    assert.strictEqual(Math.max(dim.w, dim.h), 2560, 'sisi terpanjang 2560 px: ' + JSON.stringify(dim));
    assert.strictEqual(dim.w, 2560);
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'kompres.png') });
  });

  await scenario('kompres dimatikan → foto asli utuh', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    const big = await makeJpeg(page, 2000, 1500);
    await page.click('#fake-google');
    await page.uncheck('#compress');
    const photo = { name: 'ASLI.jpg', mimeType: 'image/jpeg', buffer: big };
    await addFiles(page, [photo]);
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    checkDrive(server, [photo]);
    await page.reload();
    assert.strictEqual(await page.isChecked('#compress'), false, 'pilihan kompres diingat');
  });

  await scenario('internet mati di tengah upload → lanjut saat online', { direct: false }, async (page, server) => {
    await loginAndUpload(page, server, [VIDEO]);
    await page.locator('.item .state', { hasText: /^[1-9]\d?%$/ }).waitFor({ timeout: 30000 });
    await page.context().setOffline(true);
    await page.getByText('Tidak ada internet.').waitFor();
    await page.getByText('Menunggu internet…').waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.context().setOffline(false);
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    checkDrive(server, [VIDEO]);
  });

  await scenario('PWA: manifest, service worker, kelas terakhir diingat', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.getByRole('heading', { name: 'Kelas 5A' }).waitFor();
    const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
    assert.strictEqual(manifest.display, 'standalone');
    assert(manifest.icons.some((i) => i.sizes === '512x512'));
    for (const icon of manifest.icons) {
      const r = await page.request.get(server.siteOrigin + '/' + icon.src);
      assert.strictEqual(r.status(), 200, icon.src);
    }
    const sw = await page.evaluate(async () => !!(await navigator.serviceWorker.ready).active);
    assert(sw, 'service worker aktif');
    await page.goto(server.siteOrigin + '/');
    await page.getByRole('heading', { name: 'Kelas 5A' }).waitFor();
    assert(page.url().includes('?k=' + server.classCode()), 'URL berisi kode kelas terakhir');
  });

  await scenario('ganti nama sebelum upload (per file, semua sekaligus, hapus)', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.click('#fake-google');
    const third = { name: 'salah_pilih.jpg', mimeType: 'image/jpeg', buffer: rand(2000) };
    await page.setInputFiles('input[multiple]', [PHOTO, VIDEO, third]);
    await page.getByRole('button', { name: '⬆ Upload 3 file' }).waitFor();
    assert.strictEqual(server.drive.files.length, 0, 'belum ada upload sebelum tombol ditekan');
    // hapus file ketiga (paling atas di daftar)
    const before = await page.$$eval('.item.draft .rename input', (els) => els.map((e) => e.value));
    await page.locator('.item.draft').nth(before.indexOf('salah_pilih')).getByRole('button', { name: 'Hapus dari daftar' }).click();
    await page.getByRole('button', { name: '⬆ Upload 2 file' }).waitFor();
    // nama semua sekaligus
    await page.fill('#bulk-name', 'Upacara Senin');
    await page.click('#bulk-apply');
    const names = await page.$$eval('.item.draft .rename input', (els) => els.map((e) => e.value));
    assert.deepStrictEqual(names.sort(), ['Upacara Senin 1', 'Upacara Senin 2']);
    // ganti satu file secara manual (karakter terlarang dibuang, ekstensi diketik ulang diabaikan)
    await page.locator('.item', { has: page.locator('.ext', { hasText: '.jpg' }) }).locator('.rename input').fill('Foto: Juara/1.jpg');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'rename.png') });
    await page.click('#upload-all');
    await page.getByText('✅ 2 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    const saved = server.drive.files.map((f) => f.name.replace(/^\d{8}_\d{6}_/, '')).sort();
    assert.deepStrictEqual(saved, ['Foto Juara1.jpg', 'Upacara Senin 2.mp4']);
    assert.strictEqual(sha(server.drive.files.find((f) => /mp4$/.test(f.name)).data), sha(VIDEO.buffer));
    const log = server.sheets.get('Log').slice(1).map((r) => r[5].replace(/^\d{8}_\d{6}_/, '')).sort();
    assert.deepStrictEqual(log, saved, 'nama baru tercatat di Log');
  });

  await scenario('nama sama di folder yang sama → diberi (2), (3)', {}, async (page, server) => {
    await loginAndUpload(page, server, [PHOTO]);
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    await addFiles(page, [PHOTO]);
    await page.getByText('✅ 2 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    await addFiles(page, [PHOTO]);
    await page.getByText('✅ 3 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    assert.deepStrictEqual(server.drive.files.map((f) => f.name), ['IMG_0001.jpg', 'IMG_0001 (2).jpg', 'IMG_0001 (3).jpg']);
    const out = JSON.parse(server.sandbox.doGet().text);
    assert.strictEqual(out.version, server.sandbox.VERSION);
  });

  await scenario('opsi lama: folder kelas + email + awalan tanggal', { classFolder: true, userFolder: true, datePrefix: true }, async (page, server) => {
    await loginAndUpload(page, server, [PHOTO]);
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    const folders = [...server.drive.folders.values()];
    const cls = folders.find((f) => f.name === 'Kelas 5A' && f.parent === ROOT_ID);
    const usr = folders.find((f) => f.name === 'budi.siswa@gmail.com' && f.parent === cls.id);
    assert(usr, 'folder kelas/email dibuat');
    assert.match(server.drive.files[0].name, /^\d{8}_\d{6}_IMG_0001\.jpg$/);
    assert.strictEqual(server.drive.files[0].parent, usr.id);
  });

  await scenario('kamera di dalam halaman: foto & video langsung ke Drive', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.click('#fake-google');
    await page.click('#open-photo');
    await page.waitForFunction(() => document.getElementById('cam-video').videoWidth > 0);
    await page.click('#cam-shutter');
    await page.locator('#cam-thumb b', { hasText: '1' }).waitFor();
    await page.click('#cam-shutter');
    await page.locator('#cam-thumb b', { hasText: '2' }).waitFor();
    await page.click('#cam [data-mode=video]');
    await page.waitForFunction(() => { const v = document.getElementById('cam-video'); return v.srcObject && v.srcObject.getAudioTracks().length > 0 && v.videoWidth > 0; });
    await page.click('#cam-shutter');
    await page.locator('#cam-timer', { hasText: /^00:0\d \/ 05:00$/ }).waitFor();
    assert(await page.isDisabled('#cam-done'), 'tombol Selesai dikunci saat merekam');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'kamera.png') });
    await page.waitForTimeout(2500);
    await page.click('#cam-shutter');
    await page.locator('#cam-thumb b', { hasText: '3' }).waitFor();
    await page.click('#cam-done');
    await page.locator('#cam').waitFor({ state: 'hidden' });
    assert.strictEqual(await page.evaluate(() => document.getElementById('cam-video').srcObject), null, 'kamera dimatikan');
    await page.getByRole('button', { name: '⬆ Upload 3 file' }).waitFor();
    assert(await page.isVisible('#cam-warn'), 'peringatan file kamera belum tersimpan');
    const names = await page.$$eval('.item.draft .rename input', (els) => els.map((e) => e.value));
    assert.strictEqual(names.filter((n) => /^Foto \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/.test(n)).length, 2, JSON.stringify(names));
    assert.strictEqual(names.filter((n) => /^Video /.test(n)).length, 1, JSON.stringify(names));
    await page.click('#upload-all');
    await page.getByText('✅ 3 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    const photos = server.drive.files.filter((f) => f.mime === 'image/jpeg');
    const videos = server.drive.files.filter((f) => /^video\/(webm|mp4)$/.test(f.mime));
    assert.strictEqual(photos.length, 2);
    assert(photos.every((f) => f.data[0] === 0xff && f.data[1] === 0xd8 && /^Foto .*\.jpg$/.test(f.name)), 'foto JPEG valid: ' + photos.map((f) => f.name + ' ' + f.data.slice(0, 4).toString('hex')).join(', '));
    assert.strictEqual(videos.length, 1);
    assert(videos[0].data.length > 10000 && /^Video .*\.(webm|mp4)$/.test(videos[0].name), 'video terekam: ' + videos[0].name + ' ' + videos[0].data.length);
    assert(server.drive.files.every((f) => f.parent === ROOT_ID));
  });

  const tilt = (page, landscape) => page.evaluate((l) => {
    window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', l ? { alpha: 0, beta: 0, gamma: -90 } : { alpha: 0, beta: 90, gamma: 0 }));
  }, landscape);

  async function videoSize(page, buf, mime) {
    return page.evaluate(async ([b64, type]) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const v = document.createElement('video');
      v.muted = true;
      v.src = URL.createObjectURL(new Blob([bytes], { type }));
      await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = j; });
      return { w: v.videoWidth, h: v.videoHeight };
    }, [buf.toString('base64'), mime]);
  }

  async function shoot(page, n) {
    await page.click('#cam-shutter');
    await page.locator('#cam-thumb b', { hasText: String(n) }).waitFor();
  }

  await scenario('HP dimiringkan, layar terkunci portrait → foto & video jadi landscape', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.click('#fake-google');
    await page.click('#open-photo');
    await page.waitForFunction(() => document.getElementById('cam-video').videoWidth > 0);
    const frame = await page.evaluate(() => { const v = document.getElementById('cam-video'); return { w: v.videoWidth, h: v.videoHeight }; });
    await tilt(page, false);
    await shoot(page, 1);
    await tilt(page, true);
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.getElementById('cam')).getPropertyValue('--rot').trim()), '90deg', 'ikon ikut berputar');
    await shoot(page, 2);
    await page.click('#cam [data-mode=video]');
    await page.waitForFunction(() => { const v = document.getElementById('cam-video'); return v.srcObject && v.srcObject.getAudioTracks().length > 0 && v.videoWidth > 0; });
    await page.click('#cam-shutter');
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'kamera-miring.png') });
    await page.waitForTimeout(2000);
    await page.click('#cam-shutter');
    await page.locator('#cam-thumb b', { hasText: '3' }).waitFor();
    await page.click('#cam-done');
    await page.click('#upload-all');
    await page.getByText('✅ 3 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    const [p1, p2] = server.drive.files.filter((f) => f.mime === 'image/jpeg').map((f) => jpegSize(f.data));
    assert.deepStrictEqual(p2, { w: p1.h, h: p1.w }, 'foto miring diputar: ' + JSON.stringify([p1, p2]));
    const vid = server.drive.files.find((f) => /^video\//.test(f.mime));
    const vs = await videoSize(page, vid.data, vid.mime);
    assert.deepStrictEqual(vs, { w: frame.h, h: frame.w }, 'video miring diputar: ' + JSON.stringify([frame, vs]));
  });

  await scenario('layar ikut berputar (landscape) → tidak diputar dua kali', { device: 'Pixel 7 landscape' }, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.click('#fake-google');
    await page.click('#open-photo');
    await page.waitForFunction(() => document.getElementById('cam-video').videoWidth > 0);
    assert.strictEqual(await page.evaluate(() => screen.orientation.angle), 90);
    await tilt(page, true);
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.getElementById('cam')).getPropertyValue('--rot').trim()), '0deg');
    const frame = await page.evaluate(() => { const v = document.getElementById('cam-video'); return { w: v.videoWidth, h: v.videoHeight }; });
    await shoot(page, 1);
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'kamera-landscape.png') });
    const box = await page.locator('#cam-shutter').boundingBox();
    const vp = page.viewportSize();
    assert(box.x > vp.width * 0.6, 'tombol rana di sisi kanan saat landscape');
    await page.click('#cam-done');
    await page.click('#upload-all');
    await page.getByText('✅ 1 file tersimpan ke Kelas 5A.').waitFor({ timeout: 60000 });
    const p = jpegSize(server.drive.files[0].data);
    assert.strictEqual(p.w > p.h, frame.w > frame.h, 'orientasi foto sama dengan gambar kamera');
  });

  await scenario('izin kamera ditolak → tawarkan kamera bawaan HP', {}, async (page, server) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    });
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.click('#fake-google');
    await page.click('#open-photo');
    await page.getByText('Izin kamera ditolak.', { exact: false }).waitFor();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#cam-native')]);
    await chooser.setFiles(PHOTO);
    await page.getByRole('button', { name: '⬆ Upload 1 file' }).waitFor();
    assert(await page.isHidden('#cam'));
  });

  await scenario('browser tanpa dukungan kamera → langsung kamera bawaan HP', {}, async (page, server) => {
    await page.addInitScript(() => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined }); });
    await page.goto(server.siteOrigin + '/?k=' + server.classCode());
    await page.click('#fake-google');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open-video')]);
    await chooser.setFiles(VIDEO);
    await page.getByRole('button', { name: '⬆ Upload 1 file' }).waitFor();
    assert(await page.isHidden('#cam'));
  });

  await scenario('file selain foto/video ditolak', {}, async (page, server) => {
    await loginAndUpload(page, server, [{ name: 'tugas.pdf', mimeType: 'application/pdf', buffer: rand(1000) }]);
    await page.getByText('Hanya foto dan video yang bisa diupload.').waitFor();
    assert.strictEqual(server.drive.files.length, 0);
  });

  await scenario('kode QR salah', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/?k=SALAH-123');
    await page.getByText('QR kelas tidak dikenal atau sudah tidak aktif.').waitFor();
  });

  await scenario('kelas dinonaktifkan', {}, async (page, server) => {
    const rows = server.sheets.get('Kelas');
    rows.push(['6B-OFF', 'Kelas 6B', false, '']);
    await page.goto(server.siteOrigin + '/?k=6B-OFF');
    await page.getByText('QR kelas tidak dikenal atau sudah tidak aktif.').waitFor();
  });

  await scenario('tanpa kode QR', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/');
    await page.getByText('Halaman ini dibuka lewat scan QR kelas').waitFor();
  });

  await scenario('token palsu ditolak server', {}, async (page, server) => {
    const out = server.sandbox.doPost({ postData: { contents: JSON.stringify({ action: 'start', idToken: 'x.eyJ9.y', k: server.classCode(), name: 'a.jpg', mime: 'image/jpeg', size: 10 }) } });
    const j = JSON.parse(out.text);
    assert.strictEqual(j.ok, false);
    assert.strictEqual(j.code, 'AUTH');
    const forged = server.sandbox.doPost({ postData: { contents: JSON.stringify({ action: 'chunk', ticket: 'eyJ1IjoiaHR0cDovL2V2aWwifQ.AAAA', offset: 0, data: 'AAAA' }) } });
    assert.strictEqual(JSON.parse(forged.text).ok, false, 'tiket palsu ditolak');
  });

  await scenario('halaman cetak QR', {}, async (page, server) => {
    await page.goto(server.siteOrigin + '/qr.html');
    await page.fill('#rows', 'Kode\tNama Kelas\n' + server.classCode() + '\tKelas 5A\n6B-XYZ, Kelas 6B');
    await page.click('#make');
    assert.strictEqual(await page.locator('.qr-card svg').count(), 2);
    assert(await page.getByText(server.siteOrigin + '/?k=' + server.classCode()).isVisible());
    if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'qr.png'), fullPage: true });
  });

  console.log('\nSemua uji lulus.');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
