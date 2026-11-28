import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const tscPath = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
const tsconfigPath = path.join(rootDir, 'tsconfig.electron.json');
const outDir = path.join(rootDir, 'dist-electron');

execFileSync(process.execPath, [tscPath, '-p', tsconfigPath], {
  cwd: rootDir,
  stdio: 'inherit',
});

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  '{\n  "type": "commonjs"\n}\n',
  'utf-8'
);

console.log('✓ Compiled electron/*.ts to dist-electron/ (CommonJS)');
