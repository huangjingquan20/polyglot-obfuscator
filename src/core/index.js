import { sanitizeJsOptions } from './javascript.js';
import { runInWorker } from './worker-pool.js';
import { normalizeLevel } from './presets.js';
import { normalizeArmor } from './armor/index.js';
import { buildStats } from '../utils/stats.js';
import { ObfuscationError } from './errors.js';

export { ObfuscationError };

/**
 * Unified obfuscation entry point.
 *
 * Levels: JavaScript uses light|standard|max (default standard); Python
 * uses light (compress-only shell) | high (lexical + shells, default);
 * Shell uses base64|high, with the legacy light|standard|max values mapped
 * onto them.
 *
 * Armor (optional, JavaScript & Python): after the normal obfuscation pass
 * the result is wrapped in an anti-reverse shell — encrypted payload with
 * runtime decryption, optional runtime anti-debug checks, and the
 * language's strong mode (JavaScript: custom bytecode VM; Python: encrypted
 * CPython code object with encrypted-source fallback on version mismatch).
 * When the JavaScript VM meets syntax outside its supported subset the
 * result automatically falls back to pack + anti-debug and a `notice` is
 * returned alongside the code.
 *
 * Both standard obfuscation and armor (including JS VM compilation, stream
 * encryption, and Python bytecode compilation) execute inside the
 * worker_threads pool so the HTTP event loop stays non-blocking.
 *
 * @param {string} code source code to obfuscate
 * @param {'javascript'|'python'|'shell'} language
 * @param {string|undefined} level raw level from the request
 * @param {Record<string, unknown>} [options] advanced options (javascript API only)
 * @param {unknown} [armor] armor mode
 * @returns {Promise<{code: string, stats: object, notice?: string}>}
 * @throws {ObfuscationError} with a machine readable `code` on failure
 */
export async function obfuscate(code, language, level, options = {}, armor) {
  if (!['javascript', 'python', 'shell'].includes(language)) {
    throw new ObfuscationError('UNSUPPORTED_LANGUAGE', `language '${language}' is not supported`);
  }
  const engineLevel = normalizeLevel(language, level);
  const startedAt = performance.now();
  const protection = normalizeArmor(armor, language);
  if (protection.enabled && language === 'shell') {
    throw new ObfuscationError('UNSUPPORTED_ARMOR', "armor is available for 'javascript' and 'python' only");
  }

  const { code: output, notice } = await runInWorker({
    task: 'obfuscate',
    code,
    language,
    level: engineLevel,
    options: sanitizeJsOptions(options),
    armor: protection,
  });

  const result = { code: output, stats: buildStats(code, output, startedAt) };
  if (notice) result.notice = notice;
  return result;
}
