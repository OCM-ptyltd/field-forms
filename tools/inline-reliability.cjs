// Inlines form-reliability.js into index.html, assessment.html and leak.html so
// each form stays a single self-contained page (no extra network request that
// could fail on site). Edit form-reliability.js, then run:
//   node tools/inline-reliability.cjs          (write)
//   node tools/inline-reliability.cjs --check  (exit 1 if any page is out of date)
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'form-reliability.js'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
const block = '<script id="ocm-form-reliability">\n/* Generated from form-reliability.js by tools/inline-reliability.cjs - edit that file, not this block. */\n' + src + '\n</script>';
const check = process.argv.includes('--check');
let stale = 0;
for (const f of ['index.html', 'assessment.html', 'leak.html']) {
  const file = path.join(root, f);
  const raw = fs.readFileSync(file, 'utf8');
  const crlf = raw.includes('\r\n');
  let s = raw.replace(/\r\n/g, '\n');
  const re = /<script src="form-reliability\.js"><\/script>|<script id="ocm-form-reliability">[\s\S]*?<\/script>/;
  if (!re.test(s)) throw new Error(f + ': no reliability script slot');
  const next = s.replace(re, () => block);
  if (next !== s) {
    stale++;
    if (!check) fs.writeFileSync(file, crlf ? next.replace(/\n/g, '\r\n') : next);
  }
  console.log((next === s ? 'up to date ' : (check ? 'STALE      ' : 'inlined    ')) + f);
}
if (check && stale) process.exit(1);
