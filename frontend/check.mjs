// Checks for the static research site (frontend/site): every script parses, and every
// local file index.html references exists. Mission Control (frontend/control) has its
// own strict TypeScript build. Run with `npm test`.
import { readdir, readFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const site = join(dirname(fileURLToPath(import.meta.url)), 'site');
const failures = [];

for (const name of (await readdir(site)).filter((n) => n.endsWith('.js'))) {
  try {
    new vm.Script(await readFile(join(site, name), 'utf8'), { filename: name });
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
}

const html = await readFile(join(site, 'index.html'), 'utf8');
const refs = [...html.matchAll(/(?:src|href)="([^"#?]+)"/g)]
  .map((m) => m[1])
  .filter((ref) => !/^(?:[a-z]+:|\/\/|\/)/i.test(ref)); // local, relative files only
for (const ref of new Set(refs)) {
  try {
    await access(join(site, ref));
  } catch {
    failures.push(`index.html references a missing file: ${ref}`);
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`site check passed: scripts parse, ${new Set(refs).size} local references exist`);
