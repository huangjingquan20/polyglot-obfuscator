import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { obfuscate } from '../src/core/index.js';

const [dest, ...files] = process.argv.slice(2);
if (!dest || !files.length) {
  console.error('Usage: npm run batch -- OUTPUT_DIR FILE...');
  process.exitCode = 1;
} else {
  await mkdir(dest, { recursive: true });
  const languages = new Map([['.js', 'javascript'], ['.mjs', 'javascript'], ['.cjs', 'javascript'], ['.py', 'python'], ['.sh', 'shell']]);
  let passed = 0;
  for (const file of files) {
    try {
      const language = languages.get(path.extname(file).toLowerCase());
      if (!language) throw new Error('Unsupported extension');
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
      const armor = process.env.PO_ARMOR && language !== 'shell' ? process.env.PO_ARMOR : undefined;
      const { code, notice } = await obfuscate(source, language, undefined, {}, armor);
      if (notice) console.warn('NOTICE', file, notice);
      await writeFile(path.join(dest, path.basename(file)), code, { flag: 'wx' });
      passed++;
      console.log('OK', file);
    } catch (err) {
      console.error('FAIL', file, err.message);
      process.exitCode = 1;
    }
  }
  console.log(passed + '/' + files.length + ' succeeded');
}
