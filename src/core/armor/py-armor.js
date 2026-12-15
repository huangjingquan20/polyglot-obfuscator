import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encryptPayload } from './crypto.js';
import { ObfuscationError } from '../errors.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..', '..', '..');
const venvPython = path.join(
  projectRoot, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);

function findPythonInPath() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = process.platform === 'win32'
    ? ['python.exe', 'python3.exe']
    : ['python3', 'python'];
  for (const dir of dirs) {
    for (const name of candidates) {
      const full = path.join(dir, name);
      try {
        if (!fs.statSync(full).isFile()) continue;
        if (process.platform !== 'win32') fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch {}
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

/** Resolve Python interpreter: PO_PYTHON, then .venv, then python3/python on PATH. */
export function resolvePython() {
  if (process.env.PO_PYTHON) return process.env.PO_PYTHON;
  if (fs.existsSync(venvPython)) return venvPython;
  return findPythonInPath();
}

function extractHeader(code) {
  const lines = code.replace(/^\uFEFF/, '').split(/\r?\n/);
  let shebang = '';
  let coding = '';
  for (let i = 0; i < Math.min(2, lines.length); i++) {
    const line = lines[i];
    if (/^#!/.test(line) && !shebang) shebang = line;
    else if (/^(\s|#)*#.*coding[:=]\s*[-\w.]+/.test(line) && !coding) coding = line;
  }
  return { shebang, coding };
}

/**
 * Compile Python source into a marshalled code object with the project's
 * interpreter. Returns the bytecode plus the build interpreter's identity.
 * The bytecode itself is only loadable by the same CPython minor version —
 * the shell keeps an encrypted source copy for all other versions.
 * @param {string} source
 * @returns {{bytes: Buffer, version: number[], implementation: string, cacheTag: string}}
 */
export function compilePythonToBytecode(source) {
  const script = [
    'import sys, marshal, json, base64',
    'src = sys.stdin.buffer.read().decode("utf-8")',
    'code = compile(src, "<polyglot>", "exec", 0, True)',
    'blob = base64.b64encode(marshal.dumps(code)).decode("ascii")',
    'sys.stdout.write(json.dumps({"v": list(sys.version_info[:2]), "impl": sys.implementation.name, "tag": sys.implementation.cache_tag, "code": blob}))',
  ].join('\n');
  const run = spawnSync(resolvePython(), ['-I', '-c', script], {
    input: Buffer.from(source, 'utf8'),
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    timeout: 25000,
  });
  if (run.error) {
    throw new ObfuscationError('PYTHON_UNAVAILABLE', 'Python interpreter not available for bytecode armor: ' + run.error.message);
  }
  if (run.status !== 0) {
    const detail = (run.stderr ? run.stderr.toString('utf8') : '').trim() || 'python compile failed';
    throw new ObfuscationError('INVALID_SYNTAX', detail);
  }
  let meta;
  try {
    meta = JSON.parse(run.stdout.toString('utf8'));
  } catch {
    throw new ObfuscationError('PYTHON_UNAVAILABLE', 'unexpected output from the Python bytecode compiler');
  }
  if (!meta || !Array.isArray(meta.v) || typeof meta.code !== 'string') {
    throw new ObfuscationError('PYTHON_UNAVAILABLE', 'unexpected output from the Python bytecode compiler');
  }
  return {
    bytes: Buffer.from(meta.code, 'base64'),
    version: meta.v,
    implementation: String(meta.impl || 'cpython'),
    cacheTag: String(meta.tag || ('cpython-' + meta.v.join(''))),
  };
}

const ANTI_DEBUG = [
  '    def _po_ad():',
  '        import os',
  '        if sys.gettrace() is not None or sys.getprofile() is not None:',
  '            return True',
  "        if sys.implementation.name == 'cpython':",
  "            if type(sys.gettrace).__name__ != 'builtin_function_or_method':",
  '                return True',
  "            if type(sys.getprofile).__name__ != 'builtin_function_or_method':",
  '                return True',
  "            if type(exec).__name__ != 'builtin_function_or_method':",
  '                return True',
  "        if os.environ.get('PYTHONINSPECT') or os.environ.get('PYTHONBREAKPOINT') not in (None, '', '0'):",
  '            return True',
  "        for _mod in ('pydevd', 'debugpy', '_pydevd_bundle', 'ipdb', 'pudb'):",
  '            if _mod in sys.modules:',
  '                return True',
  "        _mon = getattr(sys, 'monitoring', None)",
  '        if _mon is not None:',
  '            for _tid in range(6):',
  '                try:',
  '                    if _mon.get_tool(_tid) is not None:',
  '                        return True',
  '                except ValueError:',
  '                    pass',
  "        if sys.platform == 'win32':",
  '            try:',
  '                import ctypes',
  '                if ctypes.windll.kernel32.IsDebuggerPresent():',
  '                    return True',
  '            except Exception:',
  '                pass',
  '        try:',
  "            with open('/proc/self/status', 'r') as _fh:",
  '                for _line in _fh:',
  "                    if _line.startswith('TracerPid:'):",
  "                        if int(_line.split(':', 1)[1]) != 0:",
  '                            return True',
  '                        break',
  '        except OSError:',
  '            pass',
  '        return False',
  '    if _po_ad():',
  '        raise SystemExit(1)',
  '    try:',
  '        import os as _os, threading as _th, time as _tm',
  '        def _po_watch():',
  '            while True:',
  '                try:',
  '                    _tm.sleep(2.0)',
  '                    if _po_ad():',
  '                        _os._exit(1)',
  '                except Exception:',
  '                    break',
  '        _th.Thread(target=_po_watch, daemon=True).start()',
  '    except Exception:',
  '        pass',
];

/** Lines appended to the shell's _po_entry once the payload has been decrypted. */
const SOURCE_TAIL = [
  "    _code = compile(bytes(_o), '<polyglot>', 'exec', 0, True)",
];

const BYTECODE_TAIL = [
  '    import json, marshal',
  "    _m = json.loads(bytes(_o).decode('utf-8'))",
  '    if list(sys.version_info[:2]) == _m.get("v") and sys.implementation.name == _m.get("impl", "cpython"):',
  "        _code = marshal.loads(base64.b64decode(_m['b']))",
  '    else:',
  "        # Version mismatch: fall back to compiling the embedded encrypted source on this interpreter.",
  "        _code = compile(base64.b64decode(_m['s']), '<polyglot>', 'exec', 0, True)",
];

/**
 * Build the Python self-decrypting shell.
 * @param {string|Buffer} payload plaintext python (pack mode), or a UTF-8
 *   JSON blob {v, impl, b, s} for bytecode mode (b = marshal bytes, s = fallback source)
 * @param {{antiDebug?: boolean, key?: string, bytecode?: boolean}} opts
 */
export function buildPythonShell(payload, { antiDebug = false, key, bytecode = false } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const enc = encryptPayload(data, key);
  const keyBuf = Buffer.from(enc.key, 'hex');
  const pad = randomBytes(32);
  const share = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) share[i] = keyBuf[i] ^ pad[i];
  const line = (s) => s + '\n';
  const out = [];
  out.push(line('def _po_entry():'));
  out.push(line('    import base64, hashlib, sys'));
  if (antiDebug) for (const s of ANTI_DEBUG) out.push(line(s));
  out.push(line("    _k1 = bytes.fromhex('" + pad.toString('hex') + "')"));
  out.push(line("    _k2 = bytes.fromhex('" + share.toString('hex') + "')"));
  out.push(line('    _k = bytes(_a ^ _b for _a, _b in zip(_k1, _k2))'));
  out.push(line("    _c = base64.b64decode('" + enc.cipher + "')"));
  out.push(line('    _o = bytearray(len(_c))'));
  out.push(line('    for _i in range(0, len(_c), 32):'));
  out.push(line("        _h = hashlib.sha256(_k + (_i >> 5).to_bytes(4, 'big')).digest()"));
  out.push(line('        for _j in range(min(32, len(_c) - _i)):'));
  out.push(line('            _o[_i + _j] = _c[_i + _j] ^ _h[_j]'));
  out.push(line("    if hashlib.sha256(_k + _c).hexdigest() != '" + enc.tag + "':"));
  out.push(line('        raise SystemExit(1)'));
  for (const s of bytecode ? BYTECODE_TAIL : SOURCE_TAIL) out.push(line(s));
  out.push(line('    _g = globals()'));
  out.push(line("    _g.pop('_po_entry', None)"));
  out.push(line('    exec(_code, _g)'));
  out.push(line('_po_entry()'));
  return out.join('');
}

/**
 * Apply the Python armor to (already obfuscated or original) source.
 * @param {string} code
 * @param {{pack: boolean, antiDebug: boolean, bytecode: boolean, key?: string}} armor normalized config
 */
export function armorPython(code, armor) {
  const { shebang, coding } = extractHeader(code);
  let payload;
  if (armor.bytecode) {
    const compiled = compilePythonToBytecode(code);
    payload = Buffer.from(JSON.stringify({
      v: compiled.version,
      impl: compiled.implementation,
      tag: compiled.cacheTag,
      b: compiled.bytes.toString('base64'),
      s: Buffer.from(code, 'utf8').toString('base64'),
    }), 'utf8');
  } else {
    payload = Buffer.from(code, 'utf8');
  }
  const shell = buildPythonShell(payload, { antiDebug: armor.antiDebug, key: armor.key, bytecode: Boolean(armor.bytecode) });
  const head = [shebang, coding].filter(Boolean).join('\n');
  return (head ? head + '\n' : '') + shell;
}
