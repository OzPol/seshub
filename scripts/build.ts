import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('dist/', root);
await rm(output, { recursive: true, force: true });
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json'], {
  cwd: fileURLToPath(root),
  stdio: 'inherit'
});
await mkdir(output, { recursive: true });
await Promise.all(['index.html', 'style.css', 'studio.json'].map(name =>
  copyFile(new URL('web/' + name, root), new URL(name, output))
));
