import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = join('src', 'server', 'db', 'migrations');
const dest = join('dist', 'server', 'db', 'migrations');
mkdirSync(dest, { recursive: true });
for (const file of readdirSync(src)) {
  if (file.endsWith('.js')) cpSync(join(src, file), join(dest, file));
}
console.log('migrations copied to dist');
