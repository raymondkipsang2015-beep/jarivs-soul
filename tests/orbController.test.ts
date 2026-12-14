import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ORB_SETTINGS,
  clampOrbPositionToDisplays,
  computeCompactMenuBounds,
  computeDefaultOrbPosition,
  computeOrbWindowSize,
  sanitizeOrbSettings,
} from '../electron/orbGeometry.mjs';
import { OrbStateController, orbStateController } from '../server/orbStateController';
import {
  registerElectronBridge,
  unregisterElectronBridge,
} from '../server/desktop/electronBridgeClient';
import { runAiGuiAppLaunch } from '../server/desktop/guiToolRegistry';

describe('Floating Neural AI Orb — State Controller & Lifecycle Priority', () => {
  const controllersToDispose: OrbStateController[] = [];

  afterEach(() => {
    while (controllersToDispose.length > 0) {
      controllersToDispose.pop()?.dispose();
    }
  });

  it('transitions accurately across all 7 operational states and strict priority order', () => {
    const ctrl = new OrbStateController({ settingsFilePath: null, enableWatchdog: false });
    controllersToDispose.push(ctrl);

    expect(ctrl.getSnapshot().state).toBe('idle');

    // Thinking (Indigo)
    ctrl.handleEvent({ type: 'ai:thinking', operationId: 'chat_1', label: 'Reasoning' });
    expect(ctrl.getSnapshot().state).toBe('thinking');

    // Listening (Cyan) overrides Thinking
    ctrl.handleEvent({ type: 'voice:listening-started', operationId: 'mic_1' });
    expect(ctrl.getSnapshot().state).toBe('listening');

    // Speaking (Green) overrides Listening
    ctrl.handleEvent({ type: 'voice:speech-started', operationId: 'tts_1' });
    expect(ctrl.getSnapshot().state).toBe('speaking');

    // Skill Forging (Gold) overrides Speaking & marks secondarySpeaking
    ctrl.handleEvent({
      type: 'skill:creation-started',
      operationId: 'skill_1',
      label: 'Skill Forge',
    });
    expect(ctrl.getSnapshot().state).toBe('skill_forging');
    expect(ctrl.getSnapshot().secondarySpeaking).toBe(true);

    ctrl.handleEvent({ type: 'skill:generating', operationId: 'skill_1', detail: 'Drafting code' });
    expect(ctrl.getSnapshot().skillStage).toBe('generating');

    // Desktop Action (Purple) overrides Skill Forging & Speaking
    ctrl.handleEvent({
      type: 'desktop:action-started',
      operationId: 'desk_1',
      label: 'Opening Chrome',
    });
    expect(ctrl.getSnapshot().state).toBe('desktop_action');
    expect(ctrl.getSnapshot().secondarySpeaking).toBe(true);

    // System Error (Red) overrides everything & increments errorSequence
    const beforeSeq = ctrl.getSnapshot().errorSequence;
    ctrl.handleEvent({
      type: 'system:error',
      errorId: 'err_test_1',
      message: 'API rate limit hit',
      code: 'AI_QUOTA',
    });
    expect(ctrl.getSnapshot().state).toBe('error');
    expect(ctrl.getSnapshot().errorSequence).toBe(beforeSeq + 1);
    expect(ctrl.getSnapshot().errorMessage).toBe('API rate limit hit');

    // Error persists until explicitly acknowledged, then returns cleanly to active Desktop Action
    ctrl.handleEvent({ type: 'system:error-acknowledged', errorId: 'err_test_1' });
    expect(ctrl.getSnapshot().state).toBe('desktop_action');

    // Completing all active ops steps cleanly down priority ladder back to idle
    ctrl.handleEvent({ type: 'desktop:action-completed', operationId: 'desk_1' });
    expect(ctrl.getSnapshot().state).toBe('skill_forging');
    ctrl.handleEvent({ type: 'skill:completed', operationId: 'skill_1' });
    expect(ctrl.getSnapshot().state).toBe('speaking');
    expect(ctrl.getSnapshot().secondarySpeaking).toBe(false);
    ctrl.handleEvent({ type: 'voice:speech-finished', operationId: 'tts_1' });
    expect(ctrl.getSnapshot().state).toBe('listening');
    ctrl.handleEvent({ type: 'voice:listening-ended', operationId: 'mic_1' });
    expect(ctrl.getSnapshot().state).toBe('thinking');
    ctrl.handleEvent({ type: 'ai:idle', operationId: 'chat_1' });
    expect(ctrl.getSnapshot().state).toBe('idle');
  });

  it('maintains Purple Desktop Action state via operationId ref-counting across concurrent steps', () => {
    const ctrl = new OrbStateController({ settingsFilePath: null, enableWatchdog: false });
    controllersToDispose.push(ctrl);

    ctrl.handleEvent({ type: 'desktop:action-started', operationId: 'op_a', label: 'Workflow' });
    ctrl.handleEvent({ type: 'desktop:action-started', operationId: 'op_b', label: 'Start Menu' });
    expect(ctrl.getSnapshot().state).toBe('desktop_action');
    expect(ctrl.getSnapshot().activeCounts.desktop).toBe(2);

    ctrl.handleEvent({ type: 'desktop:action-completed', operationId: 'op_b' });
    expect(ctrl.getSnapshot().state).toBe('desktop_action');
    expect(ctrl.getSnapshot().activeCounts.desktop).toBe(1);

    ctrl.handleEvent({ type: 'desktop:action-cancelled', operationId: 'op_a' });
    expect(ctrl.getSnapshot().state).toBe('idle');
  });

  it('clamps audioLevel when listening/speaking and persists sanitized Orb settings to disk', () => {
    const tmpFile = path.join(os.tmpdir(), `jarvis-orb-test-${Date.now()}.json`);
    const ctrl = new OrbStateController({ settingsFilePath: tmpFile, enableWatchdog: false });
    controllersToDispose.push(ctrl);

    ctrl.handleEvent({ type: 'voice:listening-started', operationId: 'mic_audio' });
    ctrl.handleEvent({ type: 'voice:audio-level', level: 1.8, source: 'mic' });
    expect(ctrl.getSnapshot().audioLevel).toBe(1);
    ctrl.handleEvent({ type: 'voice:listening-ended', operationId: 'mic_audio' });
    expect(ctrl.getSnapshot().audioLevel).toBe(0);

    const updated = ctrl.updateSettings({
      sizePx: 240, // clamped to 112
      quality: 'HIGH',
      intensity: 0.9,
      position: { x: 820, y: 540, displayId: '1' },
      warningSoundEnabled: false,
    });
    expect(updated.sizePx).toBe(112);
    expect(updated.quality).toBe('HIGH');

    const reloaded = new OrbStateController({ settingsFilePath: tmpFile, enableWatchdog: false });
    controllersToDispose.push(reloaded);
    expect(reloaded.getSettings().position).toEqual({ x: 820, y: 540, displayId: '1' });
    expect(reloaded.getSettings().warningSoundEnabled).toBe(false);

    reloaded.resetSettingsPosition();
    expect(reloaded.getSettings().position).toBeNull();

    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  });
});

describe('Floating Neural AI Orb — Multi-Monitor Geometry & Settings Sanitization', () => {
  const displays = [
    {
      id: 'primary',
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    },
    {
      id: 'secondary_left',
      isPrimary: false,
      bounds: { x: -1280, y: 0, width: 1280, height: 720 },
      workArea: { x: -1280, y: 0, width: 1280, height: 680 },
    },
  ];

  it('places default Orb in primary bottom-right corner and clamps drags across multiple monitors', () => {
    const winSize = computeOrbWindowSize(DEFAULT_ORB_SETTINGS.sizePx);
    expect(winSize).toBe(111);

    const defPos = computeDefaultOrbPosition(displays, winSize, 20);
    expect(defPos).toEqual({
      x: 1920 - 111 - 20,
      y: 1040 - 111 - 20,
      displayId: 'primary',
    });

    // Valid position on secondary negative-x monitor stays on secondary monitor
    const onSecondary = clampOrbPositionToDisplays({ x: -600, y: 300 }, displays, winSize);
    expect(onSecondary.displayId).toBe('secondary_left');
    expect(onSecondary.x).toBe(-600);

    // Off-screen coordinates clamp cleanly inside nearest display work area
    const clampedRight = clampOrbPositionToDisplays({ x: 5000, y: 4000 }, displays, winSize);
    expect(clampedRight.x).toBeLessThanOrEqual(1920 - winSize - 4);
    expect(clampedRight.y).toBeLessThanOrEqual(1040 - winSize - 4);
  });

  it('anchors compact interaction menu inside screen bounds even near corners', () => {
    const winSize = computeOrbWindowSize(75);
    const bottomRightOrb = { x: 1920 - winSize - 20, y: 1040 - winSize - 20, width: winSize, height: winSize };
    const menuBounds = computeCompactMenuBounds(bottomRightOrb, 256, 344, displays);
    expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(1920);
    expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(1040);
    expect(menuBounds.y).toBeLessThan(bottomRightOrb.y);
  });

  it('sanitizes invalid settings safely', () => {
    const s = sanitizeOrbSettings({
      sizePx: -10,
      intensity: 99,
      quality: 'ULTRA' as never,
      warningVolume: -5,
    });
    expect(s.sizePx).toBe(56);
    expect(s.intensity).toBe(1.5);
    expect(s.quality).toBe('BALANCED');
    expect(s.warningVolume).toBe(0);
  });
});

describe('Floating Neural AI Orb — Real Desktop Action Integration', () => {
  it('activates Purple Desktop Action state during real GUI launch lifecycle and restores Idle afterward', async () => {
    const seenStates: string[] = [];
    const onState = (snap: { state: string }) => {
      seenStates.push(snap.state);
    };
    orbStateController.on('state', onState);

    const mockServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { method: string };
        let result: unknown = { ok: true };
        if (body.method === 'listWindows') result = [];
        else if (body.method === 'captureScreen') {
          result = {
            timestamp: new Date().toISOString(),
            displayId: '1',
            width: 1280,
            height: 720,
            scaleFactor: 1,
            scope: 'full',
            dataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
            base64: '/9j/4AAQ',
            mimeType: 'image/jpeg',
            displays: [],
          };
        } else if (body.method === 'inspectSearchState') {
          result = {
            startVisible: true,
            searchReady: true,
            focusedInSearch: true,
            results: [{ name: 'Calculator', type: 'listitem' }],
            noResultsDetected: false,
            detectionSource: 'uia',
            durationMs: 3,
          };
        } else if (body.method === 'waitForWindowEvent') {
          result = {
            matched: true,
            timedOut: false,
            reason: 'Matched Calculator',
            window: {
              handle: '777',
              title: 'Calculator',
              processName: 'CalculatorApp',
              pid: 888,
              bounds: { x: 100, y: 100, width: 420, height: 600 },
              isMinimized: false,
              isMaximized: false,
              isForeground: true,
              isResponding: true,
            },
            foregroundWindow: null,
            eventType: 'foreground_change',
            elapsedMs: 18,
          };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
      });
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address() as { port: number };

    try {
      registerElectronBridge({
        bridgeUrl: `http://127.0.0.1:${addr.port}`,
        token: 'orb-test-token',
        platform: 'win32',
      });

      const telemetry = await runAiGuiAppLaunch(null, 'Calculator', { skipAiPlanner: true });
      expect(telemetry.status).toBe('succeeded');
      expect(seenStates).toContain('desktop_action');
      expect(orbStateController.getSnapshot().state).toBe('idle');
    } finally {
      orbStateController.off('state', onState);
      unregisterElectronBridge();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});
