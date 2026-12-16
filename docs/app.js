/* SLC Upload: halaman upload foto/video per kelas. */
(function () {
  'use strict';

  var CFG = window.SLC_CONFIG || {};
  var MB = 1024 * 1024;
  var PROXY_CHUNK = 4 * MB; // kelipatan 256 KB (syarat resumable upload Drive)
  var DIRECT_CHUNK = 8 * MB;
  var MAX_RETRY = 8;
  var USER_KEY = 'slc_user';

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    className: $('class-name'),
    msg: $('msg'),
    login: $('login'),
    loginText: $('login-text'),
    gBtn: $('g-btn'),
    app: $('app'),
    userPic: $('user-pic'),
    userName: $('user-name'),
    userEmail: $('user-email'),
    logout: $('logout'),
    queue: $('queue'),
    summary: $('summary'),
    inapp: $('inapp'),
    openChrome: $('open-chrome'),
    copyLink: $('copy-link')
  };

  var state = {
    code: new URLSearchParams(location.search).get('k') || '',
    className: '',
    user: loadUser(),
    items: [],
    busy: false,
    direct: CFG.DIRECT_UPLOAD !== false,
    directWorked: false,
    googleReady: false,
    wakeLock: null
  };

  // -------------------------------------------------------------------------
  // Mulai
  // -------------------------------------------------------------------------

  init();

  function init() {
    detectInAppBrowser();
    bindPickers();
    el.logout.addEventListener('click', logout);
    window.addEventListener('beforeunload', function (e) {
      if (state.busy) { e.preventDefault(); e.returnValue = ''; }
    });

    if (!CFG.SCRIPT_URL || /GANTI_/.test(CFG.SCRIPT_URL) || !CFG.CLIENT_ID || /GANTI_/.test(CFG.CLIENT_ID)) {
      el.className.textContent = 'Belum dikonfigurasi';
      return showError('Admin belum mengisi docs/config.js (CLIENT_ID dan SCRIPT_URL).');
    }
    if (!state.code) {
      el.className.textContent = 'Scan QR kelas';
      return showError('Halaman ini dibuka lewat scan QR kelas. Minta QR ke guru/admin kelasmu.');
    }

    api('getClass', { k: state.code }).then(function (res) {
      state.className = res.name;
      el.className.textContent = res.name;
      document.title = 'Upload · ' + res.name;
      showAuthState();
      whenGoogleReady(setupGoogle);
    }).catch(function (err) {
      el.className.textContent = 'QR tidak valid';
      showError(err.message);
    });
  }

  // -------------------------------------------------------------------------
  // Login Google
  // -------------------------------------------------------------------------

  function whenGoogleReady(fn) {
    if (window.google && google.accounts && google.accounts.id) return fn();
    var prev = window.onGoogleLibraryLoad;
    window.onGoogleLibraryLoad = function () { if (prev) prev(); fn(); };
    setTimeout(function () {
      if (!state.googleReady && !tokenValid()) {
        showError('Tombol login Google tidak bisa dimuat. Periksa koneksi internet lalu muat ulang halaman.');
      }
    }, 15000);
  }

  function setupGoogle() {
    if (state.googleReady) return;
    state.googleReady = true;
    google.accounts.id.initialize({
      client_id: CFG.CLIENT_ID,
      callback: onCredential,
      auto_select: true,
      cancel_on_tap_outside: false,
      use_fedcm_for_prompt: true
    });
    google.accounts.id.renderButton(el.gBtn, {
      theme: 'filled_blue', size: 'large', shape: 'pill', text: 'signin_with', locale: 'id', width: 260
    });
    if (!tokenValid()) google.accounts.id.prompt();
  }

  function onCredential(resp) {
    var c = parseJwt(resp.credential);
    state.user = {
      token: resp.credential,
      email: c.email,
      name: c.name || c.email,
      picture: c.picture || '',
      exp: c.exp * 1000
    };
    try { localStorage.setItem(USER_KEY, JSON.stringify(state.user)); } catch (e) {}
    hideError();
    showAuthState();
    processQueue();
  }

  function tokenValid() {
    return !!(state.user && state.user.token && state.user.exp - 5 * 60 * 1000 > Date.now());
  }

  function loadUser() {
    try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { return null; }
  }

  function showAuthState(reason) {
    var u = state.user;
    if (u && u.email) {
      el.userName.textContent = u.name;
      el.userEmail.textContent = u.email;
      el.userPic.hidden = !u.picture;
      if (u.picture) el.userPic.src = u.picture;
    }
    if (tokenValid()) {
      el.login.hidden = true;
      el.app.hidden = false;
    } else {
      el.loginText.textContent = reason ||
        (u && u.email ? 'Sesi login habis. Masuk lagi untuk melanjutkan.' : 'Masuk dengan akun Gmail kamu untuk mulai upload.');
      el.login.hidden = false;
      el.app.hidden = !hasItems();
      if (state.googleReady && reason) google.accounts.id.prompt();
    }
  }

  function logout() {
    if (state.busy) return alert('Tunggu sampai upload selesai.');
    try { localStorage.removeItem(USER_KEY); } catch (e) {}
    if (state.user && window.google && google.accounts) {
      google.accounts.id.disableAutoSelect();
    }
    state.user = null;
    state.items = [];
    el.queue.innerHTML = '';
    updateSummary();
    showAuthState();
  }

  function parseJwt(token) {
    var b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  // -------------------------------------------------------------------------
  // Pilih file & antrean
  // -------------------------------------------------------------------------

  function bindPickers() {
    var inputs = document.querySelectorAll('[data-picker]');
    Array.prototype.forEach.call(inputs, function (input) {
      input.addEventListener('change', function () {
        addFiles(input.files);
        input.value = '';
      });
    });
  }

  function addFiles(list) {
    for (var i = 0; i < list.length; i++) {
      var item = { file: list[i], status: 'waiting', sent: 0, error: '', link: '' };
      item.el = renderItem(item);
      el.queue.insertBefore(item.el.root, el.queue.firstChild);
      state.items.push(item);
    }
    updateSummary();
    processQueue();
  }

  function hasItems() { return state.items.length > 0; }

  async function processQueue() {
    if (state.busy) return;
    state.busy = true;
    keepAwake(true);
    try {
      for (;;) {
        var next = state.items.find(function (it) { return it.status === 'waiting'; });
        if (!next) break;
        if (!tokenValid()) { showAuthState('Sesi login habis. Masuk lagi untuk melanjutkan upload.'); break; }
        await uploadItem(next);
        updateSummary();
      }
    } finally {
      state.busy = false;
      keepAwake(false);
      updateSummary();
    }
  }

  // -------------------------------------------------------------------------
  // Upload satu file
  // -------------------------------------------------------------------------

  async function uploadItem(item) {
    var f = item.file;
    setItem(item, 'uploading', 0);
    try {
      var s = await withRetry(function () {
        return api('start', {
          idToken: state.user.token,
          k: state.code,
          name: f.name,
          mime: f.type,
          size: f.size,
          origin: location.origin,
          direct: state.direct
        });
      }, item);
      item.ticket = s.ticket;
      item.uploadUrl = s.uploadUrl;

      var offset = 0;
      var failures = 0;
      var result = null;
      while (!result) {
        try {
          var r = (state.direct && item.uploadUrl) ? await directPut(item, offset) : await proxyPut(item, offset);
          failures = 0;
          if (r.done) result = r.needFinish ? await api('finish', { ticket: item.ticket }) : r;
          else offset = r.offset;
          setItem(item, 'uploading', offset);
        } catch (err) {
          if (err.corsFail && !state.directWorked) {
            state.direct = false; // browser menolak upload langsung → pakai jalur Apps Script
          } else {
            if (!isRetryable(err) || ++failures > MAX_RETRY) throw err;
            setItem(item, 'retry', offset, 'Koneksi terputus, mencoba lagi (' + failures + ')…');
            await sleep(Math.min(30000, 1000 * Math.pow(2, failures)));
          }
          try {
            var st = await api('status', { ticket: item.ticket });
            if (st.done) result = st;
            else offset = st.offset;
          } catch (e2) {
            if (e2.code === 'EXPIRED') throw e2;
          }
        }
      }
      item.link = result.link || '';
      setItem(item, 'done', f.size);
    } catch (err) {
      if (err.code === 'AUTH') {
        state.user && (state.user.exp = 0);
        setItem(item, 'waiting', 0, 'Menunggu login…');
        showAuthState('Sesi login habis. Masuk lagi untuk melanjutkan upload.');
        return;
      }
      if (err.code === 'EXPIRED' && !item.restarted) {
        item.restarted = true;
        return uploadItem(item);
      }
      setItem(item, 'error', item.sent, err.message || 'Upload gagal.');
    }
  }

  function directPut(item, offset) {
    var f = item.file;
    var end = Math.min(offset + DIRECT_CHUNK, f.size);
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', item.uploadUrl, true);
      xhr.setRequestHeader('Content-Range', 'bytes ' + offset + '-' + (end - 1) + '/' + f.size);
      xhr.upload.onprogress = function (e) { setItem(item, 'uploading', offset + e.loaded); };
      xhr.onload = function () {
        state.directWorked = true;
        if (xhr.status === 200 || xhr.status === 201) return resolve({ done: true, needFinish: true });
        if (xhr.status === 308) {
          var m = /bytes=0-(\d+)/.exec(xhr.getResponseHeader('Range') || '');
          return resolve({ done: false, offset: m ? Number(m[1]) + 1 : end });
        }
        if (xhr.status === 404 || xhr.status === 410) return reject(mkErr('Sesi upload kedaluwarsa.', 'EXPIRED'));
        reject(mkErr('Drive menolak potongan file (' + xhr.status + ').', 'SERVER'));
      };
      xhr.onerror = function () {
        var err = mkErr('Koneksi terputus.', 'NETWORK');
        err.corsFail = true;
        reject(err);
      };
      xhr.send(f.slice(offset, end));
    });
  }

  async function proxyPut(item, offset) {
    var f = item.file;
    var end = Math.min(offset + PROXY_CHUNK, f.size);
    var data = await toBase64(f.slice(offset, end));
    return api('chunk', { ticket: item.ticket, offset: offset, data: data });
  }

  function toBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { reject(mkErr('File tidak bisa dibaca dari HP.', 'APP')); };
      r.readAsDataURL(blob);
    });
  }

  async function withRetry(fn, item) {
    for (var attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isRetryable(err) || attempt >= MAX_RETRY) throw err;
        if (item) setItem(item, 'retry', item.sent, 'Koneksi terputus, mencoba lagi (' + (attempt + 1) + ')…');
        await sleep(Math.min(30000, 1000 * Math.pow(2, attempt + 1)));
      }
    }
  }

  function isRetryable(err) {
    return err.code === 'NETWORK' || err.code === 'SERVER';
  }

  // -------------------------------------------------------------------------
  // Server (Apps Script)
  // -------------------------------------------------------------------------

  async function api(action, data) {
    var body = JSON.stringify(Object.assign({ action: action }, data));
    var resp;
    try {
      resp = await fetch(CFG.SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: body,
        redirect: 'follow'
      });
    } catch (e) {
      throw mkErr('Koneksi terputus. Periksa internet kamu.', 'NETWORK');
    }
    if (!resp.ok) throw mkErr('Server sedang sibuk (' + resp.status + ').', 'SERVER');
    var json;
    try {
      json = await resp.json();
    } catch (e) {
      throw mkErr('Balasan server tidak valid. Pastikan Apps Script sudah di-deploy dengan akses "Anyone".', 'SERVER');
    }
    if (!json.ok) {
      if (json.detail) console.warn('[SLC] ' + action + ': ' + json.detail);
      throw mkErr(json.error || 'Terjadi kesalahan.', json.code || 'APP');
    }
    return json;
  }

  function mkErr(message, code) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  // -------------------------------------------------------------------------
  // Tampilan
  // -------------------------------------------------------------------------

  function renderItem(item) {
    var f = item.file;
    var li = document.createElement('li');
    li.className = 'item';
    var thumb = document.createElement('div');
    thumb.className = 'thumb';
    if (/^image\//.test(f.type) && f.size < 30 * MB) {
      thumb.style.backgroundImage = 'url("' + URL.createObjectURL(f) + '")';
    } else {
      thumb.textContent = /^video\//.test(f.type) ? '🎥' : '📄';
    }
    var meta = document.createElement('div');
    meta.className = 'meta';
    var name = document.createElement('div');
    name.className = 'name';
    name.textContent = f.name;
    var sub = document.createElement('div');
    sub.className = 'sub';
    var bar = document.createElement('div');
    bar.className = 'bar';
    var fill = document.createElement('i');
    bar.appendChild(fill);
    meta.appendChild(name);
    meta.appendChild(sub);
    meta.appendChild(bar);
    var st = document.createElement('div');
    st.className = 'state';
    li.appendChild(thumb);
    li.appendChild(meta);
    li.appendChild(st);
    var refs = { root: li, sub: sub, fill: fill, state: st };
    item.el = refs;
    setItem(item, 'waiting', 0);
    return refs;
  }

  function setItem(item, status, sent, note) {
    item.status = status === 'retry' ? 'uploading' : status;
    item.sent = Math.max(0, Math.min(sent || 0, item.file.size));
    if (status === 'error') item.error = note || '';
    var e = item.el;
    if (!e) return;
    var pct = item.file.size ? Math.floor((item.sent / item.file.size) * 100) : 100;
    e.root.className = 'item ' + item.status;
    e.fill.style.width = (status === 'waiting' ? 0 : pct) + '%';
    e.sub.textContent = note || (formatSize(item.sent) + ' / ' + formatSize(item.file.size));
    e.state.textContent = '';
    if (status === 'done') {
      e.sub.textContent = formatSize(item.file.size) + ' · tersimpan';
      e.state.textContent = '✓ Selesai';
    } else if (status === 'error') {
      var btn = document.createElement('button');
      btn.className = 'btn small ghost';
      btn.type = 'button';
      btn.textContent = 'Coba lagi';
      btn.onclick = function () {
        item.restarted = false;
        setItem(item, 'waiting', 0);
        processQueue();
      };
      e.state.appendChild(btn);
    } else if (status === 'waiting') {
      e.state.textContent = 'Antre';
    } else {
      e.state.textContent = pct + '%';
    }
  }

  function updateSummary() {
    var total = state.items.length;
    if (!total) { el.summary.hidden = true; return; }
    var done = state.items.filter(function (i) { return i.status === 'done'; }).length;
    var failed = state.items.filter(function (i) { return i.status === 'error'; }).length;
    el.summary.hidden = false;
    el.summary.className = 'summary' + (done === total ? ' done' : '');
    if (done === total) {
      el.summary.textContent = '✅ ' + total + ' file tersimpan ke ' + state.className + '.';
    } else if (!state.busy && failed) {
      el.summary.textContent = done + ' dari ' + total + ' file tersimpan, ' + failed + ' gagal.';
    } else {
      el.summary.textContent = 'Mengupload… ' + done + ' dari ' + total + ' file tersimpan.';
    }
  }

  function formatSize(n) {
    if (n >= 1024 * MB) return (n / (1024 * MB)).toFixed(2) + ' GB';
    if (n >= MB) return (n / MB).toFixed(1) + ' MB';
    return Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  function showError(text) {
    el.msg.textContent = text;
    el.msg.hidden = false;
  }

  function hideError() { el.msg.hidden = true; }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function keepAwake(on) {
    try {
      if (on && !state.wakeLock && navigator.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
      } else if (!on && state.wakeLock) {
        await state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch (e) { /* tidak didukung, abaikan */ }
  }

  // -------------------------------------------------------------------------
  // Browser di dalam aplikasi (WA, IG, FB, dll.) tidak mengizinkan login Google
  // -------------------------------------------------------------------------

  function detectInAppBrowser() {
    var ua = navigator.userAgent || '';
    var inApp = /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|TikTok|musical_ly|Snapchat|Twitter|; wv\)/i.test(ua);
    if (!inApp) return;
    el.inapp.hidden = false;
    if (/Android/i.test(ua)) {
      el.openChrome.hidden = false;
      el.openChrome.href = 'intent://' + location.host + location.pathname + location.search +
        '#Intent;scheme=https;package=com.android.chrome;end';
    }
    el.copyLink.addEventListener('click', function () {
      var done = function () { el.copyLink.textContent = 'Link disalin ✓'; };
      if (navigator.clipboard) navigator.clipboard.writeText(location.href).then(done, function () { prompt('Salin link ini:', location.href); });
      else prompt('Salin link ini:', location.href);
    });
  }
})();
