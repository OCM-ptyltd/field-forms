// assessment.html: room measurements (Length / Width / Height) and the
// success-screen order. jsdom, the real page; nothing is sent (EmailJS and
// uploads are simulated).
//   NODE_PATH=<dir containing jsdom> node tests/assessment-measurements.test.cjs
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'assessment.html'), 'utf8');

function open(type, opts) {
  const o = opts || {};
  const sends = [];
  const dom = new JSDOM(HTML, {
    url: 'https://example.invalid/field-forms/assessment.html?' + (o.noPrefill ? '' : 'client=HomeRepair&claim=0991069&customer=SYNTHETIC%20CUSTOMER&address=19%20Synthetic%20St&jobfolderid=F1&') + 'type=' + encodeURIComponent(type || 'Trade Assessment'),
    runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.scrollTo = () => {}; w.alert = () => {}; w.confirm = () => true;
      w.HTMLElement.prototype.scrollIntoView = function () {};
      w.URL.createObjectURL = () => 'blob:preview';
      w.emailjs = { init() {}, send: (svc, tpl, params) => { sends.push({ params }); return Promise.resolve({ status: 200, text: 'OK' }); } };
      w.fetch = () => Promise.resolve({ json: async () => ({}) });
    },
  });
  const w = dom.window, d = w.document;
  const rooms = () => Array.from(d.querySelectorAll('#affectedRooms .affected-room'));
  // Fill a room row the way a worker does: pick a room, type each measurement.
  const fillRoom = (i, room, dims) => {
    while (rooms().length <= i) d.getElementById('addAffectedRoomBtn').click();
    const row = rooms()[i];
    const sel = row.querySelector('select');
    sel.value = room; sel.dispatchEvent(new w.Event('change'));
    const inputs = row.querySelectorAll('input');
    ['length', 'width', 'height'].forEach((k, j) => {
      if (dims && dims[k] !== undefined) { inputs[j].value = dims[k]; inputs[j].dispatchEvent(new w.Event('input')); }
    });
    return row;
  };
  const line = (label) => {
    const text = w.collectData();
    const m = text.split('\n').find((l) => l.startsWith(label + ': '));
    return m === undefined ? undefined : m.slice(label.length + 2);
  };
  const scopeSection = () => {
    const text = w.collectData();
    return text.split('--- SCOPE OF WORKS ---\n')[1].split('\n\nSpecialist Report:')[0];
  };
  const addScope = (roomText, works) => {
    w.showStep(5);
    const items = d.querySelectorAll('#scopeItems > div');
    let item = items[items.length - 1];
    if (item.querySelector('select').value || item.querySelector('textarea').value) { d.getElementById('addScopeItemBtn').click(); const all = d.querySelectorAll('#scopeItems > div'); item = all[all.length - 1]; }
    const sel = item.querySelector('select');
    const opt = Array.from(sel.options).find((o) => o.textContent === roomText);
    assert.ok(opt, 'scope option "' + roomText + '" among: ' + Array.from(sel.options).map((o) => o.textContent).join(' | '));
    sel.value = opt.value; sel.dispatchEvent(new w.Event('change'));
    const ta = item.querySelector('textarea'); ta.value = works; ta.dispatchEvent(new w.Event('input'));
    return item;
  };
  const sendNow = async () => {
    d.querySelectorAll('#photoChecklist .check-item').forEach((i) => { if (!i.querySelector('.check-box').classList.contains('ticked')) i.click(); });
    return w.submitForm();
  };
  return { w, d, sends, rooms, fillRoom, line, scopeSection, addScope, sendNow };
}

const results = [];
async function check(name, fn) {
  try { await fn(); results.push('PASS ' + name); } catch (e) { results.push('FAIL ' + name + ' :: ' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e)); }
}

(async () => {
  await check('each room has a room selector and three labelled, optional, decimal-keypad fields', async () => {
    const f = open();
    const row = f.rooms()[0];
    assert.ok(row.querySelector('.affected-room-top select'), 'room selector on its own line');
    const inputs = Array.from(row.querySelectorAll('.affected-room-dims input'));
    assert.equal(inputs.length, 3);
    assert.deepEqual(inputs.map((i) => f.d.querySelector('label[for="' + i.id + '"]').textContent), ['Length (m)', 'Width (m)', 'Height (m)']);
    inputs.forEach((i) => { assert.equal(i.getAttribute('inputmode'), 'decimal'); assert.equal(i.required, false); });
    assert.equal(f.d.querySelectorAll('input[placeholder*="L x W"]').length, 0, 'the old single box is gone');
  });

  await check('multiple rooms with decimal, partial and blank measurements: Areas Affected labels every value and omits blanks', async () => {
    const f = open();
    f.fillRoom(0, 'Lounge', { length: '5', width: '3.6', height: '2.4' });
    f.fillRoom(1, 'Bedroom 2', { length: '4.2', height: '2.7' });      // width left blank
    f.fillRoom(2, 'Kitchen', {});                                      // no measurements
    f.fillRoom(3, 'Hallway', { height: '2.40' });                      // height only, trailing zero
    assert.equal(f.line('Areas Affected'),
      'Lounge (Length 5 m, Width 3.6 m, Height 2.4 m); Bedroom 2 (Length 4.2 m, Height 2.7 m); Kitchen; Hallway (Height 2.4 m)');
  });

  await check('measurement entry: comma as decimal point, letters and a second point are dropped, "3." reads as 3', async () => {
    const f = open();
    const row = f.fillRoom(0, 'Laundry', { length: '2,4', width: '3.', height: '2.7m' });
    const [l, wd, h] = row.querySelectorAll('input');
    assert.equal(l.value, '2.4'); assert.equal(wd.value, '3.'); assert.equal(h.value, '2.7');
    l.value = '2.4.'; l.dispatchEvent(new f.w.Event('input')); assert.equal(l.value, '2.4', 'second point dropped');
    assert.equal(f.line('Areas Affected'), 'Laundry (Length 2.4 m, Width 3 m, Height 2.7 m)');
  });

  await check('a room with no room picked is left out; nothing entered reads "Not specified"', async () => {
    const f = open();
    assert.equal(f.line('Areas Affected'), 'Not specified');
    f.fillRoom(0, '', { length: '4' });
    assert.equal(f.line('Areas Affected'), 'Not specified');
  });

  await check('Scope of Works: room options and report lines carry the same labelled measurements', async () => {
    const f = open();
    f.fillRoom(0, 'Lounge', { length: '5', width: '3.6', height: '2.4' });
    f.fillRoom(1, 'Bedroom 2', { length: '4.2', height: '2.7' });
    f.fillRoom(2, 'Kitchen', {});
    f.addScope('Lounge (Length 5 m, Width 3.6 m, Height 2.4 m)', 'Replace ceiling plasterboard, set and paint');
    f.addScope('Bedroom 2 (Length 4.2 m, Height 2.7 m)', 'Paint walls');
    f.addScope('Kitchen', 'Replace kickboards');
    assert.equal(f.scopeSection(), [
      'Lounge (Length 5 m, Width 3.6 m, Height 2.4 m): Replace ceiling plasterboard, set and paint',
      'Bedroom 2 (Length 4.2 m, Height 2.7 m): Paint walls',
      'Kitchen: Replace kickboards',
    ].join('\n'));
  });

  await check('Scope of Works follows a measurement changed after the room was picked, and drops a removed room to "General"', async () => {
    const f = open();
    f.fillRoom(0, 'Lounge', { length: '5' });
    f.fillRoom(1, 'Ensuite', {});
    f.addScope('Lounge (Length 5 m)', 'Patch ceiling');
    f.addScope('Ensuite', 'Regrout');
    f.w.showStep(3);
    const lounge = f.rooms()[0].querySelectorAll('input');
    lounge[1].value = '3.6'; lounge[1].dispatchEvent(new f.w.Event('input'));
    f.rooms()[1].querySelector('.affected-room-remove').click();
    f.w.showStep(5);
    const sels = f.d.querySelectorAll('#scopeItems select');
    assert.equal(sels[0].options[sels[0].selectedIndex].textContent, 'Lounge (Length 5 m, Width 3.6 m)');
    assert.equal(sels[1].value, '', 'removed room cleared in the select');
    assert.equal(f.scopeSection(), 'Lounge (Length 5 m, Width 3.6 m): Patch ceiling\nGeneral: Regrout');
  });

  await check('Scope of Works with no affected rooms lists every room by name', async () => {
    const f = open();
    f.addScope('Bathroom', 'Replace vanity');
    assert.equal(f.scopeSection(), 'Bathroom: Replace vanity');
  });

  await check('Roof Inspection: Areas Affected uses the same labels', async () => {
    const f = open('Roof Inspection');
    f.fillRoom(0, 'Roof Space', { length: '8.5', width: '6' });
    assert.equal(f.line('Areas Affected'), 'Roof Space (Length 8.5 m, Width 6 m)');
    assert.ok(f.w.collectData().startsWith('=== ROOF INSPECTION REPORT ==='));
  });

  for (const [type, other] of [['Trade Assessment', 'Roof Inspection'], ['Roof Inspection', 'Trade Assessment']]) {
    await check(type + ': after a confirmed send, the "' + other + '" card sits directly under "Report sent!"; the Tradify reminder is only in the top banner', async () => {
      const f = open(type);
      f.fillRoom(0, 'Lounge', { length: '5' });
      await f.sendNow();
      assert.equal(f.sends.length, 1);
      assert.equal(f.d.getElementById('successScreen').style.display, 'block');
      const kids = Array.from(f.d.getElementById('successScreen').children);
      const names = kids.map((k) => k.className || k.id || '?');
      assert.deepEqual(names, ['success-icon', 'success-title', 'success-sub', 'switchReportBox']);
      assert.equal(f.d.getElementById('successScreen').textContent.indexOf('Tradify'), -1, 'no duplicate reminder at the bottom');
      const banner = f.d.getElementById('topBanner');
      assert.equal(banner.textContent, 'Upload all photos to Tradify before leaving site');
      assert.ok(banner.classList.contains('sent-reminder'));
      assert.equal(banner.previousElementSibling.tagName, 'HEADER', 'directly under the header');
      assert.ok(f.d.getElementById('switchReportTitle').textContent.indexOf('Need to complete a ' + other + '?') !== -1);
      assert.equal(f.d.getElementById('switchReportBtn').textContent, 'Start ' + other.toLowerCase() + ' report');
      assert.ok(f.sends[0].params.message.indexOf('Areas Affected: Lounge (Length 5 m)') !== -1, 'sent report carries the labelled line');
    });
  }

  await check('while filling in, the top banner still reads "Job details pre-filled by Liam"; a failed send leaves it unchanged', async () => {
    const f = open('Trade Assessment');
    const banner = f.d.getElementById('topBanner');
    assert.equal(banner.textContent, 'Job details pre-filled by Liam');
    assert.ok(!banner.classList.contains('sent-reminder'));
    f.w.emailjs.send = () => Promise.reject(new Error('offline'));
    await f.sendNow();
    assert.notEqual(f.d.getElementById('successScreen').style.display, 'block');
    assert.equal(f.d.getElementById('topBanner').textContent, 'Job details pre-filled by Liam');
  });

  for (const type of ['Trade Assessment', 'Roof Inspection']) {
    await check(type + ' opened without pre-filled details: no banner while filling in; the reminder appears on the success screen', async () => {
      const f = open(type, { noPrefill: true });
      assert.equal(f.d.getElementById('topBanner'), null);
      assert.equal(f.d.querySelector('header').nextElementSibling.className, 'progress-bar', 'nothing between the header and the progress bar');
      await f.sendNow();
      assert.equal(f.d.getElementById('successScreen').style.display, 'block');
      assert.equal(f.d.querySelectorAll('#topBanner').length, 1);
      const banner = f.d.getElementById('topBanner');
      assert.equal(banner.textContent, 'Upload all photos to Tradify before leaving site');
      assert.equal(banner.previousElementSibling.tagName, 'HEADER');
    });
  }

  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
  process.exit(failed ? 1 : 0);
})();
