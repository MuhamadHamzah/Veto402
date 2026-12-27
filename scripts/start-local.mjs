#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname as computerName } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Next.js reports how it is used unless this is set. A local copy should talk to Stellar only.
process.env.NEXT_TELEMETRY_DISABLED ??= '1';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const webDir = join(repoRoot, 'apps', 'web');
const buildIdPath = join(webDir, '.next', 'BUILD_ID');
const requiredServerFilesPath = join(webDir, '.next', 'required-server-files.json');
const nextBinPath = join(webDir, 'node_modules', 'next', 'dist', 'bin', 'next');

function resolvePortAndHost() {
  const hasPort = process.env.PORT !== undefined && process.env.PORT !== '';
  const hasVetoPort = process.env.VETO_PORT !== undefined && process.env.VETO_PORT !== '';
  const rawPort = hasPort ? process.env.PORT : hasVetoPort ? process.env.VETO_PORT : '3000';
  const trimmed = String(rawPort).trim();

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid port "${rawPort}": expected integer in range 1..65535`);
  }

  const port = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Out-of-range port "${rawPort}": expected integer in range 1..65535`);
  }

  // Git Bash, Fedora and Docker set HOSTNAME to the name of the computer. Nobody chose that one.
  const rawHost = process.env.HOSTNAME?.trim();
  const hostname = rawHost && rawHost !== computerName() ? rawHost : '127.0.0.1';
  return { port, hostname };
}

function checkPortAvailable(port, hostname) {
  return new Promise((resolveProbe, rejectProbe) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', (err) => {
      rejectProbe(err);
    });
    srv.listen({ port, host: hostname, exclusive: true }, () => {
      srv.close((closeErr) => {
        if (closeErr) rejectProbe(closeErr);
        else resolveProbe();
      });
    });
  });
}

function ensureBuilt() {
  if (existsSync(buildIdPath) && existsSync(requiredServerFilesPath)) {
    return;
  }
  process.stdout.write('[veto402] First start: building the SDK and the web app...\n');
  const res = spawnSync('pnpm --filter @veto402/web... build', {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: true,
    windowsHide: true,
  });
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    throw new Error(`The build failed with exit code ${String(res.status)}`);
  }
}

async function main() {
  const { port, hostname } = resolvePortAndHost();

  try {
    await checkPortAvailable(port, hostname);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'ERR_PORT_IN_USE';
    process.stderr.write(
      `[veto402] ${hostname}:${port} is unavailable (${code}). Set PORT to use another port.\n`
    );
    process.exit(1);
  }

  ensureBuilt();

  if (!existsSync(nextBinPath)) {
    process.stderr.write(`[veto402] Next.js binary not found at ${nextBinPath}. Run pnpm install first.\n`);
    process.exit(1);
  }

  const childEnv = {
    ...process.env,
    PORT: String(port),
    VETO_PORT: String(port),
    HOSTNAME: hostname,
    VETO_WORKSPACE_ROOT: process.env.VETO_WORKSPACE_ROOT || repoRoot,
  };

  process.stdout.write(`[veto402] Starting Veto402 Control Plane at http://${hostname}:${port} (zero-secret local mode)\n`);

  const child = spawn(process.execPath, [nextBinPath, 'start', '-H', hostname, '-p', String(port)], {
    cwd: webDir,
    env: childEnv,
    stdio: 'inherit',
    windowsHide: true,
  });

  let shuttingDown = false;
  let forceTimer;

  const handleSignal = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      child.kill(signal);
    } catch {
      // Child may already have exited
    }
    forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      process.exit(0);
    }, 5000);
    forceTimer.unref();
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));

  child.on('error', (err) => {
    if (forceTimer) clearTimeout(forceTimer);
    process.stderr.write(`[veto402] Failed to start Next.js server: ${err.message}\n`);
    process.exit(1);
  });

  child.on('exit', (code, signal) => {
    if (forceTimer) clearTimeout(forceTimer);
    if (shuttingDown) {
      process.exit(0);
    }
    if (signal) {
      process.exit(0);
    }
    process.exit(code ?? 1);
  });
}

main().catch((err) => {
  process.stderr.write(`[veto402] Startup error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
