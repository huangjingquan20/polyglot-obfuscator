/**
 * Per-language obfuscation level metadata and JS engine presets.
 *
 * - JavaScript: three levels (light / standard / max), default `standard`,
 *   mirroring the classic js-obfuscator online presets.
 * - Python: two levels (light / high), default `high`.
 *   `light` ships the source untouched inside a single zlib + base64
 *   self-extracting shell (maximum compatibility); `high` runs the lexical
 *   obfuscator first, then applies two shells. Any other value maps to
 *   `high`, so legacy single-mode requests keep their old behavior.
 * - Shell: two levels (base64 / high), default `base64`.
 *   Legacy API values map: light|standard -> base64, max -> high.
 */

export const LANGUAGES = {
  javascript: {
    id: 'javascript',
    label: 'JavaScript',
    monaco: 'javascript',
    extension: 'js',
    mime: 'text/javascript',
    levels: [
      { id: 'light', label: '轻' },
      { id: 'standard', label: '中' },
      { id: 'max', label: '高' },
    ],
    defaultLevel: 'standard',
    levelNote: '参考 js-obfuscator 在线预设：轻 = 结构压缩与十六进制标识符；中 = 字符串加密 + 控制流扁平化；高 = 全量混淆（性能开销大）。',
  },
  python: {
    id: 'python',
    label: 'Python',
    monaco: 'python',
    extension: 'py',
    mime: 'text/x-python',
    levels: [
      { id: 'light', label: '轻' },
      { id: 'high', label: '高' },
    ],
    defaultLevel: 'high',
    levelNote: '轻 = 仅压缩打包（zlib + base64 自解压外壳，源码不改写，兼容性最好）；高 = 词法混淆（重命名 / 字符串加密 / 数字混淆）+ 多层自解压外壳。',
  },
  shell: {
    id: 'shell',
    label: 'Shell',
    monaco: 'shell',
    extension: 'sh',
    mime: 'text/x-sh',
    levels: [
      { id: 'base64', label: '默认' },
      { id: 'high', label: '高' },
    ],
    defaultLevel: 'base64',
    levelNote: '默认 = base64 编码经 base64 -d | bash 执行；高 = bashfuscator 风格多层变换（base64 + 字符替换 + 八进制 printf + 变量拼接 eval）。',
  },
};

/** Legacy level values accepted by the API, mapped per language. */
export const LEGACY_LEVEL_MAP = {
  shell: { light: 'base64', standard: 'base64', max: 'high' },
};

/** javascript-obfuscator option presets per level. */
export const JS_PRESETS = {
  light: {
    compact: true,
    simplify: true,
    identifierNamesGenerator: 'hexadecimal',
  },
  standard: {
    compact: true,
    simplify: true,
    identifierNamesGenerator: 'hexadecimal',
    stringArray: true,
    stringArrayEncoding: ['base64'],
    stringArrayThreshold: 1,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.5,
    deadCodeInjection: false,
    selfDefending: true,
  },
  max: {
    compact: true,
    simplify: true,
    identifierNamesGenerator: 'hexadecimal',
    stringArray: true,
    stringArrayEncoding: ['rc4'],
    stringArrayThreshold: 1,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 1,
    deadCodeInjection: true,
    deadCodeInjectionThreshold: 0.4,
    splitStrings: true,
    splitStringsChunkLength: 5,
    numbersToExpressions: true,
    selfDefending: true,
    debugProtection: true,
    disableConsoleOutput: false,
  },
};

/**
 * Armor (protective shell) modes, listed per language.
 * Shell has no armor.
 *
 * The two strong modes are deliberately different features with different
 * names (never the same "virtualization" label):
 *   - JavaScript 'vm'       : custom stack bytecode + bundled mini-VM.
 *                             Sources using syntax outside the supported
 *                             subset automatically fall back to pack +
 *                             anti-debug (reported in the response notice).
 *   - Python 'bytecode'     : encrypted CPython code object (marshal). When
 *                             the runtime CPython minor version differs, the
 *                             shell compiles an embedded encrypted source
 *                             copy instead — the artifact stays runnable on
 *                             any Python 3.
 * 'full' really means everything this language supports: pack + anti-debug
 * + the language's strong mode (vm for JavaScript, bytecode for Python).
 */
const COMMON_ARMOR = [
  { id: 'none', label: '无', note: '仅做常规混淆，不叠加保护壳。' },
  { id: 'pack', label: '加壳', note: '整体加密载荷，运行时解密执行。' },
  { id: 'antidebug', label: '反调试壳', note: '加壳 + 运行时反调试检测。' },
];

const ARMOR_BY_LANGUAGE = {
  javascript: [
    ...COMMON_ARMOR,
    {
      id: 'vm',
      label: '虚拟化保护壳（JS 自研字节码）',
      note: 'JavaScript 专用：源码经 acorn 编译为私有栈式字节码，由产物内嵌的迷你 VM 解释器执行；产物不含原始源码。遇到子集外语法（如 class、async/await）时自动降级为加壳 + 反调试，并在响应 notice 中说明。',
    },
    {
      id: 'vm+antidebug',
      label: '虚拟化 + 反调试',
      note: 'JavaScript 虚拟化保护壳叠加反调试壳，等价于对象写法 {vm:true, antiDebug:true}。',
    },
    {
      id: 'full',
      label: '全套（加壳 + 反调试 + 虚拟化）',
      note: 'JavaScript 可用保护的全部叠加：加壳 + 反调试 + 虚拟化；子集外语法自动降级为加壳 + 反调试（响应 notice 说明）。',
    },
  ],
  python: [
    ...COMMON_ARMOR,
    {
      id: 'bytecode',
      label: '字节码加密壳（CPython code object）',
      note: 'Python 专用：加密的 marshal 字节码在 CPython 次版本一致时直接执行；其他版本自动改用壳内嵌的加密源码现场编译执行（仍受加壳与完整性校验保护），可跨 Python 版本分发。',
    },
    {
      id: 'bytecode+antidebug',
      label: '字节码 + 反调试',
      note: 'Python 字节码加密壳叠加反调试壳，等价于对象写法 {bytecode:true, antiDebug:true}。',
    },
    {
      id: 'full',
      label: '全套（加壳 + 反调试 + 字节码）',
      note: 'Python 可用保护的全部叠加：加壳 + 反调试 + 字节码加密壳；版本不一致时自动回退到加密源码现场编译。',
    },
  ],
};

/**
 * Armor modes offered for one language (empty for unsupported languages).
 * @param {'javascript'|'python'|'shell'} language
 */
export function armorModesFor(language) {
  return ARMOR_BY_LANGUAGE[language] ? ARMOR_BY_LANGUAGE[language].map((m) => ({ ...m })) : [];
}

/** Advanced option switches accepted (and sanitized) on the API. */
export const JS_OPTION_KEYS = [
  'selfDefending',
  'debugProtection',
  'controlFlowFlattening',
  'deadCodeInjection',
  'stringArray',
];

/**
 * Map an API level value onto the engine level for a language.
 * @param {'javascript'|'python'|'shell'} language
 * @param {string|undefined} level raw level from the request
 */
export function normalizeLevel(language, level) {
  if (language === 'python') {
    return level === 'light' ? 'light' : 'high';
  }
  if (language === 'shell') {
    if (level === 'high' || level === 'max') return 'high';
    return 'base64';
  }
  return ['light', 'standard', 'max'].includes(level) ? level : 'standard';
}
