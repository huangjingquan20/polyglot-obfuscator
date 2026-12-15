import { execFileSync } from 'node:child_process';

const image = process.argv[2];
if (!image || image.startsWith('-')) throw Error('Specify a local image name');
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 45000 }).trim();
}

// No host ports or external network. The temporary database is discarded on exit.
const id = docker('run', '--rm', '-d', '--network', 'none', '--pull=never', image);
try {
  const probe = async () => {
    const base = 'http://127.0.0.1:3000';
    const check = (condition, label) => { if (!condition) throw Error(label); };
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(base + '/api/v1/health');
        if (res.ok && (await res.json()).data.status === 'ok') break;
      } catch {}
      if (i === 49) throw Error('Health check timed out');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    for (const path of ['/', '/docs', '/about', '/pricing']) {
      check((await fetch(base + path)).ok, path);
    }
    const meta = await (await fetch(base + '/api/v1/languages')).json();
    const python = meta.data.languages.find(lang => lang.id === 'python');
    const pyModeIds = python.armor.modes.map(m => m.id);
    check(pyModeIds.includes('bytecode') && pyModeIds.includes('bytecode+antidebug') && pyModeIds.includes('full'), 'Python armor metadata');
    for (const [language, code] of [['javascript', 'console.log(1)'], ['python', 'print(1)'], ['shell', 'echo hello']]) {
      const res = await fetch(base + '/api/v1/obfuscate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language, code, level: 'light' }),
      });
      const body = await res.json();
      check(res.ok && body.success && body.data.code && body.requestId, language);
    }
    const { execFileSync } = await import('node:child_process');
    const pyBcRes = await fetch(base + '/api/v1/obfuscate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'python', code: 'print(6 * 7)', level: 'light', armor: 'full' }),
    });
    const pyBcBody = await pyBcRes.json();
    check(pyBcRes.ok && pyBcBody.success && pyBcBody.data.code, 'python full armor API');
    const pyOut = execFileSync('python3', ['-B', '-'], { input: pyBcBody.data.code, encoding: 'utf8', timeout: 10000 }).trim();
    check(pyOut === '42', 'python full armor runtime: ' + pyOut);
    const jsVmRes = await fetch(base + '/api/v1/obfuscate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'javascript', code: 'console.log(21 * 2)', level: 'light', armor: 'full' }),
    });
    const jsVmBody = await jsVmRes.json();
    check(jsVmRes.ok && jsVmBody.success && jsVmBody.data.code, 'js full armor API');
    const jsOut = execFileSync(process.execPath, ['-e', jsVmBody.data.code], { encoding: 'utf8', timeout: 10000 }).trim();
    check(jsOut === '42', 'js full armor runtime: ' + jsOut);
    console.log('Docker smoke passed: health, four pages, runtime metadata, three standard languages, and python/js full armor');
  };
  console.log(docker('exec', id, 'node', '-e', '(' + probe.toString() + ')()'));
} catch (err) {
  console.error(docker('logs', '--tail', '12', id));
  throw err;
} finally {
  docker('stop', '-t', '5', id);
}
