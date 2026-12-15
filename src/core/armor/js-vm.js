import { parse } from 'acorn';
import { randomBytes, randomInt } from 'node:crypto';
import { ObfuscationError } from '../errors.js';

/**
 * Virtualization armor for JavaScript ("虚拟化保护壳").
 *
 * The guarded program is parsed with acorn and compiled into a private,
 * stack-based bytecode that is executed by the bundled mini-VM instead of
 * being handed to the JS engine as source.
 *
 * Hardening layers:
 * - Per-build randomized opcodes (shuffled unique byte values in 16..249)
 *   plus randomized switch-case arm order in the emitted VM interpreter.
 * - Encrypted/masked constant pool strings (xorshift32 per-entry keystream,
 *   decoded lazily on demand inside the VM).
 * - Masked binary bytecode stream (encoded little-endian uint32 stream XORed
 *   with a per-chunk PRNG keystream; operator strings mapped to integer IDs).
 * - Decoy NOP instructions inserted at statement boundaries.
 * - Optional periodic anti-debug tick callback integrated into the VM loop.
 *
 * Supported subset: literals, identifiers, member access, arrays/objects,
 * template literals, arithmetic/comparison/logical/bitwise operators,
 * assignments, ++/--, var/let/const, if/else, while, do-while, for,
 * for-of/for-in (arrays & strings), switch, break/continue, throw,
 * function declarations/expressions, arrows, closures, new, calls.
 * Not supported: class, async/await, generators, try/catch, import/export,
 * spread/rest, destructuring, optional chaining, labeled break.
 */

const OP_NAMES = [
  'CONST', 'UNDEF', 'GETVAR', 'DECLVAR', 'SETVAR', 'GETPROP', 'SETPROP',
  'NEWARR', 'NEWOBJ', 'GETTHIS', 'CALL', 'NEW', 'UNARY', 'BINARY',
  'JMP', 'JFALSE', 'JTRUE_PEEK', 'JFALSE_PEEK', 'JNULLISH_PEEK',
  'POP', 'DUP', 'CLOSURE', 'RET', 'TYPEOFVAR', 'THROW', 'KEYS', 'JTRUE', 'NOP',
];

const UNARY_OPS = ['-', '+', '!', '~', 'typeof', 'void'];
const UNARY_MAP = Object.fromEntries(UNARY_OPS.map((op, i) => [op, i]));

const BINARY_LIST = [
  '+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<', '<=', '>', '>=',
  '<<', '>>', '>>>', '&', '|', '^', 'in', 'instanceof',
];
const BINARY_OPS = new Set(BINARY_LIST);
const BINARY_MAP = Object.fromEntries(BINARY_LIST.map((op, i) => [op, i]));

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=']);

const VM_HINT = '；vm 保护壳仅支持受限 JavaScript 子集，可改用 armor "pack" / "antidebug"，或改写为受支持写法（见 README「保护壳」一节）';

function fail(node, message) {
  const line = node && node.loc ? ' (line ' + node.loc.start.line + ')' : '';
  throw new ObfuscationError('VM_UNSUPPORTED', message + line + VM_HINT);
}

/** Generate a fresh randomized opcode table (unique values in 16..249) per build. */
function generateOpcodes() {
  const candidates = [];
  for (let i = 16; i <= 249; i++) candidates.push(i);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = candidates[i];
    candidates[i] = candidates[j];
    candidates[j] = tmp;
  }
  const ops = {};
  for (let i = 0; i < OP_NAMES.length; i++) ops[OP_NAMES[i]] = candidates[i];
  return ops;
}

function nextXor32(state) {
  let x = state >>> 0;
  if (x === 0) x = 0x6d2b79f5;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  return x >>> 0;
}

function xorStringBytes(text, seed, salt) {
  const raw = Buffer.from(text, 'utf8');
  const out = Buffer.alloc(raw.length);
  let st = ((seed ^ Math.imul(salt, 0x9e3779b1)) >>> 0) || 1;
  for (let i = 0; i < raw.length; i++) {
    st = nextXor32(st);
    out[i] = raw[i] ^ (st & 0xff);
  }
  return out.toString('base64');
}

function encodeChunkBytecode(insList, seed, chunkIndex) {
  const words = [];
  for (const ins of insList) {
    const op = ins[0];
    const hasArg = ins.length > 1 && ins[1] !== undefined ? 1 : 0;
    words.push(((op << 1) | hasArg) >>> 0);
    if (hasArg) words.push(ins[1] >>> 0);
  }
  const buf = Buffer.alloc(words.length * 4);
  let st = ((seed ^ Math.imul(chunkIndex + 1, 0x85ebca6b)) >>> 0) || 1;
  for (let i = 0; i < words.length; i++) {
    st = nextXor32(st);
    buf.writeUInt32LE((words[i] ^ st) >>> 0, i * 4);
  }
  return buf.toString('base64');
}

/** Encode pool values (strings & regexes encrypted with vmSeed; special primitives tagged). */
export function encodePool(values, seed = 0) {
  return values.map((v, idx) => {
    if (v === undefined) return { $: 'u' };
    if (typeof v === 'string') return { $: 's', v: xorStringBytes(v, seed, idx + 1) };
    if (typeof v === 'number' && !Number.isFinite(v)) return { $: 'n', v: String(v) };
    if (typeof v === 'bigint') return { $: 'bi', v: v.toString() };
    if (v instanceof RegExp) {
      return {
        $: 're',
        s: xorStringBytes(v.source, seed, (idx + 1) * 3 + 1),
        f: xorStringBytes(v.flags, seed, (idx + 1) * 3 + 2),
      };
    }
    return v;
  });
}

/**
 * Compile JavaScript source to a hardened VM bundle:
 * - randomized per-build opcode table
 * - masked constant pool (strings/regexes XOR-encrypted with vmSeed)
 * - masked binary bytecode chunks
 * - serialized & opcode-shuffled vmRuntime source
 *
 * @param {string} source
 * @returns {{seed: number, pool: unknown[], chunks: Array<{p: number[], c: string, a: number}>, opcodes: Record<string, number>, runtimeSource: string}}
 */
export function compileToVM(source) {
  let ast;
  try {
    ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, locations: true });
  } catch (err) {
    throw new ObfuscationError('INVALID_SYNTAX', err.message);
  }

  const OPS = generateOpcodes();
  const vmSeed = randomBytes(4).readUInt32BE(0) || 1;
  const pool = [];
  const seen = new Map();
  const chunks = [];
  let cur = null;
  let loops = [];
  let hiddenSeq = 0;

  function constIndex(value) {
    if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') {
      const key = typeof value + ':' + String(value);
      if (seen.has(key)) return seen.get(key);
      pool.push(value);
      seen.set(key, pool.length - 1);
      return pool.length - 1;
    }
    pool.push(value);
    return pool.length - 1;
  }

  function hiddenName() {
    return '\u0001v' + (hiddenSeq++);
  }

  function emit(ins) {
    cur.c.push(ins);
    return cur.c.length - 1;
  }

  function patch(index, target) {
    cur.c[index][1] = target;
  }

  function maybeNop() {
    if (randomInt(3) === 0) emit([OPS.NOP, randomInt(256)]);
  }

  function declarations(node) {
    for (const d of node.declarations) {
      if (d.id.type !== 'Identifier') fail(d.id, '不支持解构声明');
      const n = constIndex(d.id.name);
      emit([OPS.DECLVAR, n]);
      if (d.init) {
        expr(d.init);
        emit([OPS.SETVAR, n]);
        emit([OPS.POP]);
      }
    }
  }

  function hoistFn(node) {
    const name = constIndex(node.id.name);
    emit([OPS.DECLVAR, name]);
    emit([OPS.CLOSURE, functionChunk(node, false)]);
    emit([OPS.SETVAR, name]);
    emit([OPS.POP]);
  }

  function compileBody(statements) {
    for (const s of statements) if (s.type === 'FunctionDeclaration') hoistFn(s);
    for (const s of statements) {
      if (s.type === 'FunctionDeclaration') continue;
      stmt(s);
    }
  }

  function functionChunk(node, arrow) {
    if (node.generator) fail(node, '不支持生成器函数');
    if (node.async) fail(node, '不支持 async 函数');
    const params = [];
    for (const p of node.params) {
      if (p.type !== 'Identifier') fail(p, '仅支持简单标识符参数');
      params.push(constIndex(p.name));
    }
    const ch = { p: params, c: [], a: arrow ? 1 : 0 };
    const chunkIndex = chunks.length;
    chunks.push(ch);
    const prevCur = cur;
    const prevLoops = loops;
    cur = ch;
    loops = [];
    if (node.body.type === 'BlockStatement') {
      compileBody(node.body.body);
      emit([OPS.UNDEF]);
      emit([OPS.RET]);
    } else {
      expr(node.body);
      emit([OPS.RET]);
    }
    cur = prevCur;
    loops = prevLoops;
    return chunkIndex;
  }

  function assignValueTo(target) {
    // value is on top of the stack; consume it and store into target
    if (target.type === 'VariableDeclaration') {
      const d = target.declarations[0];
      if (target.declarations.length !== 1 || d.id.type !== 'Identifier') fail(target, '不支持的 for 绑定');
      const n = constIndex(d.id.name);
      emit([OPS.DECLVAR, n]);
      emit([OPS.SETVAR, n]);
      emit([OPS.POP]);
      return;
    }
    if (target.type === 'Identifier') {
      const n = constIndex(target.name);
      emit([OPS.SETVAR, n]);
      emit([OPS.POP]);
      return;
    }
    if (target.type === 'MemberExpression') {
      if (target.optional) fail(target, '不支持可选链');
      const v = hiddenName();
      emit([OPS.SETVAR, constIndex(v)]);
      emit([OPS.POP]);
      expr(target.object);
      if (target.computed) expr(target.property);
      else emit([OPS.CONST, constIndex(target.property.name)]);
      emit([OPS.GETVAR, constIndex(v)]);
      emit([OPS.SETPROP]);
      emit([OPS.POP]);
      return;
    }
    fail(target, '不支持的赋值目标 ' + target.type);
  }

  function iteratorLoop(node, keys) {
    if (node.left.type !== 'VariableDeclaration' && node.left.type !== 'Identifier' && node.left.type !== 'MemberExpression') {
      fail(node.left, '不支持的迭代目标');
    }
    const arr = hiddenName();
    const idx = hiddenName();
    expr(node.right);
    if (keys) emit([OPS.KEYS]);
    emit([OPS.SETVAR, constIndex(arr)]);
    emit([OPS.POP]);
    emit([OPS.CONST, constIndex(0)]);
    emit([OPS.SETVAR, constIndex(idx)]);
    emit([OPS.POP]);
    const start = cur.c.length;
    emit([OPS.GETVAR, constIndex(idx)]);
    emit([OPS.GETVAR, constIndex(arr)]);
    emit([OPS.CONST, constIndex('length')]);
    emit([OPS.GETPROP]);
    emit([OPS.BINARY, BINARY_MAP['<']]);
    const jf = emit([OPS.JFALSE, 0]);
    emit([OPS.GETVAR, constIndex(arr)]);
    emit([OPS.GETVAR, constIndex(idx)]);
    emit([OPS.GETPROP]);
    assignValueTo(node.left);
    const ctx = { breaks: [], continues: [], isSwitch: false };
    loops.push(ctx);
    stmt(node.body);
    const cont = cur.c.length;
    for (const p of ctx.continues) patch(p, cont);
    emit([OPS.GETVAR, constIndex(idx)]);
    emit([OPS.CONST, constIndex(1)]);
    emit([OPS.BINARY, BINARY_MAP['+']]);
    emit([OPS.SETVAR, constIndex(idx)]);
    emit([OPS.POP]);
    emit([OPS.JMP, start]);
    const end = cur.c.length;
    patch(jf, end);
    for (const p of ctx.breaks) patch(p, end);
    loops.pop();
  }

  function stmt(node) {
    maybeNop();
    switch (node.type) {
      case 'EmptyStatement':
      case 'DebuggerStatement':
        return;
      case 'ExpressionStatement':
        expr(node.expression);
        emit([OPS.POP]);
        return;
      case 'BlockStatement':
        compileBody(node.body);
        return;
      case 'VariableDeclaration':
        declarations(node);
        return;
      case 'FunctionDeclaration':
        if (!node.id) fail(node, '匿名函数声明');
        hoistFn(node);
        return;
      case 'ReturnStatement':
        if (node.argument) expr(node.argument);
        else emit([OPS.UNDEF]);
        emit([OPS.RET]);
        return;
      case 'IfStatement': {
        expr(node.test);
        const jf = emit([OPS.JFALSE, 0]);
        stmt(node.consequent);
        if (node.alternate) {
          const jmp = emit([OPS.JMP, 0]);
          patch(jf, cur.c.length);
          stmt(node.alternate);
          patch(jmp, cur.c.length);
        } else {
          patch(jf, cur.c.length);
        }
        return;
      }
      case 'WhileStatement': {
        const start = cur.c.length;
        const ctx = { breaks: [], continues: [], isSwitch: false };
        loops.push(ctx);
        expr(node.test);
        const jf = emit([OPS.JFALSE, 0]);
        stmt(node.body);
        for (const p of ctx.continues) patch(p, start);
        emit([OPS.JMP, start]);
        const end = cur.c.length;
        patch(jf, end);
        for (const p of ctx.breaks) patch(p, end);
        loops.pop();
        return;
      }
      case 'DoWhileStatement': {
        const start = cur.c.length;
        const ctx = { breaks: [], continues: [], isSwitch: false };
        loops.push(ctx);
        stmt(node.body);
        const cont = cur.c.length;
        for (const p of ctx.continues) patch(p, cont);
        expr(node.test);
        const jf = emit([OPS.JFALSE, 0]);
        emit([OPS.JMP, start]);
        const end = cur.c.length;
        patch(jf, end);
        for (const p of ctx.breaks) patch(p, end);
        loops.pop();
        return;
      }
      case 'ForStatement': {
        if (node.init) {
          if (node.init.type === 'VariableDeclaration') declarations(node.init);
          else { expr(node.init); emit([OPS.POP]); }
        }
        const testStart = cur.c.length;
        let jf = null;
        if (node.test) {
          expr(node.test);
          jf = emit([OPS.JFALSE, 0]);
        }
        const ctx = { breaks: [], continues: [], isSwitch: false };
        loops.push(ctx);
        stmt(node.body);
        const updateStart = cur.c.length;
        for (const p of ctx.continues) patch(p, updateStart);
        if (node.update) { expr(node.update); emit([OPS.POP]); }
        emit([OPS.JMP, testStart]);
        const end = cur.c.length;
        if (jf !== null) patch(jf, end);
        for (const p of ctx.breaks) patch(p, end);
        loops.pop();
        return;
      }
      case 'ForOfStatement':
        if (node.await) fail(node, '不支持 for await');
        iteratorLoop(node, false);
        return;
      case 'ForInStatement':
        iteratorLoop(node, true);
        return;
      case 'BreakStatement': {
        if (node.label) fail(node, '不支持带标签的 break');
        const ctx = loops[loops.length - 1];
        if (!ctx) fail(node, 'break 不在循环或 switch 内');
        ctx.breaks.push(emit([OPS.JMP, 0]));
        return;
      }
      case 'ContinueStatement': {
        if (node.label) fail(node, '不支持带标签的 continue');
        let ctx = null;
        for (let i = loops.length - 1; i >= 0; i--) {
          if (!loops[i].isSwitch) { ctx = loops[i]; break; }
        }
        if (!ctx) fail(node, 'continue 不在循环内');
        ctx.continues.push(emit([OPS.JMP, 0]));
        return;
      }
      case 'ThrowStatement':
        expr(node.argument);
        emit([OPS.THROW]);
        return;
      case 'SwitchStatement': {
        expr(node.discriminant);
        const cases = node.cases;
        const labels = new Array(cases.length).fill(0);
        const jumps = [];
        for (let i = 0; i < cases.length; i++) {
          if (cases[i].test) {
            emit([OPS.DUP]);
            expr(cases[i].test);
            emit([OPS.BINARY, BINARY_MAP['===']]);
            const jf = emit([OPS.JFALSE, 0]);
            emit([OPS.POP]);
            jumps.push([i, emit([OPS.JMP, 0])]);
            patch(jf, cur.c.length);
          }
        }
        emit([OPS.POP]);
        const defaultJump = emit([OPS.JMP, 0]);
        const defaultIndex = cases.findIndex((c) => c.test === null);
        const ctx = { breaks: [], continues: [], isSwitch: true };
        loops.push(ctx);
        for (let i = 0; i < cases.length; i++) {
          labels[i] = cur.c.length;
          for (const s of cases[i].consequent) {
            if (s.type === 'FunctionDeclaration') hoistFn(s);
            else stmt(s);
          }
        }
        const end = cur.c.length;
        patch(defaultJump, defaultIndex >= 0 ? labels[defaultIndex] : end);
        for (const [i, p] of jumps) patch(p, labels[i]);
        for (const p of ctx.breaks) patch(p, end);
        loops.pop();
        return;
      }
      case 'TryStatement':
        fail(node, '不支持 try/catch');
      case 'LabeledStatement':
        fail(node, '不支持标签语句');
      default:
        fail(node, '不支持的语句 ' + node.type);
    }
  }

  function memberBase(member, t) {
    if (member.optional) fail(member, '不支持可选链');
    expr(member.object);
    emit([OPS.SETVAR, constIndex(t.o)]);
    emit([OPS.POP]);
    if (member.computed) expr(member.property);
    else if (member.property.type === 'Identifier') emit([OPS.CONST, constIndex(member.property.name)]);
    else fail(member.property, '不支持的成员名');
    emit([OPS.SETVAR, constIndex(t.k)]);
    emit([OPS.POP]);
  }

  function temps() {
    return { o: hiddenName(), k: hiddenName(), v: hiddenName() };
  }

  function expr(node) {
    switch (node.type) {
      case 'Literal': {
        if (node.regex) { emit([OPS.CONST, constIndex(new RegExp(node.regex.pattern, node.regex.flags))]); return; }
        emit([OPS.CONST, constIndex(node.value)]);
        return;
      }
      case 'Identifier':
        emit([OPS.GETVAR, constIndex(node.name)]);
        return;
      case 'ThisExpression':
        emit([OPS.GETTHIS]);
        return;
      case 'ArrayExpression': {
        const els = node.elements;
        for (const el of els) {
          if (!el) emit([OPS.UNDEF]);
          else if (el.type === 'SpreadElement') fail(el, '不支持展开语法');
          else expr(el);
        }
        emit([OPS.NEWARR, els.length]);
        return;
      }
      case 'ObjectExpression': {
        for (const prop of node.properties) {
          if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method || prop.shorthand === undefined && prop.computed) {
            // validated below
          }
          if (prop.type !== 'Property') fail(prop, '不支持展开属性');
          if (prop.kind !== 'init' || prop.method) fail(prop, '不支持 getter/setter/方法简写');
          if (prop.computed) fail(prop, '不支持计算属性键');
          let key;
          if (prop.key.type === 'Identifier') key = prop.key.name;
          else if (prop.key.type === 'Literal') key = String(prop.key.value);
          else fail(prop.key, '不支持的对象键');
          emit([OPS.CONST, constIndex(key)]);
          expr(prop.value);
        }
        emit([OPS.NEWOBJ, node.properties.length]);
        return;
      }
      case 'TemplateLiteral': {
        emit([OPS.CONST, constIndex(node.quasis[0].value.cooked === undefined ? '' : node.quasis[0].value.cooked)]);
        for (let i = 0; i < node.expressions.length; i++) {
          expr(node.expressions[i]);
          emit([OPS.BINARY, BINARY_MAP['+']]);
          const q = node.quasis[i + 1].value.cooked;
          if (q !== undefined && q !== '') {
            emit([OPS.CONST, constIndex(q)]);
            emit([OPS.BINARY, BINARY_MAP['+']]);
          }
        }
        return;
      }
      case 'UnaryExpression': {
        const op = node.operator;
        if (op === 'delete') fail(node, '不支持 delete');
        if (op === 'typeof' && node.argument.type === 'Identifier') {
          emit([OPS.TYPEOFVAR, constIndex(node.argument.name)]);
          return;
        }
        if (!(op in UNARY_MAP)) fail(node, '不支持的一元运算符 ' + op);
        expr(node.argument);
        emit([OPS.UNARY, UNARY_MAP[op]]);
        return;
      }
      case 'UpdateExpression': {
        const bin = BINARY_MAP[node.operator === '++' ? '+' : '-'];
        const arg = node.argument;
        if (arg.type === 'Identifier') {
          const n = constIndex(arg.name);
          if (node.prefix) {
            emit([OPS.GETVAR, n]);
            emit([OPS.CONST, constIndex(1)]);
            emit([OPS.BINARY, bin]);
            emit([OPS.SETVAR, n]);
          } else {
            emit([OPS.GETVAR, n]);
            emit([OPS.DUP]);
            emit([OPS.CONST, constIndex(1)]);
            emit([OPS.BINARY, bin]);
            emit([OPS.SETVAR, n]);
            emit([OPS.POP]);
          }
          return;
        }
        if (arg.type === 'MemberExpression') {
          const t = temps();
          memberBase(arg, t);
          emit([OPS.GETVAR, constIndex(t.o)]);
          emit([OPS.GETVAR, constIndex(t.k)]);
          emit([OPS.GETPROP]);
          if (node.prefix) {
            emit([OPS.CONST, constIndex(1)]);
            emit([OPS.BINARY, bin]);
            emit([OPS.SETVAR, constIndex(t.v)]);
            emit([OPS.POP]);
            emit([OPS.GETVAR, constIndex(t.o)]);
            emit([OPS.GETVAR, constIndex(t.k)]);
            emit([OPS.GETVAR, constIndex(t.v)]);
            emit([OPS.SETPROP]);
            emit([OPS.POP]);
            emit([OPS.GETVAR, constIndex(t.v)]);
          } else {
            emit([OPS.DUP]);
            emit([OPS.CONST, constIndex(1)]);
            emit([OPS.BINARY, bin]);
            emit([OPS.SETVAR, constIndex(t.v)]);
            emit([OPS.POP]);
            emit([OPS.GETVAR, constIndex(t.o)]);
            emit([OPS.GETVAR, constIndex(t.k)]);
            emit([OPS.GETVAR, constIndex(t.v)]);
            emit([OPS.SETPROP]);
            emit([OPS.POP]);
          }
          return;
        }
        fail(arg, '不支持的 ++/-- 目标');
      }
      case 'BinaryExpression': {
        if (!BINARY_OPS.has(node.operator)) fail(node, '不支持的运算符 ' + node.operator);
        expr(node.left);
        expr(node.right);
        emit([OPS.BINARY, BINARY_MAP[node.operator]]);
        return;
      }
      case 'LogicalExpression': {
        if (!['&&', '||', '??'].includes(node.operator)) fail(node, '不支持的逻辑运算符 ' + node.operator);
        expr(node.left);
        const op = node.operator === '&&' ? OPS.JFALSE_PEEK : node.operator === '||' ? OPS.JTRUE_PEEK : OPS.JNULLISH_PEEK;
        const jmp = emit([op, 0]);
        emit([OPS.POP]);
        expr(node.right);
        patch(jmp, cur.c.length);
        return;
      }
      case 'ConditionalExpression': {
        expr(node.test);
        const jf = emit([OPS.JFALSE, 0]);
        expr(node.consequent);
        const jmp = emit([OPS.JMP, 0]);
        patch(jf, cur.c.length);
        expr(node.alternate);
        patch(jmp, cur.c.length);
        return;
      }
      case 'SequenceExpression': {
        for (let i = 0; i < node.expressions.length; i++) {
          expr(node.expressions[i]);
          if (i < node.expressions.length - 1) emit([OPS.POP]);
        }
        return;
      }
      case 'AssignmentExpression': {
        if (!ASSIGN_OPS.has(node.operator)) fail(node, '不支持赋值运算符 ' + node.operator);
        const bin = node.operator === '=' ? null : BINARY_MAP[node.operator.slice(0, -1)];
        const left = node.left;
        if (left.type === 'Identifier') {
          const n = constIndex(left.name);
          if (bin === null) {
            expr(node.right);
            emit([OPS.SETVAR, n]);
          } else {
            emit([OPS.GETVAR, n]);
            expr(node.right);
            emit([OPS.BINARY, bin]);
            emit([OPS.SETVAR, n]);
          }
          return;
        }
        if (left.type === 'MemberExpression') {
          const t = temps();
          memberBase(left, t);
          if (bin === null) {
            expr(node.right);
          } else {
            emit([OPS.GETVAR, constIndex(t.o)]);
            emit([OPS.GETVAR, constIndex(t.k)]);
            emit([OPS.GETPROP]);
            expr(node.right);
            emit([OPS.BINARY, bin]);
          }
          emit([OPS.SETVAR, constIndex(t.v)]);
          emit([OPS.POP]);
          emit([OPS.GETVAR, constIndex(t.o)]);
          emit([OPS.GETVAR, constIndex(t.k)]);
          emit([OPS.GETVAR, constIndex(t.v)]);
          emit([OPS.SETPROP]);
          return;
        }
        fail(left, '不支持的赋值目标 ' + left.type);
      }
      case 'CallExpression': {
        if (node.optional) fail(node, '不支持可选调用');
        const callee = node.callee;
        if (callee.type === 'MemberExpression') {
          if (callee.optional) fail(callee, '不支持可选链调用');
          expr(callee.object);
          emit([OPS.DUP]);
          if (callee.computed) expr(callee.property);
          else if (callee.property.type === 'Identifier') emit([OPS.CONST, constIndex(callee.property.name)]);
          else fail(callee.property, '不支持的成员名');
          emit([OPS.GETPROP]);
        } else if (callee.type === 'Super') {
          fail(callee, '不支持 super');
        } else {
          emit([OPS.UNDEF]);
          expr(callee);
        }
        let count = 0;
        for (const arg of node.arguments) {
          if (arg.type === 'SpreadElement') fail(arg, '不支持展开参数');
          expr(arg);
          count++;
        }
        emit([OPS.CALL, count]);
        return;
      }
      case 'NewExpression': {
        expr(node.callee);
        let count = 0;
        for (const arg of node.arguments) {
          if (arg.type === 'SpreadElement') fail(arg, '不支持展开参数');
          expr(arg);
          count++;
        }
        emit([OPS.NEW, count]);
        return;
      }
      case 'MemberExpression': {
        if (node.optional) fail(node, '不支持可选链');
        expr(node.object);
        if (node.computed) expr(node.property);
        else if (node.property.type === 'Identifier') emit([OPS.CONST, constIndex(node.property.name)]);
        else fail(node.property, '不支持的成员名');
        emit([OPS.GETPROP]);
        return;
      }
      case 'ChainExpression':
        fail(node, '不支持可选链');
      case 'ArrowFunctionExpression':
        emit([OPS.CLOSURE, functionChunk(node, true)]);
        return;
      case 'FunctionExpression':
        emit([OPS.CLOSURE, functionChunk(node, false)]);
        return;
      default:
        fail(node, '不支持的表达式 ' + node.type);
    }
  }

  const main = { p: [], c: [], a: 0 };
  chunks.push(main);
  cur = main;
  compileBody(ast.body);
  emit([OPS.UNDEF]);
  emit([OPS.RET]);

  const encodedChunks = chunks.map((ch, idx) => ({
    p: ch.p,
    c: encodeChunkBytecode(ch.c, vmSeed, idx),
    a: ch.a,
  }));

  return {
    seed: vmSeed,
    pool: encodePool(pool, vmSeed),
    chunks: encodedChunks,
    opcodes: OPS,
    runtimeSource: buildVmRuntimeSource(OPS),
  };
}

/**
 * Serialize vmRuntime with per-build randomized opcodes and shuffled
 * switch-case handler ordering so no two compilations share an instruction layout.
 * @param {Record<string, number>} opcodes
 */
export function buildVmRuntimeSource(opcodes) {
  let src = vmRuntime.toString();
  src = src.replace(/\/\*OP:([A-Z0-9_]+)\*\/\d+/g, (_, name) => String(opcodes[name]));
  const startTag = '/*CASE_BEGIN*/';
  const endTag = '/*CASE_END*/';
  const sIdx = src.indexOf(startTag);
  const eIdx = src.indexOf(endTag);
  if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
    const body = src.slice(sIdx + startTag.length, eIdx);
    const arms = body.split('/*CASE*/').filter((arm) => arm.trim().length > 0);
    for (let i = arms.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      const tmp = arms[i];
      arms[i] = arms[j];
      arms[j] = tmp;
    }
    src = src.slice(0, sIdx) + arms.join('') + src.slice(eIdx + endTag.length);
  }
  return src;
}

/**
 * The mini-VM interpreter. Self-contained: serialized with toString() and
 * emitted into generated code, so it must not close over module bindings.
 * @param {{S: number, K: unknown[], C: Array<{p: number[], c: string, a: number}>}} bag
 * @param {(() => boolean)|null} [adCheck]
 */
export function vmRuntime(bag, adCheck) {
  var S = bag.S >>> 0;
  var K = bag.K;
  var CH = bag.C;
  var KSET = new Uint8Array(K.length);

  function nextXor(st) {
    var x = st >>> 0;
    if (x === 0) x = 0x6d2b79f5;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    return x >>> 0;
  }

  function b64d(text) {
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

  function decStr(b64, salt) {
    var raw = b64d(b64);
    var out = new Uint8Array(raw.length);
    var st = ((S ^ Math.imul(salt, 0x9e3779b1)) >>> 0) || 1;
    for (var i = 0; i < raw.length; i++) {
      st = nextXor(st);
      out[i] = raw[i] ^ (st & 255);
    }
    return new TextDecoder('utf-8').decode(out);
  }

  function getK(idx) {
    if (KSET[idx]) return K[idx];
    var pv = K[idx];
    if (pv && typeof pv === 'object' && typeof pv.$ === 'string') {
      if (pv.$ === 's') K[idx] = decStr(pv.v, idx + 1);
      else if (pv.$ === 'u') K[idx] = undefined;
      else if (pv.$ === 'n') K[idx] = pv.v === 'NaN' ? NaN : (pv.v.charAt(0) === '-' ? -Infinity : Infinity);
      else if (pv.$ === 'bi') K[idx] = BigInt(pv.v);
      else if (pv.$ === 're') K[idx] = new RegExp(decStr(pv.s, (idx + 1) * 3 + 1), decStr(pv.f, (idx + 1) * 3 + 2));
    }
    KSET[idx] = 1;
    return K[idx];
  }

  function decodeChunk(chunkIndex) {
    var ch = CH[chunkIndex];
    if (ch._d) return ch._d;
    var bytes = b64d(ch.c);
    var count = bytes.length >>> 2;
    var words = new Uint32Array(count);
    var st = ((S ^ Math.imul(chunkIndex + 1, 0x85ebca6b)) >>> 0) || 1;
    for (var i = 0; i < count; i++) {
      var b0 = bytes[i * 4];
      var b1 = bytes[i * 4 + 1];
      var b2 = bytes[i * 4 + 2];
      var b3 = bytes[i * 4 + 3];
      var enc = (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
      st = nextXor(st);
      words[i] = (enc ^ st) >>> 0;
    }
    var list = [];
    var wi = 0;
    while (wi < words.length) {
      var hdr = words[wi++];
      var op = hdr >>> 1;
      if (hdr & 1) list.push([op, words[wi++]]);
      else list.push([op]);
    }
    ch._d = list;
    return list;
  }

  var HOST = {};
  try { if (typeof require === 'function') HOST.require = require; } catch (e) {}
  try { if (typeof module !== 'undefined' && module) HOST.module = module; } catch (e) {}
  try { if (typeof exports !== 'undefined') HOST.exports = exports; } catch (e) {}
  try { if (typeof __dirname !== 'undefined') HOST.__dirname = __dirname; } catch (e) {}
  try { if (typeof __filename !== 'undefined') HOST.__filename = __filename; } catch (e) {}

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  function find(env, name) {
    var e = env;
    while (e) {
      if (has(e, name)) return e;
      e = Object.getPrototypeOf(e);
    }
    return null;
  }

  function lookup(env, name) {
    var holder = find(env, name);
    if (holder) return holder[name];
    if (has(HOST, name)) return HOST[name];
    if (typeof globalThis !== 'undefined' && name in globalThis) return globalThis[name];
    throw new ReferenceError(name + ' is not defined');
  }

  function lookupSoft(env, name) {
    var holder = find(env, name);
    if (holder) return holder[name];
    if (has(HOST, name)) return HOST[name];
    if (typeof globalThis !== 'undefined' && name in globalThis) return globalThis[name];
    return undefined;
  }

  function assign(env, name, value) {
    var holder = find(env, name);
    if (holder) holder[name] = value;
    else env[name] = value;
  }

  function makeFn(chunkIndex, closureEnv, currentThis) {
    var chunk = CH[chunkIndex];
    var arrowThis = chunk.a ? currentThis : undefined;
    return function () {
      var env = Object.create(closureEnv);
      var params = chunk.p;
      for (var i = 0; i < params.length; i++) env[getK(params[i])] = arguments[i];
      if (!chunk.a) env['arguments'] = arguments;
      return run(decodeChunk(chunkIndex), env, chunk.a ? arrowThis : this);
    };
  }

  function run(code, env, thisVal) {
    var st = [];
    var pc = 0;
    var n = code.length;
    var ticks = 0;
    while (pc < n) {
      if (adCheck && (++ticks & 16383) === 0 && !adCheck()) throw new Error('');
      var ins = code[pc++];
      switch (ins[0]) {
        /*CASE_BEGIN*/
        /*CASE*/case /*OP:CONST*/1: st.push(getK(ins[1])); break;
        /*CASE*/case /*OP:UNDEF*/2: st.push(undefined); break;
        /*CASE*/case /*OP:GETVAR*/4: st.push(lookup(env, getK(ins[1]))); break;
        /*CASE*/case /*OP:DECLVAR*/5: {
          var dn = getK(ins[1]);
          if (!has(env, dn)) env[dn] = undefined;
          break;
        }
        /*CASE*/case /*OP:SETVAR*/6: {
          var sv = st.pop();
          assign(env, getK(ins[1]), sv);
          st.push(sv);
          break;
        }
        /*CASE*/case /*OP:GETPROP*/7: {
          var gk = st.pop();
          var go = st.pop();
          st.push(go[gk]);
          break;
        }
        /*CASE*/case /*OP:SETPROP*/8: {
          var spv = st.pop();
          var spk = st.pop();
          var spo = st.pop();
          spo[spk] = spv;
          st.push(spv);
          break;
        }
        /*CASE*/case /*OP:NEWARR*/9: {
          var arrN = ins[1];
          st.push(st.splice(st.length - arrN, arrN));
          break;
        }
        /*CASE*/case /*OP:NEWOBJ*/10: {
          var objN = ins[1];
          var pairs = st.splice(st.length - objN * 2, objN * 2);
          var obj = {};
          for (var pi = 0; pi < pairs.length; pi += 2) obj[pairs[pi]] = pairs[pi + 1];
          st.push(obj);
          break;
        }
        /*CASE*/case /*OP:GETTHIS*/11: st.push(thisVal); break;
        /*CASE*/case /*OP:CALL*/12: {
          var an = ins[1];
          var cargs = st.splice(st.length - an, an);
          var cfn = st.pop();
          var cthis = st.pop();
          st.push(Reflect.apply(cfn, cthis, cargs));
          break;
        }
        /*CASE*/case /*OP:NEW*/13: {
          var nn = ins[1];
          var nargs = st.splice(st.length - nn, nn);
          var ctor = st.pop();
          st.push(Reflect.construct(ctor, nargs));
          break;
        }
        /*CASE*/case /*OP:UNARY*/14: {
          var uop = ins[1];
          var uv = st.pop();
          if (uop === 0) st.push(-uv);
          else if (uop === 1) st.push(+uv);
          else if (uop === 2) st.push(!uv);
          else if (uop === 3) st.push(~uv);
          else if (uop === 4) st.push(typeof uv);
          else if (uop === 5) st.push(undefined);
          else throw new Error('');
          break;
        }
        /*CASE*/case /*OP:BINARY*/15: {
          var bop = ins[1];
          var b = st.pop();
          var a = st.pop();
          var r;
          if (bop === 0) r = a + b;
          else if (bop === 1) r = a - b;
          else if (bop === 2) r = a * b;
          else if (bop === 3) r = a / b;
          else if (bop === 4) r = a % b;
          else if (bop === 5) r = a ** b;
          else if (bop === 6) r = a == b;
          else if (bop === 7) r = a != b;
          else if (bop === 8) r = a === b;
          else if (bop === 9) r = a !== b;
          else if (bop === 10) r = a < b;
          else if (bop === 11) r = a <= b;
          else if (bop === 12) r = a > b;
          else if (bop === 13) r = a >= b;
          else if (bop === 14) r = a << b;
          else if (bop === 15) r = a >> b;
          else if (bop === 16) r = a >>> b;
          else if (bop === 17) r = a & b;
          else if (bop === 18) r = a | b;
          else if (bop === 19) r = a ^ b;
          else if (bop === 20) r = a in b;
          else if (bop === 21) r = a instanceof b;
          else throw new Error('');
          st.push(r);
          break;
        }
        /*CASE*/case /*OP:JMP*/16: pc = ins[1]; break;
        /*CASE*/case /*OP:JFALSE*/17: if (!st.pop()) pc = ins[1]; break;
        /*CASE*/case /*OP:JTRUE*/28: if (st.pop()) pc = ins[1]; break;
        /*CASE*/case /*OP:JTRUE_PEEK*/18: if (st[st.length - 1]) pc = ins[1]; break;
        /*CASE*/case /*OP:JFALSE_PEEK*/19: if (!st[st.length - 1]) pc = ins[1]; break;
        /*CASE*/case /*OP:JNULLISH_PEEK*/20: if (st[st.length - 1] !== null && st[st.length - 1] !== undefined) pc = ins[1]; break;
        /*CASE*/case /*OP:POP*/21: st.pop(); break;
        /*CASE*/case /*OP:DUP*/22: st.push(st[st.length - 1]); break;
        /*CASE*/case /*OP:CLOSURE*/23: st.push(makeFn(ins[1], env, thisVal)); break;
        /*CASE*/case /*OP:RET*/24: return st.pop();
        /*CASE*/case /*OP:TYPEOFVAR*/25: st.push(typeof lookupSoft(env, getK(ins[1]))); break;
        /*CASE*/case /*OP:THROW*/26: throw st.pop();
        /*CASE*/case /*OP:KEYS*/27: st.push(Object.keys(st.pop())); break;
        /*CASE*/case /*OP:NOP*/29: break;
        /*CASE_END*/
        default: throw new Error('');
      }
    }
    return undefined;
  }

  run(decodeChunk(0), Object.create(null), typeof globalThis !== 'undefined' ? globalThis : undefined);
}
