// Runs the server and the client's development server together. Open the link the server prints.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';

const cwd = realpathSync.native('.');
const env = { VTT_PUBLIC_URL: 'http://localhost:5173', ...process.env };
const run = (dir, ...args) => spawn(process.execPath, args, { cwd: `${cwd}/${dir}`, env, stdio: 'inherit' });
const children = [
  run('packages/client', `${cwd}/node_modules/vite/bin/vite.js`),
  run('packages/server', '--disable-warning=ExperimentalWarning', '--watch', 'src/main.ts'),
];
for (const c of children) c.on('exit', (code) => { for (const other of children) other.kill(); process.exit(code ?? 0); });
