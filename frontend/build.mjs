import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, sep } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const source = join(root, 'site');
const output = join(root, 'dist');
// dist/control is the Mission Control app (built separately by `npm --prefix control run build`).
const KEEP = new Set(['control']);
if (!resolve(output).startsWith(resolve(root) + sep)) throw new Error('Invalid frontend output path');
await mkdir(output, { recursive: true });
for (const entry of await readdir(output)) {
  if (!KEEP.has(entry)) await rm(join(output, entry), { recursive: true, force: true });
}
await cp(source, output, { recursive: true });
console.log('AgentOS research frontend built to frontend/dist');
