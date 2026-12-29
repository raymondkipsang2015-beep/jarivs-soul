import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  classifyTaskComplexity,
  selectGeminiModelForComplexity,
} from '../server/aiProviderRouter';
import {
  executeFileManagerOperation,
  resolveSafeUserPath,
} from '../server/desktop/fileManager';
import {
  classifyDesktopFailure,
  runUltronRecovery,
} from '../server/desktop/ultronRecovery';
import {
  editProjectFileWithBackup,
  inspectProjectTree,
  readProjectFiles,
  resolveProjectFilePath,
  runProjectCheck,
  searchProjectCode,
} from '../server/workspaceCoder';

describe('AI brain complexity routing', () => {
  it('classifies light, standard, reasoning, and coding prompts', () => {
    expect(classifyTaskComplexity('hi')).toBe('light');
    expect(classifyTaskComplexity('open notepad and type hello world')).toBe('standard');
    expect(
      classifyTaskComplexity('Explain the root cause and compare trade-offs of two caching strategies'),
    ).toBe('reasoning');
    expect(
      classifyTaskComplexity('Refactor the TypeScript API handler and fix the failing unit test'),
    ).toBe('coding');
  });

  it('selects appropriate Gemini model tier while respecting explicit non-default overrides', () => {
    expect(selectGeminiModelForComplexity('light', 'gemini-4-hydrogen')).toBe(
      'gemini-3.1-flash-lite',
    );
    expect(selectGeminiModelForComplexity('coding', 'gemini-4-hydrogen')).toBe(
      'gemini-4-hydrogen',
    );
    expect(selectGeminiModelForComplexity('light', 'custom-gemini-model')).toBe(
      'custom-gemini-model',
    );
  });
});

describe('Safe file manager', () => {
  let tmpRoot = '';

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fm-test-'));
  });

  afterEach(() => {
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('blocks path traversal, secret files, and OS system folders', () => {
    expect(resolveSafeUserPath('/etc/passwd', [tmpRoot]).ok).toBe(false);
    expect(resolveSafeUserPath(path.join(tmpRoot, '.env'), [tmpRoot]).ok).toBe(false);
    expect(resolveSafeUserPath(path.join(tmpRoot, 'id_rsa'), [tmpRoot]).ok).toBe(false);
    expect(resolveSafeUserPath('C:\\Windows\\System32\\cmd.exe', [tmpRoot]).ok).toBe(false);
    expect(resolveSafeUserPath(path.join(tmpRoot, '..', 'escape.txt'), [tmpRoot]).ok).toBe(false);
  });

  it('requires explicit approval for mutating operations', () => {
    const target = path.join(tmpRoot, 'note.txt');
    for (const op of ['create_folder', 'write_file', 'copy_path', 'move_path', 'delete_path'] as const) {
      const res = executeFileManagerOperation(
        { operation: op, targetPath: target, content: 'hi', approved: false },
        { allowedRoots: [tmpRoot] },
      );
      expect(res.ok).toBe(false);
      expect(res.requiresApproval).toBe(true);
    }
  });

  it('creates, writes, reads, finds, copies, moves, and safely trashes files when approved', () => {
    const folder = path.join(tmpRoot, 'docs');
    expect(
      executeFileManagerOperation(
        { operation: 'create_folder', targetPath: folder, approved: true },
        { allowedRoots: [tmpRoot] },
      ).ok,
    ).toBe(true);

    const fileA = path.join(folder, 'report-alpha.txt');
    expect(
      executeFileManagerOperation(
        { operation: 'write_file', targetPath: fileA, content: 'Kenya facts', approved: true },
        { allowedRoots: [tmpRoot] },
      ).ok,
    ).toBe(true);

    const readRes = executeFileManagerOperation(
      { operation: 'read_text_file', targetPath: fileA },
      { allowedRoots: [tmpRoot] },
    );
    expect(readRes.ok).toBe(true);
    expect((readRes.data as { content: string }).content).toBe('Kenya facts');

    const findRes = executeFileManagerOperation(
      { operation: 'find_files', targetPath: tmpRoot, query: 'alpha' },
      { allowedRoots: [tmpRoot] },
    );
    expect(findRes.ok).toBe(true);
    expect((findRes.data as { matches: unknown[] }).matches.length).toBe(1);

    const fileB = path.join(folder, 'report-beta.txt');
    expect(
      executeFileManagerOperation(
        { operation: 'copy_path', targetPath: fileA, destinationPath: fileB, approved: true },
        { allowedRoots: [tmpRoot] },
      ).ok,
    ).toBe(true);

    const fileC = path.join(folder, 'report-gamma.txt');
    expect(
      executeFileManagerOperation(
        { operation: 'move_path', targetPath: fileB, destinationPath: fileC, approved: true },
        { allowedRoots: [tmpRoot] },
      ).ok,
    ).toBe(true);

    const delRes = executeFileManagerOperation(
      { operation: 'delete_path', targetPath: fileC, approved: true },
      { allowedRoots: [tmpRoot] },
    );
    expect(delRes.ok).toBe(true);
    const trashPath = (delRes.data as { movedToTrash: string }).movedToTrash;
    expect(fs.existsSync(fileC)).toBe(false);
    expect(fs.existsSync(trashPath)).toBe(true);
    expect(trashPath.includes('.jarvis-trash')).toBe(true);
  });
});

describe('Workspace coder tools', () => {
  let tmpProj = '';

  beforeEach(() => {
    tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-coder-test-'));
    fs.mkdirSync(path.join(tmpProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpProj, 'src', 'hello.ts'), 'export const greet = () => "hi";\n', 'utf8');
    fs.writeFileSync(path.join(tmpProj, '.env'), 'SECRET=nope\n', 'utf8');
  });

  afterEach(() => {
    if (tmpProj && fs.existsSync(tmpProj)) {
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });

  it('blocks workspace escapes, .git, node_modules, and .env files', () => {
    expect(resolveProjectFilePath('../outside.ts', tmpProj).ok).toBe(false);
    expect(resolveProjectFilePath('.env', tmpProj).ok).toBe(false);
    expect(resolveProjectFilePath('.git/config', tmpProj).ok).toBe(false);
    expect(resolveProjectFilePath('node_modules/pkg/index.js', tmpProj).ok).toBe(false);
  });

  it('inspects tree, reads files, and searches code while hiding .env', () => {
    const tree = inspectProjectTree({ projectRoot: tmpProj, maxDepth: 3 });
    expect(tree.entries.some((e) => e.path === 'src/hello.ts')).toBe(true);
    expect(tree.entries.some((e) => e.path === '.env')).toBe(false);

    const read = readProjectFiles(['src/hello.ts', '.env'], tmpProj);
    expect(read.files[0].content).toContain('greet');
    expect(read.files[1].error).toBeTruthy();

    const search = searchProjectCode('greet', { projectRoot: tmpProj });
    expect(search.hits.length).toBe(1);
    expect(search.hits[0].path).toBe('src/hello.ts');
  });

  it('gates edits behind approval and saves a backup before overwriting', () => {
    const denied = editProjectFileWithBackup(
      { filePath: 'src/hello.ts', content: 'updated', approved: false },
      tmpProj,
    );
    expect(denied.ok).toBe(false);
    expect(denied.requiresApproval).toBe(true);

    const allowed = editProjectFileWithBackup(
      { filePath: 'src/hello.ts', content: 'export const greet = () => "hello";\n', approved: true },
      tmpProj,
    );
    expect(allowed.ok).toBe(true);
    expect(allowed.backupPath && fs.existsSync(allowed.backupPath)).toBe(true);
    expect(fs.readFileSync(path.join(tmpProj, 'src', 'hello.ts'), 'utf8')).toContain('hello');
  });

  it('rejects non-allowlisted check scripts', async () => {
    const res = await runProjectCheck('deploy' as never, tmpProj);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('allowlist');
  });
});

describe('Ultron failure classification and safe dialog recovery', () => {
  it('classifies AI provider rate-limit and quota errors as network_or_timeout', () => {
    expect(classifyDesktopFailure('HTTP 429 quota exceeded from provider')).toBe('network_or_timeout');
    expect(classifyDesktopFailure('AI provider rate limit hit')).toBe('network_or_timeout');
  });

  it('refuses to auto-dismiss security dialogs such as UAC or SmartScreen', async () => {
    let reObserved = false;
    const result = await runUltronRecovery({
      stepId: 'step_uac',
      attempt: 1,
      maxAttempts: 2,
      failureKind: 'unexpected_popup_dialog',
      errorMessage: 'Unexpected security dialog',
      isSecurityDialog: true,
      reObserve: async () => {
        reObserved = true;
        return null;
      },
    });
    expect(result.recovered).toBe(false);
    expect(result.strategyApplied.toLowerCase()).toContain('refused');
    expect(reObserved).toBe(false);
  });

  it('refuses to auto-retry when attempt exceeds maxAttempts', async () => {
    const result = await runUltronRecovery({
      stepId: 'step_cap',
      attempt: 3,
      maxAttempts: 2,
      failureKind: 'unexpected_popup_dialog',
      errorMessage: 'Modal still blocking',
      reObserve: async () => null,
    });
    expect(result.recovered).toBe(false);
    expect(result.diagnosis).toContain('Exceeded');
  });
});
