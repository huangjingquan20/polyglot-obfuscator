/* Polyglot Obfuscator — editor integration.
 *
 * Desktop: Monaco with transparent, page-matching backgrounds. Token colors
 * follow the VS Code default themes (Dark+ / Light+) — see DARK_RULES and
 * LIGHT_RULES below; scopes not listed fall back to editor.foreground.
 * Mobile (coarse pointer / narrow viewport): native <textarea> adapters —
 * Monaco's touch support is unreliable on phones, while a native textarea
 * gets the system keyboard and proper input UX for free. Both modes expose
 * the same PO.editors interface (getValue/setValue/focus/...).
 */
(function () {
  'use strict';

  window.PO = window.PO || {};
  PO.editors = { input: null, output: null };
  PO.editorReady = new Promise((resolve) => { PO._resolveEditorReady = resolve; });

  var MONACO_CDN = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs';

  /* -------------------------------------------------- shared placeholder */

  function placeholderEl() { return document.getElementById('input-placeholder'); }

  function updatePlaceholder() {
    var ph = placeholderEl();
    if (!ph || !PO.editors.input) return;
    var empty = PO.editors.input.getValue().length === 0;
    ph.style.display = empty ? 'block' : 'none';
  }

  function setInputPlaceholderText(text) {
    var ph = placeholderEl();
    if (ph) ph.textContent = text;
    updatePlaceholder();
  }

  /* --------------------------------------------------------- mobile mode */

  var useTextarea =
    window.matchMedia('(pointer: coarse)').matches ||
    window.innerWidth < 768;

  function setupMobileEditors() {
    document.body.classList.add('mobile-editors');
    var inputTa = document.getElementById('input-textarea');
    var outputTa = document.getElementById('output-textarea');
    inputTa.hidden = false;
    outputTa.hidden = false;

    var listeners = [];
    function fire() {
      updatePlaceholder();
      listeners.forEach(function (fn) { fn(); });
    }
    inputTa.addEventListener('input', fire);

    PO.editors.input = {
      getValue: function () { return inputTa.value; },
      setValue: function (v) { inputTa.value = v; fire(); },
      focus: function () { inputTa.focus(); },
      layout: function () {},
      addCommand: function () {},
      onDidChangeModelContent: function (fn) { listeners.push(fn); },
    };
    PO.editors.output = {
      getValue: function () { return outputTa.value; },
      setValue: function (v) { outputTa.value = v; },
      focus: function () { outputTa.focus(); },
      layout: function () {},
      addCommand: function () {},
      onDidChangeModelContent: function () {},
    };

    PO.setEditorLanguage = function () {};   // textarea has no language mode
    PO.setMonacoTheme = function () {};      // theme is CSS-driven
    PO.setInputPlaceholder = setInputPlaceholderText;
    updatePlaceholder();
    PO._resolveEditorReady();
  }

  /* --------------------------------------------------------- desktop mode */

  /* VS Code "Default Dark+" token palette. Monaco's monarch tokenizers
   * only emit the scopes below (verified for js/ts, python, shell), so
   * keywords keep the generic blue — the purple keyword.control of VS
   * Code's semantic layer is not distinguishable here. */
  var DARK_RULES = [
    { token: 'comment', foreground: '6A9955' },
    { token: 'string', foreground: 'CE9178' },
    { token: 'string.escape', foreground: 'D7BA7D' },
    { token: 'regexp', foreground: 'D16969' },
    { token: 'keyword', foreground: '569CD6' },
    { token: 'number', foreground: 'B5CEA8' },
    { token: 'type', foreground: '4EC9B0' },
    { token: 'type.identifier', foreground: '4EC9B0' },
    { token: 'identifier', foreground: '9CDCFE' },
    { token: 'variable', foreground: '9CDCFE' },
    { token: 'tag', foreground: 'DCDCAA' }, // python decorators
    { token: 'attribute.name', foreground: '9CDCFE' }, // shell flags
    { token: 'metatag', foreground: '569CD6' }, // shell shebang
    { token: 'delimiter', foreground: 'D4D4D4' },
  ];

  /* VS Code "Default Light+" token palette. */
  var LIGHT_RULES = [
    { token: 'comment', foreground: '008000' },
    { token: 'string', foreground: 'A31515' },
    { token: 'string.escape', foreground: 'EE0000' },
    { token: 'regexp', foreground: '811F3F' },
    { token: 'keyword', foreground: '0000FF' },
    { token: 'number', foreground: '098658' },
    { token: 'type', foreground: '267F99' },
    { token: 'type.identifier', foreground: '267F99' },
    { token: 'identifier', foreground: '001080' },
    { token: 'variable', foreground: '001080' },
    { token: 'tag', foreground: '795E26' }, // python decorators
    { token: 'attribute.name', foreground: '001080' }, // shell flags
    { token: 'metatag', foreground: '0000FF' }, // shell shebang
    { token: 'delimiter', foreground: '000000' },
  ];

  function defineThemes(monaco) {
    monaco.editor.defineTheme('polyglot-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: DARK_RULES,
      colors: {
        'editor.background': '#00000000',
        'editor.foreground': '#E2E8F0',
        'editorLineNumber.foreground': '#475569',
        'editorLineNumber.activeForeground': '#38BDF8',
        'editorCursor.foreground': '#38BDF8',
        'editor.selectionBackground': '#0EA5E938',
        'editor.inactiveSelectionBackground': '#0EA5E91E',
        'editor.lineHighlightBackground': '#FFFFFF06',
        'editor.lineHighlightBorder': '#00000000',
        'editorIndentGuide.background1': '#94A3B812',
        'editorIndentGuide.activeBackground1': '#38BDF838',
        'editorWidget.background': '#0F141C',
        'editorWidget.border': '#1E293B',
        'scrollbarSlider.background': '#94A3B822',
        'scrollbarSlider.hoverBackground': '#94A3B83A',
        'scrollbarSlider.activeBackground': '#38BDF855',
      },
    });

    monaco.editor.defineTheme('polyglot-light', {
      base: 'vs',
      inherit: true,
      rules: LIGHT_RULES,
      colors: {
        'editor.background': '#00000000',
        'editor.foreground': '#0F172A',
        'editorLineNumber.foreground': '#94A3B8',
        'editorLineNumber.activeForeground': '#0284C7',
        'editorCursor.foreground': '#0284C7',
        'editor.selectionBackground': '#0284C726',
        'editor.lineHighlightBackground': '#0F172A06',
        'editor.lineHighlightBorder': '#00000000',
        'editorWidget.background': '#FFFFFF',
        'editorWidget.border': '#CBD5E1',
        'scrollbarSlider.background': '#0F172A18',
        'scrollbarSlider.hoverBackground': '#0F172A2E',
      },
    });
  }

  function commonOptions(readonly) {
    return {
      value: '',
      minimap: { enabled: false },
      fontSize: 13.5,
      lineHeight: 21,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontLigatures: true,
      wordWrap: 'on',
      automaticLayout: true,
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderLineHighlight: 'none',
      lineNumbersMinChars: 2,
      lineDecorationsWidth: 2,
      glyphMargin: false,
      cursorBlinking: 'phase',
      cursorSmoothCaretAnimation: 'on',
      padding: { top: 14, bottom: 14 },
      scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      bracketPairColorization: { enabled: true },
      guides: { indentation: true },
      stickyScroll: { enabled: false },
      readOnly: readonly,
      renderWhitespace: 'none',
      tabSize: 2,
      theme: document.documentElement.dataset.theme === 'light' ? 'polyglot-light' : 'polyglot-dark',
    };
  }

  if (useTextarea || typeof window.require?.config !== 'function') {
    setupMobileEditors();
    return;
  }

  require.config({ paths: { vs: MONACO_CDN } });
  require(['vs/editor/editor.main'], function () {
    defineThemes(monaco);

    PO.editors.input = monaco.editor.create(document.getElementById('input-editor'), Object.assign(commonOptions(false), {
      language: 'javascript',
      value: '',
    }));

    PO.editors.output = monaco.editor.create(document.getElementById('output-editor'), Object.assign(commonOptions(true), {
      language: 'javascript',
      value: '',
    }));

    // Ghost placeholder overlay: shown while the input is empty. It is never
    // real content, so nothing has to be deleted before pasting.
    PO.editors.input.onDidChangeModelContent(updatePlaceholder);
    PO.editors.input.onDidLayoutChange(function () {
      var ph = placeholderEl();
      if (ph && ph.style.display !== 'none') {
        ph.style.paddingLeft = PO.editors.input.getLayoutInfo().contentLeft + 'px';
      }
    });
    PO.setInputPlaceholder = setInputPlaceholderText;
    updatePlaceholder();

    // Ctrl/Cmd + Enter runs the obfuscation from inside either editor.
    var runShortcut = monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter;
    PO.editors.input.addCommand(runShortcut, function () { PO.requestObfuscate && PO.requestObfuscate(); });
    PO.editors.output.addCommand(runShortcut, function () { PO.requestObfuscate && PO.requestObfuscate(); });

    PO.setEditorLanguage = function (lang) {
      monaco.editor.setModelLanguage(PO.editors.input.getModel(), lang);
      monaco.editor.setModelLanguage(PO.editors.output.getModel(), lang);
    };

    PO.setMonacoTheme = function (themeName) {
      monaco.editor.setTheme(themeName);
    };

    PO._resolveEditorReady();
  }, setupMobileEditors);
})();
