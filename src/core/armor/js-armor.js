import { createHash } from 'node:crypto';
import { encryptPayload } from './crypto.js';
import { armorRuntime } from './js-runtime.js';
import { compileToVM } from './js-vm.js';

const AD_EXPECTED_MASK = createHash('sha256').update('po-ad:111111').digest();

/**
 * Assemble a JavaScript armor shell: an encrypted payload plus the
 * self-decrypting runtime that restores and executes it.
 * @param {string} plaintext source (or serialized VM bag) to protect
 * @param {{antiDebug?: boolean, key?: string, sinkSource?: string}} opts
 */
export function buildJsShell(plaintext, { antiDebug = false, key, sinkSource = null } = {}) {
  const enc = encryptPayload(plaintext, key);
  let emittedKey = enc.key;
  if (antiDebug) {
    const raw = Buffer.from(enc.key, 'hex');
    for (let i = 0; i < raw.length; i++) raw[i] ^= AD_EXPECTED_MASK[i];
    emittedKey = raw.toString('hex');
  }
  const cfg = JSON.stringify({ k: emittedKey, d: enc.cipher, t: enc.tag, ad: Boolean(antiDebug) });
  const args = sinkSource ? cfg + ', ' + sinkSource : cfg;
  return ';(' + armorRuntime.toString() + ')(' + args + ');\n';
}

/**
 * Apply the JavaScript armor to already-obfuscated (or original) source.
 * @param {string} code
 * @param {{pack: boolean, antiDebug: boolean, vm: boolean, key?: string}} armor normalized config
 */
export function armorJavaScript(code, armor) {
  const normalized = code.replace(/^\uFEFF/, '');
  const match = normalized.match(/^#![^\n]*\n?/);
  const shebang = match ? match[0] + (match[0].endsWith('\n') ? '' : '\n') : '';
  const body = normalized.slice(match ? match[0].length : 0);

  if (armor.vm) {
    const { seed, pool, chunks, runtimeSource } = compileToVM(body);
    const bag = JSON.stringify({ S: seed, K: pool, C: chunks });
    const sinkSource = 'function(src,adCheck){(' + runtimeSource + ')(JSON.parse(src),adCheck);}';
    return shebang + buildJsShell(bag, { antiDebug: armor.antiDebug, key: armor.key, sinkSource });
  }
  return shebang + buildJsShell(body, { antiDebug: armor.antiDebug, key: armor.key });
}
