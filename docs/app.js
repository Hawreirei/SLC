/* SLC Upload: halaman upload foto/video per kelas. */
(function () {
  'use strict';

  var CFG = window.SLC_CONFIG || {};
  var MB = 1024 * 1024;
  var PROXY_CHUNK = 4 * MB; // kelipatan 256 KB (syarat resumable upload Drive)
  var DIRECT_CHUNK = 8 * MB;
  var MAX_RETRY = 8;
  var USER_KEY = 'slc_user';
  var CLASS_KEY = 'slc_last_class';
  var COMPRESS_KEY = 'slc_compress';
  var PHOTO_MAX_PX = CFG.PHOTO_MAX_PX || 2560;
  var PHOTO_QUALITY = CFG.PHOTO_QUALITY || 0.85;
  var MEDIA_EXT = /\.(jpe?g|png|gif|webp|heic|heif|bmp|mp4|mov|m4v|webm|3gp|mkv|avi)$/i;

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
    copyLink: $('copy-link'),
    offline: $('offline'),
    compress: $('compress'),
    install: $('install'),
    iosHint: $('ios-hint'),
    drafts: $('drafts'),
    bulkName: $('bulk-name'),
    bulkApply: $('bulk-apply'),
    uploadAll: $('upload-all'),
    camWarn: $('cam-warn'),
    openPhoto: $('open-photo'),
    openVideo: $('open-video'),
    nativePhoto: $('native-photo'),
    nativeVideo: $('native-video'),
    cam: $('cam'),
    camVideo: $('cam-video'),
    camFlash: $('cam-flash'),
    camClose: $('cam-close'),
    camFlip: $('cam-flip'),
    camTimer: $('cam-timer'),
    camError: $('cam-error'),
    camErrorText: $('cam-error-text'),
    camNative: $('cam-native'),
    camThumb: $('cam-thumb'),
    camShutter: $('cam-shutter'),
    camDone: $('cam-done')
  };

  var state = {
    code: new URLSearchParams(location.search).get('k') || storedGet(CLASS_KEY) || '',
    className: '',
    maxFileMb: 0,
    compress: storedGet(COMPRESS_KEY) !== null ? storedGet(COMPRESS_KEY) === '1' : CFG.COMPRESS_PHOTOS !== false,
    installPrompt: null,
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
    bindCamera();
    setupPwa();
    el.compress.checked = state.compress;
    el.compress.addEventListener('change', function () {
      state.compress = el.compress.checked;
      storedSet(COMPRESS_KEY, state.compress ? '1' : '0');
    });
    window.addEventListener('offline', function () { el.offline.hidden = false; });
    window.addEventListener('online', function () { el.offline.hidden = true; });
    el.offline.hidden = navigator.onLine !== false;
    el.logout.addEventListener('click', logout);
    el.uploadAll.addEventListener('click', uploadDrafts);
    el.bulkApply.addEventListener('click', applyBulkName);
    el.bulkName.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); applyBulkName(); el.bulkName.blur(); }
    });
    window.addEventListener('beforeunload', function (e) {
      if (state.busy || draftItems().length) { e.preventDefault(); e.returnValue = ''; }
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
      state.maxFileMb = res.maxFileMb || 0;
      storedSet(CLASS_KEY, state.code);
      if (!new URLSearchParams(location.search).get('k')) {
        history.replaceState(null, '', '?k=' + encodeURIComponent(state.code));
      }
      el.className.textContent = res.name;
      document.title = 'Upload · ' + res.name;
      showAuthState();
      whenGoogleReady(setupGoogle);
    }).catch(function (err) {
      if (err.code === 'NETWORK') {
        el.className.textContent = 'Tidak ada koneksi';
        showError('Tidak bisa terhubung ke server. Periksa internet lalu muat ulang halaman.');
        return;
      }
      if (err.code === 'CLASS' && storedGet(CLASS_KEY) === state.code) storedSet(CLASS_KEY, '');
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
      var parts = splitName(list[i].name);
      var item = { file: list[i], status: 'draft', sent: 0, error: '', link: '', base: parts.base, ext: parts.ext };
      item.el = renderItem(item);
      el.queue.insertBefore(item.el.root, el.queue.firstChild);
      state.items.push(item);
      var problem = checkFile(list[i]);
      if (problem) setItem(item, 'error', 0, problem, true);
    }
    updateDrafts();
    updateSummary();
  }

  // -------------------------------------------------------------------------
  // Ganti nama sebelum upload
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Kamera di dalam halaman: hasil hanya ada di memori, tidak masuk galeri HP
  // -------------------------------------------------------------------------

  var cam = { stream: null, facing: 'environment', mode: 'photo', recorder: null, chunks: [], startedAt: 0, timer: null, count: 0, busy: false };
  var MAX_VIDEO_SEC = CFG.MAX_VIDEO_SEC || 300;

  function cameraSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function bindCamera() {
    el.openPhoto.addEventListener('click', function () { openCamera('photo'); });
    el.openVideo.addEventListener('click', function () { openCamera('video'); });
    el.camClose.addEventListener('click', closeCamera);
    el.camDone.addEventListener('click', closeCamera);
    el.camFlip.addEventListener('click', function () {
      cam.facing = cam.facing === 'environment' ? 'user' : 'environment';
      startStream();
    });
    el.camShutter.addEventListener('click', shutter);
    el.camNative.addEventListener('click', function () {
      var mode = cam.mode;
      closeCamera();
      (mode === 'video' ? el.nativeVideo : el.nativePhoto).click();
    });
    Array.prototype.forEach.call(el.cam.querySelectorAll('[data-mode]'), function (b) {
      b.addEventListener('click', function () { setCamMode(b.getAttribute('data-mode')); });
    });
    var onScreenTurn = function () { if (!el.cam.hidden) applyCamRotation(); };
    if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', onScreenTurn);
    window.addEventListener('orientationchange', onScreenTurn);
    document.addEventListener('visibilitychange', function () {
      if (el.cam.hidden) return;
      if (document.hidden) {
        if (cam.recorder) stopRecording();
        stopStream();
      } else {
        startStream();
      }
    });
  }

  function openCamera(mode) {
    var needsRecorder = mode === 'video' && !window.MediaRecorder;
    if (!cameraSupported() || needsRecorder) {
      return (mode === 'video' ? el.nativeVideo : el.nativePhoto).click();
    }
    startOrientation();
    applyCamRotation();
    cam.count = 0;
    el.camThumb.className = 'cam-thumb';
    el.camThumb.innerHTML = '';
    el.cam.hidden = false;
    document.body.classList.add('cam-open');
    setCamMode(mode, true);
    startStream();
  }

  function setCamMode(mode, initial) {
    if (cam.recorder) return;
    var changed = cam.mode !== mode;
    cam.mode = mode;
    el.cam.setAttribute('data-mode', mode);
    el.camShutter.setAttribute('aria-label', mode === 'video' ? 'Mulai rekam' : 'Ambil foto');
    Array.prototype.forEach.call(el.cam.querySelectorAll('[data-mode]'), function (b) {
      var on = b.getAttribute('data-mode') === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    // mode video butuh mikrofon → minta ulang stream bila perlu
    if (!initial && changed && cam.stream) {
      var hasAudio = cam.stream.getAudioTracks().length > 0;
      if ((mode === 'video') !== hasAudio) startStream();
    }
  }

  async function startStream() {
    stopStream();
    el.camError.hidden = true;
    var wantAudio = cam.mode === 'video';
    var video = { facingMode: { ideal: cam.facing }, width: { ideal: 1920 }, height: { ideal: 1080 } };
    try {
      try {
        cam.stream = await navigator.mediaDevices.getUserMedia({ video: video, audio: wantAudio });
      } catch (err) {
        if (!wantAudio || err.name !== 'NotAllowedError' && err.name !== 'NotFoundError') throw err;
        cam.stream = await navigator.mediaDevices.getUserMedia({ video: video, audio: false }); // tanpa suara
      }
      if (el.cam.hidden) return stopStream();
      el.camVideo.srcObject = cam.stream;
      el.camVideo.classList.toggle('mirror', cam.facing === 'user');
      await el.camVideo.play().catch(function () {});
    } catch (err) {
      console.warn('[SLC] kamera', err);
      el.camErrorText.textContent = err && err.name === 'NotAllowedError'
        ? 'Izin kamera ditolak. Izinkan akses kamera untuk situs ini di pengaturan browser, lalu coba lagi.'
        : 'Kamera tidak bisa dibuka di browser ini.';
      el.camError.hidden = false;
    }
  }

  function stopStream() {
    if (cam.stream) cam.stream.getTracks().forEach(function (t) { t.stop(); });
    cam.stream = null;
    el.camVideo.srcObject = null;
  }

  async function closeCamera() {
    if (cam.recorder) await stopRecording();
    stopStream();
    el.cam.hidden = true;
    document.body.classList.remove('cam-open');
    if (cam.count) el.drafts.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function shutter() {
    if (!cam.stream || cam.busy) return;
    if (cam.mode === 'photo') return takePhoto();
    if (cam.recorder) stopRecording();
    else startRecording();
  }

  async function takePhoto() {
    cam.busy = true;
    try {
      var blob = null;
      var track = cam.stream.getVideoTracks()[0];
      if (window.ImageCapture && cam.facing === 'environment') {
        try {
          blob = await Promise.race([
            new ImageCapture(track).takePhoto(),
            new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, 4000); })
          ]);
        } catch (e) { blob = null; }
      }
      var rot = frameRotation(); // HP dimiringkan tetapi layar tidak ikut berputar
      if (!blob) {
        var v = el.camVideo;
        if (!v.videoWidth) return;
        var c = document.createElement('canvas');
        drawRotated(c, v, v.videoWidth, v.videoHeight, rot);
        blob = await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.92); });
      } else if (rot || blob.type !== 'image/jpeg') {
        blob = await toJpeg(blob, rot); // putar, dan sebagian HP mengembalikan PNG
      }
      if (!blob) return;
      flash();
      addCaptured(new File([blob], 'Foto ' + stamp() + '.jpg', { type: 'image/jpeg', lastModified: Date.now() }));
    } finally {
      cam.busy = false;
    }
  }

  async function toJpeg(blob, rot) {
    try {
      var img = await decodeImage(blob);
      var c = document.createElement('canvas');
      drawRotated(c, img, img.width, img.height, rot || 0);
      if (img.close) img.close();
      return await new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.92); });
    } catch (e) {
      return null;
    }
  }

  function pickVideoType() {
    var types = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    for (var i = 0; i < types.length; i++) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(types[i])) return types[i];
    }
    return '';
  }

  function startRecording() {
    var type = pickVideoType();
    var opts = { videoBitsPerSecond: CFG.VIDEO_BITRATE || 2500000 };
    if (type) opts.mimeType = type;
    var source = rotatedStream(frameRotation()) || cam.stream;
    var rec;
    try {
      rec = new MediaRecorder(source, opts);
    } catch (e) {
      rec = new MediaRecorder(source);
    }
    cam.chunks = [];
    rec.ondataavailable = function (e) { if (e.data && e.data.size) cam.chunks.push(e.data); };
    rec.start(1000);
    cam.recorder = rec;
    cam.startedAt = Date.now();
    el.cam.classList.add('recording');
    el.camShutter.setAttribute('aria-label', 'Berhenti rekam');
    setRecordingControls(true);
    tick();
    cam.timer = setInterval(tick, 500);
  }

  function stopRecording() {
    var rec = cam.recorder;
    if (!rec) return Promise.resolve();
    cam.recorder = null;
    clearInterval(cam.timer);
    var stopPipe = cam.pipe;
    cam.pipe = null;
    el.cam.classList.remove('recording');
    el.camShutter.setAttribute('aria-label', 'Mulai rekam');
    setRecordingControls(false);
    return new Promise(function (resolve) {
      rec.onstop = function () {
        var type = (rec.mimeType || 'video/webm').split(';')[0];
        var blob = new Blob(cam.chunks, { type: type });
        cam.chunks = [];
        if (stopPipe) stopPipe();
        if (blob.size) {
          var ext = /mp4/.test(type) ? '.mp4' : '.webm';
          addCaptured(new File([blob], 'Video ' + stamp() + ext, { type: type, lastModified: Date.now() }));
        }
        resolve();
      };
      if (rec.state !== 'inactive') rec.stop();
      else rec.onstop();
    });
  }

  function setRecordingControls(recording) {
    el.camTimer.hidden = !recording;
    el.camFlip.disabled = recording;
    el.camDone.disabled = recording;
    Array.prototype.forEach.call(el.cam.querySelectorAll('[data-mode]'), function (b) { b.disabled = recording; });
  }

  function tick() {
    var sec = Math.floor((Date.now() - cam.startedAt) / 1000);
    var fmt = function (s) { return ('0' + Math.floor(s / 60)).slice(-2) + ':' + ('0' + (s % 60)).slice(-2); };
    el.camTimer.textContent = fmt(sec) + ' / ' + fmt(MAX_VIDEO_SEC);
    if (sec >= MAX_VIDEO_SEC) stopRecording();
  }

  // ---- Posisi HP (portrait/landscape) dari sensor, berlaku walau rotasi otomatis dimatikan

  var orient = { device: 0, listening: false };

  function startOrientation() {
    if (orient.listening || !window.DeviceOrientationEvent) return;
    orient.listening = true;
    window.addEventListener('deviceorientation', onDeviceOrientation);
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      // iPhone: sensor baru aktif setelah diizinkan, dan harus diminta dari ketukan pengguna
      DeviceOrientationEvent.requestPermission().catch(function () {});
    }
  }

  function onDeviceOrientation(e) {
    if (e.beta == null || e.gamma == null) return;
    var b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180;
    // arah "atas" dunia dalam koordinat HP (x = kanan layar, y = atas layar)
    var ux = -Math.sin(g) * Math.cos(b), uy = Math.sin(b);
    var ax = Math.abs(ux), ay = Math.abs(uy);
    if (Math.max(ax, ay) < 0.55) return; // HP hampir datar → pakai posisi terakhir
    var angle;
    if (ay > ax + 0.15) angle = 0;
    else if (ax > ay + 0.15) angle = ux > 0 ? 90 : 270;
    else return;
    if (angle !== orient.device) {
      orient.device = angle;
      applyCamRotation();
    }
  }

  function screenAngle() {
    var a = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : (window.orientation || 0);
    return ((a % 360) + 360) % 360;
  }

  /** Selisih posisi HP dengan posisi layar (0 bila layar ikut berputar). */
  function uiDelta() {
    var d = (orient.device - screenAngle() + 360) % 360;
    return d === 180 ? 0 : d;
  }

  /** Putaran (searah jarum jam) yang harus diterapkan ke gambar kamera. */
  function frameRotation() {
    var d = uiDelta();
    if (!d) return 0;
    return cam.facing === 'user' ? d : (360 - d) % 360;
  }

  function applyCamRotation() {
    el.cam.style.setProperty('--rot', uiDelta() + 'deg');
    el.cam.classList.toggle('turned', uiDelta() !== 0);
  }

  function drawRotated(canvas, src, w, h, rot) {
    var side = rot === 90 || rot === 270;
    canvas.width = side ? h : w;
    canvas.height = side ? w : h;
    var ctx = canvas.getContext('2d');
    ctx.save();
    if (rot === 90) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
    else if (rot === 270) { ctx.translate(0, w); ctx.rotate(-Math.PI / 2); }
    else if (rot === 180) { ctx.translate(w, h); ctx.rotate(Math.PI); }
    ctx.drawImage(src, 0, 0, w, h);
    ctx.restore();
    return ctx;
  }

  /** Stream video yang sudah diputar lewat canvas (untuk rekam landscape saat layar terkunci portrait). */
  function rotatedStream(rot) {
    var v = el.camVideo;
    if (!rot || !v.videoWidth) return null;
    var canvas = document.createElement('canvas');
    if (!canvas.captureStream) return null;
    var w = v.videoWidth, h = v.videoHeight;
    drawRotated(canvas, v, w, h, rot);
    var out = canvas.captureStream(30);
    cam.stream.getAudioTracks().forEach(function (t) { out.addTrack(t); });
    var running = true;
    var timer = setInterval(function () { if (running && v.videoWidth) drawRotated(canvas, v, w, h, rot); }, 1000 / 30);
    cam.pipe = function () {
      running = false;
      clearInterval(timer);
      out.getVideoTracks().forEach(function (t) { t.stop(); });
    };
    return out;
  }

  function addCaptured(file) {
    file.fromCamera = true;
    cam.count++;
    el.camThumb.className = 'cam-thumb has';
    el.camThumb.style.backgroundImage = /^image\//.test(file.type) ? 'url("' + URL.createObjectURL(file) + '")' : '';
    el.camThumb.textContent = /^image\//.test(file.type) ? '' : '🎥';
    var badge = document.createElement('b');
    badge.textContent = cam.count;
    el.camThumb.appendChild(badge);
    addFiles([file]);
  }

  function flash() {
    el.camFlash.classList.add('on');
    setTimeout(function () { el.camFlash.classList.remove('on'); }, 60);
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + '.' + p(d.getMinutes()) + '.' + p(d.getSeconds());
  }

  function draftItems() {
    return state.items.filter(function (it) { return it.status === 'draft'; });
  }

  function updateDrafts() {
    var n = draftItems().length;
    el.drafts.hidden = n === 0;
    el.camWarn.hidden = !draftItems().some(function (it) { return it.file.fromCamera; });
    el.uploadAll.textContent = '⬆ Upload ' + n + ' file';
  }

  function applyBulkName() {
    var name = cleanBase(el.bulkName.value, '');
    if (!name) return el.bulkName.focus();
    var drafts = draftItems();
    drafts.forEach(function (it, i) {
      it.base = drafts.length > 1 ? name + ' ' + (i + 1) : name;
      it.el.input.value = it.base;
    });
  }

  function uploadDrafts() {
    var drafts = draftItems();
    drafts.forEach(function (it) {
      it.base = cleanBase(it.base, it.ext) || splitName(it.file.name).base;
      setItem(it, 'waiting', 0);
    });
    el.bulkName.value = '';
    updateDrafts();
    updateSummary();
    processQueue();
  }

  function removeItem(item) {
    var i = state.items.indexOf(item);
    if (i >= 0) state.items.splice(i, 1);
    item.el.root.remove();
    updateDrafts();
    updateSummary();
  }

  function splitName(name) {
    var m = /^(.*?)(\.[A-Za-z0-9]{1,6})?$/.exec(String(name || ''));
    var base = m[1] || 'file';
    return { base: base, ext: m[2] || '' };
  }

  function cleanBase(s, ext) {
    var v = String(s || '')
      .replace(/[\\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (ext && v.toLowerCase().endsWith(ext.toLowerCase())) v = v.slice(0, -ext.length).trim();
    return v.slice(0, 100);
  }

  function displayName(item) {
    return (cleanBase(item.base, item.ext) || splitName(item.file.name).base) + (item.originalSize ? '.jpg' : item.ext);
  }

  function hasItems() { return state.items.length > 0; }

  function checkFile(f) {
    if (!/^(image|video)\//i.test(f.type) && !MEDIA_EXT.test(f.name)) return 'Hanya foto dan video yang bisa diupload.';
    if (!f.size) return 'File kosong atau tidak terbaca.';
    // Foto besar masih bisa lolos setelah dikompres, jadi batas ukuran hanya dicek untuk video & file lain.
    var compressible = state.compress && isCompressible(f);
    if (state.maxFileMb && !compressible && f.size > state.maxFileMb * MB) {
      return 'Ukuran file melebihi batas ' + state.maxFileMb + ' MB.';
    }
    return '';
  }

  // -------------------------------------------------------------------------
  // Kompres foto
  // -------------------------------------------------------------------------

  function isCompressible(f) {
    return /^image\/(jpeg|png|webp)$/i.test(f.type) && f.size > 500 * 1024;
  }

  async function maybeCompress(item) {
    var f = item.file;
    if (!state.compress || item.compressed || !isCompressible(f)) return;
    item.compressed = true;
    setItem(item, 'uploading', 0, 'Mengompres foto…');
    try {
      var img = await decodeImage(f);
      var w = img.width, h = img.height;
      var scale = Math.min(1, PHOTO_MAX_PX / Math.max(w, h));
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; // latar putih untuk PNG transparan
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      if (img.close) img.close();
      var blob = await new Promise(function (r) { canvas.toBlob(r, 'image/jpeg', PHOTO_QUALITY); });
      canvas.width = canvas.height = 0;
      if (!blob || blob.size >= f.size * 0.9) return; // tidak cukup menghemat → pakai file asli
      var name = f.name.replace(/\.(jpe?g|png|webp)$/i, '') + '.jpg';
      item.originalSize = f.size;
      item.file = new File([blob], name, { type: 'image/jpeg', lastModified: f.lastModified });
    } catch (e) {
      console.warn('[SLC] Kompres gagal, pakai file asli', e);
    }
  }

  function decodeImage(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return decodeWithImg(file); });
    }
    return decodeWithImg(file);
  }

  function decodeWithImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }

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
    setItem(item, 'uploading', 0);
    try {
      await maybeCompress(item);
      var f = item.file;
      if (state.maxFileMb && f.size > state.maxFileMb * MB) {
        throw mkErr('Ukuran file melebihi batas ' + state.maxFileMb + ' MB.', 'APP');
      }
      setItem(item, 'uploading', 0);
      var s = await withRetry(function () {
        return api('start', {
          idToken: state.user.token,
          k: state.code,
          name: displayName(item),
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
          if (navigator.onLine === false) {
            setItem(item, 'retry', offset, 'Menunggu internet…');
            await waitOnline();
          } else if (err.corsFail && !state.directWorked) {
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
      setItem(item, 'done', item.file.size);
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
        if (!isRetryable(err)) throw err;
        if (navigator.onLine === false) {
          if (item) setItem(item, 'retry', item.sent, 'Menunggu internet…');
          await waitOnline();
          attempt--;
          continue;
        }
        if (attempt >= MAX_RETRY) throw err;
        if (item) setItem(item, 'retry', item.sent, 'Koneksi terputus, mencoba lagi (' + (attempt + 1) + ')…');
        await sleep(Math.min(30000, 1000 * Math.pow(2, attempt + 1)));
      }
    }
  }

  function waitOnline() {
    if (navigator.onLine !== false) return Promise.resolve();
    el.offline.hidden = false;
    return new Promise(function (resolve) {
      window.addEventListener('online', function onOnline() {
        window.removeEventListener('online', onOnline);
        el.offline.hidden = true;
        setTimeout(resolve, 1000);
      });
    });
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
    var nameText = document.createElement('span');
    var editor = document.createElement('label');
    editor.className = 'rename';
    var input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 100;
    input.value = item.base;
    input.setAttribute('aria-label', 'Nama file');
    input.setAttribute('enterkeyhint', 'done');
    input.addEventListener('input', function () { item.base = input.value; });
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') input.blur(); });
    var ext = document.createElement('span');
    ext.className = 'ext';
    ext.textContent = item.ext;
    editor.appendChild(input);
    editor.appendChild(ext);
    name.appendChild(nameText);
    name.appendChild(editor);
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
    var refs = { root: li, sub: sub, fill: fill, state: st, nameText: nameText, editor: editor, input: input };
    item.el = refs;
    setItem(item, item.status, 0);
    return refs;
  }

  function setItem(item, status, sent, note, noRetry) {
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
    e.editor.hidden = item.status !== 'draft';
    e.nameText.hidden = item.status === 'draft';
    e.nameText.textContent = item.status === 'error' && noRetry ? item.file.name : displayName(item);
    if (status === 'draft') {
      e.sub.textContent = formatSize(item.file.size);
      var del = document.createElement('button');
      del.className = 'icon-btn';
      del.type = 'button';
      del.textContent = '✕';
      del.setAttribute('aria-label', 'Hapus dari daftar');
      del.onclick = function () { removeItem(item); };
      e.state.appendChild(del);
    } else if (status === 'done') {
      e.sub.textContent = (item.originalSize ? formatSize(item.originalSize) + ' → ' : '') + formatSize(item.file.size) + ' · tersimpan';
      e.state.textContent = '✓ Selesai';
    } else if (status === 'error' && noRetry) {
      e.state.textContent = '✕';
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
    var items = state.items.filter(function (i) { return i.status !== 'draft'; });
    var total = items.length;
    if (!total) { el.summary.hidden = true; return; }
    var done = items.filter(function (i) { return i.status === 'done'; }).length;
    var failed = items.filter(function (i) { return i.status === 'error'; }).length;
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

  function storedGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function storedSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }

  // -------------------------------------------------------------------------
  // PWA: bisa dipasang di layar utama
  // -------------------------------------------------------------------------

  function setupPwa() {
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('[SLC] SW gagal', e); });
    }
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (standalone) return;
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      state.installPrompt = e;
      el.install.hidden = false;
    });
    el.install.addEventListener('click', function () {
      if (!state.installPrompt) return;
      state.installPrompt.prompt();
      state.installPrompt.userChoice.finally(function () {
        state.installPrompt = null;
        el.install.hidden = true;
      });
    });
    var ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod/i.test(ua) && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua)) el.iosHint.hidden = false;
  }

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
