import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../../..');
const startLocalScript = resolve(repoRoot, 'scripts/start-local.mjs');

describe('scripts/start-local.mjs CLI validation', () => {
  it('exits non-zero for invalid or out-of-range PORT/VETO_PORT', () => {
    for (const badPort of ['0', '-1', '70000', 'not-a-port']) {
      const res = spawnSync(process.execPath, [startLocalScript], {
        cwd: repoRoot,
        env: {
          ...process.env,
          PORT: badPort,
          VETO_PORT: badPort,
        },
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
      });
      expect(res.status).not.toBe(0);
    }
  });

  it('exits non-zero immediately without hanging when target port is already occupied', async () => {
    const busy = createServer();
    await new Promise<void>((res, rej) => {
      busy.once('error', rej);
      busy.listen(0, '127.0.0.1', () => res());
    });
    const addr = busy.address();
    if (!addr || typeof addr === 'string') {
      busy.close();
      throw new Error('Failed to bind test socket');
    }

    try {
      const child = spawn(process.execPath, [startLocalScript], {
        cwd: repoRoot,
        env: {
          ...process.env,
          PORT: String(addr.port),
          VETO_PORT: String(addr.port),
          HOSTNAME: '127.0.0.1',
        },
        stdio: 'pipe',
        windowsHide: true,
      });

      const code = await new Promise<number | null>((resolveCode, rejectTimeout) => {
        const timer = setTimeout(
          () => rejectTimeout(new Error('start-local.mjs hung on occupied port')),
          10000
        );
        child.once('exit', (c) => {
          clearTimeout(timer);
          resolveCode(c);
        });
      });
      expect(code).not.toBe(0);
    } finally {
      await new Promise<void>((r) => busy.close(() => r()));
    }
  });
});
