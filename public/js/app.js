/* Polyglot Obfuscator — main page logic.
 * Loaded on every page: toasts + theme switch live everywhere; the
 * obfuscation workspace logic only activates on the home page.
 *
 * Levels are per-language (from LANGS metadata):
 *   JavaScript: light / standard (default) / max
 *   Python:     light (compress-only) / high (default)
 *   Shell:      base64 (default) / high
 */
(function () {
  'use strict';

  window.PO = window.PO || {};

  var LANGS = {
    javascript: {
      label: 'JavaScript',
      monaco: 'javascript',
      ext: 'js',
      file: 'input.js',
      out: 'output.js · 混淆结果',
      levels: [
        { id: 'light', label: '轻' },
        { id: 'standard', label: '中' },
        { id: 'max', label: '高' },
      ],
      defaultLevel: 'standard',
      levelNote: '',
    },
    python: {
      label: 'Python',
      monaco: 'python',
      ext: 'py',
      file: 'input.py',
      out: 'output.py · 混淆结果',
      levels: [
        { id: 'light', label: '轻' },
        { id: 'high', label: '高' },
      ],
      defaultLevel: 'high',
      levelNote: '',
    },
    shell: {
      label: 'Shell',
      monaco: 'shell',
      ext: 'sh',
      file: 'input.sh',
      out: 'output.sh · 混淆结果',
      levels: [
        { id: 'base64', label: '默认' },
        { id: 'high', label: '高' },
      ],
      defaultLevel: 'base64',
      levelNote: '',
    },
  };

  // 保护壳选项：按语言不同 —— JS 的 vm 是自研字节码 VM，Python 的 bytecode 是加密 code object
  var ARMOR_OPTIONS = {
    javascript: [
      ['none', '无'],
      ['pack', '加壳 · 运行时解密'],
      ['antidebug', '反调试壳'],
      ['vm', '虚拟化保护壳（自研字节码）'],
      ['full', '全套（加壳 + 反调试 + 虚拟化）'],
    ],
    python: [
      ['none', '无'],
      ['pack', '加壳 · 运行时解密'],
      ['antidebug', '反调试壳'],
      ['bytecode', '字节码加密壳（code object）'],
      ['full', '全套（加壳 + 反调试 + 字节码）'],
    ],
  };

  var SAMPLES = {
    javascript: [
      '// 欢迎使用 Polyglot Obfuscator —— 多语言代码混淆与保护平台',
      '// 粘贴你的 JavaScript / Python / Shell，按 Ctrl+Enter 开始混淆',
      '',
      'function greet(name) {',
      '  const message = "Hello, " + name + "!";',
      '  const secret = "s3cr3t-t0k3n";',
      '  if (name !== "admin") {',
      '    console.log(message, secret);',
      '  }',
      '  return secret;',
      '}',
      '',
      'greet("world");',
    ].join('\n'),
    python: [
      '#!/usr/bin/env python3',
      '# -*- coding: utf-8 -*-',
      'import os',
      '',
      '',
      'class Vault:',
      '    """存储密钥的保险库。"""',
      '',
      '    def __init__(self, master_key, retries=3):',
      '        self.master_key = master_key',
      '        self.retries = retries',
      '        self._cache = {}',
      '',
      '    def unlock(self, token):',
      '        # 比对令牌后解锁',
      '        if token == self.master_key:',
      '            return f"unlocked with {self.retries} retries"',
      '        return None',
      '',
      '',
      'vault = Vault(master_key="hunter2")',
      'print(vault.unlock("hunter2"))',
      'print(f"home={os.getcwd()}")',
    ].join('\n'),
    shell: [
      '#!/bin/bash',
      '# 简单的部署脚本',
      'TARGET_DIR="/opt/app"',
      'BACKUP_COUNT=3',
      'log_tag="deploy"',
      '',
      'echo "[$log_tag] deploying to $TARGET_DIR"',
      'mkdir -p "$TARGET_DIR"',
      '',
      'for item in config assets index.html; do',
      '    echo "[$log_tag] copying $item"',
      'done',
      '',
      'echo "[$log_tag] done, backups=$BACKUP_COUNT, host=${HOSTNAME:-unknown}"',
    ].join('\n'),
  };

  var $ = function (sel) { return document.querySelector(sel); };
  var onWorkspace = Boolean(document.getElementById('obfuscate-btn'));

  var state = onWorkspace
    ? {
        lang: 'javascript',
        levels: { javascript: 'standard', python: 'high', shell: 'base64' },
        armor: 'none',
        busy: false,
        lastResult: null,
        manualLang: false,
        lockedLangs: { javascript: false, python: false, shell: false },
      }
    : null;

  /* ------------------------------------------------------------ toast */

  var TOAST_ICONS = {
    success: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    error: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M12 8h.01M12 12v4"/></svg>',
  };

  PO.toast = function (type, title, msg, timeout) {
    var container = $('#toast-container');
    if (!container) return;
    var el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML =
      '<span class="toast-icon">' + (TOAST_ICONS[type] || TOAST_ICONS.info) + '</span>' +
      '<span class="toast-body"><span class="toast-title"></span><span class="toast-msg"></span></span>';
    el.querySelector('.toast-title').textContent = title;
    el.querySelector('.toast-msg').textContent = msg || '';
    var dismiss = function () {
      el.classList.add('leaving');
      setTimeout(function () { el.remove(); }, 240);
    };
    el.addEventListener('click', dismiss);
    container.appendChild(el);
    setTimeout(dismiss, timeout || (type === 'error' ? 5200 : 3400));
  };

  /* ------------------------------------------------------ theme (all pages) */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    if (PO.setMonacoTheme) PO.setMonacoTheme(theme === 'light' ? 'polyglot-light' : 'polyglot-dark');
    try { localStorage.setItem('po-theme', theme); } catch (err) { /* private mode */ }
  }

  var themeToggle = $('#theme-toggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
    });
  }

  (function initTheme() {
    var saved = 'dark';
    try { saved = localStorage.getItem('po-theme') || 'dark'; } catch (err) { /* private mode */ }
    document.documentElement.dataset.theme = saved;
  })();

  if (!onWorkspace) {
    // staggered hero entrance on the sub pages too
    document.querySelectorAll('.reveal').forEach(function (el, index) {
      el.style.setProperty('--reveal-delay', Math.min(index * 60, 240) + 'ms');
    });
    return;
  }

  /* --------------------------------------------------- URL query sync */

  function readUrlState() {
    var params = new URLSearchParams(location.search);
    var lang = params.get('lang');
    if (Object.hasOwn(LANGS, lang)) {
      state.lang = lang;
      state.manualLang = true;
    }
    var armor = params.get('armor');
    if ((lang === 'javascript' && armor === 'vm+antidebug') ||
        (lang === 'python' && armor === 'bytecode+antidebug')) armor = 'full';
    if (['none', 'pack', 'antidebug', 'vm', 'bytecode', 'full'].includes(armor)) state.armor = armor;
    Object.keys(LANGS).forEach(function (langId) {
      var meta = LANGS[langId];
      if (meta.levels.length === 0) return;
      var raw = params.get('level');
      var valid = meta.levels.some(function (lvl) { return lvl.id === raw; });
      state.levels[langId] = langId === state.lang && valid ? raw : meta.defaultLevel;
    });
  }

  function writeUrlState() {
    var params = new URLSearchParams();
    params.set('lang', state.lang);
    var meta = LANGS[state.lang];
    if (meta.levels.length > 0) params.set('level', state.levels[state.lang]);
    if (state.armor !== 'none' && state.lang !== 'shell') params.set('armor', state.armor);
    var query = params.toString();
    history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + location.hash);
  }

  /* ------------------------------------------------------ UI rendering */

  var LEVEL_HINTS = {
    javascript: {
      light: '紧凑压缩 + 十六进制标识符，低性能开销。',
      standard: '默认均衡：字符串加密数组 + 控制流扁平化 + 自我保护。',
      max: '全量强混淆：RC4 字符串、死代码注入、数字拆分与调试保护。',
    },
    python: {
      light: '单层 zlib + base64 打包，源码不改写，极限兼容。',
      high: '默认强度：自研词法重命名 + 字符串/数字加密 + 双层自解压外壳。',
    },
    shell: {
      base64: '默认编码：base64 -d 执行，完整保留命令行参数与标准输入。',
      high: '多层编码与变量切片还原，在子 Shell 隔离执行。',
    },
  };

  var ARMOR_HINTS = {
    none: '仅运行标准混淆引擎，不附加运行时保护壳。',
    pack: '整体密文流加密 + SHA-256 完整性校验，运行时解密执行。',
    antidebug: '加壳并启用运行时调试器/钩子/环境检测。',
    vm: '编译为私有栈式字节码及内置迷你 VM；超出子集自动降级为加壳+反调试。',
    bytecode: '封装 CPython code object 字节码；跨版本时自动回退到加密源码编译。',
    full: '组合当前语言全部保护（加壳 + 反调试 + 强模式）。',
  };

  function renderSegments() {
    var buttons = document.querySelectorAll('.segment');
    var activeBtn = null;
    buttons.forEach(function (btn) {
      var active = btn.dataset.lang === state.lang;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) activeBtn = btn;
    });
    if (activeBtn) {
      var slider = activeBtn.parentElement.querySelector('.segmented-slider');
      if (slider) {
        slider.style.width = activeBtn.offsetWidth + 'px';
        slider.style.transform = 'translateX(' + (activeBtn.offsetLeft - 4) + 'px)';
      }
    }
    var modeTag = $('#lang-mode-tag');
    if (modeTag) {
      modeTag.textContent = (state.lockedLangs[state.lang] || state.manualLang) ? 'LOCKED' : 'AUTO';
    }
  }

  function renderArmor() {
    var control = $('#armor-control');
    var select = $('#armor-select');
    var hint = $('#armor-hint');
    if (!control || !select) return;
    var options = ARMOR_OPTIONS[state.lang];
    if (!options) {
      control.style.display = 'none';
      return;
    }
    control.style.display = '';
    var valid = options.some(function (o) { return o[0] === state.armor; });
    if (!valid) state.armor = 'none';
    if (select.dataset.lang !== state.lang) {
      select.dataset.lang = state.lang;
      select.innerHTML = options
        .map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; })
        .join('');
    }
    select.value = state.armor;
    if (hint) hint.textContent = ARMOR_HINTS[state.armor] || '';
  }

  function renderLevel() {
    var meta = LANGS[state.lang];
    var control = $('#level-control');
    var note = $('#level-note');
    var slider = $('#level-slider');
    var marks = $('#level-marks');
    var summary = $('#level-summary');
    if (state.lang === 'javascript' && ['vm', 'full'].includes(state.armor)) {
      control.hidden = true;
      note.hidden = false;
      note.textContent = '此模式不使用常规混淆等级。若降级为常规加壳，将沿用之前选择的等级。';
      return;
    }

    if (meta.levels.length === 0) {
      control.hidden = true;
      note.hidden = false;
      note.textContent = meta.levelNote;
      return;
    }

    control.hidden = false;
    note.hidden = true;

    var current = meta.levels.indexOf(meta.levels.find(function (lvl) { return lvl.id === state.levels[state.lang]; }));
    slider.max = String(meta.levels.length - 1);
    slider.value = String(Math.max(0, current));
    slider.setAttribute('aria-label', '混淆等级：' + meta.levels.map(function (l) { return l.label; }).join(' / '));
    var denom = Math.max(1, meta.levels.length - 1);
    slider.style.setProperty('--fill', (current / denom) * 100 + '%');

    marks.innerHTML = meta.levels
      .map(function (lvl) { return '<span data-level="' + lvl.id + '">' + lvl.label + '</span>'; })
      .join('');
    marks.querySelectorAll('span').forEach(function (mark) {
      var active = mark.dataset.level === state.levels[state.lang];
      mark.classList.toggle('is-active', active);
      mark.addEventListener('click', function () {
        if (state.levels[state.lang] === mark.dataset.level) return;
        clearResult();
        state.levels[state.lang] = mark.dataset.level;
        renderLevel();
        writeUrlState();
      });
    });
    if (summary) {
      summary.textContent = (LEVEL_HINTS[state.lang] && LEVEL_HINTS[state.lang][state.levels[state.lang]]) || '';
    }
  }

  var editorContents = {}; // lang -> last content typed by the user
  var editorNames = {};    // lang -> uploaded file name (if any)

  function buildOutputFilename(inputName, language) {
    var ext = LANGS[language].ext;
    if (!inputName) return 'obfuscated.' + ext;
    var dot = inputName.lastIndexOf('.');
    if (dot > 0 && dot < inputName.length - 1) {
      return inputName.slice(0, dot) + '.obfuscated' + inputName.slice(dot);
    }
    return inputName + '.obfuscated.' + ext;
  }

  function outputLabelFor(lang) {
    return editorNames[lang] ? buildOutputFilename(editorNames[lang], lang) + ' · 混淆结果' : LANGS[lang].out;
  }

  function setInputContent(lang, content) {
    editorContents[lang] = content;
    if (PO.editors.input) PO.editors.input.setValue(content);
  }

  /**
   * Content-based language detection (shebang first, then scoring).
   * Returns 'javascript' | 'python' | 'shell' | null when undecided.
   */
  function detectLanguage(code) {
    if (!code || !code.trim()) return null;
    var shebang = code.match(/^#![^\n]*/m);
    if (shebang) {
      if (/python/i.test(shebang[0])) return 'python';
      if (/\b(ba|z|k|da)?sh\b/i.test(shebang[0])) return 'shell';
      if (/node/i.test(shebang[0])) return 'javascript';
    }
    var scores = { javascript: 0, python: 0, shell: 0 };
    if (/^\s*(?:async\s+)?def\s+\w+\s*\(/m.test(code)) scores.python += 4;
    if (/^\s*from\s+[\w.]+\s+import\b/m.test(code)) scores.python += 4;
    if (/^\s*import\s+[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\s+as\s+[A-Za-z_]\w*)?(?:\s*,\s*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?:\s+as\s+[A-Za-z_]\w*)?)*\s*(?:#.*)?$/m.test(code)) {
      scores.python += 2;
    }
    if (/^\s*class\s+\w+(?:\s*\([^)]*\))?\s*:/m.test(code)) scores.python += 3;
    if (/^\s*(?:if|elif|else|for|while|try|except|finally|with|match|case)\b.*:\s*(?:#.*)?$/m.test(code)) scores.python += 2;
    if (/\bprint\s*\(/.test(code) && !/\bconsole\.log\b/.test(code)) scores.python += 1;

    if (/^\s*import\s+(?:(?:\*\s+as\s+\w+|\{[^}]*\}|\w+)(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+\w+))?\s+from\s+['"`]|['"`][^'"`]+['"`])/m.test(code)) {
      scores.javascript += 5;
    }
    if (/^\s*export\s+(?:default\b|const\b|let\b|var\b|function\b|async\s+function\b|class\b|\{|\*)/m.test(code)) {
      scores.javascript += 5;
    }
    if (/\b(function\s*\w*\s*\(|async\s+function\b|const\s+\w+|let\s+\w+|var\s+\w+)/m.test(code)) scores.javascript += 3;
    if (/^\s*class\s+\w+(?:\s+extends\s+\w+)?\s*\{/m.test(code)) scores.javascript += 3;
    if (/=>|\bconsole\.(log|warn|error|info)\b|module\.exports|\brequire\s*\(|===|!==|\bdocument\.|\bwindow\.|\bprocess\.env\b/.test(code)) {
      scores.javascript += 2;
    }
    if (/`[^`]*\$\{/.test(code)) scores.javascript += 2;
    if (/;\s*$/m.test(code)) scores.javascript += 1;

    if (/^\s*(?:fi|done|esac)\s*(?:#.*)?$/m.test(code)) scores.shell += 4;
    if (/^\s*(?:echo|cd|source|mkdir|rm|apt(?:-get)?|yum|apk|wget|curl|pip|npm)\s+/m.test(code)) scores.shell += 2;
    if (/^\s*export\s+[A-Za-z_]\w*(?:=|\s*(?:#|$))/m.test(code) &&
        !/^\s*export\s+(?:default|const|let|var|function|async|class)\b/m.test(code)) {
      scores.shell += 2;
    }
    if ((/\$\{?[A-Za-z_]\w*\}?|\$\(|\|\s*(?:grep|awk|sed|bash|sh)\b/.test(code)) && !/`[^`]*\$\{/.test(code)) {
      scores.shell += 1;
    }

    var best = null;
    var bestScore = 0;
    var tied = false;
    for (var lang in scores) {
      if (scores[lang] > bestScore) { best = lang; bestScore = scores[lang]; tied = false; }
      else if (scores[lang] === bestScore && bestScore > 0) { tied = true; }
    }
    return bestScore > 0 && !tied ? best : null;
  }

  /**
   * Silent language switch for auto-detection: keeps the editor content,
   * refreshes tab slider, level control, Monaco language and titles.
   */
  function switchLanguageOnly(lang) {
    if (applyLanguage.lastLang && applyLanguage.lastLang !== lang) {
      editorContents[applyLanguage.lastLang] = PO.editors.input.getValue();
    }
    state.lang = lang;
    PO.setEditorLanguage(LANGS[lang].monaco);
    applyLanguage.lastLang = lang;
    $('#input-filename').textContent = editorNames[lang] || LANGS[lang].file;
    $('#output-filename').textContent = outputLabelFor(lang);
    renderSegments();
    renderArmor();
    renderLevel();
    writeUrlState();
  }

  function applyLanguage() {
    var lang = LANGS[state.lang];
    $('#input-filename').textContent = editorNames[state.lang] || lang.file;
    $('#output-filename').textContent = outputLabelFor(state.lang);
    if (PO.editors.input && PO.setEditorLanguage) {
      if (applyLanguage.lastLang && applyLanguage.lastLang !== state.lang) {
        editorContents[applyLanguage.lastLang] = PO.editors.input.getValue();
      }
      PO.editors.input.setValue(editorContents[state.lang] ?? '');
      PO.setEditorLanguage(lang.monaco);
      applyLanguage.lastLang = state.lang;
      // faint sample shown while the pane is empty (overlay, not content)
      if (PO.setInputPlaceholder) PO.setInputPlaceholder(SAMPLES[state.lang]);
    }
    renderArmor();
    renderLevel();
    clearResult();
  }

  var pending = null;
  var revision = 0;
  function finishRequest() {
    pending = null;
    state.busy = false;
    $('#obfuscate-btn').classList.remove('loading');
    $('#obfuscate-btn').removeAttribute('aria-busy');
    $('#progress-track').classList.remove('active');
  }

  function clearResult() {
    revision++;
    if (pending) {
      pending.abort();
      finishRequest();
    }
    if (!state.lastResult) return;
    state.lastResult = null;
    $('#result-notice').hidden = true;
    if (PO.editors.output) PO.editors.output.setValue('');
    $('#result-actions').hidden = true;
    $('#stats-bar').hidden = true;
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function renderStats(stats) {
    $('#stat-original').textContent = formatBytes(stats.originalSize);
    $('#stat-output').textContent = formatBytes(stats.outputSize);
    var ratioBadge = $('#stat-ratio-badge');
    $('#stat-ratio').textContent = '×' + stats.ratio.toFixed(2) + (stats.ratio > 1 ? '（更大）' : '（更小）');
    ratioBadge.classList.toggle('bad', stats.ratio > 3);
    $('#stat-duration').textContent = stats.duration + ' ms';
    $('#stats-bar').hidden = false;
  }

  /* -------------------------------------------------------- obfuscate */

  PO.requestObfuscate = function () {
    var btn = $('#obfuscate-btn');
    if (state.busy) return;
    var code = PO.editors.input ? PO.editors.input.getValue() : '';
    if (!code.trim()) {
      PO.toast('info', '没有可混淆的代码', '请先粘贴或输入源代码。');
      return;
    }

    var codeBytes = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(code).length
      : new Blob([code]).size;
    if (codeBytes > maxCodeBytes) {
      PO.toast('error', '代码太大', formatBytes(codeBytes) + ' 超过了 ' + formatBytes(maxCodeBytes) + ' 的混淆上限。');
      return;
    }

    // 尊重上传扩展名与用户手动选择的语言；仅在未锁定且未手动切换时自动识别
    if (!state.lockedLangs[state.lang] && !state.manualLang) {
      var detected = detectLanguage(code);
      if (detected && detected !== state.lang) {
        switchLanguageOnly(detected);
        PO.toast('info', '已自动识别语言', '内容更符合 ' + LANGS[detected].label + '，已自动切换。');
      }
    }

    clearResult();
    var request = pending = new AbortController();
    state.busy = true;
    btn.classList.add('loading');
    btn.setAttribute('aria-busy', 'true');
    $('#progress-track').classList.add('active');

    var meta = LANGS[state.lang];
    var sourceFilename = editorNames[state.lang] || null;
    var payload = {
      language: state.lang,
      code: code,
    };
    if (meta.levels.length > 0) payload.level = state.levels[state.lang];
    if (state.armor !== 'none' && state.lang !== 'shell') payload.armor = state.armor;

    return fetch('/api/v1/obfuscate', {
      signal: request.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (res) {
        if (pending !== request) return;
        if (res.ok && res.body.success) {
          showResult(res.body.data, payload.language, sourceFilename);
          PO.toast('success', '混淆完成', '耗时 ' + res.body.data.stats.duration + ' ms，快复制结果吧。');
        } else {
          var err = res.body.error || { code: 'UNKNOWN', message: '未知错误' };
          if (err.code === 'RATE_LIMITED') {
            PO.toast('error', '请求太频繁', err.message);
          } else if (err.code === 'INVALID_SYNTAX') {
            PO.toast('error', '语法错误', err.message);
          } else {
            PO.toast('error', '混淆失败（' + err.code + '）', err.message);
          }
        }
      })
      .catch(function () {
        if (pending !== request) return;
        PO.toast('error', '网络错误', '无法连接到 Polyglot Obfuscator 服务，请稍后重试。');
      })
      .finally(function () {
        if (pending === request) finishRequest();
      });
  };

  function showResult(data, language, filename) {
    state.lastResult = { code: data.code, language: language, filename: filename || null };
    $('#result-notice').textContent = data.notice || '';
    $('#result-notice').hidden = !data.notice;
    PO.editors.output.setValue(data.code);
    renderStats(data.stats);
    $('#result-actions').hidden = false;
    var pane = document.querySelector('.pane-output');
    pane.classList.remove('reveal-result');
    void pane.offsetWidth;
    pane.classList.add('reveal-result');
    var editors = $('#editors');
    if (window.innerWidth < 768) {
      editors.classList.add('mobile-show-output');
      document.querySelectorAll('.mobile-tab').forEach(function (tab) {
        var active = tab.dataset.pane === 'output';
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }
  }

  /* ------------------------------------------------------ result ops */

  function copyText(text, okMsg) {
    var done = function () { PO.toast('success', '已复制', okMsg); };
    var fail = function () { PO.toast('error', '复制失败', '请手动选择并复制。'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { legacyCopy(text) ? done() : fail(); });
    } else {
      legacyCopy(text) ? done() : fail();
    }
  }

  function legacyCopy(text) {
    try {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(area);
      area.select();
      var ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  $('#copy-btn').addEventListener('click', function () {
    if (state.lastResult) copyText(state.lastResult.code, '混淆结果已复制到剪贴板。');
  });

  $('#download-btn').addEventListener('click', function () {
    if (!state.lastResult) return;
    var blob = new Blob([state.lastResult.code], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = buildOutputFilename(state.lastResult.filename, state.lastResult.language);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    PO.toast('success', '开始下载', a.download);
  });

  $('#fullscreen-btn').addEventListener('click', function () {
    $('#editors').classList.add('fullscreen-mode');
    $('#fullscreen-btn').hidden = true;
    $('#exit-fullscreen-btn').hidden = false;
  });

  $('#exit-fullscreen-btn').addEventListener('click', exitFullscreen);

  function exitFullscreen() {
    $('#editors').classList.remove('fullscreen-mode');
    $('#fullscreen-btn').hidden = false;
    $('#exit-fullscreen-btn').hidden = true;
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') exitFullscreen();
  });

  $('#clear-input-btn').addEventListener('click', function () {
    setInputContent(state.lang, '');
    delete editorNames[state.lang];
    state.lockedLangs[state.lang] = false;
    state.manualLang = false;
    $('#input-filename').textContent = LANGS[state.lang].file;
    $('#output-filename').textContent = LANGS[state.lang].out;
    renderSegments();
    clearResult();
    PO.toast('info', '已清空', '输入与结果都已移除。');
  });

  $('#sample-btn').addEventListener('click', function () {
    setInputContent(state.lang, SAMPLES[state.lang]);
    delete editorNames[state.lang];
    state.lockedLangs[state.lang] = false;
    $('#input-filename').textContent = LANGS[state.lang].file;
    $('#output-filename').textContent = LANGS[state.lang].out;
    renderSegments();
    clearResult();
    PO.toast('info', '示例已载入', LANGS[state.lang].label + ' 示例代码已就绪。');
  });

  /* ---------------------------------------------------- file upload
   * 只在浏览器里读取文件内容填入编辑器——不经过服务端、不做任何持久化。
   * 支持点击上传按钮和直接拖拽到输入区。
   */

  var maxCodeBytes = 200 * 1024; // 初始值与默认 200KB 一致，加载后从 /api/v1/languages 同步

  function loadFile(file) {
    if (!file) return;
    if (file.size > maxCodeBytes) {
      PO.toast('error', '文件太大', formatBytes(file.size) + ' 超过了 ' + formatBytes(maxCodeBytes) + ' 的混淆上限。');
      return;
    }
    clearResult();
    var readRevision = revision;
    file.text().then(function (text) {
      if (revision !== readRevision) return;
      if (text.indexOf('\u0000') !== -1) {
        PO.toast('error', '无法读取', '这似乎是二进制文件，请上传文本格式的源代码。');
        return;
      }
      // 语言自动识别：扩展名优先，其次按内容判定；扩展名明确时锁定语言防止后续被误切换
      var ext = (file.name.split('.').pop() || '').toLowerCase();
      var extLang = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python', sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell' };
      var fromExt = extLang[ext] || null;
      var detected = fromExt || detectLanguage(text) || state.lang;
      if (detected !== state.lang) {
        editorContents[state.lang] = PO.editors.input.getValue();
        state.lang = detected;
        PO.setEditorLanguage(LANGS[detected].monaco);
        applyLanguage.lastLang = detected;
        renderSegments();
        renderArmor();
        renderLevel();
        writeUrlState();
      }
      state.lockedLangs[detected] = Boolean(fromExt);
      editorContents[detected] = text;
      editorNames[detected] = file.name;
      renderSegments();
      PO.editors.input.setValue(text);
      $('#input-filename').textContent = file.name;
      $('#output-filename').textContent = outputLabelFor(detected);
      clearResult();
      PO.toast('success', '文件已读取', file.name + ' · ' + (file.size / 1024).toFixed(1) + ' KB（仅读取，未保存）');
    }, function () {
      if (revision === readRevision) PO.toast('error', '读取失败', '无法读取该文件的内容。');
    });
  }

  $('#upload-btn').addEventListener('click', function () {
    $('#file-input').click();
  });

  $('#file-input').addEventListener('change', function () {
    loadFile(this.files && this.files[0]);
    this.value = ''; // 允许连续选择同一个文件
  });

  // 拖拽上传
  (function initDragDrop() {
    var shell = $('#input-shell');
    var dragDepth = 0;
    shell.addEventListener('dragenter', function (event) {
      event.preventDefault();
      dragDepth++;
      shell.classList.add('dragover');
    });
    shell.addEventListener('dragover', function (event) {
      event.preventDefault();
    });
    shell.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) shell.classList.remove('dragover');
    });
    shell.addEventListener('drop', function (event) {
      event.preventDefault();
      dragDepth = 0;
      shell.classList.remove('dragover');
      loadFile(event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0]);
    });
  })();

  /* ------------------------------------------------------ interactions */

  document.querySelectorAll('.segment').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.manualLang = true;
      if (state.lang === btn.dataset.lang) return;
      state.lang = btn.dataset.lang;
      renderSegments();
      applyLanguage();
      writeUrlState();
    });
  });

  $('#level-slider').addEventListener('input', function (event) {
    var meta = LANGS[state.lang];
    var level = meta.levels[Number(event.target.value)];
    if (level) {
      clearResult();
      state.levels[state.lang] = level.id;
      renderLevel();
      writeUrlState();
    }
  });

  var armorSelect = $('#armor-select');
  if (armorSelect) {
    armorSelect.addEventListener('change', function () {
      state.armor = armorSelect.value;
      clearResult();
      renderArmor();
      renderLevel();
      writeUrlState();
    });
  }

  $('#obfuscate-btn').addEventListener('click', PO.requestObfuscate);

  document.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      PO.requestObfuscate();
    }
  });

  // draggable divider
  (function initDivider() {
    var divider = $('#divider');
    var editors = $('#editors');
    var dragging = false;

    divider.addEventListener('pointerdown', function (event) {
      dragging = true;
      divider.classList.add('dragging');
      divider.setPointerCapture(event.pointerId);
      document.body.style.userSelect = 'none';
    });

    divider.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      var rect = editors.getBoundingClientRect();
      var ratio = (event.clientX - rect.left) / rect.width;
      ratio = Math.min(0.8, Math.max(0.2, ratio));
      editors.style.setProperty('--split', 'calc(' + (ratio * 100).toFixed(2) + '% - 3px)');
      editors.style.setProperty('--split-out', 'calc(' + ((1 - ratio) * 100).toFixed(2) + '% - 3px)');
    });

    var stop = function () {
      dragging = false;
      divider.classList.remove('dragging');
      document.body.style.userSelect = '';
    };
    divider.addEventListener('pointerup', stop);
    divider.addEventListener('pointercancel', stop);
  })();

  // mobile pane tabs
  document.querySelectorAll('.mobile-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      var showOutput = tab.dataset.pane === 'output';
      $('#editors').classList.toggle('mobile-show-output', showOutput);
      document.querySelectorAll('.mobile-tab').forEach(function (t) {
        var active = t.dataset.pane === tab.dataset.pane;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    });
  });

  /* -------------------------------------------------------------- init */

  readUrlState();
  renderSegments();
  renderArmor();
  // Restrict local options to features advertised by this deployment.
  fetch('/api/v1/languages').then(function (response) {
    if (!response.ok) return;
    return response.json();
  }).then(function (body) {
    if (!body?.data?.languages) return;
    if (typeof body.data.maxCodeBytes === 'number' && body.data.maxCodeBytes > 0) {
      maxCodeBytes = body.data.maxCodeBytes;
      var limitChip = $('#limit-chip');
      if (limitChip) limitChip.textContent = '≤ ' + formatBytes(maxCodeBytes).replace(/\.0 /, ' ');
    }
    var python = body.data.languages.find(function (lang) { return lang.id === 'python'; });
    if (!python?.armor?.modes) return;
    var available = new Set(python.armor.modes.map(function (mode) { return mode.id; }));
    ARMOR_OPTIONS.python = ARMOR_OPTIONS.python.filter(function (option) {
      return option[0] === 'none' || available.has(option[0]);
    });
    if (state.lang !== 'python') return;
    var previous = state.armor;
    $('#armor-select').dataset.lang = '';
    renderArmor();
    if (previous !== state.armor) {
      clearResult();
      writeUrlState();
      PO.toast('info', '选项不可用', '此部署不支持所选模式，已取消选择。');
    }
  }).catch(function () { /* API validation remains authoritative. */ });

  PO.editorReady.then(function () {
    applyLanguage();
    PO.editors.input.onDidChangeModelContent(clearResult);
    setTimeout(renderSegments, 60);
    window.addEventListener('resize', renderSegments);
  });

  document.querySelectorAll('.hero .reveal').forEach(function (el, index) {
    el.style.setProperty('--reveal-delay', index * 60 + 'ms');
  });
})();
