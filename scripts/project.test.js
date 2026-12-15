import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./project.js', import.meta.url));
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'po project '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = name => path.join(cwd, name);
  const put = (name, source) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), source);
  };
  function call(...args) {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 210000 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw Error(r.stderr);
    return r.stdout;
  }
  return { file, put, call };
}

test('Python package, nested scopes and real native extension', t => {
  const { file, put, call } = fixture(t);
  put('src/pkg/__init__.py', 'from .calc import twice\n');
  put('src/pkg/calc.py', 'def twice(value):\n    return value * 2\n');
  put('src/main.py', [
    'from pkg import twice', 'value = 100', 'def outer(value):',
    '    class Counter:', '        value = 3', '        def step(self):',
    '            nonlocal value', '            value += self.value',
    '            return twice(value=value)', '    return Counter()',
    'c = outer(2)', 'assert (c.step(), c.step(), value) == (10, 16, 100)', 'print("ok")'
  ].join('\n'));
  call('build', 'src', 'out', 'pkg/calc.py');
  assert.ok(fs.readdirSync(file('out/pkg')).some(n => /^calc.*\.(pyd|so)$/.test(n)));
  assert.ok(!fs.existsSync(file('out/pkg/calc.py')));
  call('compare', 'src', 'out', 'main.py');
});

test('ESM, dynamic import, CJS, package metadata and output mismatch', t => {
  const { put, call, file } = fixture(t);
  put('src/package.json', '{"type":"module"}');
  put('src/lib/util.cjs', 'module.exports = require("./data.json").number;');
  put('src/lib/data.json', '{"number":6}');
  put('src/lib/a.mjs', 'import n from "./util.cjs"; export const answer = n * 7;');
  put('src/main.js', '#!/usr/bin/env node\nconst {answer} = await import("./lib/a.mjs"); console.log(answer);');
  call('build', 'src', 'out');
  assert.ok(fs.readFileSync(file('out/main.js'), 'utf8').startsWith('#!/usr/bin/env node\n'));
  call('compare', 'src', 'out', 'main.js');
  put('out/lib/data.json', '{"number":9}');
  assert.throws(() => call('compare', 'src', 'out', 'main.js'), /Output mismatch/);
});

test('invalid Python is rejected without partial publication', t => {
  const { put, file, call } = fixture(t);
  put('src/a.py', 'def bad():\n    nonlocal missing\n');
  assert.throws(() => call('build', 'src', 'out'), /nonlocal/);
  assert.ok(!fs.existsSync(file('out')));
});

test('detached Ed25519 signature covers paths, additions, removals and changes', t => {
  const { put, file, call } = fixture(t);
  put('dist/lib/data.txt', 'one');
  call('keygen', 'keys');
  call('sign', 'dist', 'keys/private.pem', 'release.sig');
  const check = () => call('verify', 'dist', 'keys/public.pem', 'release.sig');
  check();
  put('dist/lib/data.txt', 'two');
  assert.throws(check, /Invalid signature/);
  put('dist/lib/data.txt', 'one');
  put('dist/new.txt', 'extra');
  assert.throws(check, /Invalid signature/);
  fs.unlinkSync(file('dist/new.txt'));
  fs.unlinkSync(file('dist/lib/data.txt'));
  assert.throws(check, /Invalid signature/);
  put('dist/lib/renamed.txt', 'one');
  assert.throws(check, /Invalid signature/);
});
