import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, verify, createPrivateKey, createPublicKey } from 'node:crypto';
import { obfuscate } from '../src/core/index.js';

const helper = fileURLToPath(new URL('./python_project.py', import.meta.url));
const venv = path.resolve(path.dirname(helper), '..', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.PO_PYTHON || (fs.existsSync(venv) ? venv : 'python');
const ignored = new Set(['.git', '.venv', 'node_modules', '__pycache__', '.env']);
const js = new Set(['.js', '.mjs', '.cjs']);
// Optional armor layer for every built script: PO_ARMOR=pack|antidebug|vm|bytecode|full
const armor = process.env.PO_ARMOR || 'none';

function files(dir, building = false, prefix = '') {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = prefix + entry.name;
    if (building && (ignored.has(entry.name) || entry.name.startsWith('.env.'))) continue;
    if (entry.isSymbolicLink()) throw Error('Link not supported: ' + name);
    if (entry.isDirectory()) result.push(...files(path.join(dir, entry.name), building, name + '/'));
    else if (entry.isFile()) result.push(name);
    else throw Error('Unsupported entry: ' + name);
  }
  return result.sort();
}

function run(bin, args, cwd, timeout = 30000) {
  const r = spawnSync(bin, args, { cwd, timeout, maxBuffer: 32 * 1024 ** 2, encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(r.stderr || r.stdout || 'Command failed');
  return [r.stdout, r.stderr];
}

function outside(dir, file) {
  const rel = path.relative(dir, file);
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)) {
    throw Error('Path must be outside the project: ' + file);
  }
}

async function build(src, output, native) {
  src = fs.realpathSync(src);
  const parent = fs.realpathSync(path.dirname(path.resolve(output)));
  const dest = path.join(parent, path.basename(path.resolve(output)));
  outside(src, dest);
  if (fs.existsSync(dest)) throw Error('Output already exists');
  const list = files(src, true);
  for (const name of native) {
    if (!name.endsWith('.py') || !list.includes(name)) throw Error('Unknown Python module: ' + name);
  }
  const stage = fs.mkdtempSync(path.join(parent, '.po-build-'));
  try {
    for (const name of list) {
      const input = path.join(src, name);
      const target = path.join(stage, name);
      const ext = path.extname(name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (native.includes(name)) {
        run(python, ['-I', helper, input, stage, name.slice(0, -3).replaceAll('/', '.')], stage, 180000);
        continue;
      }
      if (ext === '.py') {
        const source = JSON.parse(run(python, ['-I', helper, input], stage)[0]);
        fs.writeFileSync(target, (await obfuscate(source, 'python', 'light', {}, armor)).code, { flag: 'wx' });
      } else if (js.has(ext)) {
        const source = new TextDecoder('utf8', { fatal: true }).decode(fs.readFileSync(input));
        const result = await obfuscate(source, 'javascript', 'light', {}, armor);
        if (result.notice) console.warn('Notice [' + name + ']: ' + result.notice);
        fs.writeFileSync(target, result.code, { flag: 'wx' });
      } else if (['.json', '.css', '.html', '.txt', '.svg', '.png', '.jpg', '.woff2', '.sh', '.md', '.toml'].includes(ext)) {
        fs.copyFileSync(input, target, fs.constants.COPYFILE_EXCL);
      } else throw Error('Unsupported project file: ' + name);
      fs.chmodSync(target, fs.statSync(input).mode & 0o777);
    }
    for (const name of list.filter(n => js.has(path.extname(n)))) {
      run(process.execPath, ['--check', path.join(stage, name)], stage);
    }
    fs.renameSync(stage, dest);
    console.log('Built', list.length, 'files');
  } finally {
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  }
}

function compare(src, dest, entries) {
  if (!entries.length) throw Error('Specify trusted entry points');
  for (const entry of entries) {
    const py = entry.endsWith('.py');
    if (!py && !js.has(path.extname(entry))) throw Error('Unsupported entry');
    const results = [src, dest].map(dir => {
      const root = fs.realpathSync(dir);
      if (!files(root, true).includes(entry)) throw Error('Missing entry: ' + entry);
      const file = path.join(root, entry);
      return run(py ? python : process.execPath, py ? ['-B', file] : [file], root);
    });
    if (JSON.stringify(results[0]) !== JSON.stringify(results[1])) throw Error('Output mismatch: ' + entry);
    console.log('Matched', entry);
  }
}

function manifest(dir) {
  return Buffer.from(JSON.stringify(['PolyglotObfuscator-v1', files(dir).map(name => [
    name, createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex')
  ])]));
}

const [action, a, b, ...rest] = process.argv.slice(2);
try {
  if (action === 'build') await build(a, b, rest);
  else if (action === 'compare') compare(a, b, rest);
  else if (action === 'keygen' && a && !b) {
    fs.mkdirSync(a, { mode: 0o700 });
    const pair = generateKeyPairSync('ed25519');
    for (const [name, key, type] of [['private', pair.privateKey, 'pkcs8'], ['public', pair.publicKey, 'spki']]) {
      fs.writeFileSync(path.join(a, name + '.pem'), key.export({ format: 'pem', type }), { flag: 'wx', mode: 0o600 });
    }
  } else if (['sign', 'verify'].includes(action) && rest.length === 1) {
    const root = fs.realpathSync(a);
    outside(root, fs.realpathSync(b));
    const sig = path.resolve(rest[0]);
    outside(root, path.join(fs.realpathSync(path.dirname(sig)), path.basename(sig)));
    const signing = action === 'sign';
    const key = (signing ? createPrivateKey : createPublicKey)(fs.readFileSync(b));
    if (key.asymmetricKeyType !== 'ed25519') throw Error('Expected Ed25519 key');
    if (signing) fs.writeFileSync(sig, sign(null, manifest(root), key), { flag: 'wx' });
    else if (!verify(null, manifest(root), key, fs.readFileSync(sig))) throw Error('Invalid signature');
    console.log(signing ? 'Signed' : 'Verified');
  } else throw Error('Expected build, compare, keygen, sign or verify');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
