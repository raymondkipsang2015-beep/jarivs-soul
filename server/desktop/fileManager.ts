import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type FileManagerOperation =
  | 'list_directory'
  | 'find_files'
  | 'read_text_file'
  | 'get_file_info'
  | 'create_folder'
  | 'write_file'
  | 'copy_path'
  | 'move_path'
  | 'delete_path';

export interface FileEntryMeta {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAt: string;
}

export interface FileManagerResult {
  ok: boolean;
  operation: FileManagerOperation;
  requiresApproval?: boolean;
  safetyReason?: string;
  data?: unknown;
  error?: string;
}

const BLOCKED_NAME_RE =
  /(^\.env(\.|$)|id_rsa|id_ed25519|\.pem$|\.key$|\.pfx$|credentials\.json|secrets\.json|cookies\.sqlite|login data)/i;

const BLOCKED_SYSTEM_PATH_RE =
  /(^|[\\/])(windows|system32|syswow64|program files|program files \(x86\)|programdata|recovery|boot|\.ssh|\.gnupg|\.aws|\.azure)([\\/]|$)/i;

const MAX_READ_BYTES = 256 * 1024;
const MAX_WRITE_BYTES = 512 * 1024;
const MAX_FIND_RESULTS = 100;

export function getDefaultSafeFileRoots(): string[] {
  const home = os.homedir();
  const candidates = [
    process.cwd(),
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
    path.join(home, 'Pictures'),
    path.join(home, 'Music'),
    path.join(home, 'Videos'),
  ];
  const unique = new Set<string>();
  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    unique.add(resolved);
  }
  return Array.from(unique);
}

export function resolveSafeUserPath(
  rawPath: string,
  allowedRoots: string[] = getDefaultSafeFileRoots(),
): { ok: true; resolved: string; root: string } | { ok: false; error: string } {
  const input = String(rawPath || '').trim();
  if (!input) return { ok: false, error: 'File path is required.' };
  if (input.includes('\0')) return { ok: false, error: 'Invalid null byte in path.' };

  // Resolve relative paths against cwd
  const resolved = path.resolve(input);
  const basename = path.basename(resolved);

  if (BLOCKED_NAME_RE.test(basename)) {
    return {
      ok: false,
      error: `Access to sensitive credential/secret file "${basename}" is blocked.`,
    };
  }
  if (BLOCKED_SYSTEM_PATH_RE.test(resolved)) {
    return {
      ok: false,
      error: `Access to protected OS/system directory is blocked: "${resolved}".`,
    };
  }

  for (const root of allowedRoots) {
    const normRoot = path.resolve(root);
    const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
    if (resolved === normRoot || resolved.startsWith(rootWithSep)) {
      return { ok: true, resolved, root: normRoot };
    }
  }

  return {
    ok: false,
    error: `Path is outside allowed user folders (workspace, Desktop, Documents, Downloads, Pictures, Music, Videos).`,
  };
}

function isMutatingOp(op: FileManagerOperation): boolean {
  return (
    op === 'create_folder' ||
    op === 'write_file' ||
    op === 'copy_path' ||
    op === 'move_path' ||
    op === 'delete_path'
  );
}

export function executeFileManagerOperation(
  input: {
    operation: FileManagerOperation;
    targetPath?: string;
    destinationPath?: string;
    query?: string;
    content?: string;
    approved?: boolean;
    maxDepth?: number;
  },
  options?: { allowedRoots?: string[] },
): FileManagerResult {
  const op = input.operation;
  const roots = options?.allowedRoots || getDefaultSafeFileRoots();

  if (isMutatingOp(op) && input.approved !== true) {
    const labelMap: Record<string, string> = {
      create_folder: 'Creating a folder',
      write_file: 'Writing or overwriting a file',
      copy_path: 'Copying a file or folder',
      move_path: 'Moving or renaming a file or folder',
      delete_path: 'Deleting a file or folder (moves to .jarvis-trash)',
    };
    return {
      ok: false,
      operation: op,
      requiresApproval: true,
      safetyReason: `${labelMap[op] || 'Modifying files'} requires explicit user approval.`,
    };
  }

  const targetCheck = resolveSafeUserPath(input.targetPath || '', roots);
  if (!targetCheck.ok) {
    return { ok: false, operation: op, error: targetCheck.error };
  }
  const target = targetCheck.resolved;

  try {
    switch (op) {
      case 'get_file_info': {
        const st = fs.statSync(target);
        const info: FileEntryMeta = {
          name: path.basename(target),
          path: target,
          isDirectory: st.isDirectory(),
          sizeBytes: st.size,
          modifiedAt: st.mtime.toISOString(),
        };
        return { ok: true, operation: op, data: info };
      }

      case 'list_directory': {
        const entries = fs.readdirSync(target, { withFileTypes: true }).slice(0, 200);
        const out: FileEntryMeta[] = [];
        for (const ent of entries) {
          if (BLOCKED_NAME_RE.test(ent.name)) continue;
          const full = path.join(target, ent.name);
          try {
            const st = fs.statSync(full);
            out.push({
              name: ent.name,
              path: full,
              isDirectory: ent.isDirectory(),
              sizeBytes: st.isDirectory() ? 0 : st.size,
              modifiedAt: st.mtime.toISOString(),
            });
          } catch {
            // skip unreadable entry
          }
        }
        return { ok: true, operation: op, data: { directory: target, entries: out } };
      }

      case 'find_files': {
        const q = String(input.query || '').trim().toLowerCase();
        if (!q) return { ok: false, operation: op, error: 'query is required for find_files.' };
        const maxDepth = Math.max(1, Math.min(6, Number(input.maxDepth ?? 4)));
        const matches: FileEntryMeta[] = [];
        const skipDirs = new Set(['node_modules', '.git', 'dist', 'dist-server']);

        const walk = (dir: string, depth: number) => {
          if (depth > maxDepth || matches.length >= MAX_FIND_RESULTS) return;
          let ents: fs.Dirent[] = [];
          try {
            ents = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const ent of ents) {
            if (matches.length >= MAX_FIND_RESULTS) break;
            if (BLOCKED_NAME_RE.test(ent.name)) continue;
            if (ent.isDirectory() && skipDirs.has(ent.name)) continue;
            const full = path.join(dir, ent.name);
            if (ent.name.toLowerCase().includes(q)) {
              try {
                const st = fs.statSync(full);
                matches.push({
                  name: ent.name,
                  path: full,
                  isDirectory: ent.isDirectory(),
                  sizeBytes: st.isDirectory() ? 0 : st.size,
                  modifiedAt: st.mtime.toISOString(),
                });
              } catch {
                // skip
              }
            }
            if (ent.isDirectory()) walk(full, depth + 1);
          }
        };

        walk(target, 0);
        return { ok: true, operation: op, data: { root: target, query: q, matches } };
      }

      case 'read_text_file': {
        const st = fs.statSync(target);
        if (st.isDirectory()) return { ok: false, operation: op, error: 'Path is a directory, not a file.' };
        if (st.size > MAX_READ_BYTES) {
          return {
            ok: false,
            operation: op,
            error: `File exceeds ${MAX_READ_BYTES / 1024} KB safe read limit.`,
          };
        }
        const content = fs.readFileSync(target, 'utf8');
        return { ok: true, operation: op, data: { path: target, sizeBytes: st.size, content } };
      }

      case 'create_folder': {
        fs.mkdirSync(target, { recursive: true });
        return { ok: true, operation: op, data: { created: target } };
      }

      case 'write_file': {
        const content = String(input.content ?? '');
        if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
          return {
            ok: false,
            operation: op,
            error: `Content exceeds ${MAX_WRITE_BYTES / 1024} KB safe write limit.`,
          };
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
        return {
          ok: true,
          operation: op,
          data: { path: target, bytesWritten: Buffer.byteLength(content, 'utf8') },
        };
      }

      case 'copy_path': {
        const dstCheck = resolveSafeUserPath(input.destinationPath || '', roots);
        if (!dstCheck.ok) return { ok: false, operation: op, error: dstCheck.error };
        fs.mkdirSync(path.dirname(dstCheck.resolved), { recursive: true });
        fs.cpSync(target, dstCheck.resolved, { recursive: true });
        return { ok: true, operation: op, data: { from: target, to: dstCheck.resolved } };
      }

      case 'move_path': {
        const dstCheck = resolveSafeUserPath(input.destinationPath || '', roots);
        if (!dstCheck.ok) return { ok: false, operation: op, error: dstCheck.error };
        fs.mkdirSync(path.dirname(dstCheck.resolved), { recursive: true });
        fs.renameSync(target, dstCheck.resolved);
        return { ok: true, operation: op, data: { from: target, to: dstCheck.resolved } };
      }

      case 'delete_path': {
        // Safe recoverable delete: move inside .jarvis-trash under the matched root
        const trashDir = path.join(targetCheck.root, '.jarvis-trash');
        fs.mkdirSync(trashDir, { recursive: true });
        const trashTarget = path.join(trashDir, `${Date.now()}_${path.basename(target)}`);
        fs.renameSync(target, trashTarget);
        return {
          ok: true,
          operation: op,
          data: { movedToTrash: trashTarget, originalPath: target },
        };
      }

      default:
        return { ok: false, operation: op, error: `Unsupported file operation: ${String(op)}` };
    }
  } catch (err) {
    return {
      ok: false,
      operation: op,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
