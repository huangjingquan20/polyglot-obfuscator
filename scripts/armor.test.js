import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { obfuscate, ObfuscationError } from '../src/core/index.js';
import { compileToVM } from '../src/core/armor/js-vm.js';
import { resolvePython, buildPythonShell } from '../src/core/armor/py-armor.js';
import { normalizeArmor } from '../src/core/armor/index.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'po-armor-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

function runNode(file, extra = []) {
  return spawnSync(process.execPath, [...extra, file], { encoding: 'utf8', timeout: 60000 });
}

function pythonAvailable() {
  const probe = spawnSync(resolvePython(), ['-I', '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', timeout: 20000 });
  return probe.status === 0 && probe.stdout.trim() === '3';
}

function write(name, content) {
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

const OFF = { vm: false, bytecode: false };
const cfg = (over) => ({ enabled: true, pack: true, antiDebug: false, ...OFF, ...over });

test('armor option normalization is language aware', () => {
  assert.equal(normalizeArmor('none').enabled, false);
  assert.deepEqual(normalizeArmor('pack'), cfg({}));
  assert.deepEqual(normalizeArmor('antidebug'), cfg({ antiDebug: true }));
  // JavaScript strong mode: custom bytecode VM, exposed only as 'vm'
  assert.deepEqual(normalizeArmor('vm', 'javascript'), cfg({ vm: true }));
  assert.deepEqual(normalizeArmor('vm+antidebug', 'javascript'), cfg({ vm: true, antiDebug: true }));
  // 'full' really means everything available for the language
  assert.deepEqual(normalizeArmor('full', 'javascript'), cfg({ vm: true, antiDebug: true }));
  // Python strong mode is a different feature with its own name: 'bytecode'
  assert.deepEqual(normalizeArmor('bytecode', 'python'), cfg({ bytecode: true }));
  assert.deepEqual(normalizeArmor('bytecode+antidebug', 'python'), cfg({ bytecode: true, antiDebug: true }));
  assert.deepEqual(normalizeArmor('full', 'python'), cfg({ bytecode: true, antiDebug: true }));
  assert.deepEqual(normalizeArmor({ antiDebug: true }), cfg({ antiDebug: true }));
  assert.deepEqual(normalizeArmor({ bytecode: true }, 'python'), cfg({ bytecode: true }));

  const invalid = (e) => e instanceof ObfuscationError && e.code === 'INVALID_ARMOR';
  // the two strong modes are never aliased
  assert.throws(() => normalizeArmor('vm', 'python'), invalid);
  assert.throws(() => normalizeArmor('bytecode', 'javascript'), invalid);
  assert.throws(() => normalizeArmor({ vm: true }, 'python'), invalid);
  assert.throws(() => normalizeArmor({ bytecode: true }, 'javascript'), invalid);
  assert.throws(() => normalizeArmor('vm+unknown'), invalid);
  assert.throws(() => normalizeArmor('bogus'), invalid);
  assert.throws(() => normalizeArmor({}), invalid);
});

test('javascript: pack shell decrypts and executes at runtime', async () => {
  const src = 'const secret = 6 * 7; console.log("answer", secret);';
  const out = await obfuscate(src, 'javascript', 'light', {}, 'pack');
  assert.ok(!out.code.includes('secret'));
  assert.ok(!out.code.includes('6 * 7'));
  const file = write('pack.js', out.code);
  const res = runNode(file);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'answer 42');
  // integrity: tampering with the ciphertext must fail closed
  const tampered = out.code.replace(/[A-Za-z0-9+/]{40}/, (m) => m.slice(0, 39) + (m[39] === 'A' ? 'B' : 'A'));
  const bad = runNode(write('tampered.js', tampered));
  assert.notEqual(bad.status, 0);
});

test('javascript: anti-debug shell runs normally, trips when Function.toString is hooked', async () => {
  const out = await obfuscate('console.log("ok")', 'javascript', 'light', {}, 'antidebug');
  const clean = runNode(write('ad.js', out.code));
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout.trim(), 'ok');
  const preload = write('preload.cjs', "Function.prototype.toString = function () { return 'hooked'; };\n");
  const hooked = runNode(path.join(dir, 'ad.js'), ['--require', preload]);
  assert.notEqual(hooked.status, 0);
  assert.ok(!hooked.stdout.includes('ok'));
});

test('javascript: virtualization shell executes bytecode, not source', async () => {
  const src = [
    'function sumTo(limit) { let total = 0; for (let i = 1; i <= limit; i++) total += i; return total; }',
    'const makeCounter = (start) => { let n = start; return () => { return ++n; }; };',
    'const counter = makeCounter(10);',
    'const obj = { a: 1, b: "two", list: [1, 2, 3] };',
    'obj.a += 5; obj.list.push(4);',
    'let keys = []; for (const k in obj) keys.push(k);',
    'let evens = 0; for (const v of obj.list) { if (v % 2 === 0) evens += v; }',
    'let sw = ""; switch (counter()) { case 11: sw = "eleven"; break; default: sw = "other"; }',
    'console.log(sumTo(10), counter(), obj.a, obj.b, obj.list.join("-"), keys.join("|"), evens, sw);',
    'console.log(0 ?? "x", null ?? "y", false || "z", 1 && "w", typeof missingName);',
  ].join('\n');
  const original = runNode(write('vm-orig.js', src));
  assert.equal(original.status, 0, original.stderr);
  const out = await obfuscate(src, 'javascript', 'light', {}, 'vm');
  assert.ok(!out.code.includes('sumTo'));
  assert.ok(!out.code.includes('makeCounter'));
  const file = write('vm.js', out.code);
  const nodeRes = runNode(file);
  assert.equal(nodeRes.status, 0, nodeRes.stderr);
  assert.equal(nodeRes.stdout, original.stdout);
});

test('javascript: syntax outside the VM subset falls back to pack+antidebug with a notice', async () => {
  const src = 'class Counter { constructor() { this.n = 0; } inc() { this.n += 1; return this.n; } } console.log(new Counter().inc());';
  const out = await obfuscate(src, 'javascript', 'light', {}, 'vm');
  assert.ok(out.notice, 'fallback must be reported');
  assert.match(out.notice, /降级/);
  assert.match(out.notice, /加壳 \+ 反调试/);
  // the fallback artifact still runs and stays protected by the shell
  assert.ok(out.code.includes('armorRuntime'));
  assert.ok(!out.code.includes('class Counter'));
  const res = runNode(write('vm-fallback.js', out.code));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), '1');

  const full = await obfuscate('async function f() { return 1; } f();', 'javascript', 'light', {}, 'full');
  assert.ok(full.notice, 'full also falls back rather than failing');
});

test('python: pack / antidebug / bytecode / full shells execute identically', { skip: !pythonAvailable() }, async () => {
  const src = 'def f(n):\n    total = 0\n    for i in range(n):\n        total += i\n    return total\nprint("sum", f(10))\n';
  const expected = spawnSync(resolvePython(), ['-B', write('py_orig.py', src)], { encoding: 'utf8', timeout: 30000 });
  assert.equal(expected.status, 0, expected.stderr);
  for (const mode of ['pack', 'antidebug', 'bytecode', 'bytecode+antidebug', 'full']) {
    const out = await obfuscate(src, 'python', 'light', {}, mode);
    assert.ok(!out.code.includes('range(n)'), mode);
    const file = write('py_' + mode + '.py', out.code);
    const res = spawnSync(resolvePython(), ['-B', file], { encoding: 'utf8', timeout: 30000 });
    assert.equal(res.status, 0, mode + ': ' + res.stderr);
    assert.equal(res.stdout, expected.stdout, mode);
  }
});

test('python: anti-debug shell trips under sys.settrace', { skip: !pythonAvailable() }, async () => {
  const out = await obfuscate('print("ok")', 'python', 'light', {}, 'antidebug');
  const file = write('py_ad.py', out.code);
  const clean = spawnSync(resolvePython(), ['-B', file], { encoding: 'utf8', timeout: 30000 });
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout.trim(), 'ok');
  const driver = write('driver.py', [
    'import runpy, sys',
    'sys.settrace(lambda *a: None)',
    'runpy.run_path(sys.argv[1], run_name="__main__")',
  ].join('\n'));
  const traced = spawnSync(resolvePython(), ['-B', driver, file], { encoding: 'utf8', timeout: 30000 });
  assert.notEqual(traced.status, 0);
  assert.ok(!traced.stdout.includes('ok'));
});

test('python: bytecode shell falls back to the encrypted source on version mismatch', { skip: !pythonAvailable() }, () => {
  // Build a bytecode payload whose recorded Python version cannot match this
  // interpreter: the shell must compile the embedded source instead of dying.
  const payload = Buffer.from(JSON.stringify({
    v: [0, 0],
    impl: 'cpython',
    tag: 'cpython-00',
    b: Buffer.from('not-marshal-bytes').toString('base64'),
    s: Buffer.from('print("fallback-ok")', 'utf8').toString('base64'),
  }), 'utf8');
  const shell = buildPythonShell(payload, { bytecode: true });
  const res = spawnSync(resolvePython(), ['-B', write('py_fallback.py', shell)], { encoding: 'utf8', timeout: 30000 });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'fallback-ok');
  // and the artifact carries no plaintext of the fallback source
  assert.ok(!shell.includes('fallback-ok'));
});

test('shell language rejects armor', async () => {
  await assert.rejects(
    () => obfuscate('echo 42', 'shell', 'base64', {}, 'pack'),
    (e) => e instanceof ObfuscationError && e.code === 'UNSUPPORTED_ARMOR',
  );
});

test('HTTP API exposes armor modes and applies them', async (t) => {
  const dbDir = mkdtempSync(path.join(os.tmpdir(), 'po-armor-api-'));
  process.env.DB_PATH = path.join(dbDir, 'test.db');
  process.env.NODE_ENV = 'production';
  process.env.LOG_LEVEL = 'silent';
  const { fastify } = await import('../src/app.js');
  const { default: db } = await import('../src/db/index.js');
  t.after(async () => {
    await fastify.close();
    db.close();
    rmSync(dbDir, { recursive: true, force: true });
  });
  const langs = (await fastify.inject('/api/v1/languages')).json();
  const js = langs.data.languages.find((l) => l.id === 'javascript');
  const py = langs.data.languages.find((l) => l.id === 'python');
  const sh = langs.data.languages.find((l) => l.id === 'shell');
  const jsIds = js.armor.modes.map((m) => m.id);
  const pyIds = py.armor.modes.map((m) => m.id);
  // Distinct strong-mode names per language: JS 'vm', Python 'bytecode'
  assert.ok(jsIds.includes('vm') && jsIds.includes('vm+antidebug'));
  assert.ok(!jsIds.includes('bytecode'), 'bytecode is Python-only');
  assert.ok(pyIds.includes('bytecode') && pyIds.includes('bytecode+antidebug'));
  assert.ok(!pyIds.includes('vm'), 'vm is JavaScript-only');
  assert.match(js.armor.modes.find((m) => m.id === 'vm').note, /迷你 VM/);
  assert.match(py.armor.modes.find((m) => m.id === 'bytecode').note, /CPython/);
  // 'full' is truly everything available for that language
  assert.match(js.armor.modes.find((m) => m.id === 'full').label, /虚拟化/);
  assert.match(py.armor.modes.find((m) => m.id === 'full').label, /字节码/);
  assert.equal(sh.armor, null);

  const post = (payload) => fastify.inject({ url: '/api/v1/obfuscate', method: 'POST', payload });
  const ok = await post({ language: 'javascript', code: 'console.log(1)', level: 'light', armor: 'pack' });
  assert.equal(ok.statusCode, 200, ok.body);
  const okBody = ok.json();
  assert.ok(okBody.data.code.includes('armorRuntime'));
  assert.ok(!okBody.data.code.includes('console.log(1)'));

  const obj = await post({ language: 'python', code: 'print(1)', level: 'light', armor: { antiDebug: true } });
  assert.equal(obj.statusCode, 200, obj.body);

  const bad = await post({ language: 'javascript', code: 'console.log(1)', armor: 'nope' });
  assert.equal(bad.statusCode, 400, bad.body);
  assert.equal(bad.json().error.code, 'INVALID_REQUEST');

  const shell = await post({ language: 'shell', code: 'echo 1', armor: 'pack' });
  assert.equal(shell.statusCode, 400, shell.body);
  assert.equal(shell.json().error.code, 'UNSUPPORTED_ARMOR');

  const comp = await post({ language: 'javascript', code: 'console.log(1)', level: 'light', armor: 'vm+antidebug' });
  assert.equal(comp.statusCode, 200, comp.body);
  assert.ok(comp.json().data.code.includes('armorRuntime'));

  // Unsupported JS syntax now degrades to pack+anti-debug instead of failing
  const fallback = await post({ language: 'javascript', code: 'class A {}', level: 'light', armor: 'vm' });
  assert.equal(fallback.statusCode, 200, fallback.body);
  const fallbackBody = fallback.json();
  assert.ok(fallbackBody.data.notice);
  assert.match(fallbackBody.data.notice, /降级/);
  assert.ok(!fallbackBody.data.code.includes('class A'));

  // Language/mode mismatch is rejected as an invalid armor value
  const pyVm = await post({ language: 'python', code: 'print(1)', level: 'light', armor: 'vm' });
  assert.equal(pyVm.statusCode, 400, pyVm.body);
  assert.equal(pyVm.json().error.code, 'INVALID_ARMOR');

  const pyBc = await post({ language: 'python', code: 'print(1)', level: 'light', armor: 'bytecode' });
  assert.equal(pyBc.statusCode, 200, pyBc.body);
});

test('javascript: VM hardening randomizes opcodes, encrypts constant pool/bytecode, and fixes switch fallthrough', async () => {
  const src = [
    'function secretCompute(myParam) {',
    '  const marker = "UNIQUE_SECRET_STRING_9988";',
    '  let acc = myParam;',
    '  switch (myParam) {',
    '    case 1: acc += 10;',
    '    case 2: acc += 20; break;',
    '    default: acc += 100;',
    '  }',
    '  return marker + ":" + acc;',
    '}',
    'console.log(secretCompute(1), secretCompute(2), secretCompute(9));',
  ].join('\n');

  const c1 = compileToVM(src);
  const c2 = compileToVM(src);
  assert.notDeepEqual(c1.opcodes, c2.opcodes, 'each build must generate distinct randomized opcodes');
  assert.notEqual(c1.seed, c2.seed);

  const serializedPool = JSON.stringify(c1.pool);
  assert.ok(!serializedPool.includes('secretCompute'));
  assert.ok(!serializedPool.includes('myParam'));
  assert.ok(!serializedPool.includes('UNIQUE_SECRET_STRING_9988'));
  assert.equal(typeof c1.chunks[0].c, 'string', 'bytecode chunk must be an opaque encoded stream');

  // Verify runtime execution and switch fallthrough match native Node
  const expected = runNode(write('vm-sw-orig.js', src));
  assert.equal(expected.status, 0, expected.stderr);

  const out = await obfuscate(src, 'javascript', 'light', {}, 'vm+antidebug');
  assert.ok(!out.code.includes('UNIQUE_SECRET_STRING_9988'));
  assert.ok(!out.code.includes('myParam'));

  // Intercept JSON.parse inside child process to verify decrypted bag still hides strings
  const probePreload = write('vm-probe.cjs', [
    'const origParse = JSON.parse;',
    'JSON.parse = function(s, r) {',
    '  const v = origParse(s, r);',
    '  if (v && v.K && v.C) {',
    '    const dump = JSON.stringify(v);',
    '    if (dump.includes("UNIQUE_SECRET_STRING_9988") || dump.includes("secretCompute") || dump.includes("myParam")) {',
    '      throw new Error("plaintext leaked in VM bag");',
    '    }',
    '  }',
    '  return v;',
    '};',
  ].join('\n'));
  const vmFile = write('vm-hardened.js', out.code);
  const res = runNode(vmFile, ['--require', probePreload]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, expected.stdout);
});

test('javascript: hardened anti-debug detects Date.now hook, inspector, and mid-VM tampering', async () => {
  const out = await obfuscate('console.log("ad-pass")', 'javascript', 'light', {}, 'antidebug');
  const adFile = write('ad-hard.js', out.code);

  // Hook Date.now
  const hookDate = write('hook-date.cjs', 'Date.now = function () { return 0; };\n');
  const resDate = runNode(adFile, ['--require', hookDate]);
  assert.notEqual(resDate.status, 0);
  assert.ok(!resDate.stdout.includes('ad-pass'));

  // Active Node inspector
  const hookInsp = write('hook-insp.cjs', 'const insp = require("node:inspector"); insp.open(0, "127.0.0.1", false);\n');
  const resInsp = runNode(adFile, ['--require', hookInsp]);
  assert.notEqual(resInsp.status, 0);
  assert.ok(!resInsp.stdout.includes('ad-pass'));

  // In-VM periodic anti-debug tick catches mid-execution hook after >16384 steps
  const loopSrc = [
    'let total = 0;',
    'for (let i = 0; i < 6000; i++) {',
    '  total += i;',
    '  if (i === 50) Date.now = function () { return 0; };',
    '}',
    'console.log("vm-survived", total);',
  ].join('\n');
  const vmAd = await obfuscate(loopSrc, 'javascript', 'light', {}, 'vm+antidebug');
  const resVm = runNode(write('vm-mid-hook.js', vmAd.code));
  assert.notEqual(resVm.status, 0);
  assert.ok(!resVm.stdout.includes('vm-survived'));
});

test('python: hardened anti-debug detects spoofed gettrace, debugpy module, env, sys.monitoring, and hides key literal', { skip: !pythonAvailable() }, async () => {
  const fixedKey = 'a1'.repeat(32);
  const out = await obfuscate('print("py-ad-pass")', 'python', 'light', {}, { antiDebug: true, bytecode: true, key: fixedKey });
  assert.ok(!out.code.includes(fixedKey), 'raw hex key must not appear verbatim in Python shell');
  const file = write('py_hard_ad.py', out.code);

  const clean = spawnSync(resolvePython(), ['-B', file], { encoding: 'utf8', timeout: 30000 });
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout.trim(), 'py-ad-pass');

  // 1. Spoofing sys.gettrace with a Python lambda must still be caught
  const spoofDriver = write('py_spoof.py', [
    'import runpy, sys',
    'sys.gettrace = lambda: None',
    'runpy.run_path(sys.argv[1], run_name="__main__")',
  ].join('\n'));
  const spoofed = spawnSync(resolvePython(), ['-B', spoofDriver, file], { encoding: 'utf8', timeout: 30000 });
  assert.notEqual(spoofed.status, 0);
  assert.ok(!spoofed.stdout.includes('py-ad-pass'));

  // 2. Debugger module loaded in sys.modules
  const modDriver = write('py_mod.py', [
    'import runpy, sys, types',
    'sys.modules["debugpy"] = types.ModuleType("debugpy")',
    'runpy.run_path(sys.argv[1], run_name="__main__")',
  ].join('\n'));
  const modRes = spawnSync(resolvePython(), ['-B', modDriver, file], { encoding: 'utf8', timeout: 30000 });
  assert.notEqual(modRes.status, 0);
  assert.ok(!modRes.stdout.includes('py-ad-pass'));

  // 3. PYTHONINSPECT environment variable
  const envRes = spawnSync(resolvePython(), ['-B', file], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PYTHONINSPECT: '1' },
  });
  assert.notEqual(envRes.status, 0);
  assert.ok(!envRes.stdout.includes('py-ad-pass'));

  // 4. sys.monitoring tool registration (Python 3.12+)
  const monDriver = write('py_mon.py', [
    'import runpy, sys',
    'mon = getattr(sys, "monitoring", None)',
    'if mon is None:',
    '    raise SystemExit(2)',
    'mon.use_tool_id(0, "po_probe")',
    'runpy.run_path(sys.argv[1], run_name="__main__")',
  ].join('\n'));
  const monRes = spawnSync(resolvePython(), ['-B', monDriver, file], { encoding: 'utf8', timeout: 30000 });
  assert.notEqual(monRes.status, 0);
  assert.ok(!monRes.stdout.includes('py-ad-pass'));
});

test('threading: obfuscate with JS VM and Python bytecode armor runs off the main event loop', { skip: !pythonAvailable() }, async () => {
  // Measure event-loop tick lag while running concurrent armored obfuscations
  let maxGap = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const gap = now - last;
    if (gap > maxGap) maxGap = gap;
    last = now;
  }, 15);

  try {
    const jsCode = Array.from({ length: 40 }, (_, i) => `function f${i}(x) { return x + ${i}; }`).join('\n') + '\nconsole.log(f0(1));';
    const pyCode = 'def calc(x):\n    return x * 3\nprint(calc(14))\n';
    const tasks = [
      obfuscate(jsCode, 'javascript', 'max', {}, 'full'),
      obfuscate(jsCode, 'javascript', 'max', {}, 'vm+antidebug'),
      obfuscate(pyCode, 'python', 'high', {}, 'full'),
      obfuscate(pyCode, 'python', 'light', {}, 'bytecode'),
    ];
    const results = await Promise.all(tasks);
    assert.equal(results.length, 4);
    for (const r of results) assert.ok(r.code.length > 0);
  } finally {
    clearInterval(timer);
  }

  // Synchronous spawnSync + VM compilation on main thread would stall >250ms easily;
  // on worker threads the event loop stays responsive.
  assert.ok(maxGap < 250, `expected event loop max tick gap < 250ms, got ${maxGap.toFixed(1)}ms`);

  // Invalid armor key must fail cleanly as INVALID_ARMOR without crashing workers
  await assert.rejects(
    () => obfuscate('console.log(1)', 'javascript', 'light', {}, { pack: true, key: 'bad' }),
    (e) => e instanceof ObfuscationError && e.code === 'INVALID_ARMOR',
  );
});
