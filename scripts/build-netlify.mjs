import { mkdir, cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist-netlify');

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

await cp(path.join(rootDir, 'public'), outDir, { recursive: true });
await cp(path.join(rootDir, 'index.html'), path.join(outDir, 'index.html'));
await cp(path.join(rootDir, 'config.json'), path.join(outDir, 'config.json'));

console.log('Built static Netlify publish directory at dist-netlify/');
