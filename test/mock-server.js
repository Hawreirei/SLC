/*
 * Server uji lokal: menjalankan apps-script/Code.gs di Node dengan tiruan layanan
 * Apps Script (DriveApp, SpreadsheetApp, UrlFetchApp, dst.) dan tiruan
 * resumable upload Google Drive. Dipakai oleh test/e2e.js.
 *
 *   node test/mock-server.js     → buka http://localhost:8000/?k=<kode>
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const ROOT_FOLDER_ID = '17UcgYFt1pJ4kFhw2nQYBdVjXBIbCDU6F';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

function start(opts) {
  opts = Object.assign({ port: 8000, drivePort: 8001, cors: true, direct: true, flaky: false, log: false }, opts);
  const siteOrigin = 'http://localhost:' + opts.port;
  const driveOrigin = 'http://127.0.0.1:' + opts.drivePort; // origin berbeda → menguji CORS sungguhan

  // ---------------------------------------------------------------- Drive tiruan
  const drive = { folders: new Map(), files: [], sessions: new Map(), counter: 0 };
  function newFolder(name, parent, id) {
    const f = { id: id || 'fld' + ++drive.counter, name, parent, trashed: false };
    drive.folders.set(f.id, f);
    return f;
  }
  newFolder('Folder Admin', null, ROOT_FOLDER_ID);

  function folderApi(f) {
    return {
      getId: () => f.id,
      getName: () => f.name,
      getUrl: () => 'https://drive.google.com/drive/folders/' + f.id,
      isTrashed: () => f.trashed,
      getFoldersByName(name) {
        const list = [...drive.folders.values()].filter((x) => x.parent === f.id && x.name === name);
        let i = 0;
        return { hasNext: () => i < list.length, next: () => folderApi(list[i++]) };
      },
      createFolder: (name) => folderApi(newFolder(name, f.id)),
      getFilesByName(name) {
        const list = drive.files.filter((x) => x.parent === f.id && x.name === name);
        let i = 0;
        return { hasNext: () => i < list.length, next: () => ({ isTrashed: () => false, getName: () => list[i++].name }) };
      }
    };
  }

  function drivePut(id, contentRange, body) {
    const s = drive.sessions.get(id);
    if (!s) return { code: 404, headers: {}, body: 'Not found' };
    const received = () => s.chunks.reduce((n, c) => n + c.length, 0);
    let m = /^bytes \*\/(\d+)$/.exec(contentRange || '');
    if (!m) {
      m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange || '');
      if (!m) return { code: 400, headers: {}, body: 'Bad Content-Range' };
      const start = +m[1], end = +m[2], total = +m[3];
      if (total !== s.size || end - start + 1 !== body.length) return { code: 400, headers: {}, body: 'Range mismatch' };
      if (start !== received()) return { code: 400, headers: {}, body: 'Unexpected offset ' + start + ' != ' + received() };
      if (end + 1 < total && body.length % (256 * 1024) !== 0) return { code: 400, headers: {}, body: 'Chunk not multiple of 256KiB' };
      s.chunks.push(Buffer.from(body));
    }
    const got = received();
    if (got === s.size) {
      if (!s.file) {
        s.file = { id: 'file' + ++drive.counter, name: s.meta.name, parent: s.meta.parents[0], mime: s.mime, data: Buffer.concat(s.chunks) };
        drive.files.push(s.file);
      }
      return { code: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: s.file.id, name: s.file.name, webViewLink: 'https://drive.google.com/file/d/' + s.file.id + '/view' }) };
    }
    return { code: 308, headers: got ? { Range: 'bytes=0-' + (got - 1) } : {}, body: '' };
  }

  // ---------------------------------------------------------- Apps Script tiruan
  const sheets = new Map();
  function sheetApi(name) {
    if (!sheets.has(name)) sheets.set(name, []);
    const rows = sheets.get(name);
    const range = (r, c) => ({
      setValue: (v) => { while (rows.length < r) rows.push([]); rows[r - 1][c - 1] = v; },
      insertCheckboxes: () => {},
      setFontWeight: () => {}
    });
    return {
      rows,
      getLastRow: () => rows.length,
      appendRow: (r) => rows.push(r.slice()),
      setFrozenRows: () => {},
      getDataRange: () => ({ getValues: () => rows.map((r) => { const w = Math.max(...rows.map((x) => x.length)); const o = r.slice(); while (o.length < w) o.push(''); return o; }) }),
      getRange: (a, b) => (typeof a === 'number' ? range(a, b) : range(1, 1))
    };
  }
  const spreadsheet = {
    getId: () => 'sheet1',
    getSheetByName: (n) => (sheets.has(n) ? sheetApi(n) : null),
    insertSheet: (n) => sheetApi(n)
  };
  const props = new Map();
  const cache = new Map();
  const toBuf = (v) => (Buffer.isBuffer(v) ? v : Array.isArray(v) ? Buffer.from(v.map((b) => b & 255)) : Buffer.from(String(v), 'utf8'));
  const webSafe = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_');

  function urlFetch(url, o) {
    o = o || {};
    const method = (o.method || 'get').toLowerCase();
    const headers = o.headers || {};
    let res;
    if (url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
      const tok = decodeURIComponent(url.split('id_token=')[1]);
      try {
        const claims = JSON.parse(Buffer.from(tok.split('.')[1], 'base64').toString());
        res = claims.exp * 1000 > Date.now() ? { code: 200, body: JSON.stringify(Object.assign({}, claims, { email_verified: String(claims.email_verified), exp: String(claims.exp) })) } : { code: 400, body: '{"error":"invalid_token"}' };
      } catch (e) {
        res = { code: 400, body: '{"error":"invalid_token"}' };
      }
    } else if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files') && method === 'post') {
      if (!/^Bearer /.test(headers.Authorization || '')) throw new Error('Authorization hilang');
      const meta = JSON.parse(o.payload);
      if (!drive.folders.has(meta.parents[0])) res = { code: 404, body: 'File not found' };
      else {
        const id = crypto.randomBytes(8).toString('hex');
        drive.sessions.set(id, { meta, mime: headers['X-Upload-Content-Type'], size: +headers['X-Upload-Content-Length'], origin: headers.Origin || null, chunks: [] });
        res = { code: 200, headers: { Location: driveOrigin + '/session/' + id }, body: '' };
      }
    } else if (url.startsWith(driveOrigin + '/session/') && method === 'put') {
      res = drivePut(url.split('/session/')[1], headers['Content-Range'], o.payload === '' ? Buffer.alloc(0) : toBuf(o.payload));
    } else {
      throw new Error('URL tidak dikenal di tiruan: ' + url);
    }
    if (res.code >= 400 && !o.muteHttpExceptions) throw new Error('HTTP ' + res.code);
    return {
      getResponseCode: () => res.code,
      getContentText: () => res.body || '',
      getAllHeaders: () => res.headers || {},
      getHeaders: () => res.headers || {}
    };
  }

  const sandbox = {
    console: opts.log ? console : { log() {}, warn() {}, error: console.error },
    Logger: { log: opts.log ? console.log : () => {} },
    UrlFetchApp: { fetch: urlFetch },
    ScriptApp: { getOAuthToken: () => 'admin-token' },
    Session: { getScriptTimeZone: () => 'Asia/Jakarta' },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, v) }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    SpreadsheetApp: { openById: () => spreadsheet, getActiveSpreadsheet: () => spreadsheet, getUi: () => { throw new Error('no ui'); } },
    DriveApp: {
      getFolderById: (id) => { if (!drive.folders.has(id)) throw new Error('No item with the given ID'); return folderApi(drive.folders.get(id)); },
      createFolder: (name) => folderApi(newFolder(name, null)),
      getStorageLimit: () => 15 * 1024 ** 3,
      getStorageUsed: () => drive.files.reduce((n, f) => n + f.data.length, 0)
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      getUuid: () => crypto.randomUUID(),
      base64Encode: (v) => toBuf(v).toString('base64'),
      base64EncodeWebSafe: (v) => webSafe(toBuf(v).toString('base64')),
      base64Decode: (s) => Buffer.from(s, 'base64'),
      base64DecodeWebSafe: (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'),
      computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map((b) => (b > 127 ? b - 256 : b)),
      newBlob: (bytes) => ({ getDataAsString: () => toBuf(bytes).toString('utf8') }),
      formatDate: (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
    }
  };
  vm.createContext(sandbox);
  let code = fs.readFileSync(path.join(ROOT, 'apps-script', 'Code.gs'), 'utf8');
  code = code
    .replace(/CLIENT_ID: '[^']*'/, "CLIENT_ID: 'test-client.apps.googleusercontent.com'")
    .replace(/SITE_URL: '[^']*'/, "SITE_URL: '" + siteOrigin + "/'")
    .replace(/MAX_FILE_MB: \d+/, 'MAX_FILE_MB: ' + (opts.maxFileMb || 1024))
    .replace(/USE_CLASS_FOLDER: \w+/, 'USE_CLASS_FOLDER: ' + !!opts.classFolder)
    .replace(/USE_USER_FOLDER: \w+/, 'USE_USER_FOLDER: ' + !!opts.userFolder)
    .replace(/ADD_DATE_PREFIX: \w+/, 'ADD_DATE_PREFIX: ' + !!opts.datePrefix);
  vm.runInContext(code, sandbox, { filename: 'Code.gs' });
  sandbox.setup();

  // --------------------------------------------------------------- server HTTP
  const counters = { chunk: 0, direct: 0 };
  const site = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/exec') {
      const bufs = [];
      req.on('data', (c) => bufs.push(c));
      req.on('end', () => {
        const body = Buffer.concat(bufs).toString();
        let action = '';
        try { action = JSON.parse(body).action; } catch (e) {}
        if (opts.flaky && action === 'chunk' && ++counters.chunk % 3 === 0) {
          // proses dulu, lalu putuskan koneksi: server sudah menerima tetapi browser tidak tahu
          sandbox.doPost({ postData: { contents: body } });
          return req.socket.destroy();
        }
        const out = sandbox.doPost({ postData: { contents: body } });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(out.text);
      });
      return;
    }
    const url = new URL(req.url, siteOrigin);
    if (url.pathname === '/config.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end('window.SLC_CONFIG=' + JSON.stringify({ CLIENT_ID: 'test-client.apps.googleusercontent.com', SCRIPT_URL: siteOrigin + '/exec', DIRECT_UPLOAD: opts.direct }) + ';');
    }
    const file = path.join(DOCS, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(DOCS) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });

  const driveServer = http.createServer((req, res) => {
    const id = (req.url.split('/session/')[1] || '').split('?')[0];
    const s = drive.sessions.get(id);
    const cors = opts.cors && s && s.origin && s.origin === req.headers.origin;
    const corsHeaders = cors
      ? { 'Access-Control-Allow-Origin': s.origin, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': 'content-range, content-type' }
      : {};
    if (req.method === 'OPTIONS') {
      res.writeHead(cors ? 200 : 403, corsHeaders);
      return res.end();
    }
    const bufs = [];
    req.on('data', (c) => bufs.push(c));
    req.on('end', () => {
      const out = drivePut(id, req.headers['content-range'], Buffer.concat(bufs));
      if (opts.flaky && ++counters.direct % 2 === 0) return req.socket.destroy();
      res.writeHead(out.code, Object.assign({}, out.headers, corsHeaders));
      res.end(out.body);
    });
  });

  return new Promise((resolve) => {
    site.listen(opts.port, () => driveServer.listen(opts.drivePort, () => resolve({
      siteOrigin,
      drive,
      sheets,
      sandbox,
      classCode: () => sheets.get('Kelas')[1][0],
      close: () => Promise.all([new Promise((r) => site.close(r)), new Promise((r) => driveServer.close(r))])
    })));
  });
}

module.exports = { start };

if (require.main === module) {
  start({ log: true }).then((s) => {
    console.log('Server uji jalan di ' + s.siteOrigin + '/?k=' + s.classCode());
  });
}
