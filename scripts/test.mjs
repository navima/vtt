// Vitest loads itself twice, and fails, when Windows reports the working directory
// with a lowercase drive letter (as VS Code does). Run it from the canonical path.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
const cwd = realpathSync.native('.');
const { status } = spawnSync(process.execPath, [`${cwd}/node_modules/vitest/vitest.mjs`, 'run', ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(status ?? 1);
