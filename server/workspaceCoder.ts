import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-server', '.backups', '.jarvis-trash']);
const BLOCKED_FILE_RE =
  /(^\.env(\.|$)|id_rsa|id_ed25519|\.pem$|\.key$|credentials\.json|secrets\.json)/i;

const MAX_TREE_ENTRIES = 250;
const MAX_MULTI_READ_FILES = 8;
const MAX_FILE_READ_BYTES = 128 * 1024;
const MAX_TOTAL_READ_BYTES = 384 * 1024;
const MAX_SEARCH_HITS = 60;

export type ProjectCheckKind = 'test' | 'lint' | 'build';

const ALLOWED_CHECK_SCRIPTS: ReadonlySet<ProjectCheckKind> = new Set(['test', 'lint', 'build']);

export function resolveProjectFilePath(
  relativeOrAbsPath: string,
  projectRoot: string = process.cwd(),
): { ok: true; resolved: string; relative: string } | { ok: false; error: string } {
  const input = String(relativeOrAbsPath || '').trim();
  if (!input) return { ok: false, error: 'File path is required.' };
  if (input.includes('\0')) return { ok: false, error: 'Invalid null byte in path.' };

  const rootResolved = path.resolve(projectRoot);
  const rootWithSep = rootResolved.endsWith(path.sep) ? rootResolved : rootResolved + path.sep;
  const resolved = path.resolve(rootResolved, input);

  if (resolved !== rootResolved && !resolved.startsWith(rootWithSep)) {
    return { ok: false, error: 'Path escapes project workspace root.' };
  }

  const rel = path.relative(rootResolved, resolved);
  const parts = rel.split(path.sep).filter(Boolean);
  if (parts.some((p) => p === '.git' || p === 'node_modules')) {
    return { ok: false, error: 'Access to .git or node_modules is blocked.' };
  }
  if (BLOCKED_FILE_RE.test(path.basename(resolved))) {
    return { ok: false, error: 'Access to sensitive secret or .env files is blocked.' };
  }

  return { ok: true, resolved, relative: rel || '.' };
}

export function inspectProjectTree(
  options?: { maxDepth?: number; projectRoot?: string },
): { root: string; entries: Array<{ path: string; type: 'dir' | 'file'; sizeBytes?: number }>; truncated: boolean } {
  const root = path.resolve(options?.projectRoot || process.cwd());
  const maxDepth = Math.max(1, Math.min(5, Number(options?.maxDepth ?? 3)));
  const entries: Array<{ path: string; type: 'dir' | 'file'; sizeBytes?: number }> = [];
  let truncated = false;

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || entries.length >= MAX_TREE_ENTRIES) {
      if (entries.length >= MAX_TREE_ENTRIES) truncated = true;
      return;
    }
    let list: fs.Dirent[] = [];
    try {
      list = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of list) {
      if (entries.length >= MAX_TREE_ENTRIES) {
        truncated = true;
        break;
      }
      if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
      if (BLOCKED_FILE_RE.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        entries.push({ path: rel, type: 'dir' });
        walk(full, depth + 1);
      } else {
        try {
          const st = fs.statSync(full);
          entries.push({ path: rel, type: 'file', sizeBytes: st.size });
        } catch {
          entries.push({ path: rel, type: 'file' });
        }
      }
    }
  };

  walk(root, 0);
  return { root, entries, truncated };
}

export function readProjectFiles(
  paths: string[],
  projectRoot: string = process.cwd(),
): { files: Array<{ path: string; content?: string; error?: string; sizeBytes?: number }> } {
  const limited = (Array.isArray(paths) ? paths : []).slice(0, MAX_MULTI_READ_FILES);
  const out: Array<{ path: string; content?: string; error?: string; sizeBytes?: number }> = [];
  let totalRead = 0;

  for (const p of limited) {
    const check = resolveProjectFilePath(p, projectRoot);
    if (!check.ok) {
      out.push({ path: String(p), error: check.error });
      continue;
    }
    try {
      const st = fs.statSync(check.resolved);
      if (st.isDirectory()) {
        out.push({ path: check.relative, error: 'Path is a directory.' });
        continue;
      }
      if (st.size > MAX_FILE_READ_BYTES || totalRead + st.size > MAX_TOTAL_READ_BYTES) {
        out.push({ path: check.relative, error: 'File exceeds safe read budget.' });
        continue;
      }
      const content = fs.readFileSync(check.resolved, 'utf8');
      totalRead += st.size;
      out.push({ path: check.relative.replace(/\\/g, '/'), content, sizeBytes: st.size });
    } catch (err) {
      out.push({ path: check.relative, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return { files: out };
}

export function searchProjectCode(
  query: string,
  options?: { projectRoot?: string; caseSensitive?: boolean; maxHits?: number },
): { query: string; hits: Array<{ path: string; line: number; text: string }> } {
  const q = String(query || '').trim();
  if (!q) return { query: '', hits: [] };

  const root = path.resolve(options?.projectRoot || process.cwd());
  const caseSensitive = Boolean(options?.caseSensitive);
  const needle = caseSensitive ? q : q.toLowerCase();
  const maxHits = Math.max(1, Math.min(MAX_SEARCH_HITS, Number(options?.maxHits ?? 40)));
  const hits: Array<{ path: string; line: number; text: string }> = [];
  const textExt = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.css', '.html']);

  const walk = (dir: string) => {
    if (hits.length >= maxHits) return;
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (hits.length >= maxHits) break;
      if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
      if (BLOCKED_FILE_RE.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!textExt.has(path.extname(ent.name).toLowerCase())) continue;
      try {
        const st = fs.statSync(full);
        if (st.size > 256 * 1024) continue;
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const hay = caseSensitive ? line : line.toLowerCase();
          if (hay.includes(needle)) {
            hits.push({
              path: path.relative(root, full).replace(/\\/g, '/'),
              line: i + 1,
              text: line.trim().slice(0, 180),
            });
            if (hits.length >= maxHits) break;
          }
        }
      } catch {
        // skip unreadable file
      }
    }
  };

  walk(root);
  return { query: q, hits };
}

export function editProjectFileWithBackup(
  input: { filePath: string; content: string; approved?: boolean },
  projectRoot: string = process.cwd(),
): {
  ok: boolean;
  requiresApproval?: boolean;
  safetyReason?: string;
  path?: string;
  backupPath?: string | null;
  error?: string;
} {
  if (input.approved !== true) {
    return {
      ok: false,
      requiresApproval: true,
      safetyReason: 'Modifying project source files requires explicit user approval.',
    };
  }

  const check = resolveProjectFilePath(input.filePath, projectRoot);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const newContent = String(input.content ?? '');
  if (Buffer.byteLength(newContent, 'utf8') > 512 * 1024) {
    return { ok: false, error: 'Edited file content exceeds 512 KB limit.' };
  }

  try {
    let backupPath: string | null = null;
    if (fs.existsSync(check.resolved)) {
      const backupDir = path.join(path.resolve(projectRoot), '.backups', 'coder');
      fs.mkdirSync(backupDir, { recursive: true });
      const safeName = check.relative.replace(/[\\/]/g, '__');
      backupPath = path.join(backupDir, `${Date.now()}_${safeName}`);
      fs.copyFileSync(check.resolved, backupPath);
    }
    fs.mkdirSync(path.dirname(check.resolved), { recursive: true });
    fs.writeFileSync(check.resolved, newContent, 'utf8');
    return {
      ok: true,
      path: check.relative.replace(/\\/g, '/'),
      backupPath,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function runProjectCheck(
  kind: ProjectCheckKind,
  projectRoot: string = process.cwd(),
): Promise<{
  ok: boolean;
  kind: ProjectCheckKind;
  durationMs: number;
  stdout: string;
  stderr: string;
  error?: string;
}> {
  if (!ALLOWED_CHECK_SCRIPTS.has(kind)) {
    return {
      ok: false,
      kind,
      durationMs: 0,
      stdout: '',
      stderr: '',
      error: `Script "${String(kind)}" is not in the allowlist (test, lint, build).`,
    };
  }

  const t0 = Date.now();
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const args = kind === 'test' ? ['test'] : ['run', kind];

  try {
    const { stdout, stderr } = await execFileAsync(npmCmd, args, {
      cwd: path.resolve(projectRoot),
      timeout: 60000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return {
      ok: true,
      kind,
      durationMs: Date.now() - t0,
      stdout: stdout.slice(-4000),
      stderr: stderr.slice(-2000),
    };
  } catch (err) {
    const e = err as Error & { stdout?: string; stderr?: string };
    return {
      ok: false,
      kind,
      durationMs: Date.now() - t0,
      stdout: String(e.stdout || '').slice(-4000),
      stderr: String(e.stderr || e.message || '').slice(-3000),
      error: e.message,
    };
  }
}
