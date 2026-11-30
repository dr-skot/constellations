#!/usr/bin/env node
// The letter picker's stepping logic (js/letter-picker.js), over the real 88 names.
//
// Run:  node test/letter-picker.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const jsDir = path.join(__dirname, '..', 'js');
for (const f of ['data.js', 'letter-picker.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(jsDir, f), 'utf8'), { filename: f });
}

const failures = [];
const check = (name, ok, detail) => ok ? console.log(`OK: ${name}`)
  : (failures.push(name), console.log(`FAIL: ${name}` + (detail ? ` — ${detail}` : '')));

const NAMES = C.map(c => c.name).sort((a, b) => a.localeCompare(b));
check('the catalog has 88 names', NAMES.length === 88, String(NAMES.length));

// Walk every path of keys from the empty prefix. Each names step is a leaf.
const reached = new Set();
let biggest = 0, keyless = [], stuck = [];
(function walk(prefix, depth) {
  if (depth > 30) { stuck.push(prefix); return; }
  const step = letterPickerStep(NAMES, prefix);
  if (step.names) {
    biggest = Math.max(biggest, step.names.length);
    if (step.names.length === 0) keyless.push(prefix);
    step.names.forEach(n => reached.add(n));
    return;
  }
  if (step.keys.length === 0) keyless.push(prefix);
  for (const k of step.keys) {
    if (k === prefix) { stuck.push(prefix); continue; }
    walk(k, depth + 1);
  }
})('', 0);

check('every name is reachable by taking keys', NAMES.every(n => reached.has(n)),
  NAMES.filter(n => !reached.has(n)).join(', '));
check('no names step shows more than 6', biggest <= 6, String(biggest));
check('no step is empty', keyless.length === 0, keyless.join(', '));
check('no key repeats its own prefix', stuck.length === 0, stuck.join(', '));

const top = letterPickerStep(NAMES, '');
check('the empty prefix shows keys, never names', !!top.keys && !top.names);
check('one key per first letter', top.keys.every(k => k.length === 1)
  && top.keys.length === new Set(NAMES.map(n => n[0])).size, top.keys.join(''));

const c = letterPickerStep(NAMES, 'C');
check('C offers second-letter keys including Ca and Co',
  !!c.keys && c.keys.includes('Ca') && c.keys.includes('Co'), JSON.stringify(c));

const ca = letterPickerStep(NAMES, 'Ca');
check('Ca still offers keys', !!ca.keys && ca.keys.includes('Can'), JSON.stringify(ca));

const can = letterPickerStep(NAMES, 'Can');
check('Can lists its four names', JSON.stringify(can.names)
  === JSON.stringify(['Cancer', 'Canes Venatici', 'Canis Major', 'Canis Minor']), JSON.stringify(can));

const b = letterPickerStep(NAMES, 'B');
check('a lone name still ends on a name button', JSON.stringify(b.names) === '["Boötes"]',
  JSON.stringify(b));

check('a step past the names step keeps narrowing',
  JSON.stringify(letterPickerStep(NAMES, 'Cor').names)
  === JSON.stringify(['Corona Australis', 'Corona Borealis', 'Corvus']));

check('typing lower case extends to the canonical slice',
  extendLetterPrefix(NAMES, 'Co', 'r') === 'Cor', extendLetterPrefix(NAMES, 'Co', 'r'));
check('an upper-case key extends the same way',
  extendLetterPrefix(NAMES, 'Co', 'R') === 'Cor');
check('the first key from empty is canonical', extendLetterPrefix(NAMES, '', 'c') === 'C');
check('a space continues a two-word name',
  extendLetterPrefix(NAMES, 'Canis', ' ') === 'Canis ');
check('a key no name continues with is refused', extendLetterPrefix(NAMES, 'Co', 'x') === null);
check('a key past a full name is refused', extendLetterPrefix(NAMES, 'Crux', 'a') === null);

if (failures.length === 0) { console.log('✅ ALL PASSED'); process.exit(0); }
else { console.log(`❌ ${failures.length} FAILURE(S)`); process.exit(1); }
