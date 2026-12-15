import { ObfuscationError } from '../errors.js';
import { armorJavaScript } from './js-armor.js';
import { armorPython } from './py-armor.js';

const ARMOR_TOKENS = ['pack', 'antidebug', 'vm', 'bytecode', 'full'];

const disabled = () => ({ enabled: false, pack: false, antiDebug: false, vm: false, bytecode: false });

function invalid(message) {
  return new ObfuscationError('INVALID_ARMOR', message);
}

/**
 * Normalize the public armor option for one language.
 *
 * Accepted string forms: 'none' | 'pack' | 'antidebug' | 'full' or a '+'
 * composite of pack / antidebug plus the language's strong mode:
 *   JavaScript: 'vm' (custom bytecode + bundled mini-VM)
 *   Python    : 'bytecode' (encrypted CPython code object)
 * 'vm' on Python and 'bytecode' on JavaScript are rejected — the two
 * strong modes are different technologies and are never aliased.
 * 'full' means everything the language supports: pack + anti-debug + the
 * language's strong mode (vm for JavaScript, bytecode for Python).
 *
 * Object form: { pack?, antiDebug?, vm? | bytecode?, key? }.
 *
 * @param {unknown} armor
 * @param {'javascript'|'python'|'shell'} [language]
 * @returns {{enabled: boolean, pack: boolean, antiDebug: boolean, vm: boolean, bytecode: boolean, key?: string}}
 */
export function normalizeArmor(armor, language = 'javascript') {
  if (armor === undefined || armor === null || armor === false || armor === 'none') return disabled();

  if (typeof armor === 'string') {
    const tokens = armor.split('+').map((t) => t.trim());
    if (!tokens.length || tokens.some((t) => t === '' || !ARMOR_TOKENS.includes(t))) {
      throw invalid('armor must be none, pack, antidebug, full, vm (JavaScript), bytecode (Python) or a + composite of them');
    }
    const has = (t) => tokens.includes(t);
    if (has('vm') && language !== 'javascript') {
      throw invalid("armor 'vm' (custom bytecode VM) is JavaScript-only; use 'bytecode' for Python");
    }
    if (has('bytecode') && language !== 'python') {
      throw invalid("armor 'bytecode' (encrypted CPython code object) is Python-only; use 'vm' for JavaScript");
    }
    const full = has('full');
    return {
      enabled: true,
      pack: true,
      antiDebug: has('antidebug') || full,
      vm: has('vm') || (full && language === 'javascript'),
      bytecode: has('bytecode') || (full && language === 'python'),
    };
  }

  if (typeof armor === 'object' && !Array.isArray(armor)) {
    const antiDebug = armor.antiDebug === true;
    const vm = armor.vm === true;
    const bytecode = armor.bytecode === true;
    const pack = armor.pack === true;
    if (!pack && !antiDebug && !vm && !bytecode) {
      throw invalid('armor object needs at least one of pack / antiDebug / vm (JavaScript) / bytecode (Python) set to true');
    }
    if (vm && language !== 'javascript') {
      throw invalid("armor option 'vm' is JavaScript-only; use 'bytecode' for Python");
    }
    if (bytecode && language !== 'python') {
      throw invalid("armor option 'bytecode' is Python-only; use 'vm' for JavaScript");
    }
    const config = { enabled: true, pack: true, antiDebug, vm, bytecode };
    if (armor.key !== undefined) {
      if (typeof armor.key !== 'string' || !/^[0-9a-fA-F]{64}$/.test(armor.key)) {
        throw invalid('armor key must be 64 hex characters (32 bytes)');
      }
      config.key = armor.key.toLowerCase();
    }
    return config;
  }

  throw invalid('armor must be a string or options object');
}

/**
 * Apply armor to a piece of source (already obfuscated, or raw for the JS VM).
 * @param {string} code
 * @param {'javascript'|'python'|'shell'} language
 * @param {ReturnType<typeof normalizeArmor>|unknown} armor normalized config or raw option
 */
export async function applyArmor(code, language, armor) {
  const config = armor && typeof armor.enabled === 'boolean' ? armor : normalizeArmor(armor, language);
  if (!config.enabled) return code;
  if (language === 'javascript') return armorJavaScript(code, config);
  if (language === 'python') return armorPython(code, config);
  throw new ObfuscationError('UNSUPPORTED_ARMOR', "armor is available for 'javascript' and 'python' only");
}

export { armorJavaScript, armorPython };
