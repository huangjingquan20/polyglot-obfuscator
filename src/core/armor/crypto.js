import { createHash, randomBytes } from 'node:crypto';
import { ObfuscationError } from '../errors.js';

/**
 * Stream encryption used by every armor shell.
 *
 *   keystream[i] = SHA-256(key || uint32be(blockIndex))
 *   cipher[i]    = plain[i] XOR keystream[i]
 *   tag          = SHA-256(key || cipher)
 *
 * The exact same construction is re-implemented inside the emitted shells
 * (a tiny pure-JS SHA-256 for JavaScript, hashlib for Python), so payloads
 * are decryptable at runtime without any external dependency.
 */

/** @param {string} keyHex 64 hex chars */
export function normalizeKey(keyHex) {
  if (keyHex === undefined || keyHex === null) return randomBytes(32).toString('hex');
  if (typeof keyHex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new ObfuscationError('INVALID_ARMOR', 'armor key must be 64 hex characters (32 bytes)');
  }
  return keyHex.toLowerCase();
}

export function keystreamBlock(key) {
  const block = Buffer.alloc(key.length + 4);
  key.copy(block, 0);
  return block;
}

export function deriveBlock(key, index) {
  const block = keystreamBlock(key);
  block.writeUInt32BE(index >>> 0, key.length);
  return createHash('sha256').update(block).digest();
}

export function xorWithKeystream(data, key) {
  const out = Buffer.alloc(data.length);
  for (let index = 0, offset = 0; offset < data.length; index++, offset += 32) {
    const stream = deriveBlock(key, index);
    for (let i = 0; i < 32 && offset + i < data.length; i++) {
      out[offset + i] = data[offset + i] ^ stream[i];
    }
  }
  return out;
}

export function payloadTag(key, cipher) {
  return createHash('sha256').update(key).update(cipher).digest('hex');
}

/**
 * @param {string|Buffer} plaintext
 * @param {string} [keyHex]
 * @returns {{key: string, cipher: string, tag: string, bytes: number}}
 */
export function encryptPayload(plaintext, keyHex) {
  const keyString = normalizeKey(keyHex);
  const key = Buffer.from(keyString, 'hex');
  const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const cipher = xorWithKeystream(data, key);
  return {
    key: keyString,
    cipher: cipher.toString('base64'),
    tag: payloadTag(key, cipher),
    bytes: data.length,
  };
}
