import { parentPort } from 'node:worker_threads';
import { obfuscatePythonSingle, obfuscatePythonWrap } from './python/obfuscator.js';
import { obfuscateShell } from './shell.js';
import { buildJsPresetOptions } from './javascript.js';
import { applyArmor } from './armor/index.js';
import { ObfuscationError } from './errors.js';

let jsEnginePromise;
async function getJsEngine() {
  if (!jsEnginePromise) jsEnginePromise = import('javascript-obfuscator').then(m => m.default);
  return jsEnginePromise;
}

async function runJsObfuscator(code, presetOptions) {
  const header = code.match(/^#![^\n]*\n?/)?.[0] || '';
  const body = code.slice(header.length);
  if (!body.trim()) return code;
  const engine = await getJsEngine();
  try {
    return header + engine.obfuscate(body, presetOptions).getObfuscatedCode();
  } catch (err) {
    throw new ObfuscationError('INVALID_SYNTAX', err.message);
  }
}

async function transformStandard({ language, level, code, options }) {
  if (language === 'python') {
    return level === 'light' ? obfuscatePythonWrap(code) : obfuscatePythonSingle(code);
  }
  if (language === 'shell') return obfuscateShell(code, level);
  if (language === 'javascript') {
    return runJsObfuscator(code, buildJsPresetOptions(level, options));
  }
  throw new ObfuscationError('UNSUPPORTED_LANGUAGE', `language '${language}' is not supported`);
}

async function runObfuscateTask({ language, level, code, options = {}, armor }) {
  let output;
  let notice;

  if (armor?.enabled && armor.vm && language === 'javascript') {
    // The virtualization shell compiles the original source directly; running
    // the normal obfuscator first would only feed it a bloated AST.
    try {
      output = await applyArmor(code, 'javascript', armor);
    } catch (err) {
      if (!(err instanceof ObfuscationError) || err.code !== 'VM_UNSUPPORTED') throw err;
      notice = 'JavaScript vm 虚拟化子集不支持该语法（' + err.message + '）；已自动降级为 加壳 + 反调试（pack + antidebug）保护。';
      const obfuscated = await transformStandard({ language, level, code, options });
      output = await applyArmor(obfuscated, 'javascript', { ...armor, vm: false });
    }
  } else {
    output = await transformStandard({ language, level, code, options });
    if (armor?.enabled) output = await applyArmor(output, language, armor);
  }

  return notice ? { code: output, notice } : { code: output };
}

async function transform(payload) {
  if (payload.task === 'obfuscate') {
    return { result: await runObfuscateTask(payload) };
  }
  if (payload.language === 'python' || payload.language === 'shell') {
    return { code: await transformStandard(payload) };
  }
  const engine = await getJsEngine();
  try {
    return { code: engine.obfuscate(payload.code, payload.options).getObfuscatedCode() };
  } catch (err) {
    throw new ObfuscationError('INVALID_SYNTAX', err.message);
  }
}

parentPort.on('message', async payload => {
  try {
    parentPort.postMessage(await transform(payload));
  } catch (err) {
    if (!(err instanceof ObfuscationError)) throw err;
    parentPort.postMessage({ error: err.message, code: err.code, position: { line: err.line, column: err.column } });
  }
});
