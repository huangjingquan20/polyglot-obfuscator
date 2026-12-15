/**
 * Self-contained runtime emitted into every JavaScript armor shell.
 *
 * IMPORTANT: this function is serialized with Function.prototype.toString()
 * and re-emitted verbatim into generated code — it must not reference any
 * module-scope binding other than its own local helpers and its arguments.
 *
 * @param {{k: string, d: string, t: string, ad: boolean}} cfg
 * @param {(plain: string) => void} [sink] custom consumer (VM mode); when
 *   omitted the decrypted source is executed with a direct eval in place.
 */
export function armorRuntime(cfg, sink) {
  function sha256(bytes) {
    var KJ = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var len = bytes.length;
    var total = (((len + 9 + 63) >> 6) << 6);
    var padded = new Uint8Array(total);
    padded.set(bytes, 0);
    padded[len] = 0x80;
    var dv = new DataView(padded.buffer);
    dv.setUint32(total - 8, Math.floor(len / 536870912), false);
    dv.setUint32(total - 4, (len << 3) >>> 0, false);
    var W = new Uint32Array(64);
    var i, j, off;
    for (off = 0; off < total; off += 64) {
      for (i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
      for (i = 16; i < 64; i++) {
        var x = W[i - 15], y = W[i - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (j = 0; j < 64; j++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + KJ[j] + W[j]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32);
    var odv = new DataView(out.buffer);
    for (i = 0; i < 8; i++) odv.setUint32(i * 4, H[i], false);
    return out;
  }

  function b64decode(text) {
    var ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var clean = text.replace(/=+$/, '');
    var out = new Uint8Array(Math.floor(clean.length * 3 / 4) + 3);
    var buf = 0, bits = 0, o = 0, i, v;
    for (i = 0; i < clean.length; i++) {
      v = ABC.indexOf(clean.charAt(i));
      if (v < 0) continue;
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[o++] = (buf >> bits) & 255;
      }
    }
    return out.subarray(0, o);
  }

  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length >> 1);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function bytesToHex(arr) {
    var s = '';
    for (var i = 0; i < arr.length; i++) s += (arr[i] < 16 ? '0' : '') + arr[i].toString(16);
    return s;
  }

  function asciiBytes(str) {
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 255;
    return out;
  }

  function guard() {
    var now = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
      ? function () { return performance.now(); }
      : function () { return Date.now(); };
    function trap() {
      cfg.k = '';
      cfg.d = '';
      cfg.t = '';
      for (var k = 0; k < 3; k++) { try { debugger; } catch (e) {} }
      throw new Error('');
    }
    function fatal() {
      try {
        if (typeof process !== 'undefined' && process && typeof process.exit === 'function') process.exit(1);
      } catch (e) {}
      trap();
    }
    function isNative(fn, fts) {
      if (typeof fn !== 'function') return false;
      try {
        return fts.call(fn).indexOf('[native code]') >= 0;
      } catch (e) {
        return false;
      }
    }
    function probe(withTiming) {
      var fts = Function.prototype.toString;
      var desc = null;
      try { desc = Object.getOwnPropertyDescriptor(Function.prototype, 'toString'); } catch (e) {}
      var c1 = typeof fts === 'function' && (!desc || typeof desc.value === 'function') && isNative(fts, fts);
      var c2 = typeof setInterval === 'function' && isNative(Object.getOwnPropertyDescriptor, fts);
      var c3 = typeof Date.now === 'function' && isNative(Date.now, fts);
      var c4 = typeof Reflect === 'undefined' || (typeof Reflect.apply === 'function' && isNative(Reflect.apply, fts));
      var c5 = true;
      if (withTiming) {
        var t0 = now();
        try { debugger; } catch (e) {}
        try { if (typeof Function === 'function') Function('debugger')(); } catch (e) {}
        c5 = (now() - t0) <= 150;
      }
      var c6 = true;
      try {
        if (typeof process !== 'undefined' && process) {
          if (Array.isArray(process.execArgv)) {
            for (var ai = 0; ai < process.execArgv.length; ai++) {
              if (/^--(inspect|debug)(-brk)?(=|$)/i.test(process.execArgv[ai])) { c6 = false; break; }
            }
          }
          if (c6 && process.env && typeof process.env.NODE_OPTIONS === 'string' &&
              /(^|\s)--(inspect|debug)(-brk)?(=|\s|$)/i.test(process.env.NODE_OPTIONS)) {
            c6 = false;
          }
          if (c6 && typeof process.getBuiltinModule === 'function') {
            var insp1 = process.getBuiltinModule('inspector');
            if (insp1 && typeof insp1.url === 'function' && insp1.url()) c6 = false;
          }
          if (c6 && typeof require === 'function') {
            var insp2 = require('inspector');
            if (insp2 && typeof insp2.url === 'function' && insp2.url()) c6 = false;
          }
        }
      } catch (e) {}
      return (c1 ? '1' : '0') + (c2 ? '1' : '0') + (c3 ? '1' : '0') + (c4 ? '1' : '0') + (c5 ? '1' : '0') + (c6 ? '1' : '0');
    }
    var sig = probe(true);
    if (sig !== '111111') trap();
    try {
      var handle = setInterval(function () {
        if (probe(true) !== '111111') fatal();
      }, 3500);
      if (handle && typeof handle.unref === 'function') handle.unref();
    } catch (e) {}
    return {
      mask: sha256(asciiBytes('po-ad:' + sig)),
      tick: function () {
        if (probe(false) !== '111111') fatal();
        return true;
      },
    };
  }

  var adState = cfg.ad ? guard() : null;

  var key = hexToBytes(cfg.k);
  if (adState) {
    for (var ki = 0; ki < key.length; ki++) key[ki] ^= adState.mask[ki];
  }
  var cipher = b64decode(cfg.d);
  var out = new Uint8Array(cipher.length);
  var block = new Uint8Array(key.length + 4);
  block.set(key, 0);
  var offset, index, i, stream;
  for (offset = 0, index = 0; offset < cipher.length; offset += 32, index++) {
    block[key.length] = (index >>> 24) & 255;
    block[key.length + 1] = (index >>> 16) & 255;
    block[key.length + 2] = (index >>> 8) & 255;
    block[key.length + 3] = index & 255;
    stream = sha256(block);
    for (i = 0; i < 32 && offset + i < cipher.length; i++) out[offset + i] = cipher[offset + i] ^ stream[i];
  }
  var joined = new Uint8Array(key.length + cipher.length);
  joined.set(key, 0);
  joined.set(cipher, key.length);
  if (bytesToHex(sha256(joined)) !== cfg.t) throw new Error('');
  if (adState && adState.tick() !== true) throw new Error('');
  var plain = new TextDecoder('utf-8').decode(out);
  if (typeof sink === 'function') { sink(plain, adState ? adState.tick : null); return; }
  eval(plain);
}
