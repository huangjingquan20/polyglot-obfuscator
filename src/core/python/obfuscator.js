import zlib from 'node:zlib';
import { tokenizePython, PY_KEYWORDS, PY_SOFT_KEYWORDS, PY_BUILTINS } from './tokenizer.js';
import { ObfuscationError } from '../errors.js';

const OPERATOR_ASSIGN = new Set(['+=', '-=', '*=', '/=', '//=', '%=', '@=', '&=', '|=', '^=', '>>=', '<<=', '**=']);

const REFLECT_NAMES = new Set([
  '__code__', 'co_freevars', 'co_varnames', 'co_cellvars', 'co_names', 'f_locals', '__closure__',
]);

/** Names that must never be renamed. */
const RESERVED = new Set([
  ...PY_BUILTINS,
  ...PY_KEYWORDS,
  ...PY_SOFT_KEYWORDS,
  'self', 'cls', '_',
]);

const NAME_RE = /^[A-Za-z_]\w*$/;

const SIGNIFICANT = (t) => !['NEWLINE', 'INDENT', 'DEDENT', 'COMMENT', 'EOF'].includes(t.type);

function randomHex(len) {
  let out = '';
  for (let i = 0; i < len; i++) out += '0123456789abcdef'[Math.floor(Math.random() * 16)];
  return out;
}

/**
 * Single analysis pass over the significant token stream. Collects every
 * rename candidate (bound names), plus the exclusion sets that keep the
 * output semantically equivalent: attribute names, keyword arguments,
 * def/class names, imported bindings and docstring positions.
 * @param {Array} tokens full token stream
 */
function tagScopes(tokens) {
  let indentDepth = 0;
  let bracketDepth = 0;
  let headerKind = null;
  let headerBaseDepth = 0;
  let pendingSuite = null;
  const scopeStack = [{ kind: 'module', indent: 0, inline: false }];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    t._tokIdx = i;

    if (t.type === 'INDENT') {
      indentDepth++;
      if (pendingSuite) {
        scopeStack.push({ kind: pendingSuite, indent: indentDepth, inline: false });
        pendingSuite = null;
      }
      continue;
    }
    if (t.type === 'DEDENT') {
      indentDepth = Math.max(0, indentDepth - 1);
      while (scopeStack.length > 1 && scopeStack[scopeStack.length - 1].indent > indentDepth) {
        scopeStack.pop();
      }
      continue;
    }
    if (t.type === 'NEWLINE') {
      while (scopeStack.length > 1 && scopeStack[scopeStack.length - 1].inline) {
        scopeStack.pop();
      }
      continue;
    }
    if (t.type === 'COMMENT' || t.type === 'EOF') continue;

    if (pendingSuite) {
      scopeStack.push({ kind: pendingSuite, indent: indentDepth, inline: true });
      pendingSuite = null;
    }

    t._scope = scopeStack[scopeStack.length - 1].kind;

    if (t.type === 'KEYWORD' && (t.value === 'class' || t.value === 'def') && !headerKind) {
      headerKind = t.value;
      headerBaseDepth = bracketDepth;
      continue;
    }
    if (t.type === 'OP') {
      if ('([{'.includes(t.value)) bracketDepth++;
      else if (')]}'.includes(t.value)) bracketDepth = Math.max(0, bracketDepth - 1);
      else if (headerKind && t.value === ':' && bracketDepth === headerBaseDepth) {
        pendingSuite = headerKind;
        headerKind = null;
      }
    }
  }
}

/**
 * Single analysis pass over the token stream. Collects every rename
 * candidate (bound names), plus the exclusion sets that keep the output
 * semantically equivalent: attribute names, keyword arguments,
 * def/class/import/class-body names, dynamic-scope bindings and docstrings.
 * @param {Array} tokens full token stream
 */
function analyze(tokens) {
  tagScopes(tokens);

  const candidates = new Set();
  const attrNames = new Set();
  const kwargNames = new Set();
  const definedNames = new Set();
  const classTargets = new Set();
  const moduleTargets = new Set();
  const globalNames = new Set();
  const docstrings = new Set();
  let hasGlobals = false;
  let hasDynamicLocals = false;

  const sig = tokens.filter(SIGNIFICANT);

  function addCandidate(tok) {
    if (!tok || !NAME_RE.test(tok.value)) return;
    candidates.add(tok.value);
    if (tok._scope === 'class') classTargets.add(tok.value);
    else if (tok._scope === 'module') moduleTargets.add(tok.value);
  }

  // Inside import statements only the `as` alias may be renamed.
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'KEYWORD' && (t.value === 'import' || t.value === 'from')) {
      let depth0 = 0;
      let awaitingAs = false;
      for (let j = i + 1; j < tokens.length; j++) {
        const s = tokens[j];
        if (s.type === 'COMMENT') continue;
        if (s.type === 'EOF') break;
        if (s.type === 'NEWLINE' && depth0 === 0) break;
        if (s.type === 'OP') {
          if ('([{'.includes(s.value)) { depth0++; continue; }
          if (')]}'.includes(s.value)) { if (depth0 === 0) break; depth0--; continue; }
          if (s.value === ';' && depth0 === 0) break;
        }
        if (s.type === 'KEYWORD' && s.value === 'as') { awaitingAs = true; continue; }
        if (s.type === 'NAME') {
          if (awaitingAs) awaitingAs = false;
          else { s._skipRename = true; definedNames.add(s.value); }
        }
      }
    }
  }

  // Inside match/case patterns a rewritten literal like (0+0) would be an
  // illegal pattern, so numbers there must stay untouched. `case` is a soft
  // keyword, so it arrives as a NAME token.
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i];
    if ((t.type === 'NAME' || t.type === 'KEYWORD') && t.value === 'case') {
      let patDepth = 0;
      for (let j = i + 1; j < sig.length; j++) {
        const s = sig[j];
        if (s.line > t.line && patDepth === 0) break;
        if (s.type === 'OP') {
          if ('([{'.includes(s.value)) patDepth++;
          else if (')]}'.includes(s.value)) patDepth = Math.max(0, patDepth - 1);
          else if (s.value === ':' && patDepth === 0) break;
        }
        if (s.type === 'KEYWORD' && s.value === 'if' && patDepth === 0) break;
        if (s.type === 'NUMBER') s._inPattern = true;
        if (s.type === 'NAME' && s.value !== '_' && s.value !== 'case') {
          const prevS = sig[j - 1];
          const nextS = sig[j + 1];
          const isDotted = (prevS?.type === 'OP' && prevS.value === '.') || (nextS?.type === 'OP' && nextS.value === '.');
          const isClassHead = nextS?.type === 'OP' && nextS.value === '(';
          const isKwPat = nextS?.type === 'OP' && nextS.value === '=';
          if (!isDotted && !isClassHead && !isKwPat) addCandidate(s);
        }
      }
    }
  }

  const brackets = []; // { ch, isCall }
  let inDefParams = false;
  let defParenDepth = -1;
  let inLambda = false;
  let lambdaDepth = -1;
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i];
    const p1 = i > 0 ? sig[i - 1] : null;
    const p2 = i > 1 ? sig[i - 2] : null;
    const nx = i + 1 < sig.length ? sig[i + 1] : null;

    if (t.type === 'OP') {
      if ('([{'.includes(t.value)) {
        const isCall =
          t.value === '(' &&
          p1 && (p1.type === 'NAME' || (p1.type === 'OP' && p1.value === ')')) &&
          !(p2 && p2.type === 'KEYWORD' && (p2.value === 'def' || p2.value === 'class'));
        brackets.push({ ch: t.value, isCall });
      } else if (')]}'.includes(t.value)) {
        brackets.pop();
      }
    }
    const depth = brackets.length;
    const topBracket = brackets[brackets.length - 1];

    if (t.type === 'NAME') {
      const isAttr = p1 && p1.type === 'OP' && p1.value === '.';
      if (isAttr) {
        attrNames.add(t.value);
        if (REFLECT_NAMES.has(t.value)) hasDynamicLocals = true;
      }
      if (!isAttr && !(p1 && p1.type === 'KEYWORD' && (p1.value === 'def' || p1.value === 'class'))) {
        if (t.value === 'globals' || t.value === '__all__') hasGlobals = true;
        if (t.value === 'sys' && nx?.type === 'OP' && nx.value === '.' && sig[i + 2]?.value === 'modules') {
          hasGlobals = true;
        }
        if (['locals', 'vars', 'eval', 'exec'].includes(t.value) || REFLECT_NAMES.has(t.value)) {
          hasDynamicLocals = true;
        }
      }
      if (p1 && p1.type === 'KEYWORD' && (p1.value === 'def' || p1.value === 'class')) definedNames.add(t.value);
      if (p1 && p1.type === 'KEYWORD' && p1.value === 'as') addCandidate(t);
      if (p1 && p1.type === 'KEYWORD' && (p1.value === 'global' || p1.value === 'nonlocal')) addCandidate(t);
      if (
        topBracket?.isCall && nx && nx.type === 'OP' && nx.value === '=' &&
        !isAttr && !t._skipRename
      ) {
        kwargNames.add(t.value);
      }
      if (
        inDefParams && depth === defParenDepth + 1 &&
        p1 && ['(', ',', '*', '**'].includes(p1.value) &&
        !(p2 && p2.type === 'OP' && p2.value === '.')
      ) {
        kwargNames.add(t.value);
      }
      if (
        inLambda && depth === lambdaDepth && p1 &&
        ((p1.type === 'KEYWORD' && p1.value === 'lambda') || ['(', ',', '*', '**'].includes(p1.value))
      ) {
        kwargNames.add(t.value);
      }
    }

    if (t.type === 'KEYWORD') {
      if (t.value === 'def') { inDefParams = true; defParenDepth = depth; }
      if (t.value === 'lambda') { inLambda = true; lambdaDepth = depth; }
      if (t.value === 'global' || t.value === 'nonlocal') {
        for (let j = i + 1; j < sig.length && sig[j].line === t.line; j++) {
          const s = sig[j];
          if (s.type === 'NAME') {
            addCandidate(s);
            if (t.value === 'global') globalNames.add(s.value);
          }
          if (s.type === 'OP' && ';'.includes(s.value)) break;
        }
      }
    }

    if (inDefParams && t.type === 'OP' && t.value === ':' && depth === defParenDepth) inDefParams = false;
    if (inLambda && t.type === 'OP' && t.value === ':' && depth === lambdaDepth) inLambda = false;

    // for-comprehension targets
    if (t.type === 'KEYWORD' && t.value === 'for') {
      let d = 0;
      for (let j = i + 1; j < sig.length; j++) {
        const s = sig[j];
        if (s.type === 'OP') {
          if ('([{'.includes(s.value)) { d++; continue; }
          if (')]}'.includes(s.value)) { if (d === 0) break; d--; continue; }
        }
        if (d === 0 && s.type === 'KEYWORD' && s.value === 'in') break;
        if (
          s.type === 'NAME' &&
          !(sig[j - 1]?.type === 'OP' && ['.', '['].includes(sig[j - 1].value)) &&
          !(sig[j + 1]?.type === 'OP' && ['.', '['].includes(sig[j + 1].value))
        ) {
          if (depth > 0) candidates.add(s.value);
          else addCandidate(s);
        }
      }
    }

    // assignment targets (only at bracket depth 0)
    if (depth === 0 && t.type === 'OP' && t.value === '=') collectAssignTargets(tokens, t._tokIdx, addCandidate);
    if (t.type === 'OP' && (OPERATOR_ASSIGN.has(t.value) || t.value === ':=')) {
      const left = sig[i - 1];
      if (left && left.type === 'NAME' && !(sig[i - 2]?.type === 'OP' && sig[i - 2].value === '.')) {
        addCandidate(left);
      }
    }
    // annotated assignment `x: int = 5` or class field `x: int`
    if (t.type === 'OP' && t.value === ':' && depth === 0) {
      const left = sig[i - 1];
      const beforeLeft = left ? tokens[left._tokIdx - 1] : null;
      const atStmtBoundary = !beforeLeft || ['NEWLINE', 'INDENT', 'DEDENT', 'COMMENT'].includes(beforeLeft.type) ||
        (beforeLeft.type === 'OP' && (beforeLeft.value === ';' || beforeLeft.value === ':'));
      if (left && left.type === 'NAME' && NAME_RE.test(left.value) && atStmtBoundary) {
        let sawEq = false;
        for (let j = i + 1; j < sig.length && sig[j].line === t.line; j++) {
          if (sig[j].type === 'OP' && sig[j].value === '=') { sawEq = true; break; }
        }
        if (sawEq || t._scope === 'class') addCandidate(left);
      }
    }
  }

  for (const name of classTargets) definedNames.add(name);
  if (hasGlobals) {
    for (const name of moduleTargets) definedNames.add(name);
    for (const name of globalNames) definedNames.add(name);
  }

  // PEP 695 `type Alias[T] = ...` statements: preserve `Alias` so
  // `Alias.__name__` remains unchanged after obfuscation, and detect standalone
  // string expression statements (optionally wrapped in matching parentheses) so
  // single, concatenated, and parenthesized docstrings keep `__doc__` intact.
  const nextNonComment = (idx) => {
    while (idx < tokens.length && tokens[idx].type === 'COMMENT') idx++;
    return idx < tokens.length ? idx : -1;
  };
  let hasLeadingModuleDocstring = false;
  let prevNonComment = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'COMMENT') continue;
    if (t.type === 'STRING') {
      const dec = decodeStringBody(t.content, t.isRaw, t.isBytes);
      if (dec && !t.isBytes) {
        const text = String.fromCodePoint(...dec.codePoints);
        if (REFLECT_NAMES.has(text)) hasDynamicLocals = true;
      }
    }
    const startsSuite =
      !prevNonComment ||
      ['NEWLINE', 'INDENT', 'DEDENT', 'EOF'].includes(prevNonComment.type) ||
      (prevNonComment.type === 'OP' && (prevNonComment.value === ':' || prevNonComment.value === ';'));
    if (startsSuite && t.type === 'NAME' && t.value === 'type') {
      const aliasIdx = nextNonComment(i + 1);
      if (aliasIdx !== -1 && tokens[aliasIdx].type === 'NAME' && NAME_RE.test(tokens[aliasIdx].value)) {
        let curIdx = nextNonComment(aliasIdx + 1);
        if (curIdx !== -1 && tokens[curIdx].type === 'OP' && tokens[curIdx].value === '[') {
          let d = 1;
          while (curIdx !== -1 && d > 0) {
            curIdx = nextNonComment(curIdx + 1);
            if (curIdx === -1 || tokens[curIdx].type === 'EOF') { curIdx = -1; break; }
            if (tokens[curIdx].type === 'OP') {
              if (tokens[curIdx].value === '[') d++;
              else if (tokens[curIdx].value === ']') d--;
            }
          }
          if (curIdx !== -1) curIdx = nextNonComment(curIdx + 1);
        }
        if (curIdx !== -1 && tokens[curIdx].type === 'OP' && tokens[curIdx].value === '=') {
          definedNames.add(tokens[aliasIdx].value);
        }
      }
    }
    if (startsSuite && ((t.type === 'STRING' && !t.isBytes) || (t.type === 'OP' && t.value === '('))) {
      let openParens = 0;
      let j = i;
      while (j !== -1 && tokens[j].type === 'OP' && tokens[j].value === '(') {
        openParens++;
        j = nextNonComment(j + 1);
      }
      const run = [];
      while (j !== -1 && tokens[j].type === 'STRING' && !tokens[j].isBytes) {
        run.push(tokens[j]);
        j = nextNonComment(j + 1);
      }
      if (run.length > 0) {
        let closeParens = 0;
        while (j !== -1 && closeParens < openParens && tokens[j].type === 'OP' && tokens[j].value === ')') {
          closeParens++;
          j = nextNonComment(j + 1);
        }
        const after = j !== -1 ? tokens[j] : null;
        const endsStatement =
          !after ||
          ['NEWLINE', 'DEDENT', 'EOF'].includes(after.type) ||
          (after.type === 'OP' && after.value === ';');
        if (closeParens === openParens && endsStatement) {
          for (const docTok of run) docstrings.add(docTok);
          if (!prevNonComment) hasLeadingModuleDocstring = true;
        }
      }
    }
    prevNonComment = t;
  }

  return { candidates, attrNames, kwargNames, definedNames, docstrings, hasDynamicLocals, hasLeadingModuleDocstring };
}

/**
 * Walk left from an `=` at bracket depth 0 and collect all assignment target
 * names (`x = ...`, `a, b = ...`, `[a, *b] = ...`, `(a, b) = ...`).
 * Attribute (`obj.x = ...`) and subscript (`d[k] = ...`) targets are skipped.
 */
function collectAssignTargets(tokens, eqTokIdx, addCandidate) {
  let start = eqTokIdx - 1;
  let d = 0;
  while (start >= 0) {
    const tok = tokens[start];
    if (tok.type === 'OP') {
      if (')]}'.includes(tok.value)) { d++; start--; continue; }
      if ('([{'.includes(tok.value)) {
        if (d === 0) break;
        d--;
        start--;
        continue;
      }
      if (d === 0 && [';', '=', ':=', ':'].includes(tok.value)) break;
    }
    if (d === 0 && (['NEWLINE', 'INDENT', 'DEDENT', 'EOF', 'KEYWORD'].includes(tok.type))) break;
    start--;
  }

  const slice = [];
  for (let i = start + 1; i < eqTokIdx; i++) {
    if (SIGNIFICANT(tokens[i])) slice.push(tokens[i]);
  }

  const stack = [];
  for (let i = 0; i < slice.length; i++) {
    const tok = slice[i];
    const prev = i > 0 ? slice[i - 1] : null;
    const next = i + 1 < slice.length ? slice[i + 1] : null;

    if (tok.type === 'OP') {
      if (tok.value === '[') {
        const isSub = Boolean(prev && (prev.type === 'NAME' || (prev.type === 'OP' && (prev.value === ')' || prev.value === ']'))));
        stack.push({ ch: '[', isSub });
        continue;
      }
      if (tok.value === '(' || tok.value === '{') {
        stack.push({ ch: tok.value, isSub: false });
        continue;
      }
      if (')]}'.includes(tok.value)) {
        stack.pop();
        continue;
      }
    }

    if (stack.some((b) => b.isSub)) continue;
    if (tok.type === 'NAME' && NAME_RE.test(tok.value)) {
      if (prev && prev.type === 'OP' && prev.value === '.') continue;
      if (next && next.type === 'OP' && (next.value === '.' || next.value === '[' || next.value === '(')) continue;
      addCandidate(tok);
    }
  }
}

/**
 * Decode a Python string literal body into an exact array of Unicode code
 * points (or byte values for bytes literals) without fusing `\uD800..\uDFFF`
 * surrogate escapes or altering lone surrogates.
 * @returns {{codePoints: number[]} | null} null when the literal uses escapes
 *   we do not decode (e.g. `\N{...}`) and encryption must be skipped.
 */
function decodeStringBody(content, isRaw, isBytes = false) {
  const cps = [];
  if (isRaw) {
    for (let i = 0; i < content.length; ) {
      const cp = content.codePointAt(i);
      cps.push(cp);
      i += cp > 0xffff ? 2 : 1;
    }
    return { codePoints: cps };
  }
  let i = 0;
  while (i < content.length) {
    const ch = content[i];
    if (ch !== '\\') {
      const cp = content.codePointAt(i);
      cps.push(cp);
      i += cp > 0xffff ? 2 : 1;
      continue;
    }
    if (i + 1 >= content.length) { cps.push(0x5c); i++; break; }
    const next = content[i + 1];
    const nextCp = content.codePointAt(i + 1);
    i += 1 + (nextCp > 0xffff ? 2 : 1);
    switch (next) {
      case '\n': break;
      case '\\': cps.push(0x5c); break;
      case '\'': cps.push(0x27); break;
      case '"': cps.push(0x22); break;
      case 'a': cps.push(0x07); break;
      case 'b': cps.push(0x08); break;
      case 'f': cps.push(0x0c); break;
      case 'n': cps.push(0x0a); break;
      case 'r': cps.push(0x0d); break;
      case 't': cps.push(0x09); break;
      case 'v': cps.push(0x0b); break;
      case 'x': {
        const hex = content.slice(i, i + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
        cps.push(Number.parseInt(hex, 16));
        i += 2;
        break;
      }
      case 'u': {
        if (isBytes) { cps.push(0x5c, 0x75); break; }
        const hex = content.slice(i, i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
        cps.push(Number.parseInt(hex, 16));
        i += 4;
        break;
      }
      case 'U': {
        if (isBytes) { cps.push(0x5c, 0x55); break; }
        const hex = content.slice(i, i + 8);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) return null;
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff) return null;
        cps.push(cp);
        i += 8;
        break;
      }
      case 'N':
        if (isBytes) { cps.push(0x5c, 0x4e); break; }
        return null;
      default: {
        if (nextCp <= 0x37 && nextCp >= 0x30) {
          let oct = next;
          while (oct.length < 3 && /[0-7]/.test(content[i] ?? '')) oct += content[i++];
          const code = Number.parseInt(oct, 8);
          cps.push(isBytes ? (code & 0xff) : code);
        } else {
          cps.push(0x5c, nextCp); // unknown escapes keep the backslash in Python
        }
      }
    }
  }
  return { codePoints: cps };
}

/**
 * Encode Python code points as UTF-8 with `surrogatepass` semantics (WTF-8),
 * preserving lone surrogates (`0xD800..0xDFFF`) instead of replacing with U+FFFD.
 * @param {number[]} codePoints
 * @returns {Uint8Array}
 */
function wtf8FromCodePoints(codePoints) {
  const out = [];
  for (const cp of codePoints) {
    if (cp <= 0x7f) {
      out.push(cp);
    } else if (cp <= 0x7ff) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp <= 0xffff) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return Uint8Array.from(out);
}

/**
 * Convert decoded bytes-literal code points into raw bytes, mirroring
 * Python semantics: literal non-ASCII characters encode as UTF-8, \xNN and
 * octal escapes map to single bytes.
 * @param {number[]} codePoints
 * @returns {Uint8Array}
 */
function bytesFromCodePoints(codePoints) {
  const out = [];
  for (const cp of codePoints) {
    if (cp <= 0xff) out.push(cp);
    else for (const b of wtf8FromCodePoints([cp])) out.push(b);
  }
  return Uint8Array.from(out);
}

/**
 * Rename identifiers inside f-string interpolation fields. Nested `{...}`
 * groups inside format specs and nested f-strings (PEP 701) are handled
 * recursively.
 * @param {string} raw full f-string literal including prefix and quotes
 * @param {Map<string, string>} renameMap
 */
function renameInsideFString(raw, renameMap) {
  const prefixMatch = raw.match(/^[fFrRbBuUtT]{0,2}/);
  const prefix = prefixMatch ? prefixMatch[0] : '';
  const isRaw = /[rR]/.test(prefix);
  const quoteChar = raw[prefix.length];
  const triple = raw.slice(prefix.length).startsWith(quoteChar.repeat(3));
  const quoteLen = triple ? 3 : 1;
  const bodyStart = prefix.length + quoteLen;
  const bodyEnd = raw.length - quoteLen;
  const body = raw.slice(bodyStart, bodyEnd);

  let out = '';
  let i = 0;
  let depth = 0;
  let fieldStart = -1;
  let inQuote = null;
  let inTriple = false;

  while (i < body.length) {
    const ch = body[i];
    if (depth === 0) {
      if (ch === '\\') { out += body.slice(i, i + 2); i += 2; continue; }
      if (ch === '{') {
        if (body[i + 1] === '{') { out += '{{'; i += 2; continue; }
        depth = 1;
        fieldStart = i + 1;
        i++;
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    // depth > 0 — inside an interpolation field: respect nested quotes and comments
    if (inQuote) {
      if (ch === '\\') { i += 2; continue; }
      if (inTriple) {
        if (ch === inQuote && body[i + 1] === inQuote && body[i + 2] === inQuote) {
          inQuote = null;
          inTriple = false;
          i += 3;
          continue;
        }
      } else if (ch === inQuote) {
        inQuote = null;
      }
      i++;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      inQuote = ch;
      inTriple = body[i + 1] === ch && body[i + 2] === ch;
      i += inTriple ? 3 : 1;
      continue;
    }
    if (ch === '#') {
      while (i < body.length && body[i] !== '\n') i++;
      continue;
    }
    if (ch === '{') { depth++; i++; continue; }
    if (ch === '}') {
      depth--;
      if (depth === 0) {
        out += renameInExpression(body.slice(fieldStart, i), renameMap, quoteChar, isRaw, triple);
        fieldStart = -1;
      }
      i++;
      continue;
    }
    i++;
  }
  out += body.slice(i);
  return raw.slice(0, bodyStart) + out + raw.slice(bodyEnd);
}

function escapeDebugFStringPrefix(prefix, outerQuote, isRaw, triple) {
  let out = '';
  for (let i = 0; i < prefix.length; i++) {
    const ch = prefix[i];
    if (ch === '{') { out += '{{'; continue; }
    if (ch === '}') { out += '}}'; continue; }
    if (ch === outerQuote) {
      out += isRaw ? `{chr(${ch.charCodeAt(0)})}` : '\\' + ch;
      continue;
    }
    if (isRaw) {
      if (!triple && (ch === '\n' || ch === '\r')) {
        out += `{chr(${ch.charCodeAt(0)})}`;
        continue;
      }
    } else {
      if (ch === '\\') { out += '\\\\'; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
    }
    out += ch;
  }
  return out;
}

/**
 * Rename identifiers in one interpolation expression, returning the full
 * replacement (including `{...}`, and expanding Python 3.8+ `f"{expr=}"`
 * debug expressions into literal text + renamed expression so printed
 * labels remain identical to original source).
 */
function renameInExpression(expr, renameMap, outerQuote, isRaw, triple) {
  let depth = 0;
  let inQuote = null;
  let inTriple = false;
  let colonIdx = -1;
  let convIdx = -1;
  let eqIdx = -1;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (inQuote) {
      if (ch === '\\') { i++; continue; }
      if (inTriple) {
        if (ch === inQuote && expr[i + 1] === inQuote && expr[i + 2] === inQuote) {
          inQuote = null;
          inTriple = false;
          i += 2;
        }
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      inQuote = ch;
      inTriple = expr[i + 1] === ch && expr[i + 2] === ch;
      if (inTriple) i += 2;
      continue;
    }
    if (ch === '#') {
      while (i < expr.length && expr[i] !== '\n') i++;
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (depth === 0) {
      if (ch === ':' && expr[i + 1] !== '=') { colonIdx = i; break; }
      if (ch === '!' && expr[i + 1] !== '=' && convIdx === -1) convIdx = i;
      if (
        ch === '=' && expr[i + 1] !== '=' &&
        !'=!<>:'.includes(expr[i - 1] ?? '')
      ) {
        eqIdx = i;
      }
    }
  }

  const beforeColon = colonIdx === -1 ? expr : expr.slice(0, colonIdx);
  const specPart = colonIdx === -1 ? '' : expr.slice(colonIdx);
  const hasValidConv = convIdx !== -1 && /^![sra]\s*$/.test(beforeColon.slice(convIdx));
  const exprHead = hasValidConv ? beforeColon.slice(0, convIdx) : beforeColon;
  const convPart = hasValidConv ? beforeColon.slice(convIdx) : '';
  const renamedSpec = specPart ? renameNestedGroups(specPart, renameMap, outerQuote, isRaw, triple) : '';

  if (eqIdx !== -1 && eqIdx < exprHead.length && /^\s*$/.test(exprHead.slice(eqIdx + 1))) {
    const codePart = exprHead.slice(0, eqIdx);
    const prefix = escapeDebugFStringPrefix(exprHead, outerQuote, isRaw, triple);
    const conv = convPart.trim() ? convPart.trim() : (specPart ? '' : '!r');
    return prefix + '{' + renameNamesInCode(codePart, renameMap).trim() + conv + renamedSpec + '}';
  }

  return '{' + renameNamesInCode(exprHead, renameMap) + convPart + renamedSpec + '}';
}

function renameNestedGroups(spec, renameMap, outerQuote, isRaw, triple) {
  let out = '';
  let i = 0;
  while (i < spec.length) {
    if (spec[i] === '{') {
      let depth = 0;
      let j = i;
      for (; j < spec.length; j++) {
        if (spec[j] === '{') depth++;
        else if (spec[j] === '}') { depth--; if (depth === 0) break; }
        else if (spec[j] === '\\') j++;
      }
      const inner = spec.slice(i + 1, j);
      out += renameInExpression(inner, renameMap, outerQuote, isRaw, triple);
      i = j + 1;
      continue;
    }
    out += spec[i];
    i++;
  }
  return out;
}

/**
 * Apply the rename map to a standalone code fragment. Names used as keyword
 * arguments (NAME followed by a single `=`) and attribute names are skipped.
 */
function renameNamesInCode(code, renameMap) {
  if (renameMap.size === 0) return code;
  let out = '';
  let i = 0;
  let prevSignificant = '';
  let prevWord = '';
  while (i < code.length) {
    const ch = code[i];
    if (ch === '#') {
      let j = i;
      while (j < code.length && code[j] !== '\n') j++;
      out += code.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const q = ch;
      const prevTwo = code.slice(Math.max(0, i - 2), i);
      const prefMatch = prevTwo.match(/(?:^|[^\w])([fFrRbBuUtT]{1,2})$/) || (i === 1 && /^[fFrRbBuUtT]$/.test(prevTwo) ? [prevTwo, prevTwo] : null);
      const isFString = Boolean(prefMatch && /[fFtT]/.test(prefMatch[1]));
      const fPrefix = isFString ? prefMatch[1] : '';
      const triple = code.slice(i, i + 3) === q.repeat(3);
      let j = i + (triple ? 3 : 1);
      for (;;) {
        if (j >= code.length) break;
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === q && (!triple || (code[j + 1] === q && code[j + 2] === q))) {
          j += triple ? 3 : 1;
          break;
        }
        j++;
      }
      const literal = code.slice(i, j);
      out += isFString ? renameInsideFString(fPrefix + literal, renameMap).slice(fPrefix.length) : literal;
      i = j;
      prevSignificant = 'str';
      continue;
    }
    if (/[\w\u00c0-\uffff]/.test(ch)) {
      let j = i;
      while (j < code.length && /[\w\u00c0-\uffff]/.test(code[j])) j++;
      const word = code.slice(i, j);
      let k = j;
      while (k < code.length && (code[k] === ' ' || code[k] === '\t')) k++;
      const nextIsKwarg = code[k] === '=' && code[k + 1] !== '=';
      const renamable = renameMap.has(word) && prevSignificant !== '.' && !nextIsKwarg;
      out += renamable ? renameMap.get(word) : word;
      prevWord = word;
      prevSignificant = 'word';
      i = j;
      continue;
    }
    if (ch === '.') { out += ch; i++; prevSignificant = '.'; continue; }
    if (ch === '(') {
      out += ch;
      i++;
      prevSignificant = prevWord && prevWord !== 'lambda' && renameMap.has(prevWord) ? 'callee' : 'paren';
      void prevSignificant;
      continue;
    }
    out += ch;
    i++;
    if (!/\s/.test(ch)) prevSignificant = 'op';
  }
  return out;
}

/**
 * Encrypt one STRING token. Returns { code, kind } or null to keep the
 * literal as-is.
 */
function encryptStringToken(t, decoderName, bytesDecoderName) {
  const decoded = decodeStringBody(t.content, t.isRaw, t.isBytes);
  if (!decoded) return null;
  if (t.isBytes) {
    const bytes = bytesFromCodePoints(decoded.codePoints);
    return { code: `${bytesDecoderName}('${Buffer.from(bytes).toString('base64')}')`, kind: 'bytes' };
  }
  return { code: `${decoderName}('${Buffer.from(wtf8FromCodePoints(decoded.codePoints)).toString('base64')}')`, kind: 'str' };
}

/**
 * Handle implicitly concatenated string literals (`'a' 'b'`, also across
 * lines inside brackets; comments may sit between the parts). Each maximal
 * run of adjacent string tokens (STRING, FSTRING or TSTRING) is processed:
 *   - docstring runs stay untouched so `__doc__` stays valid;
 *   - all-plain runs with matching bytes-ness are folded into their first
 *     token, joining the decoded code points, and encrypted as one call;
 *   - runs touching an f-string (or with parts we cannot decode) keep every
 *     literal untouched, flagged `_noEncrypt`, because encrypting a single
 *     part would leave adjacent function-call/literal pairs — a syntax
 *     error.
 * Consumed tokens are removed from the stream; each merged group counts as
 * one encrypted string/bytes so the decoder helpers are always emitted.
 */
function mergeStringConcatenations(tokens, decoderName, bytesDecoderName, docstrings) {
  const consumed = new Set();
  let encryptedStr = 0;
  let encryptedBytes = 0;
  const isStringLike = (tok) => Boolean(tok && (tok.type === 'STRING' || tok.type === 'FSTRING' || tok.type === 'TSTRING'));
  for (let i = 0; i < tokens.length; i++) {
    const head = tokens[i];
    if (!isStringLike(head) || consumed.has(head)) continue;

    const run = [head];
    let j = i + 1;
    for (;;) {
      while (j < tokens.length && tokens[j].type === 'COMMENT') j++;
      const nxt = tokens[j];
      if (isStringLike(nxt)) { run.push(nxt); j++; continue; }
      break;
    }
    if (run.some((part) => docstrings.has(part))) continue;
    if (run.length === 1) continue;

    const allPlain = run.every((t) => t.type === 'STRING');
    const sameKind = allPlain && run.every((t) => t.isBytes === head.isBytes);
    if (allPlain && sameKind) {
      const allCps = [];
      let ok = true;
      for (const part of run) {
        const decoded = decodeStringBody(part.content, part.isRaw, part.isBytes);
        if (!decoded) { ok = false; break; }
        for (const cp of decoded.codePoints) allCps.push(cp);
      }
      if (ok) {
        if (head.isBytes) {
          head.value = `${bytesDecoderName}('${Buffer.from(bytesFromCodePoints(allCps)).toString('base64')}')`;
          encryptedBytes++;
        } else {
          head.value = `${decoderName}('${Buffer.from(wtf8FromCodePoints(allCps)).toString('base64')}')`;
          encryptedStr++;
        }
        head.type = 'OP'; // already the final replacement; the main pass skips it
        for (let k = 1; k < run.length; k++) consumed.add(run[k]);
        continue;
      }
    }
    for (const part of run) {
      if (part.type === 'STRING') part._noEncrypt = true;
    }
  }
  if (consumed.size) {
    for (let i = tokens.length - 1; i >= 0; i--) {
      if (consumed.has(tokens[i])) tokens.splice(i, 1);
    }
  }
  return { encryptedStr, encryptedBytes };
}

/** Rewrite a plain decimal integer literal as hex or an arithmetic split. */
function obfuscateInt(value) {
  if (!Number.isSafeInteger(value)) return String(value);
  if (Math.random() < 0.5) return `(0x${value.toString(16)})`;
  const a = Math.floor(Math.random() * value);
  const b = value - a;
  return `(${a}+${b})`;
}

/**
 * Obfuscate Python source with the self-contained lexer pipeline: variable
 * renaming, base64 string encryption, integer rewrites and comment stripping.
 * The tokenizer guarantees syntax errors are reported before any output.
 * @param {string} code
 * @param {'light'|'standard'|'max'} level
 * @param {{renameVariables?: boolean, encryptStrings?: boolean, obfuscateNumbers?: boolean, removeComments?: boolean}} [options]
 * @returns {Promise<string>} obfuscated source
 */
export async function obfuscatePython(code, level, options = {}) {
  // Yield once so queued I/O can proceed before the CPU-bound transform.
  await new Promise((resolve) => setImmediate(resolve));

  const flags = {
    renameVariables: options.renameVariables ?? true,
    encryptStrings: options.encryptStrings ?? level !== 'light',
    obfuscateNumbers: options.obfuscateNumbers ?? level !== 'light',
    removeComments: options.removeComments ?? true,
  };

  const { tokens } = tokenizePython(code);
  const { candidates, attrNames, kwargNames, definedNames, docstrings, hasDynamicLocals, hasLeadingModuleDocstring } = analyze(tokens);
  if (hasDynamicLocals) flags.renameVariables = false;

  const usedNames = new Set(tokens.filter(t => t.type === 'NAME').map(t => t.value.normalize('NFKC')));
  function reserve(base) {
    let name = base;
    for (let n = 1; usedNames.has(name); n++) name = base + '_' + n;
    usedNames.add(name);
    return name;
  }
  const renameMap = new Map();
  if (flags.renameVariables) {
    for (const name of candidates) {
      if (RESERVED.has(name)) continue;
      if (attrNames.has(name)) continue;
      if (kwargNames.has(name)) continue;
      if (definedNames.has(name)) continue;
      if (name.startsWith('__') && name.endsWith('__')) continue;
      if (!NAME_RE.test(name)) continue;
      renameMap.set(name, reserve(`_0x${randomHex(6)}`));
    }
  }

  const decoderName = reserve('_d');
  const bytesDecoderName = reserve('_b');

  let encryptedStr = 0;
  let encryptedBytes = 0;
  // Preserve module headers and literal-only pattern syntax.
  const hasPatterns = tokens.some(t => t.value === 'case');
  const first = tokens.find(t => ['NAME', 'KEYWORD', 'STRING', 'NUMBER', 'OP', 'FSTRING', 'TSTRING'].includes(t.type));
  if (hasPatterns || first?.type === 'STRING' || hasLeadingModuleDocstring || tokens.some(t => t.value === '__future__')) {
    flags.encryptStrings = false;
  }
  if (hasPatterns) flags.obfuscateNumbers = false;
  if (flags.encryptStrings) {
    const merged = mergeStringConcatenations(tokens, decoderName, bytesDecoderName, docstrings);
    encryptedStr += merged.encryptedStr;
    encryptedBytes += merged.encryptedBytes;
  }
  for (const t of tokens) {
    if (t.type === 'NAME' && renameMap.has(t.value) && !t._skipRename) {
      t.value = renameMap.get(t.value);
      continue;
    }
    if ((t.type === 'FSTRING' || t.type === 'TSTRING') && renameMap.size > 0) {
      t.value = renameInsideFString(t.value, renameMap);
      continue;
    }
    if (t.type === 'STRING' && flags.encryptStrings && !t._noEncrypt && !docstrings.has(t)) {
      const encrypted = encryptStringToken(t, decoderName, bytesDecoderName);
      if (encrypted) {
        t.value = encrypted.code;
        t.type = 'OP'; // emit the replacement verbatim
        if (encrypted.kind === 'bytes') encryptedBytes++;
        else encryptedStr++;
      }
      continue;
    }
    if (t.type === 'NUMBER' && flags.obfuscateNumbers && t.isPlainInt && !t._inPattern) {
      const value = Number(t.value.replace(/_/g, ''));
      if (Number.isSafeInteger(value)) t.value = obfuscateInt(value);
    }
  }

  return renderTokens(tokens, {
    removeComments: flags.removeComments,
    decoderName,
    bytesDecoderName,
    encryptedStr,
    encryptedBytes,
  });
}

/**
 * Render the token stream back to source with normalized 4-space
 * indentation, no blank lines and (optionally) no comments. Shebang and
 * PEP 263 coding declarations are always preserved at the top.
 */
function renderTokens(tokens, { removeComments, decoderName, bytesDecoderName, encryptedStr, encryptedBytes }) {
  const prelude = [];
  const lines = [];
  let indent = 0;
  let cur = '';
  let atLineStart = true;

  const pushLine = () => {
    lines.push(('    '.repeat(indent) + cur).replace(/\s+$/, ''));
    cur = '';
    atLineStart = true;
  };

  for (const t of tokens) {
    if (t.type === 'INDENT') { indent++; continue; }
    if (t.type === 'DEDENT') { indent = Math.max(0, indent - 1); continue; }
    if (t.type === 'NEWLINE') { pushLine(); continue; }
    if (t.type === 'EOF') break;

    if (t.type === 'COMMENT') {
      const isShebang = t.line === 1 && t.value.startsWith('#!');
      const isCoding = t.line <= 2 && /coding[:=]\s*[-\w.]+/.test(t.value);
      if (isShebang || isCoding) {
        prelude.push({ line: t.line, text: t.value });
        continue;
      }
      if (removeComments) continue;
      cur += (atLineStart ? '' : (t.lead || '  ')) + t.value;
      // A kept comment ends the physical line; inside brackets this stays valid.
      cur += '\n';
      pushLine();
      continue;
    }

    if (atLineStart) {
      cur += t.value;
      atLineStart = false;
    } else {
      cur += (t.lead || '') + t.value;
    }
  }
  if (cur.trim()) pushLine();

  const helpers = [];
  if (encryptedStr > 0) {
    helpers.push(`def ${decoderName}(_s):`, "    return __import__('base64').b64decode(_s).decode('utf-8', 'surrogatepass')");
  }
  if (encryptedBytes > 0) {
    helpers.push(`def ${bytesDecoderName}(_s):`, "    return __import__('base64').b64decode(_s)");
  }

  const preludeText = prelude.sort((a, b) => a.line - b.line).map((p) => p.text).join('\n');
  const parts = [];
  if (preludeText) parts.push(preludeText);
  if (helpers.length) parts.push(helpers.join('\n'));
  parts.push(lines.join('\n'));
  return parts.filter((p) => p.length > 0).join('\n') + '\n';
}

export { ObfuscationError };

/**
 * One self-extracting outer shell: the payload is deflate-compressed,
 * base64-encoded and reloaded at runtime through zlib/base64. Works on any
 * Python 3 interpreter without extra dependencies.
 */
function wrapLayer(source) {
  const compressed = zlib.deflateSync(Buffer.from(source, 'utf8'), { level: 9 }).toString('base64');
  return `exec(__import__('zlib').decompress(__import__('base64').b64decode('${compressed}')))`;
}

/** Extract a shebang line and PEP 263 coding declaration from raw source. */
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
 * Compress-only Python mode (`light` level): the source ships untouched
 * inside a single self-extracting zlib + base64 shell. The code is never
 * rewritten, so every valid Python works — maximum compatibility at the
 * cost of obfuscation strength (swapping `exec` for `print` recovers the
 * source). Shebang and coding declarations stay on top for direct runs.
 * @param {string} code
 * @returns {Promise<string>} obfuscated source
 */
export async function obfuscatePythonWrap(code) {
  // Yield once so queued I/O can proceed before the CPU-bound transform.
  await new Promise((resolve) => setImmediate(resolve));
  const payload = wrapLayer(code);
  const { shebang, coding } = extractHeader(code);
  return [shebang, coding, payload].filter(Boolean).join('\n') + '\n';
}

/**
 * High-level Python obfuscation: run the lexical obfuscator first, then
 * wrap the result in two self-extracting zlib + base64 shells. Runtime
 * output stays identical to the original.
 * @param {string} code
 * @returns {Promise<string>} obfuscated source
 */
export async function obfuscatePythonSingle(code) {
  const lexical = await obfuscatePython(code, 'max', {
    renameVariables: true,
    encryptStrings: true,
    obfuscateNumbers: true,
    removeComments: true,
  });
  let payload = wrapLayer(lexical);
  payload = wrapLayer(payload);
  const { shebang, coding } = extractHeader(code);
  return [shebang, coding, payload].filter(Boolean).join('\n') + '\n';
}
