import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  detectWindowsFileDialog,
  driveWindowsFileDialog,
  formatWindowsMultiFileSelection,
  matchesAcceptFilter,
  validateUploadFiles,
  verifySavedFileOnDisk,
} from '../server/desktop/filePickerAndUpload';
import { classifyResponsiveness } from '../server/desktop/freezeRecovery';
import {
  buildAutonomousPlan,
  executeModularTool,
  executeWithAutonomousRecovery,
  listModularTools,
} from '../server/desktop/modularToolHub';
import {
  appendRecoveryEvent,
  checkpointStepFinish,
  checkpointStepStart,
  checkpointTaskStart,
  getRecoveryStatus,
  markCleanShutdown,
  reconcileInterruptedTasksOnBoot,
  shouldSkipDuplicateStep,
} from '../server/desktop/restartRecovery';
import {
  analyzeUnfamiliarUi,
  resolveGroundedControl,
} from '../server/desktop/unfamiliarUiAnalyzer';
import type { UiElementNode, WindowInfo } from '../shared/desktopTypes';

function makeWindow(overrides: Partial<WindowInfo>): WindowInfo {
  return {
    handle: overrides.handle || 'hwnd_1',
    title: overrides.title || 'Untitled',
    processName: overrides.processName || 'app.exe',
    pid: overrides.pid ?? 1000,
    isForeground: overrides.isForeground ?? true,
    isResponding: overrides.isResponding ?? true,
    isMinimized: overrides.isMinimized ?? false,
    isMaximized: overrides.isMaximized ?? false,
    bounds: overrides.bounds || { x: 0, y: 0, width: 1280, height: 720 },
    ...(overrides.className !== undefined ? { className: overrides.className } : {}),
  };
}

function makeEl(overrides: Partial<UiElementNode>): UiElementNode {
  return {
    id: overrides.id || 'el_1',
    label: overrides.label || 'Button',
    type: overrides.type || 'button',
    source: overrides.source || 'uia',
    confidence: overrides.confidence ?? 0.95,
    bounds: overrides.bounds || { x: 100, y: 100, width: 120, height: 32 },
    enabled: overrides.enabled ?? true,
    focused: overrides.focused ?? false,
  };
}

describe('Advanced File Picker, Upload & Verification', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-filepicker-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('matches accept filters by extension, wildcard MIME, and exact MIME', () => {
    expect(matchesAcceptFilter('report.pdf', '.pdf,.docx')).toBe(true);
    expect(matchesAcceptFilter('photo.PNG', 'image/*')).toBe(true);
    expect(matchesAcceptFilter('data.csv', 'text/csv')).toBe(true);
    expect(matchesAcceptFilter('script.exe', 'image/*,.pdf')).toBe(false);
    expect(matchesAcceptFilter('anything.bin', '*/*')).toBe(true);
  });

  it('validates real files, rejects missing/wrong-type files, and blocks secret files', () => {
    const goodPdf = path.join(tmpDir, 'invoice.pdf');
    const badTxt = path.join(tmpDir, 'notes.txt');
    const envFile = path.join(tmpDir, '.env');
    const pemFile = path.join(tmpDir, 'private.pem');
    fs.writeFileSync(goodPdf, '%PDF-1.4 test invoice');
    fs.writeFileSync(badTxt, 'plain text');
    fs.writeFileSync(envFile, 'SECRET=123');
    fs.writeFileSync(pemFile, '-----BEGIN PRIVATE KEY-----');

    const okRes = validateUploadFiles([goodPdf], { accept: '.pdf' });
    expect(okRes.ok).toBe(true);
    expect(okRes.validPaths.length).toBe(1);
    expect(okRes.rejected.length).toBe(0);

    const mixedRes = validateUploadFiles(
      [goodPdf, badTxt, envFile, pemFile, path.join(tmpDir, 'missing.pdf')],
      { accept: '.pdf' },
    );
    expect(mixedRes.ok).toBe(false);
    expect(mixedRes.validPaths.length).toBe(1);
    expect(mixedRes.rejected.length).toBe(4);
    expect(mixedRes.rejected.some((r) => /secret|credential/i.test(r.reason))).toBe(true);
    expect(mixedRes.rejected.some((r) => /not accepted/i.test(r.reason))).toBe(true);
    expect(mixedRes.rejected.some((r) => /does not exist/i.test(r.reason))).toBe(true);
  });

  it('formats Windows single and multi-file dialog selections correctly', () => {
    const a = path.join(tmpDir, 'a.png');
    const b = path.join(tmpDir, 'b.png');
    expect(formatWindowsMultiFileSelection([a])).toBe(`"${path.resolve(a)}"`);
    expect(formatWindowsMultiFileSelection([a, b])).toBe('"a.png" "b.png"');

    const otherDir = path.join(tmpDir, 'sub');
    fs.mkdirSync(otherDir);
    const c = path.join(otherDir, 'c.png');
    expect(formatWindowsMultiFileSelection([a, c])).toBe(
      `"${path.resolve(a)}" "${path.resolve(c)}"`,
    );
  });

  it('detects Open, Save As, Browse for Folder dialogs and error banners', () => {
    const openDialog = detectWindowsFileDialog(
      makeWindow({ title: 'Open' }),
      [
        makeEl({ id: '1', label: 'Address: C:\\Users', type: 'toolbar', bounds: { x: 80, y: 40, width: 500, height: 28 } }),
        makeEl({ id: '2', label: 'File name:', type: 'edit', bounds: { x: 180, y: 500, width: 400, height: 24 } }),
        makeEl({ id: '3', label: 'Documents (*.pdf;*.docx)', type: 'combobox' }),
        makeEl({ id: '4', label: 'Open', type: 'button' }),
        makeEl({ id: '5', label: 'Cancel', type: 'button' }),
        makeEl({ id: '6', label: 'Invalid file type selected', type: 'text' }),
      ],
    );
    expect(openDialog.isDialog).toBe(true);
    expect(openDialog.kind).toBe('open');
    expect(openDialog.allowsMultiple).toBe(true);
    expect(openDialog.fileNameInput).toBeTruthy();
    expect(openDialog.addressBar).toBeTruthy();
    expect(openDialog.confirmButton).toBeTruthy();
    expect(openDialog.fileTypeFilter).toContain('*.pdf');
    expect(openDialog.errorBannerText).toBe('Invalid file type selected');

    const saveDialog = detectWindowsFileDialog(makeWindow({ title: 'Save As' }), [
      makeEl({ label: 'File name:', type: 'edit' }),
      makeEl({ label: 'Save', type: 'button' }),
      makeEl({ label: 'Cancel', type: 'button' }),
    ]);
    expect(saveDialog.isDialog).toBe(true);
    expect(saveDialog.kind).toBe('save');
    expect(saveDialog.allowsMultiple).toBe(false);

    const folderDialog = detectWindowsFileDialog(makeWindow({ title: 'Browse For Folder' }), [
      makeEl({ label: 'Select Folder', type: 'button' }),
      makeEl({ label: 'Cancel', type: 'button' }),
    ]);
    expect(folderDialog.isDialog).toBe(true);
    expect(folderDialog.kind).toBe('browse_folder');
  });

  it('verifies saved files on disk with size and content markers', () => {
    const target = path.join(tmpDir, 'report.md');
    fs.writeFileSync(target, '# Quarterly Summary\nVERIFIED_OK\n');
    const ok = verifySavedFileOnDisk(target, { minBytes: 10, expectedSubstring: 'VERIFIED_OK' });
    expect(ok.ok).toBe(true);
    expect(ok.exists).toBe(true);
    expect(ok.sizeBytes).toBeGreaterThanOrEqual(10);

    const badMarker = verifySavedFileOnDisk(target, { expectedSubstring: 'MISSING_MARKER' });
    expect(badMarker.ok).toBe(false);
    expect(badMarker.exists).toBe(true);

    const missing = verifySavedFileOnDisk(path.join(tmpDir, 'nope.md'));
    expect(missing.ok).toBe(false);
    expect(missing.exists).toBe(false);
  });
});

describe('Restart Recovery Journal & Idempotency', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-recovery-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reconciles interrupted tasks conservatively and prevents duplicate steps', () => {
    reconcileInterruptedTasksOnBoot(tmpDir);
    checkpointTaskStart(tmpDir, {
      taskId: 'task_42',
      goal: 'Upload quarterly PDF report',
      conversationSummary: 'User requested invoice upload',
    });
    checkpointStepStart(tmpDir, 'task_42', {
      stepId: 's1',
      idempotencyKey: 'validate_pdf',
      description: 'Validate PDF file',
    });
    checkpointStepFinish(tmpDir, 'task_42', 's1', 'completed', 'Valid 1.2 MB PDF');
    checkpointStepStart(tmpDir, 'task_42', {
      stepId: 's2',
      idempotencyKey: 'click_upload_submit',
      description: 'Submit upload form',
    });

    // Simulate crash / Windows restart without calling markCleanShutdown
    const boot = reconcileInterruptedTasksOnBoot(tmpDir);
    expect(boot.uncleanPreviousShutdown).toBe(true);
    expect(boot.interruptedTaskIds).toEqual(['task_42']);
    expect(boot.unknownStepCount).toBe(1);

    const status = getRecoveryStatus(tmpDir);
    expect(status.interruptedTasks.length).toBe(1);
    const recovered = status.interruptedTasks[0];
    expect(recovered.status).toBe('interrupted_needs_review');
    expect(recovered.safeToResume).toBe(false);
    expect(recovered.steps.find((s) => s.stepId === 's1')?.status).toBe('completed');
    expect(recovered.steps.find((s) => s.stepId === 's2')?.status).toBe('outcome_unknown');

    // Idempotency guard blocks both completed and outcome_unknown actions
    expect(shouldSkipDuplicateStep(tmpDir, 'task_42', 'validate_pdf').skip).toBe(true);
    expect(shouldSkipDuplicateStep(tmpDir, 'task_42', 'click_upload_submit').skip).toBe(true);
    expect(shouldSkipDuplicateStep(tmpDir, 'task_42', 'new_step').skip).toBe(false);

    appendRecoveryEvent(tmpDir, {
      level: 'warn',
      category: 'renderer',
      message: 'Simulated renderer stall event',
    });
    expect(getRecoveryStatus(tmpDir).state.events.some((e) => e.category === 'renderer')).toBe(true);

    markCleanShutdown(tmpDir);
    expect(getRecoveryStatus(tmpDir).state.lastShutdownClean).toBe(true);
  });
});

describe('Unfamiliar Application UI Understanding', () => {
  it('classifies archetypes, spatial regions, menus, and layout changes', () => {
    const els: UiElementNode[] = [
      makeEl({ id: 'm1', label: 'File', type: 'menu_item', bounds: { x: 10, y: 12, width: 45, height: 22 } }),
      makeEl({ id: 'm2', label: 'Edit', type: 'menu_item', bounds: { x: 60, y: 12, width: 45, height: 22 } }),
      makeEl({ id: 'n1', label: 'Layers', type: 'tree_item', bounds: { x: 20, y: 200, width: 140, height: 28 } }),
      makeEl({ id: 'c1', label: 'Export PNG', type: 'button', bounds: { x: 520, y: 340, width: 140, height: 36 } }),
      makeEl({ id: 'b1', label: 'Ready', type: 'text', bounds: { x: 20, y: 690, width: 100, height: 20 } }),
    ];

    const layout1 = analyzeUnfamiliarUi({
      windowInfo: makeWindow({ title: 'AcmeStudio - Untitled', processName: 'acmestudio.exe' }),
      elements: els,
      viewportWidth: 1280,
      viewportHeight: 720,
    });
    expect(layout1.archetype).toBe('generic_app');
    expect(layout1.controlsByRegion.top_bar.length).toBe(2);
    expect(layout1.controlsByRegion.left_nav.length).toBe(1);
    expect(layout1.controlsByRegion.main_canvas.length).toBe(1);
    expect(layout1.controlsByRegion.bottom_bar.length).toBe(1);
    expect(layout1.detectedMenus).toContain('File');
    expect(layout1.layoutChanged).toBe(false);

    const layoutSame = analyzeUnfamiliarUi({
      windowInfo: makeWindow({ title: 'AcmeStudio - Untitled', processName: 'acmestudio.exe' }),
      elements: els,
      previousFingerprint: layout1.layoutFingerprint,
    });
    expect(layoutSame.layoutChanged).toBe(false);

    const layoutChanged = analyzeUnfamiliarUi({
      windowInfo: makeWindow({ title: 'AcmeStudio - Untitled', processName: 'acmestudio.exe' }),
      elements: [...els, makeEl({ id: 'x', label: 'New Dialog Button', type: 'button' })],
      previousFingerprint: layout1.layoutFingerprint,
    });
    expect(layoutChanged.layoutChanged).toBe(true);
    expect(layoutChanged.warnings.some((w) => /changed/i.test(w))).toBe(true);

    const hit = resolveGroundedControl(layout1, 'Export PNG', { preferredTypes: ['button'] });
    expect(hit.found).toBe(true);
    expect(hit.control?.elementId).toBe('c1');

    const miss = resolveGroundedControl(layout1, 'Quantum Deploy Button');
    expect(miss.found).toBe(false);
    expect(miss.control).toBeNull();
    expect(miss.reason).toMatch(/Refusing to invent/i);
  });
});

describe('Frozen & Unresponsive Application Recovery Classification', () => {
  it('distinguishes all 4 failure modes plus healthy and always requires termination approval', () => {
    const renderer = classifyResponsiveness({
      windows: [makeWindow({ isResponding: true })],
      electronRendererUnresponsive: true,
    });
    expect(renderer.kind).toBe('unresponsive_renderer');
    expect(renderer.recommendedStrategy).toBe('reload_electron_renderer');
    expect(renderer.requiresApprovalToTerminate).toBe(true);

    const sysFreeze = classifyResponsiveness({
      windows: [
        makeWindow({ handle: 'h1', title: 'Chrome', isResponding: false }),
        makeWindow({ handle: 'h2', title: 'Excel', isResponding: false }),
        makeWindow({ handle: 'h3', title: 'Word', isResponding: false }),
      ],
    });
    expect(sysFreeze.kind).toBe('system_freeze');
    expect(sysFreeze.recommendedStrategy).toBe('trigger_emergency_recovery');
    expect(sysFreeze.requiresApprovalToTerminate).toBe(true);

    const frozenUnsaved = classifyResponsiveness({
      windows: [makeWindow({ title: '*report.docx - Word', processName: 'WINWORD.EXE', isResponding: false })],
    });
    expect(frozenUnsaved.kind).toBe('frozen_app');
    expect(frozenUnsaved.hasUnsavedWorkRisk).toBe(true);
    expect(frozenUnsaved.recommendedStrategy).toBe('send_escape_cancel');
    expect(frozenUnsaved.requiresApprovalToTerminate).toBe(true);

    const frozenProtected = classifyResponsiveness({
      windows: [makeWindow({ title: 'File Explorer', processName: 'explorer.exe', isResponding: false })],
    });
    expect(frozenProtected.kind).toBe('frozen_app');
    expect(frozenProtected.protectedProcess).toBe(true);
    expect(frozenProtected.recommendedStrategy).toBe('wait_and_recheck');
    expect(frozenProtected.requiresApprovalToTerminate).toBe(true);

    const overloaded = classifyResponsiveness({
      windows: [makeWindow({ title: 'Chrome', isResponding: true })],
      cpuPercent: 94,
      ramUsedPercent: 91,
    });
    expect(overloaded.kind).toBe('overloaded_app');
    expect(overloaded.recommendedStrategy).toBe('retry_with_backoff');

    const healthy = classifyResponsiveness({
      windows: [makeWindow({ title: 'Notepad', isResponding: true })],
      cpuPercent: 25,
      ramUsedPercent: 52,
    });
    expect(healthy.kind).toBe('healthy');
    expect(healthy.recommendedStrategy).toBe('none');
  });
});

describe('Unified Autonomous Recovery & Modular Tool Hub', () => {
  it('recovers from a failing first strategy and verifies the fallback outcome', async () => {
    const res = await executeWithAutonomousRecovery(
      [
        {
          name: 'uia_primary',
          run: async () => ({ ok: false, error: 'Control not exposed by UIA' }),
        },
        {
          name: 'keyboard_fallback',
          run: async () => ({ ok: true, result: { saved: true } }),
        },
      ],
      (r) => Boolean(r?.saved),
    );
    expect(res.ok).toBe(true);
    expect(res.usedMethod).toBe('keyboard_fallback');
    expect(res.attempts.length).toBe(2);
    expect(res.phases).toContain('DETECT FAILURE');
    expect(res.phases).toContain('RECOVER');
    expect(res.phases).toContain('VERIFY');
    expect(res.phases).toContain('REPORT');
  });

  it('registers and executes all 5 new modular tools', async () => {
    const ids = new Set(listModularTools().map((t) => t.id));
    for (const expected of [
      'files.dialog_and_upload',
      'system.recovery_status',
      'ui.analyze_unfamiliar',
      'system.diagnose_responsiveness',
      'browser.advanced_action',
    ]) {
      expect(ids.has(expected), `Missing modular tool: ${expected}`).toBe(true);
    }

    const diag = await executeModularTool('system.diagnose_responsiveness', {
      windows: [makeWindow({ title: 'Test App', processName: 'test.exe', isResponding: true })],
      cpuPercent: 90,
    });
    expect(diag.ok).toBe(true);
    expect((diag.data as { kind: string }).kind).toBe('overloaded_app');

    const ui = await executeModularTool('ui.analyze_unfamiliar', {
      windowInfo: makeWindow({ title: 'Google Chrome', processName: 'chrome.exe' }),
      elements: [makeEl({ id: 'b1', label: 'Sign in', type: 'button' })],
      targetQuery: 'Nonexistent Secret Button',
    });
    expect(ui.ok).toBe(true);
    const uiData = ui.data as {
      layout: { archetype: string };
      resolution: { found: boolean };
    };
    expect(uiData.layout.archetype).toBe('browser');
    expect(uiData.resolution.found).toBe(false);
  });

  it('routes all 5 advanced capabilities in buildAutonomousPlan', () => {
    expect(buildAutonomousPlan('upload my invoice PDF using the file picker').recommendedTools).toContain(
      'files.dialog_and_upload',
    );
    expect(buildAutonomousPlan('check restart recovery status for interrupted task').recommendedTools).toContain(
      'system.recovery_status',
    );
    expect(buildAutonomousPlan('this application is frozen and not responding').recommendedTools).toContain(
      'system.diagnose_responsiveness',
    );
    expect(buildAutonomousPlan('inspect UI layout of this unfamiliar app').recommendedTools).toContain(
      'ui.analyze_unfamiliar',
    );
    expect(buildAutonomousPlan('navigate hover menu inside nested iframe and download file').recommendedTools).toContain(
      'browser.advanced_action',
    );
  });

  it('enforces approval on save dialog and drag_drop and returns explicit validation errors', async () => {
    const saveBlocked = await executeModularTool('files.dialog_and_upload', {
      mode: 'save',
      filePaths: ['/tmp/out.txt'],
    });
    expect(saveBlocked.ok).toBe(false);
    expect(saveBlocked.requiresApproval).toBe(true);

    const dragBlocked = await executeModularTool('files.dialog_and_upload', {
      action: 'drag_drop',
      from: { x: 10, y: 10 },
      to: { x: 100, y: 100 },
    });
    expect(dragBlocked.ok).toBe(false);
    expect(dragBlocked.requiresApproval).toBe(true);

    const badSaveMulti = await driveWindowsFileDialog({
      mode: 'save',
      filePaths: ['/tmp/a.txt', '/tmp/b.txt'],
    });
    expect(badSaveMulti.ok).toBe(false);
    expect(badSaveMulti.error).toMatch(/exactly one destination/i);

    const badSaveSecret = await driveWindowsFileDialog({
      mode: 'save',
      filePaths: ['/tmp/.env'],
    });
    expect(badSaveSecret.ok).toBe(false);
    expect(badSaveSecret.error).toMatch(/credential|secret/i);

    const emptyBrowse = await driveWindowsFileDialog({
      mode: 'browse_folder',
      filePaths: [],
    });
    expect(emptyBrowse.ok).toBe(false);
    expect(emptyBrowse.error).toMatch(/target directory/i);

    expect(matchesAcceptFilter('data.json', '*')).toBe(true);
    expect(matchesAcceptFilter('doc.pdf', '".pdf"')).toBe(true);
  });

  it('reads recovery status from JARVIS_DATA_DIR when set and runs combined recovery workflow', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-audit-combined-'));
    const prevEnv = process.env.JARVIS_DATA_DIR;
    try {
      process.env.JARVIS_DATA_DIR = tmpDir;
      const sampleFile = path.join(tmpDir, 'report.csv');
      fs.writeFileSync(sampleFile, 'name,value\nalpha,10\nbeta,20\n');

      reconcileInterruptedTasksOnBoot(tmpDir);
      checkpointTaskStart(tmpDir, { taskId: 'combo_1', goal: 'Validate, analyze, and recover report upload' });
      checkpointStepStart(tmpDir, 'combo_1', {
        stepId: 'cs1',
        idempotencyKey: 'plan_and_validate',
        description: 'Validate report.csv',
      });

      const plan = buildAutonomousPlan('upload report.csv through file picker');
      expect(plan.recommendedTools).toContain('files.dialog_and_upload');

      const validation = validateUploadFiles([sampleFile], { accept: '.csv' });
      expect(validation.ok).toBe(true);
      checkpointStepFinish(tmpDir, 'combo_1', 'cs1', 'completed', 'report.csv valid');

      const statusRes = await executeModularTool('system.recovery_status', {});
      expect(statusRes.ok).toBe(true);
      const statusData = statusRes.data as { activeTasks: Array<{ taskId: string }> };
      expect(statusData.activeTasks.some((t) => t.taskId === 'combo_1')).toBe(true);

      // Simulate unfamiliar app inspection + frozen app fallback recovery
      const layout = analyzeUnfamiliarUi({
        windowInfo: makeWindow({ title: 'Upload Studio v2', processName: 'uploadstudio.exe' }),
        elements: [
          makeEl({ id: 'u1', label: 'Attach CSV', type: 'button', bounds: { x: 400, y: 300, width: 140, height: 36 } }),
        ],
      });
      const recovery = await executeWithAutonomousRecovery(
        [
          {
            name: 'uia_primary',
            run: async () => {
              const diag = classifyResponsiveness({
                windows: [makeWindow({ title: '*Upload Studio v2', processName: 'uploadstudio.exe', isResponding: false })],
              });
              expect(diag.kind).toBe('frozen_app');
              expect(diag.hasUnsavedWorkRisk).toBe(true);
              return { ok: false, error: `Window stalled (${diag.recommendedStrategy})` };
            },
          },
          {
            name: 'grounded_recheck',
            run: async () => {
              const resolved = resolveGroundedControl(layout, 'Attach CSV');
              return { ok: resolved.found, result: resolved };
            },
          },
        ],
        (r) => Boolean(r?.found && r.control?.elementId === 'u1'),
      );
      expect(recovery.ok).toBe(true);
      expect(recovery.usedMethod).toBe('grounded_recheck');
    } finally {
      if (prevEnv === undefined) delete process.env.JARVIS_DATA_DIR;
      else process.env.JARVIS_DATA_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects native Windows #32770 dialogs by className and packages real Win32 DPI/UIA dialog automation', async () => {
    const customTitleDialog = detectWindowsFileDialog(
      makeWindow({ title: 'Select Attachment', className: '#32770' }),
      [],
    );
    expect(customTitleDialog.isDialog).toBe(true);

    const { buildWarmWorkerBootstrapScript } = await import('../electron/win32Bridge.mjs');
    const ps = buildWarmWorkerBootstrapScript();
    expect(ps).toContain('EnsurePerMonitorDpiAware');
    expect(ps).toContain('SetProcessDpiAwarenessContext');
    expect(ps).toContain('GetClassName');
    expect(ps).toContain('Invoke-DriveNativeFileDialog');
    expect(ps).toContain("elseif ($cmd -eq 'driveNativeFileDialog')");
    expect(ps).toContain('chunkChars = 16');
    expect(ps).toContain('#32770');

    const { findBundledServerEntry } = await import('../electron/serverLauncher.mjs');
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-asar-'));
    try {
      const asarDir = path.join(tmpRoot, 'resources', 'app.asar');
      const unpackedEntry = path.join(tmpRoot, 'resources', 'app.asar.unpacked', 'dist-server', 'server.mjs');
      fs.mkdirSync(path.dirname(unpackedEntry), { recursive: true });
      fs.writeFileSync(unpackedEntry, '// server entry');
      expect(findBundledServerEntry(asarDir)).toBe(unpackedEntry);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
