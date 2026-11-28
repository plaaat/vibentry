import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const DEV_URL = 'http://127.0.0.1:5173/';

function waitForUrl(url, timeoutMs = 30000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
          return;
        }
        retry();
      });
      req.on('error', retry);
      req.setTimeout(1500, () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error(`Timed out waiting for Vite dev server at ${url}`));
        return;
      }
      setTimeout(attempt, 250);
    };

    attempt();
  });
}

async function main() {
  execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'build-electron.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  const viteJs = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteProc = spawn(
    process.execPath,
    [viteJs, '--host', '127.0.0.1', '--port', '5173', '--strictPort'],
    {
      cwd: rootDir,
      stdio: 'inherit',
    }
  );

  let electronProc = null;

  const cleanup = () => {
    if (electronProc && !electronProc.killed) {
      electronProc.kill('SIGTERM');
    }
    if (!viteProc.killed) {
      viteProc.kill('SIGTERM');
    }
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  viteProc.once('exit', (code) => {
    if (!electronProc) {
      console.error(`Vite exited early with code ${code}`);
      process.exit(code ?? 1);
    }
  });

  try {
    await waitForUrl(DEV_URL, 30000);
    const require = createRequire(import.meta.url);
    const electronBin = require('electron');

    electronProc = spawn(electronBin, ['.'], {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        VITE_DEV_SERVER_URL: DEV_URL,
      },
    });

    electronProc.once('exit', (code) => {
      if (!viteProc.killed) {
        viteProc.kill('SIGTERM');
      }
      process.exit(code ?? 0);
    });
  } catch (err) {
    cleanup();
    console.error(err);
    process.exit(1);
  }
}

main();
