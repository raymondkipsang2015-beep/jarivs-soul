import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  freezeScreenState,
  getScreenFreezeStatus,
  resetScreenFreezeForTests,
  SCREEN_UNFREEZE_HOTKEY,
  unfreezeScreenState,
} from '../server/desktop/screenFreeze';
import {
  findAndOpenProjectFolder,
  planCloseUnnecessaryWindows,
  readDocumentFast,
} from '../server/desktop/voicePcActions';
import { matchDesktopVoiceControl } from '../shared/voiceCommands';
import type { WindowInfo } from '../shared/desktopTypes';

describe('Screen freeze overlay controller (safe, reversible, honest)', () => {
  beforeEach(() => {
    resetScreenFreezeForTests();
  });

  afterEach(() => {
    resetScreenFreezeForTests();
  });

  it('reports state_only_no_electron honestly when Electron is disconnected', async () => {
    const res = await freezeScreenState({ reason: 'Test freeze', timeoutSec: 15 });
    expect(res.ok).toBe(true);
    expect(res.status.frozen).toBe(true);
    expect(res.status.mode).toBe('state_only_no_electron');
    expect(res.status.blocksPhysicalInput).toBe(false);
    expect(res.status.preservesJarvisControlChannel).toBe(true);
    expect(res.status.unfreezeHotkey).toBe(SCREEN_UNFREEZE_HOTKEY);
    expect(res.status.timeoutSec).toBe(15);
    expect(res.note).toContain('no Windows Electron desktop shell');
  });

  it('clamps timeout safely between 5 and 300 seconds and releases cleanly on unfreeze', async () => {
    const low = await freezeScreenState({ timeoutSec: 1 });
    expect(low.status.timeoutSec).toBe(5);
    const high = await freezeScreenState({ timeoutSec: 9999 });
    expect(high.status.timeoutSec).toBe(300);

    const unf = await unfreezeScreenState({
      reason: 'Emergency stop triggered',
      eventType: 'emergency_unfreeze',
    });
    expect(unf.status.frozen).toBe(false);
    expect(unf.status.history[0]?.type).toBe('emergency_unfreeze');

    const idempotent = await unfreezeScreenState();
    expect(idempotent.ok).toBe(true);
    expect(idempotent.note).toContain('already unfrozen');
  });

  it('keeps initial status unfrozen with control channel available', () => {
    const st = getScreenFreezeStatus();
    expect(st.frozen).toBe(false);
    expect(st.preservesJarvisControlChannel).toBe(true);
  });
});

describe('Voice commands for screen freeze vs emergency stop', () => {
  it('distinguishes freeze_screen/unfreeze_screen from emergency_stop', () => {
    expect(matchDesktopVoiceControl('freeze desktop')).toBe('emergency_stop');
    expect(matchDesktopVoiceControl('freeze screen')).toBe('freeze_screen');
    expect(matchDesktopVoiceControl('freeze my screen')).toBe('freeze_screen');
    expect(matchDesktopVoiceControl('unfreeze screen', { screenFrozen: true })).toBe(
      'unfreeze_screen',
    );
    expect(matchDesktopVoiceControl('unlock screen', { screenFrozen: true })).toBe(
      'unfreeze_screen',
    );
    expect(matchDesktopVoiceControl('unfreeze screen', { screenFrozen: false })).toBeNull();
  });
});

describe('Fast voice PC actions', () => {
  let tmpRoot = '';

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jtest-voice-pc-'));
    fs.mkdirSync(path.join(tmpRoot, 'Projects', 'my-jarvis-app'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'Documents'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRoot, 'Documents', 'briefing.md'),
      'Hello Raymond.\nYour laptop is running smoothly today with plenty of memory.',
      'utf8',
    );
    fs.writeFileSync(path.join(tmpRoot, '.env'), 'SECRET=123', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'Documents', 'scan.pdf'), 'fake pdf bytes', 'utf8');
  });

  afterEach(() => {
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('reads supported text documents fast and produces a speech-ready summary', () => {
    const doc = readDocumentFast(path.join(tmpRoot, 'Documents', 'briefing.md'), {
      allowedRoots: [tmpRoot],
    });
    expect(doc.ok).toBe(true);
    expect(doc.wordCount).toBeGreaterThan(5);
    expect(doc.speechSummary).toContain('Hello Raymond');
    expect(doc.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('blocks .env secrets, path traversal, and binary formats from fast text reader', () => {
    expect(readDocumentFast(path.join(tmpRoot, '.env'), { allowedRoots: [tmpRoot] }).ok).toBe(
      false,
    );
    expect(readDocumentFast('/etc/passwd', { allowedRoots: [tmpRoot] }).ok).toBe(false);
    const pdf = readDocumentFast(path.join(tmpRoot, 'Documents', 'scan.pdf'), {
      allowedRoots: [tmpRoot],
    });
    expect(pdf.ok).toBe(false);
    expect(pdf.error).toContain('.pdf');
  });

  it('finds project folders accurately and reports opened: false honestly without Electron', async () => {
    const res = await findAndOpenProjectFolder('jarvis', {
      allowedRoots: [tmpRoot],
      open: true,
    });
    expect(res.ok).toBe(true);
    expect(res.selectedPath).toContain('my-jarvis-app');
    expect(res.opened).toBe(false);
  });

  it('protects critical Windows/Jarvis windows and honors keepTitles when cleaning up windows', () => {
    const mockWindows: WindowInfo[] = [
      { handle: '1', title: 'Jarvis-Soul Desktop Agent', processName: 'electron', pid: 100, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false, isMaximized: false, isForeground: true, isResponding: true },
      { handle: '2', title: 'File Explorer', processName: 'explorer', pid: 101, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false, isMaximized: false, isForeground: false, isResponding: true },
      { handle: '3', title: 'Task Manager', processName: 'taskmgr', pid: 102, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false, isMaximized: false, isForeground: false, isResponding: true },
      { handle: '4', title: 'main.ts - Visual Studio Code', processName: 'Code', pid: 103, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false, isMaximized: false, isForeground: false, isResponding: true },
      { handle: '5', title: 'Random Tab - Google Chrome', processName: 'chrome', pid: 104, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false, isMaximized: false, isForeground: false, isResponding: true },
      { handle: '6', title: 'Untitled - Notepad', processName: 'notepad', pid: 105, bounds: { x: 0, y: 0, width: 100, height: 100 }, isMinimized: false, isMaximized: false, isForeground: false, isResponding: true },
    ];
    const plan = planCloseUnnecessaryWindows(mockWindows, { keepTitles: ['Visual Studio Code'] });
    expect(plan.keep.map((w) => w.processName)).toEqual(['electron', 'explorer', 'taskmgr', 'Code']);
    expect(plan.candidates.map((w) => w.processName)).toEqual(['chrome', 'notepad']);
  });
});
