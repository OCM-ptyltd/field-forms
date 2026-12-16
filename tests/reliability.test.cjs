// Field-form reliability tests (jsdom, the real pages). Nothing is sent:
// Cloudinary (XHR), EmailJS and the photo webhook (fetch) are simulated.
//   NODE_PATH=<dir containing jsdom> node tests/reliability.test.cjs [--published-dir <dir>]
// --published-dir: the currently published files, for the negative control.
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const argPub = process.argv.indexOf('--published-dir');
const PUBLISHED = argPub > -1 ? process.argv[argPub + 1] : null;
const MODULE = fs.readFileSync(path.join(ROOT, 'form-reliability.js'), 'utf8');

const FORMS = {
  'index.html': { multiInput: 'beforeLibraryInput', urls: (w) => w.eval('photos.before'), group: null },
  'assessment.html': { multiInput: null, urls: (w) => w.eval('roomSections[0].urls'), group: 'assessment' },
  'leak.html': { multiInput: null, urls: (w) => w.eval('photoGroups[0].urls'), group: 'leak' },
};

function open(file, dir, opts) {
  const o = opts || {};
  let html = fs.readFileSync(path.join(dir || ROOT, file), 'utf8');
  // The pages carry the module inline (tools/inline-reliability.cjs).
  const xhrs = [];
  const sends = [];
  const webhooks = [];
  const dom = new JSDOM(html, {
    url: 'https://example.invalid/field-forms/' + file + '?client=HomeRepair&claim=0991069&customer=SYNTHETIC%20CUSTOMER&address=19%20Synthetic%20St&jobfolderid=F1&type=Trade%20Assessment',
    runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.scrollTo = () => {}; w.alert = () => {}; w.confirm = () => true;
      w.HTMLElement.prototype.scrollIntoView = function () {};
      w.URL.createObjectURL = () => 'blob:preview';
      w.emailjs = { init() {}, send: (svc, tpl, params) => { const call = { params }; sends.push(call); return o.send ? o.send(call, sends.length) : Promise.resolve({ status: 200, text: 'OK' }); } };
      w.fetch = (url, init) => {
        if (String(url).indexOf('script.google.com') !== -1) { webhooks.push(JSON.parse(decodeURIComponent(String(init.body).slice(5)))); return Promise.resolve({}); }
        // The published pages upload with fetch(): answer per test.
        return o.fetchUpload ? o.fetchUpload(url) : Promise.resolve({ json: async () => ({ secure_url: 'https://res.example/u.jpg' }) });
      };
      class FakeXHR {
        constructor() { this.upload = {}; this.status = 0; this.responseText = ''; xhrs.push(this); }
        open(m, u) { this.url = u; }
        send(body) { this.body = body; this.sent = true; }
        abort() { this.aborted = true; }
        progress(loaded, total) { this.upload.onprogress && this.upload.onprogress({ lengthComputable: true, loaded, total }); }
        ok(url) { this.status = 200; this.responseText = JSON.stringify({ secure_url: url }); this.onload && this.onload(); }
        bad() { this.status = 400; this.responseText = JSON.stringify({ error: { message: 'bad' } }); this.onload && this.onload(); }
        fail() { this.onerror && this.onerror(); }
      }
      w.XMLHttpRequest = FakeXHR;
    },
  });
  const w = dom.window, d = w.document;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const pick = (n) => Array.from({ length: n }, (_, i) => new w.File(['x'.repeat(10)], 'p' + i + '.jpg', { type: 'image/jpeg' }));
  // Select photos in the form's own multi-photo area (real change event).
  const select = (n) => {
    let input;
    if (FORMS[file].multiInput) input = d.getElementById(FORMS[file].multiInput);
    else {
      if (file === 'assessment.html' && !w.eval('roomSections.length')) w.eval('addRoomSection()');
      input = d.querySelector(file === 'assessment.html' ? '#section_room_1 input[type=file]' : '#pgDiv_pg_1 input[type=file]');
    }
    Object.defineProperty(input, 'files', { value: pick(n), configurable: true });
    input.dispatchEvent(new w.Event('change'));
    return input;
  };
  const tickAll = () => d.querySelectorAll('#photoChecklist .check-item').forEach((i) => { if (!i.querySelector('.check-box').classList.contains('ticked')) i.click(); });
  const btn = () => d.getElementById('submitBtn') || d.querySelector('.btn-submit');
  const success = () => d.getElementById('successScreen').style.display === 'block';
  const error = () => d.getElementById('submitError');
  return { w, d, xhrs, sends, webhooks, tick, select, tickAll, btn, success, error, urls: () => [...FORMS[file].urls(w)] };
}

const results = [];
async function check(name, fn) {
  try { await fn(); results.push('PASS ' + name); } catch (e) { results.push('FAIL ' + name + ' :: ' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e)); }
}
const idOf = (call) => (/Submission ID: (OCM-SUB-[A-Z0-9-]+)/.exec(call.params.message) || [])[1];

(async () => {
  for (const file of Object.keys(FORMS)) {
    await check(file + ': slow upload shows progress; Submit is held until every photo is uploaded', async () => {
      const f = open(file);
      f.select(2);
      assert.equal(f.xhrs.length, 2, 'both photos upload at once');
      f.xhrs[0].progress(50, 100);
      const status = f.d.querySelector('.upload-status.show').textContent;
      assert.match(status, /Uploading 2 photos \(25%\)/);
      assert.ok([...f.d.querySelectorAll('.ocm-photo-badge')].some((b) => b.textContent === '50%'));
      assert.equal(f.btn().disabled, true);
      assert.match(f.d.getElementById('photoGateNotice').textContent, /Wait for 2 photos/);
      f.xhrs[0].ok('https://res.example/a.jpg'); f.xhrs[1].ok('https://res.example/b.jpg');
      assert.equal(f.btn().disabled, false);
      assert.deepEqual(f.urls(), ['https://res.example/a.jpg', 'https://res.example/b.jpg']);
      assert.match(f.d.querySelector('.upload-status.show').textContent, /2 uploaded/);
    });

    await check(file + ': a failed photo keeps the others, offers Retry, blocks Submit, and retries without losing anything', async () => {
      const f = open(file);
      f.w.document.getElementById('customerName').value = 'ENTERED BY WORKER';
      f.select(3);
      f.xhrs[0].ok('https://res.example/1.jpg'); f.xhrs[1].fail(); f.xhrs[2].ok('https://res.example/3.jpg');
      assert.deepEqual(f.urls(), ['https://res.example/1.jpg', 'https://res.example/3.jpg'], 'the rest of the selection still uploaded');
      assert.match(f.d.querySelector('.upload-status.show').textContent, /1 failed/);
      assert.equal(f.btn().disabled, true);
      f.tickAll();
      const r = await f.w.submitForm();
      assert.equal(r, 'NOT_READY'); assert.equal(f.sends.length, 0, 'nothing sent with a failed photo');
      f.d.querySelector('.ocm-photo-retry:not([style*="display: none"])') ;
      const retry = [...f.d.querySelectorAll('.ocm-photo')].find((p) => p.querySelector('.ocm-photo-badge').textContent === 'Failed').querySelector('.ocm-photo-retry');
      retry.click();
      assert.equal(f.xhrs.length, 4, 'only the failed photo is re-sent');
      f.xhrs[3].ok('https://res.example/2.jpg');
      assert.deepEqual(f.urls().sort(), ['https://res.example/1.jpg', 'https://res.example/2.jpg', 'https://res.example/3.jpg']);
      assert.equal(f.btn().disabled, false);
      assert.equal(f.d.getElementById('customerName').value, 'ENTERED BY WORKER');
    });

    await check(file + ': Remove clears a failed photo and unblocks Submit', async () => {
      const f = open(file);
      f.select(2); f.xhrs[0].ok('https://res.example/1.jpg'); f.xhrs[1].bad();
      assert.equal(f.btn().disabled, true);
      [...f.d.querySelectorAll('.ocm-photo')].find((p) => p.querySelector('.ocm-photo-badge').textContent === 'Failed').querySelector('.ocm-photo-remove').click();
      assert.equal(f.btn().disabled, false);
      assert.deepEqual(f.urls(), ['https://res.example/1.jpg']);
    });

    await check(file + ': a failed send shows NOT sent, keeps every entry and photo, and a retry is accepted once with the same Submission ID', async () => {
      const f = open(file, null, { send: (c, n) => n === 1 ? Promise.reject({ status: 500, text: 'Server Error' }) : Promise.resolve({ status: 200, text: 'OK' }) });
      f.d.getElementById('customerName').value = 'ENTERED BY WORKER';
      f.select(1); f.xhrs[0].ok('https://res.example/1.jpg');
      f.tickAll();
      assert.equal(await f.w.submitForm(), 'FAILED');
      assert.equal(f.success(), false, 'no false success');
      assert.ok(f.error().classList.contains('show')); assert.match(f.error().textContent, /NOT sent/);
      assert.equal(f.d.getElementById('customerName').value, 'ENTERED BY WORKER');
      assert.deepEqual(f.urls(), ['https://res.example/1.jpg']);
      assert.equal(f.btn().disabled, false, 'worker can try again');
      assert.equal(await f.w.submitForm(), 'ACCEPTED');
      assert.equal(f.success(), true);
      assert.equal(f.sends.length, 2);
      assert.ok(idOf(f.sends[0]) && idOf(f.sends[0]) === idOf(f.sends[1]), 'same Submission ID on the retry');
      assert.equal(f.webhooks.length, 1, 'photos handed to the webhook once');
      assert.equal(f.webhooks[0].submissionId, idOf(f.sends[0]));
      assert.equal(f.btn().disabled, true, 'no further submits after acceptance');
      assert.equal(await f.w.submitForm(), 'ALREADY_ACCEPTED'); assert.equal(f.sends.length, 2);
    });

    await check(file + ': repeated clicks while sending send exactly once', async () => {
      let resolve; const f = open(file, null, { send: () => new Promise((r) => { resolve = r; }) });
      f.select(1); f.xhrs[0].ok('https://res.example/1.jpg'); f.tickAll();
      const first = f.w.submitForm();
      const again = await Promise.all([f.w.submitForm(), f.w.submitForm(), f.w.submitForm()]);
      assert.deepEqual(again, ['BUSY', 'BUSY', 'BUSY']);
      assert.equal(f.btn().disabled, true);
      assert.equal(f.sends.length, 1);
      resolve({ status: 200, text: 'OK' });
      assert.equal(await first, 'ACCEPTED');
      assert.equal(f.sends.length, 1); assert.equal(f.webhooks.length, 1);
    });

    await check(file + ': accepted but response lost: "could not confirm", retry reuses the Submission ID', async () => {
      const f = open(file, null, { send: (c, n) => n === 1 ? new Promise(() => {}) : Promise.resolve({ status: 200, text: 'OK' }) });
      f.w.OCMForm.init({ cloud: 'dvho4onps', preset: 'ocm_photos', sendTimeoutMs: 20 });
      f.select(1); f.xhrs[0].ok('https://res.example/1.jpg'); f.tickAll();
      assert.equal(await f.w.submitForm(), 'UNCONFIRMED');
      assert.match(f.error().textContent, /could not confirm/); assert.match(f.error().textContent, /only receive it once/);
      assert.equal(f.success(), false);
      assert.equal(await f.w.submitForm(), 'ACCEPTED');
      assert.equal(idOf(f.sends[0]), idOf(f.sends[1]), 'same ID: intake files it once (Apps Script dedupe test)');
      assert.equal(f.webhooks.length, 1);
    });

    await check(file + ': success only on confirmed acceptance (a non-200 answer is not success); a late confirmation still shows success', async () => {
      const f = open(file, null, { send: () => Promise.resolve({ status: 0, text: '' }) });
      f.select(1); f.xhrs[0].ok('https://res.example/1.jpg'); f.tickAll();
      assert.equal(await f.w.submitForm(), 'FAILED'); assert.equal(f.success(), false);
      let late; const g = open(file, null, { send: () => new Promise((r) => { late = r; }) });
      g.w.OCMForm.init({ cloud: 'dvho4onps', preset: 'ocm_photos', sendTimeoutMs: 20 });
      g.select(1); g.xhrs[0].ok('https://res.example/1.jpg'); g.tickAll();
      assert.equal(await g.w.submitForm(), 'UNCONFIRMED');
      late({ status: 200, text: 'OK' }); await g.tick();
      assert.equal(g.success(), true, 'late confirmation');
    });

    if (FORMS[file].group) {
      await check(file + ': deleting a photo group with an upload in progress unblocks Submit', async () => {
        const f = open(file);
        f.select(1);
        assert.equal(f.btn().disabled, true);
        if (file === 'assessment.html') f.w.eval("removeRoomSection('room_1')");
        else f.d.querySelector('#pgDiv_pg_1 button').click();
        assert.equal(f.btn().disabled, false);
        assert.equal(f.xhrs[0].aborted, true);
      });
    }

    if (PUBLISHED) {
      await check(file + ' (PUBLISHED, negative control): a failed send still shows "Report sent"', async () => {
        const f = open(file, PUBLISHED, { send: () => Promise.reject({ status: 500, text: 'Server Error' }) });
        f.tickAll();
        await f.w.submitForm(); await f.tick();
        assert.equal(f.success(), true, 'the published page reports success although the email failed');
      });
      await check(file + ' (PUBLISHED, negative control): a double tap sends twice', async () => {
        const f = open(file, PUBLISHED);
        f.tickAll();
        await Promise.all([f.w.submitForm(), f.w.submitForm()]);
        assert.equal(f.sends.length, 2);
      });
    }
  }
  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
