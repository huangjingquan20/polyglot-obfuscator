import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';

test('browser discards stale requests, preserves drafts and downloads the correct extension', async t => {
  const executablePath = [
    process.env.PO_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(file => file && fs.existsSync(file));
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.host !== 'ui.test') return route.abort();
    if (url.pathname === '/api/v1/languages') return route.fulfill({ json: {
      data: { languages: [{ id: 'python', armor: { modes: [{ id: 'none' }] } }] },
    } });
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!fs.existsSync('public' + file)) return route.abort();
    return route.fulfill({ path: 'public' + file });
  });
  await page.addInitScript(() => {
    const original = window.fetch;
    window.responses = [];
    window.fetch = (url, opts) => {
      if (url !== '/api/v1/obfuscate') return original(url, opts);
      // Deliberately resolve even after cancellation to exercise stale callbacks.
      return new Promise(resolve => window.responses.push(code => resolve(Response.json({
        success: true, data: { code, notice: 'Check result', stats: { ratio: 1, duration: 1 } },
      }))));
    };
  });
  await page.goto('http://ui.test/');
  await page.evaluate(() => window.PO.editorReady);
  const input = page.locator('#input-textarea');
  const output = page.locator('#output-textarea');
  const submit = () => page.evaluate(() => { window.PO.requestObfuscate(); });
  const respond = (i, text) => page.evaluate(([n, s]) => window.responses[n](s), [i, text]);
  await input.fill('console.log(1)');
  await submit();
  await page.locator('#tab-python').dispatchEvent('click');
  await input.fill('print(2)');
  await submit();
  await respond(0, 'obsolete');
  assert.equal(await output.inputValue(), '');
  assert.equal(await page.getAttribute('#obfuscate-btn', 'aria-busy'), 'true');
  await respond(1, 'current');
  await page.waitForFunction(() => window.PO.editors.output.getValue() === 'current');
  assert.equal(await page.textContent('#result-notice'), 'Check result');
  const download = page.waitForEvent('download');
  await page.locator('#download-btn').dispatchEvent('click');
  assert.equal((await download).suggestedFilename(), 'obfuscated.py');
  await page.locator('.mobile-tab[data-pane="input"]').click();
  await input.fill('print(3)');
  assert.equal(await output.inputValue(), '');
  await submit();
  await input.fill('print(4)');
  await respond(2, 'stale');
  assert.equal(await output.inputValue(), '');
  await page.setInputFiles('#file-input', { name: 'demo.sh', mimeType: 'text/plain', buffer: Buffer.from('echo hello') });
  await page.waitForFunction(() => location.search.includes('lang=shell'));
  assert.equal(await page.isVisible('#armor-control'), false);
  await page.locator('#tab-python').dispatchEvent('click');
  assert.equal(await input.inputValue(), 'print(4)');
  assert.equal(await page.locator('#armor-select option').count(), 1);
  await page.locator('#tab-javascript').dispatchEvent('click');
  assert.equal(await input.inputValue(), 'console.log(1)');
  assert.deepEqual(errors, []);
});

test('browser preserves uploaded module language, download filename/extension, and syncs maxCodeBytes', async t => {
  const executablePath = [
    process.env.PO_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(file => file && fs.existsSync(file));
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 420, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  const requests = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.host !== 'ui.test') return route.abort();
    if (url.pathname === '/api/v1/languages') {
      return route.fulfill({ json: {
        data: { maxCodeBytes: 120, languages: [{ id: 'python', armor: { modes: [{ id: 'none' }, { id: 'pack' }] } }] },
      } });
    }
    if (url.pathname === '/api/v1/obfuscate') {
      const body = JSON.parse(route.request().postData() || '{}');
      requests.push(body);
      return route.fulfill({ json: {
        success: true,
        data: { code: '// ok ' + body.language, stats: { originalSize: body.code.length, outputSize: 10, ratio: 1, duration: 1 } },
      } });
    }
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!fs.existsSync('public' + file)) return route.abort();
    return route.fulfill({ path: 'public' + file });
  });

  await page.goto('http://ui.test/');
  await page.evaluate(() => window.PO.editorReady);
  const input = page.locator('#input-textarea');
  const submit = () => page.evaluate(() => window.PO.requestObfuscate());

  // 1. Auto-detect on pasted ESM code (without file upload or manual tab click)
  await input.fill('import x from "./x.js";\nexport default x;');
  await submit();
  await page.waitForFunction(() => window.PO.editors.output.getValue() === '// ok javascript');
  assert.equal(requests.at(-1).language, 'javascript');

  await page.locator('.mobile-tab[data-pane="input"]').click();
  await input.fill('export default 123;');
  await submit();
  await page.waitForFunction(() => window.PO.editors.output.getValue() === '// ok javascript');
  assert.equal(requests.at(-1).language, 'javascript');

  // 2. Upload .mjs and .cjs files: language stays javascript and download keeps extension
  for (const [name, content, expectedDl] of [
    ['main.mjs', 'import x from "./x.js";\nexport default x;', 'main.obfuscated.mjs'],
    ['app.mjs', 'export default 123;', 'app.obfuscated.mjs'],
    ['server.cjs', 'module.exports = require("./a");', 'server.obfuscated.cjs'],
    ['app.py', 'print(1)', 'app.obfuscated.py'],
  ]) {
    await page.locator('.mobile-tab[data-pane="input"]').click();
    await page.setInputFiles('#file-input', { name, mimeType: 'text/plain', buffer: Buffer.from(content) });
    await page.waitForFunction((fn) => document.getElementById('input-filename').textContent === fn, name);
    await submit();
    const expectedLang = name.endsWith('.py') ? 'python' : 'javascript';
    await page.waitForFunction((l) => window.PO.editors.output.getValue() === '// ok ' + l, expectedLang);
    assert.equal(requests.at(-1).language, expectedLang, name);
    const dlPromise = page.waitForEvent('download');
    await page.locator('#download-btn').dispatchEvent('click');
    assert.equal((await dlPromise).suggestedFilename(), expectedDl);
  }

  // 3. Manual tab selection must be respected even for ambiguous/cross-language snippets
  await page.locator('.mobile-tab[data-pane="input"]').click();
  await page.locator('#tab-python').dispatchEvent('click');
  await input.fill('export default 123;');
  await submit();
  await page.waitForFunction(() => window.PO.editors.output.getValue() === '// ok python');
  assert.equal(requests.at(-1).language, 'python');

  // 4. Unified maxCodeBytes from /api/v1/languages (mocked 120 bytes) rejects oversized code client-side
  const countBefore = requests.length;
  await page.locator('.mobile-tab[data-pane="input"]').click();
  await input.fill('x = "' + 'a'.repeat(130) + '"');
  await submit();
  assert.equal(requests.length, countBefore);
  assert.deepEqual(errors, []);
});

test('desktop workbench & docs pages load without pricing/about and toggle theme cleanly', async t => {
  const executablePath = [
    process.env.PO_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(file => file && fs.existsSync(file));
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.host !== 'ui.test') return route.abort();
    if (url.pathname === '/api/v1/languages') {
      return route.fulfill({ json: {
        data: { maxCodeBytes: 204800, languages: [{ id: 'python', armor: { modes: [{ id: 'none' }, { id: 'full' }] } }] },
      } });
    }
    const file = url.pathname === '/' ? '/index.html' : (url.pathname === '/docs' ? '/docs.html' : url.pathname);
    if (!fs.existsSync('public' + file)) return route.abort();
    return route.fulfill({ path: 'public' + file });
  });

  await page.goto('http://ui.test/');
  await page.evaluate(() => window.PO.editorReady);
  const navText = await page.locator('.nav-tabs').innerText();
  assert.ok(!navText.includes('定价') && !navText.includes('关于'));
  assert.equal(await page.isVisible('.control-rail'), true);
  assert.equal(await page.isVisible('#obfuscate-btn'), true);
  await page.locator('#theme-toggle').click();
  assert.equal(await page.getAttribute('html', 'data-theme'), 'light');

  await page.goto('http://ui.test/docs');
  const docsNavText = await page.locator('.nav-tabs').innerText();
  assert.ok(!docsNavText.includes('定价') && !docsNavText.includes('关于'));
  assert.equal(await page.isVisible('#key-form'), true);
  assert.deepEqual(errors, []);
});
