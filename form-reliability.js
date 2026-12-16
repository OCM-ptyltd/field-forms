/*
 * OCM field forms - upload and submission reliability (shared by index.html,
 * assessment.html and leak.html).
 *
 * Photos: every photo is tracked on its own. A slow upload shows its progress;
 * a failed one keeps its thumbnail with Retry and Remove, and the other photos
 * in the same selection carry on. Nothing already uploaded is lost.
 *
 * Submit: allowed only when no photo is uploading or failed. One send at a
 * time (double taps are ignored). Every attempt carries the same Submission ID,
 * which the office intake uses to file a report once even if it arrives twice.
 * "Report sent" is shown only after the mail service confirms acceptance
 * (status 200). On a failed send nothing on the page is cleared. If the
 * service does not answer in time, the worker is told it could not be
 * confirmed and that sending again is safe. Each photo URL is handed to the
 * photo-move webhook once only, so a retry never copies a photo twice.
 */
(function (global) {
  'use strict';

  var cfg = { cloud: '', preset: '', uploadTimeoutMs: 180000, sendTimeoutMs: 45000 };
  var items = [];          // { id, file, tag, group, state, progress, url, ui, opts }
  var seq = 0;
  var listeners = [];
  var submission = { id: '', inFlight: false, accepted: false, attempts: 0, webhookCalls: 0 };
  var sentUrls = {};        // photo URLs already handed to the photo-move webhook

  function newId() {
    var rnd = '';
    try {
      var a = new Uint8Array(8);
      (global.crypto || global.msCrypto).getRandomValues(a);
      for (var i = 0; i < a.length; i++) rnd += ('0' + a[i].toString(16)).slice(-2);
    } catch (e) {
      rnd = Math.random().toString(16).slice(2, 18);
    }
    return 'OCM-SUB-' + Date.now().toString(36).toUpperCase() + '-' + rnd.toUpperCase();
  }

  function notify() {
    listeners.forEach(function (fn) { try { fn(); } catch (e) { /* UI only */ } });
  }

  function counts(group) {
    var c = { total: 0, done: 0, uploading: 0, failed: 0, progress: 0 };
    items.forEach(function (it) {
      if (group !== undefined && it.group !== group) return;
      c.total++;
      if (it.state === 'done') c.done++;
      else if (it.state === 'failed') c.failed++;
      else { c.uploading++; c.progress += it.progress || 0; }
    });
    return c;
  }

  // -- Upload one photo (XHR, so progress is visible on slow connections) -----
  function upload(it) {
    it.state = 'uploading';
    it.progress = 0;
    render(it);
    var xhr = new global.XMLHttpRequest();
    it.xhr = xhr;
    var settled = false;
    function fail(reason) {
      if (settled) return;
      settled = true;
      it.state = 'failed';
      it.error = reason;
      render(it);
    }
    xhr.open('POST', 'https://api.cloudinary.com/v1_1/' + cfg.cloud + '/image/upload');
    xhr.timeout = cfg.uploadTimeoutMs;
    if (xhr.upload) {
      xhr.upload.onprogress = function (e) {
        if (e && e.lengthComputable && e.total > 0) {
          it.progress = Math.min(99, Math.round((e.loaded / e.total) * 100));
          render(it);
        }
      };
    }
    xhr.onload = function () {
      if (settled) return;
      var data = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
      if (xhr.status >= 200 && xhr.status < 300 && data && data.secure_url) {
        settled = true;
        it.state = 'done';
        it.progress = 100;
        it.url = data.secure_url;
        try { it.opts.add(it.url); } catch (e) { /* form callback */ }
        render(it);
      } else {
        fail('the photo service refused it');
      }
    };
    xhr.onerror = function () { fail('no connection'); };
    xhr.ontimeout = function () { fail('it took too long'); };
    var fd = new global.FormData();
    fd.append('file', it.file);
    fd.append('upload_preset', cfg.preset);
    fd.append('tags', it.tag);
    fd.append('folder', 'ocm_photos');
    xhr.send(fd);
  }

  // -- Per-photo thumbnail with progress / Retry / Remove ----------------------
  function buildUi(it) {
    var doc = global.document;
    var wrap = doc.createElement('div');
    wrap.className = 'ocm-photo';
    wrap.style.cssText = 'position:relative;display:inline-block;margin:0 6px 6px 0;vertical-align:top;';
    var img = doc.createElement('img');
    img.className = 'photo-thumb';
    try { img.src = global.URL.createObjectURL(it.file); } catch (e) { /* preview only */ }
    var badge = doc.createElement('div');
    badge.className = 'ocm-photo-badge';
    badge.style.cssText = 'position:absolute;left:0;right:0;bottom:0;font-size:11px;font-weight:700;text-align:center;' +
      'padding:2px 0;color:#fff;background:rgba(0,0,0,0.55);border-radius:0 0 6px 6px;';
    var actions = doc.createElement('div');
    actions.className = 'ocm-photo-actions';
    actions.style.cssText = 'display:none;margin-top:4px;';
    var retry = doc.createElement('button');
    retry.type = 'button';
    retry.className = 'ocm-photo-retry';
    retry.textContent = 'Retry';
    retry.style.cssText = 'font-size:12px;padding:4px 8px;margin-right:4px;border-radius:6px;border:1px solid #2AABAB;background:#fff;color:#1A8A8A;';
    retry.addEventListener('click', function (e) { e.stopPropagation(); if (it.state === 'failed') upload(it); });
    var remove = doc.createElement('button');
    remove.type = 'button';
    remove.className = 'ocm-photo-remove';
    remove.textContent = 'Remove';
    remove.style.cssText = 'font-size:12px;padding:4px 8px;border-radius:6px;border:1px solid #ccc;background:#fff;color:#555;';
    remove.addEventListener('click', function (e) { e.stopPropagation(); removeItem(it); });
    actions.appendChild(retry);
    actions.appendChild(remove);
    wrap.appendChild(img);
    wrap.appendChild(badge);
    wrap.appendChild(actions);
    it.opts.thumbsEl.appendChild(wrap);
    it.ui = { wrap: wrap, img: img, badge: badge, actions: actions };
  }

  function render(it) {
    if (it.ui) {
      if (it.state === 'done') {
        it.ui.img.style.opacity = '1';
        it.ui.badge.textContent = '✓';
        it.ui.badge.style.background = 'rgba(26,138,138,0.85)';
        it.ui.actions.style.display = 'none';
      } else if (it.state === 'failed') {
        it.ui.img.style.opacity = '0.3';
        it.ui.badge.textContent = 'Failed';
        it.ui.badge.style.background = 'rgba(200,40,40,0.9)';
        it.ui.actions.style.display = 'block';
      } else {
        it.ui.img.style.opacity = '0.5';
        it.ui.badge.textContent = (it.progress || 0) + '%';
        it.ui.badge.style.background = 'rgba(0,0,0,0.55)';
        it.ui.actions.style.display = 'none';
      }
    }
    renderGroup(it.group, it.opts);
    notify();
  }

  function renderGroup(group, opts) {
    var c = counts(group);
    var statusEl = opts.statusEl;
    if (statusEl) {
      statusEl.classList.add('show');
      var parts = [];
      if (c.uploading) parts.push('Uploading ' + c.uploading + ' photo' + (c.uploading > 1 ? 's' : '') +
        ' (' + Math.round(c.progress / c.uploading) + '%)… keep this page open');
      if (c.done) parts.push(c.done + ' uploaded');
      if (c.failed) parts.push(c.failed + ' failed — tap Retry (or Remove)');
      statusEl.textContent = parts.length ? parts.join(' · ') : 'No photos';
      statusEl.style.color = c.failed ? '#B42318' : '';
    }
    if (opts.areaEl) {
      if (c.done) opts.areaEl.classList.add('has-photos');
      else opts.areaEl.classList.remove('has-photos');
    }
  }

  function removeItem(it) {
    if (it.state === 'uploading' && it.xhr) { try { it.xhr.abort(); } catch (e) { /* ignore */ } }
    if (it.state === 'done' && it.url) { try { it.opts.remove(it.url); } catch (e) { /* form callback */ } }
    items = items.filter(function (x) { return x !== it; });
    if (it.ui && it.ui.wrap.parentNode) it.ui.wrap.parentNode.removeChild(it.ui.wrap);
    renderGroup(it.group, it.opts);
    notify();
  }

  // -- Submit gating ----------------------------------------------------------
  function photosReady() {
    var c = counts();
    return c.uploading === 0 && c.failed === 0;
  }

  function gateMessage() {
    var c = counts();
    if (submission.accepted) return '';
    if (c.uploading) return 'Wait for ' + c.uploading + ' photo' + (c.uploading > 1 ? 's' : '') + ' to finish uploading before submitting.';
    if (c.failed) return c.failed + ' photo' + (c.failed > 1 ? 's' : '') + ' failed to upload. Tap Retry on ' +
      (c.failed > 1 ? 'them' : 'it') + ' (or Remove) before submitting.';
    return '';
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = global.setTimeout(function () {
        if (done) return;
        done = true;
        var err = new Error('no answer from the mail service');
        err.ocmUnknown = true;
        reject(err);
      }, ms);
      Promise.resolve(promise).then(function (v) {
        if (done) return;
        done = true; global.clearTimeout(t); resolve(v);
      }, function (e) {
        if (done) return;
        done = true; global.clearTimeout(t); reject(e);
      });
    });
  }

  var OCMForm = {
    init: function (options) {
      cfg.cloud = options.cloud;
      cfg.preset = options.preset;
      if (options.uploadTimeoutMs) cfg.uploadTimeoutMs = options.uploadTimeoutMs;
      if (options.sendTimeoutMs) cfg.sendTimeoutMs = options.sendTimeoutMs;
    },

    // files: FileList/array. opts: { tag, group, thumbsEl, statusEl, areaEl,
    // add(url), remove(url), max } - add/remove keep the form's own arrays in step.
    uploadFiles: function (files, opts) {
      if (!files || !files.length) return;
      var list = Array.prototype.slice.call(files, 0, opts.max || files.length);
      list.forEach(function (file) {
        var it = { id: ++seq, file: file, tag: opts.tag, group: opts.group, state: 'queued', progress: 0, url: '', opts: opts };
        items.push(it);
        buildUi(it);
        upload(it);
      });
    },

    // A photo group/section was deleted: forget its photos (and stop uploads).
    dropGroup: function (group) {
      items.filter(function (it) { return it.group === group; }).forEach(function (it) {
        if (it.state === 'uploading' && it.xhr) { try { it.xhr.abort(); } catch (e) { /* ignore */ } }
      });
      items = items.filter(function (it) { return it.group !== group; });
      notify();
    },

    // A new, blank report on the same page (Makesafe "new report"): new ID.
    reset: function () {
      items.forEach(function (it) {
        if (it.state === 'uploading' && it.xhr) { try { it.xhr.abort(); } catch (e) { /* ignore */ } }
      });
      items = [];
      submission = { id: '', inFlight: false, accepted: false, attempts: 0, webhookCalls: 0 };
      sentUrls = {};
      notify();
    },

    counts: counts,
    photosReady: photosReady,
    gateMessage: gateMessage,
    submissionId: function () {
      if (!submission.id) submission.id = newId();
      return submission.id;
    },
    state: function () {
      return { id: submission.id, inFlight: submission.inFlight, accepted: submission.accepted,
        attempts: submission.attempts, webhookCalls: submission.webhookCalls };
    },

    // Photo URLs from list not yet handed to the webhook; marks them as handed.
    takeUnsent: function (list) {
      return (list || []).filter(function (u) {
        if (!u || sentUrls[u]) return false;
        sentUrls[u] = true;
        return true;
      });
    },
    onChange: function (fn) { listeners.push(fn); },

    // Keeps a submit button disabled with a visible reason while photos are
    // not ready, a send is in flight, or the report has been accepted.
    gate: function (button, noticeEl) {
      function apply() {
        var msg = gateMessage();
        var blocked = !!msg || submission.inFlight || submission.accepted;
        button.disabled = blocked;
        button.style.opacity = blocked ? '0.5' : '';
        if (noticeEl) {
          noticeEl.textContent = msg;
          noticeEl.style.display = msg ? 'block' : 'none';
        }
      }
      listeners.push(apply);
      apply();
    },

    // opts: { send(submissionId) -> Promise (EmailJS), webhook(submissionId) -> false if nothing to send,
    //         overlayEl, errorEl, onAccepted() }
    // Resolves 'ACCEPTED' | 'FAILED' | 'UNCONFIRMED' | 'BUSY' | 'NOT_READY' | 'ALREADY_ACCEPTED'.
    submit: function (opts) {
      if (submission.accepted) return Promise.resolve('ALREADY_ACCEPTED');
      if (submission.inFlight) return Promise.resolve('BUSY');
      if (!photosReady()) {
        if (opts.errorEl) { opts.errorEl.textContent = gateMessage(); opts.errorEl.classList.add('show'); }
        return Promise.resolve('NOT_READY');
      }
      var id = OCMForm.submissionId();
      submission.inFlight = true;
      submission.attempts++;
      notify();
      if (opts.errorEl) opts.errorEl.classList.remove('show');
      if (opts.overlayEl) opts.overlayEl.classList.add('show');
      if (opts.webhook) {
        // The form passes only photos not yet handed over (takeUnsent).
        try { if (opts.webhook(id) !== false) submission.webhookCalls++; } catch (e) { /* the email carries the report */ }
      }
      var sending;
      try { sending = opts.send(id); } catch (e) { sending = Promise.reject(e); }
      function accept() {
        if (submission.accepted) return;
        submission.accepted = true;
        submission.inFlight = false;
        if (opts.overlayEl) opts.overlayEl.classList.remove('show');
        if (opts.errorEl) opts.errorEl.classList.remove('show');
        notify();
        try { opts.onAccepted(); } catch (e) { /* UI only */ }
      }
      function isAccepted(res) { return !!res && Number(res.status) === 200; }
      // A late confirmation after a timeout still counts.
      Promise.resolve(sending).then(function (res) { if (isAccepted(res)) accept(); }, function () {});
      return withTimeout(sending, cfg.sendTimeoutMs).then(function (res) {
        if (!isAccepted(res)) throw new Error('the mail service did not confirm (status ' + (res && res.status) + ')');
        accept();
        return 'ACCEPTED';
      }).catch(function (err) {
        if (submission.accepted) return 'ACCEPTED';
        submission.inFlight = false;
        if (opts.overlayEl) opts.overlayEl.classList.remove('show');
        var unknown = !!(err && err.ocmUnknown);
        if (opts.errorEl) {
          opts.errorEl.textContent = unknown
            ? 'We could not confirm your report reached the office. Everything you entered is still here. Tap Submit again - the office will only receive it once.'
            : 'Your report was NOT sent (' + ((err && (err.text || err.message)) || 'send failed') + '). Everything you entered and your photos are still here. Check your signal and tap Submit again.';
          opts.errorEl.classList.add('show');
          try { opts.errorEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* jsdom */ }
        }
        notify();
        return unknown ? 'UNCONFIRMED' : 'FAILED';
      });
    }
  };

  global.OCMForm = OCMForm;
})(typeof window !== 'undefined' ? window : this);
