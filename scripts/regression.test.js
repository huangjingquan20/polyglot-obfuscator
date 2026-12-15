import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { obfuscate } from '../src/core/index.js';
import { createPool } from '../src/core/worker-pool.js';
import { obfuscatePython } from '../src/core/python/obfuscator.js';

test('strict test reporter fails on skipped tests', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'po-strict-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'incomplete.test.mjs');
  writeFileSync(file, "import test from 'node:test';test.skip('skipped', () => {});");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=./scripts/strict-reporter.js', file],
    { env, encoding: 'utf8', timeout: 10000 });
  assert.match(result.stdout, /Incomplete tests: 1/);
  assert.equal(result.status, 1);
});

const samples = {
  precision: 'print(9_007_199_254_740_993, 99999999999999999999999999)',
  keyword: 'def scale(amount):\n    return amount * 2\nprint(scale(**{"amount": 3}))',
  future: '"""sample"""\nfrom __future__ import annotations\nprint(__doc__, "ok")',
  doc: '"""module"""\nprint(__doc__, "hello")',
  patterns: 'match {"n": 2}:\n    case {"n": 2}:\n        print("yes")',
  imported: 'import math\nmath = math.ceil(1.2)\nprint(math)',
  unicode: 'value = "\u4e16\u754c"\nprint(f"hello {value}")',
  fstringDebug: [
    'price = 42',
    'r = "raw"',
    'print(f"{price=}")',
    'print(repr(f"{price = !r}"), repr(f"{price = !s}"), repr(f"{price = :>5}"))',
    'print(f"{r!r}", f"{price + 1=}")',
  ].join('\n'),
  classAttr: [
    'class Item:',
    '    count = 4',
    '    label: str = "widget"',
    '    def doubled(self):',
    '        return self.count * 2',
    'class One: count = 4',
    'print(getattr(Item, "count"), getattr(Item, "label"), Item().doubled(), getattr(One, "count"))',
  ].join('\n'),
  dynamicVars: [
    'total = 7',
    'def use_locals(seed):',
    '    val = seed + 3',
    '    return locals()["val"]',
    'def use_eval():',
    '    factor = 6',
    '    return eval("factor * 7")',
    'print(globals()["total"], use_locals(5), use_eval())',
  ].join('\n'),
  unpackingAndCrlf: 'a, b = 1, 2\r\n[c, *d] = [3, 4, 5]\r\ns = """line1\\\r\nline2"""\r\nprint(a, b, c, d, repr(s))',
  businessWorkflow: [
    'import json',
    'from dataclasses import dataclass',
    '',
    '@dataclass',
    'class OrderItem:',
    '    sku: str',
    '    qty: int',
    '    unit_price: float',
    '    TAX_RATE = 0.1',
    '',
    '    @property',
    '    def subtotal(self):',
    '        return round(self.qty * self.unit_price, 2)',
    '',
    'def summarize(items, discount=0.0):',
    '    gross = sum(it.subtotal for it in items)',
    '    net = round(gross * (1 - discount), 2)',
    '    tax = round(net * getattr(OrderItem, "TAX_RATE"), 2)',
    '    debug_tag = f"{net=}"',
    '    return json.dumps({"gross": gross, "net": net, "tax": tax, "tag": debug_tag}, sort_keys=True)',
    '',
    'orders = [OrderItem(sku="A1", qty=2, unit_price=19.5), OrderItem("B2", 1, 11.0)]',
    'print(summarize(orders, discount=0.1))',
  ].join('\n'),
  surrogateUnicode: 'print(ord("\\ud800"), len("\\ud83d\\ude00"), [ord(c) for c in "\\ud83d\\ude00"])',
  concatDocstring: [
    'def f():',
    '    "hello" " world"',
    '    return 1',
    'class C:',
    '    "cls" " doc"  # doc comment',
    '    x = 2',
    'print(f.__doc__, f(), C.__doc__, C.x)',
  ].join('\n'),
  closureReflection: [
    'def outer():',
    '    total = 3',
    '    def inner():',
    '        return total',
    '    print(inner.__code__.co_freevars, inner())',
    'outer()',
  ].join('\n'),
  templateString: [
    'x = 1',
    't1 = t"hello {x}"',
    't2 = rt"line\\n {x=}"',
    't3 = tr"a {x}" t" b {x + 1}"',
    'print(type(1).__name__, t1.strings, t1.values, t2.strings, t2.values, t3.strings, t3.values, f"{t\'n={x}\'.values}")',
  ].join('\n'),
  parenDocstring: [
    'def f():',
    '    ("hello"',
    '     " world")',
    'class C:',
    '    ("cls"',
    '     # comment inside parens',
    '     " doc")',
    '    val = 2',
    'def g():',
    '    ("tuple",)',
    '    return 3',
    'print(f.__doc__, C.__doc__, C.val, g.__doc__, g())',
  ].join('\n'),
  parenModuleDocstring: [
    '("module"',
    ' " docstring")',
    'secret = "ok"',
    'print(__doc__, secret)',
  ].join('\n'),
  typeAlias: [
    'type Id = int',
    'type Box[T] = list[T]',
    'def make():',
    '    type LocalId = str',
    '    return LocalId.__name__',
    'print(Id.__name__, Box.__name__, Box.__type_params__, make())',
  ].join('\n'),
  octalOverflow: 'print(ord("\\400"), ord("\\777"), list(b"\\400"), list(b"\\777"), r"\\400")',
};

test('Python rejects incompatible t-string prefixes', async () => {
  for (const bad of ['bt"hi"', 'ft"hi"', 'ut"hi"']) {
    await assert.rejects(() => obfuscate(bad, 'python', 'high'), { code: 'INVALID_SYNTAX' });
  }
});
function python(source) {
  return execFileSync('python', ['-X', 'utf8', '-'], { input: source, encoding: 'utf8', timeout: 10000 });
}
for (const [name, source] of Object.entries(samples)) {
  test('Python ' + name, async () => {
    const expected = python(source);
    for (const level of ['high', 'light']) {
      assert.equal(python((await obfuscate(source, 'python', level)).code), expected);
    }
  });
}

test('duplicate generated identifiers and existing names', async () => {
  const random = Math.random;
  const src = '_0x000000 = 1\na = 2\nb = 3\nprint(a,b,_0x000000)';
  try {
    Math.random = () => 0;
    assert.equal(python(await obfuscatePython(src, 'max', { renameVariables: true })), python(src));
  } finally {
    Math.random = random;
  }
});

test('expired queued work frees capacity without interrupting active work', async () => {
  const entry = new URL('data:text/javascript,' + encodeURIComponent(
    "import {parentPort} from 'node:worker_threads';parentPort.on('message', code=>setTimeout(()=>parentPort.postMessage({code}), 150))"));
  const run = createPool({ entry, limit: 1, queueLimit: 1, queueTimeout: 40 });
  const first = run('running');
  await assert.rejects(run('expired'), { code: 'BUSY', message: 'Queue wait expired' });
  assert.equal(await first, 'running');
  assert.equal(await run('next'), 'next');
});

test('worker timeout, overflow, exit and recovery', async () => {
  const entry = new URL('data:text/javascript,' + encodeURIComponent(
    "import {parentPort} from 'node:worker_threads';parentPort.on('message', x=>{if(x==='exit')process.exit(1);if(x!=='wait')parentPort.postMessage({code:x})})"));
  const run = createPool({ entry, limit: 1, queueLimit: 1, timeout: 1500 });
  const slow = assert.rejects(run('wait'), { code: 'TASK_TIMEOUT' });
  const queued = run('next');
  await assert.rejects(run('extra'), { code: 'BUSY' });
  await slow;
  assert.equal(await queued, 'next');
  await assert.rejects(run('exit'), { code: 'WORKER_FAILED' });
  assert.equal(await run('after'), 'after');
});

test('batch handles mixed files, preserves existing outputs and reports failures', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'po-batch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out');
  const files = ['a.js', 'b.py', 'c.sh'].map(name => path.join(dir, name));
  ['console.log(1)', 'print(2)', 'echo 3'].forEach((src, i) => writeFileSync(files[i], src));
  const run = args => spawnSync(process.execPath, ['scripts/batch.js', out, ...args], { encoding: 'utf8', timeout: 30000 });
  const result = run(files);
  assert.equal(result.status, 0, result.stderr);
  const js = path.join(out, 'a.js');
  assert.equal(execFileSync(process.execPath, [js], { encoding: 'utf8' }).trim(), '1');
  assert.equal(python(readFileSync(path.join(out, 'b.py'), 'utf8')).trim(), '2');
  assert.ok(readFileSync(path.join(out, 'c.sh'), 'utf8').length);
  writeFileSync(js, 'keep');
  const bad = run(['bad.txt', files[0]]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /EEXIST/);
  assert.equal(readFileSync(js, 'utf8'), 'keep');
});

function resolveBash() {
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      const bin = path.resolve(dir, '..', 'bin', 'bash.exe');
      if (existsSync(path.join(dir, 'git.exe')) && existsSync(bin)) return bin;
    }
  }
  return 'bash';
}

test('Shell preserves positional arguments, stdin and exit status across both levels', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'po-shell-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bash = resolveBash();
  const argSrc = '#!/bin/bash\nprintf "%s %s\\n" "$#" "$1"\n';
  const stdinSrc = '#!/bin/bash\nread -r name\necho "hello $name"\n';
  const exitSrc = '#!/bin/bash\nexit 7\n';

  for (const mode of ['base64', 'high']) {
    const argFile = path.join(dir, `arg-${mode}.sh`);
    writeFileSync(argFile, (await obfuscate(argSrc, 'shell', mode)).code);
    assert.equal(execFileSync(bash, [argFile, 'Alice'], { encoding: 'utf8' }).trim(), '1 Alice');

    const stdinFile = path.join(dir, `stdin-${mode}.sh`);
    writeFileSync(stdinFile, (await obfuscate(stdinSrc, 'shell', mode)).code);
    assert.equal(execFileSync(bash, [stdinFile], { input: 'Bob\n', encoding: 'utf8' }).trim(), 'hello Bob');

    const exitFile = path.join(dir, `exit-${mode}.sh`);
    writeFileSync(exitFile, (await obfuscate(exitSrc, 'shell', mode)).code);
    const exitRes = spawnSync(bash, [exitFile], { encoding: 'utf8' });
    assert.equal(exitRes.status, 7);
  }
});
