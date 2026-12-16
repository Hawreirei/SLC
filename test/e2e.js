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
  const browser = await chromium.launch();
  const context = await browser.newContext(Object.assign({}, devices['Pixel 7']));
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
  await page.setInputFiles('input[multiple]', files);
}

function checkDrive(server, files) {
  const classFolder = [...server.drive.folders.values()].find((f) => f.name === 'Kelas 5A');
  assert(classFolder, 'folder kelas dibuat');
  assert.strictEqual(classFolder.parent, '17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F', 'folder kelas ada di folder admin');
  const userFolder = [...server.drive.folders.values()].find((f) => f.parent === classFolder.id);
  assert.strictEqual(userFolder.name, 'budi.siswa@gmail.com');
  assert.strictEqual(server.drive.files.length, files.length, 'jumlah file di Drive');
  for (const f of files) {
    const saved = server.drive.files.find((x) => x.name.endsWith('_' + f.name));
    assert(saved, 'file tersimpan: ' + f.name);
    assert.strictEqual(saved.parent, userFolder.id);
    assert.strictEqual(sha(saved.data), sha(f.buffer), 'isi file utuh: ' + f.name);
    assert.strictEqual(saved.mime, f.mimeType);
  }
  const log = server.sheets.get('Log');
  assert.strictEqual(log.length - 1, files.length, 'jumlah baris log (tanpa duplikat)');
  assert(log.slice(1).every((r) => r[3] === 'budi.siswa@gmail.com' && r[1] === 'Kelas 5A' && /^https:\/\/drive/.test(r[8])));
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
