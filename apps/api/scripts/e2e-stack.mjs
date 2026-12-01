/**
 * Starts a fresh stack for end-to-end tests (Windows, macOS, Linux): resets the database to the demo
 * seed, then runs the API, the worker and the Python finance engine. PYTHON may point at a
 * virtualenv interpreter that has services/analytics/requirements.txt installed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = (file) => spawn(process.execPath, [path.join(root, 'dist', file)], { cwd: root, stdio: 'inherit', env: process.env });

const reset = spawnSync(process.execPath, [path.join(root, 'dist', 'db', 'reset-cli.js')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});
if (reset.status !== 0) process.exit(reset.status ?? 1);

const enginePort = new URL(process.env.FINANCE_ENGINE_URL ?? 'http://127.0.0.1:8100').port || '8100';
const engine = spawn(process.env.PYTHON ?? 'python3', ['-m', 'uvicorn', 'app.main:app', '--port', enginePort, '--log-level', 'warning'], {
  cwd: path.join(root, '..', '..', 'services', 'analytics'),
  stdio: 'inherit',
  env: { ...process.env, LOG_LEVEL: 'WARNING' },
});

const children = [engine, node('worker.js'), node('server.js')];
const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children)
  c.on('exit', (code) => {
    if (code) {
      stop();
      process.exit(code);
    }
  });
