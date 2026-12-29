import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function isLocalServerUrl(serverUrl) {
  try {
    const u = new URL(serverUrl);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
  } catch {
    return false;
  }
}

export function findBundledServerEntry(appRootDir) {
  const unpackedRoot = appRootDir.endsWith('app.asar')
    ? appRootDir.replace(/app\.asar$/, 'app.asar.unpacked')
    : null;
  const candidates = [
    ...(unpackedRoot
      ? [
          path.join(unpackedRoot, 'dist-server', 'server.mjs'),
          path.join(unpackedRoot, 'dist-server', 'server.js'),
        ]
      : []),
    path.join(appRootDir, 'dist-server', 'server.mjs'),
    path.join(appRootDir, 'dist-server', 'server.js'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore fs error
    }
  }
  return null;
}

export async function probeServerHealth(serverUrl, timeoutMs = 1200) {
  try {
    const res = await fetch(`${serverUrl.replace(/\/+$/, '')}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensureBackendServerRunning({
  serverUrl,
  appRootDir,
  dataDir,
  execPath = process.execPath,
  env = process.env,
}) {
  const healthy = await probeServerHealth(serverUrl, 1200);
  if (healthy) {
    return { child: null, owned: false };
  }

  if (!isLocalServerUrl(serverUrl)) {
    return { child: null, owned: false };
  }

  const bundledEntry = findBundledServerEntry(appRootDir);
  if (!bundledEntry) {
    return { child: null, owned: false };
  }

  let targetPort = '3000';
  try {
    const parsed = new URL(serverUrl);
    if (parsed.port) targetPort = parsed.port;
  } catch {
    // default 3000
  }

  const child = spawn(execPath, [bundledEntry], {
    cwd: appRootDir,
    env: {
      ...env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: targetPort,
      JARVIS_APP_ROOT: appRootDir,
      JARVIS_DATA_DIR: dataDir || appRootDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout?.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line) console.log(`[embedded-server] ${line}`);
  });
  child.stderr?.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line) console.error(`[embedded-server] ${line}`);
  });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Embedded server exited prematurely with code ${child.exitCode}`);
    }
    if (await probeServerHealth(serverUrl, 1000)) {
      return { child, owned: true };
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  throw new Error(`Embedded server did not become healthy at ${serverUrl} within 15s.`);
}

export function stopEmbeddedServer(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  const forceTimer = setTimeout(() => {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }, 3000);
  forceTimer.unref?.();
}
