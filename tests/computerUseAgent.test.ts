import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as aiRouter from '../server/aiProviderRouter';
import {
  buildMouseActionScript,
  buildWarmWorkerBootstrapScript,
} from '../electron/win32Bridge.mjs';
import { appCatalogue } from '../server/desktop/appCatalogue';
import {
  executeDirectKeyboardAction,
  executeDirectMouseAction,
  getDesktopTask,
  resetGlobalEmergencyStop,
  startAutonomousDesktopTask,
  triggerGlobalEmergencyStop,
} from '../server/desktop/desktopAgent';
import {
  registerElectronBridge,
  unregisterElectronBridge,
} from '../server/desktop/electronBridgeClient';
import { executeGuiTool, getGuiToolRegistry, runAiGuiAppLaunch } from '../server/desktop/guiToolRegistry';
import { validateInputFocus } from '../server/desktop/inputQueue';
import { computePageReadingDelta } from '../server/desktop/perceptionEngine';
import { classifyDesktopActionSafety } from '../server/desktop/safetyGate';
import { classifyDesktopFailure, runUltronRecovery } from '../server/desktop/ultronRecovery';
import { orbStateController } from '../server/orbStateController';
import type { BrowserContextState, FocusedControlInfo, WindowInfo } from '../shared/desktopTypes';

interface MockDesktopBridgeState {
  windows: WindowInfo[];
  foregroundHandle: string;
  focusedControl: FocusedControlInfo;
  browserContexts: BrowserContextState[];
  searchOpen: boolean;
  searchFocused: boolean;
  screenshotTag: string;
  trace: Array<{ method: string; payload: Record<string, unknown> }>;
  uiaElements: Array<{
    id: string;
    type: string;
    label: string;
    bounds: { x: number; y: number; width: number; height: number };
    confidence: number;
    source: 'uia';
    focused?: boolean;
    isScrollable?: boolean;
  }>;
  onKeyboard?: (payload: Record<string, unknown>, state: MockDesktopBridgeState) => void;
  onMouse?: (payload: Record<string, unknown>, state: MockDesktopBridgeState) => void;
  onAppControl?: (payload: Record<string, unknown>, state: MockDesktopBridgeState) => void;
}

async function withMockElectronBridge(
  initial: Partial<MockDesktopBridgeState>,
  fn: (state: MockDesktopBridgeState) => Promise<void>,
): Promise<void> {
  const state: MockDesktopBridgeState = {
    windows: initial.windows || [],
    foregroundHandle: initial.foregroundHandle || '',
    focusedControl: initial.focusedControl || {
      name: 'Editor',
      automationId: 'EditorBox',
      controlType: 'edit',
      className: 'Edit',
      processName: 'notepad',
      windowTitle: 'Untitled - Notepad',
      hasKeyboardFocus: true,
      isEnabled: true,
      isPassword: false,
    },
    browserContexts: initial.browserContexts || [],
    searchOpen: initial.searchOpen ?? false,
    searchFocused: initial.searchFocused ?? true,
    screenshotTag: initial.screenshotTag || 'frame_v1',
    trace: [],
    uiaElements: initial.uiaElements || [],
    onKeyboard: initial.onKeyboard,
    onMouse: initial.onMouse,
    onAppControl: initial.onAppControl,
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        method: string;
        payload: Record<string, unknown>;
      };
      state.trace.push({ method: body.method, payload: body.payload || {} });
      let result: unknown = { ok: true };

      if (body.method === 'listWindows') {
        result = state.windows.map((w) => ({
          ...w,
          isForeground: w.handle === state.foregroundHandle || w.isForeground,
        }));
      } else if (body.method === 'inspectForegroundWindow') {
        result =
          state.windows.find((w) => w.handle === state.foregroundHandle) ||
          state.windows[0] ||
          null;
      } else if (body.method === 'inspectFocusedControl') {
        result = state.focusedControl;
      } else if (body.method === 'inspectBrowserContext') {
        result = state.browserContexts;
      } else if (body.method === 'queryUia' || body.method === 'queryUiaElements') {
        result = state.uiaElements;
      } else if (body.method === 'captureScreen') {
        const b64 = Buffer.from(`${state.screenshotTag}_${state.trace.length}`).toString('base64');
        result = {
          timestamp: new Date().toISOString(),
          displayId: '1',
          width: 1280,
          height: 720,
          physWidth: 1280,
          physHeight: 720,
          displayOriginX: 0,
          displayOriginY: 0,
          scaleFactor: 1,
          scope: 'full',
          dataUrl: `data:image/jpeg;base64,${b64}`,
          base64: b64,
          mimeType: 'image/jpeg',
          displays: [],
        };
      } else if (body.method === 'inspectSearchState') {
        result = {
          startVisible: state.searchOpen,
          searchReady: state.searchOpen && state.searchFocused,
          focusedInSearch: state.searchOpen && state.searchFocused,
          searchInputName: 'Search box',
          searchInputBounds: { x: 300, y: 760, width: 420, height: 42 },
          results: [{ name: 'Result App', type: 'listitem' }],
          noResultsDetected: false,
          searchWindowTitle: 'Search',
          detectionSource: state.searchOpen ? 'uia' : 'none',
          durationMs: 3,
        };
      } else if (body.method === 'waitForWindowEvent') {
        const fg =
          state.windows.find((w) => w.handle === state.foregroundHandle) || state.windows[0] || null;
        result = fg
          ? {
              matched: true,
              timedOut: false,
              reason: `Foreground matched ${fg.title}`,
              window: fg,
              foregroundWindow: fg,
              eventType: 'foreground_change',
              elapsedMs: 28,
            }
          : {
              matched: false,
              timedOut: true,
              reason: 'Timed out waiting for window',
              window: null,
              foregroundWindow: null,
              eventType: 'timeout',
              elapsedMs: 500,
            };
      } else if (body.method === 'keyboardAction') {
        if (body.payload.action === 'open_start_menu') {
          state.searchOpen = true;
          state.searchFocused = true;
        }
        state.onKeyboard?.(body.payload, state);
        result = { ok: true };
      } else if (body.method === 'mouseAction') {
        state.onMouse?.(body.payload, state);
        result = {
          ok: true,
          cursor: {
            x: Number(body.payload.toX ?? body.payload.x ?? 400),
            y: Number(body.payload.toY ?? body.payload.y ?? 300),
          },
        };
      } else if (body.method === 'appControl') {
        state.onAppControl?.(body.payload, state);
        result = { ok: true, handle: body.payload.handle || state.foregroundHandle };
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  registerElectronBridge({
    bridgeUrl: `http://127.0.0.1:${addr.port}`,
    token: 'computer-use-test-token',
    platform: 'win32',
  });

  try {
    await fn(state);
  } finally {
    unregisterElectronBridge();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Advanced Human-Like Computer-Use Agent Acceptance Suite (Tests 1-14)', () => {
  appCatalogue.setPersistenceEnabled(false);

  afterEach(() => {
    vi.restoreAllMocks();
    resetGlobalEmergencyStop();
    unregisterElectronBridge();
    orbStateController.handleEvent({ type: 'system:error-acknowledged' });
  });

  it('TEST 1 & 2: performs Start Search GUI launch + post-launch Vision verification (opened, loading retry, wrong_app/error_dialog failure)', async () => {
    vi.spyOn(aiRouter, 'hasAnyAiProviderConfigured').mockReturnValue(true);

    // 1. Happy post-launch Vision confirmation (`opened`)
    const openSpy = vi.spyOn(aiRouter, 'generateUnifiedContent').mockResolvedValue({
      text: JSON.stringify({
        status: 'opened',
        confirmedApp: 'Untitled - Notepad',
        reason: 'Notepad window and editable document canvas are visibly open.',
      }),
      providerMeta: { id: 'gemini', label: 'Google Gemini', model: 'gemini-4-hydrogen' },
    } as never);

    await withMockElectronBridge(
      {
        onKeyboard: (payload, st) => {
          if (payload.action === 'type_and_enter') {
            st.searchOpen = false;
            st.windows = [
              {
                handle: '5001',
                title: 'Untitled - Notepad',
                processName: 'notepad',
                pid: 5001,
                bounds: { x: 80, y: 80, width: 960, height: 640 },
                isMinimized: false,
                isMaximized: false,
                isForeground: true,
                isResponding: true,
              },
            ];
            st.foregroundHandle = '5001';
          }
        },
      },
      async (st) => {
        const res = await runAiGuiAppLaunch(null, 'Notepad', {
          verifyWithVision: true,
          forceFreshLaunch: true,
        });
        expect(res.status).toBe('succeeded');
        expect(res.usedWindowsSearch).toBe(true);
        expect(res.screenshotCount).toBe(2); // 1 Start Search + 1 Post-launch verification
        expect(res.visionCallCount).toBe(1);
        expect(res.visionVerification?.status).toBe('opened');
        expect(res.visionVerification?.provider).toBe('Google Gemini');
        expect(st.trace.some((t) => t.method === 'appControl' && t.payload.action === 'launch_app')).toBe(false);
        expect(openSpy).toHaveBeenCalled();
      },
    );

    // 2. Loading -> retry -> opened (`Calculator`)
    let callIdx = 0;
    vi.spyOn(aiRouter, 'generateUnifiedContent').mockImplementation((async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          text: JSON.stringify({
            strategy: 'launch_via_windows_search',
            searchTerm: 'Calculator',
            selectedTools: ['open_start_menu', 'capture_screen', 'type_text'],
            reasoning: 'Launching Calculator visibly',
          }),
        };
      }
      if (callIdx === 2) {
        return {
          text: JSON.stringify({
            status: 'loading',
            confirmedApp: 'Calculator',
            reason: 'Splash screen still animating',
          }),
        };
      }
      return {
        text: JSON.stringify({
          status: 'opened',
          confirmedApp: 'Calculator',
          reason: 'Calculator keypad is fully rendered',
        }),
      };
    }) as never);

    await withMockElectronBridge(
      {
        onKeyboard: (payload, st) => {
          if (payload.action === 'type_and_enter') {
            st.searchOpen = false;
            st.windows = [
              {
                handle: '5002',
                title: 'Calculator',
                processName: 'CalculatorApp',
                pid: 5002,
                bounds: { x: 100, y: 100, width: 420, height: 600 },
                isMinimized: false,
                isMaximized: false,
                isForeground: true,
                isResponding: true,
              },
            ];
            st.foregroundHandle = '5002';
          }
        },
      },
      async () => {
        const res = await runAiGuiAppLaunch(null, 'Calculator', { verifyWithVision: true });
        expect(res.status).toBe('succeeded');
        expect(res.visionCallCount).toBe(2);
        expect(res.recoveryNotes?.some((n) => n.includes('still loading'))).toBe(true);
      },
    );

    // 3. Honest failure when Vision detects error_dialog / wrong_app
    vi.spyOn(aiRouter, 'generateUnifiedContent').mockResolvedValue({
      text: JSON.stringify({
        status: 'error_dialog',
        confirmedApp: 'Error Prompt',
        reason: 'Modal dialog "Cannot start application" is blocking window.',
      }),
    } as never);

    await withMockElectronBridge(
      {
        onKeyboard: (payload, st) => {
          if (payload.action === 'type_and_enter') {
            st.searchOpen = false;
            st.windows = [
              {
                handle: '5003',
                title: 'Notepad',
                processName: 'notepad',
                pid: 5003,
                bounds: { x: 80, y: 80, width: 800, height: 500 },
                isMinimized: false,
                isMaximized: false,
                isForeground: true,
                isResponding: true,
              },
            ];
            st.foregroundHandle = '5003';
          }
        },
      },
      async () => {
        const res = await runAiGuiAppLaunch(null, 'Notepad', { verifyWithVision: true });
        expect(res.status).toBe('failed');
        expect(res.visionVerification?.status).toBe('error_dialog');
        expect(res.error).toContain('Cannot start application');
      },
    );
  });

  it('TEST 3 & 4: provides smooth mouse hover + drag_drop and blocks type_text when non-editable UI control is focused', async () => {
    const warmScript = buildWarmWorkerBootstrapScript();
    expect(warmScript).toContain('MoveSmooth');
    expect(warmScript).toContain('Invoke-QueryUiaElements');
    expect(warmScript).toContain('Invoke-InspectBrowserContext');

    const dragScript = buildMouseActionScript({
      action: 'drag_drop',
      x: 100,
      y: 120,
      toX: 480,
      toY: 360,
      smooth: true,
    });
    expect(dragScript).toContain('MoveSmooth');

    // Focus validation blocks button/tabitem/scrollbar when requireEditableFocus is true
    const tabFocused: FocusedControlInfo = {
      name: 'New Tab Button',
      automationId: 'AddTabButton',
      controlType: 'button',
      className: 'ToolbarButton',
      processName: 'msedge',
      windowTitle: 'Microsoft Edge',
      hasKeyboardFocus: true,
      isEnabled: true,
      isPassword: false,
    };
    const rejected = validateInputFocus({
      expectedWindowTitle: 'Edge',
      requireEditableFocus: true,
      activeWindow: {
        handle: '7001',
        title: 'Microsoft Edge',
        processName: 'msedge',
        pid: 7001,
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        isMinimized: false,
        isMaximized: true,
        isForeground: true,
        isResponding: true,
      },
      focusedControl: tabFocused,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.reason).toContain('Control focus mismatch');

    const editFocused: FocusedControlInfo = {
      ...tabFocused,
      name: 'Text Editor',
      controlType: 'edit',
    };
    const accepted = validateInputFocus({
      expectedWindowTitle: 'Edge',
      requireEditableFocus: true,
      activeWindow: {
        handle: '7001',
        title: 'Microsoft Edge',
        processName: 'msedge',
        pid: 7001,
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        isMinimized: false,
        isMaximized: true,
        isForeground: true,
        isResponding: true,
      },
      focusedControl: editFocused,
    });
    expect(accepted.ok).toBe(true);

    // Live bridge guard: typing rejects on button focus, succeeds on edit focus, and hover/drag_drop resolve UIA element bounds
    await withMockElectronBridge(
      {
        windows: [
          {
            handle: '7001',
            title: 'Untitled - Notepad',
            processName: 'notepad',
            pid: 7001,
            bounds: { x: 0, y: 0, width: 1280, height: 720 },
            isMinimized: false,
            isMaximized: false,
            isForeground: true,
            isResponding: true,
          },
        ],
        foregroundHandle: '7001',
        focusedControl: tabFocused,
        uiaElements: [
          {
            id: 'uia_src',
            type: 'listitem',
            label: 'Report.txt',
            bounds: { x: 100, y: 100, width: 80, height: 40 },
            confidence: 0.99,
            source: 'uia',
          },
          {
            id: 'uia_dest',
            type: 'treeitem',
            label: 'Archive Folder',
            bounds: { x: 500, y: 300, width: 120, height: 40 },
            confidence: 0.99,
            source: 'uia',
          },
        ],
      },
      async (st) => {
        await expect(
          executeDirectKeyboardAction(null, {
            action: 'type_text',
            text: 'Hello',
            requireEditableFocus: true,
          }),
        ).rejects.toThrow(/Control focus mismatch/i);

        st.focusedControl = editFocused;
        const typed = await executeDirectKeyboardAction(null, {
          action: 'type_text',
          text: 'Hello',
          requireEditableFocus: true,
        });
        expect(typed.ok).toBe(true);

        const hovered = await executeDirectMouseAction(null, {
          action: 'move',
          targetElementId: 'uia_src',
          smooth: true,
        });
        expect(hovered.cursor).toEqual({ x: 140, y: 120 });

        const dragged = await executeDirectMouseAction(null, {
          action: 'drag_drop',
          targetElementId: 'uia_src',
          toElementId: 'uia_dest',
          smooth: true,
        });
        expect(dragged.cursor).toEqual({ x: 560, y: 320 });
      },
    );
  });

  it('TEST 5: supports all scroll_page modes and incremental reading deduplication across scrolls', async () => {
    const step1 = computePageReadingDelta(
      undefined,
      {
        browser: 'edge',
        windowHandle: '8001',
        tabTitle: 'AI Agents Docs',
        url: 'https://example.com/docs',
        incrementScroll: false,
      },
      'Header Title\nParagraph One line alpha\nParagraph Two line beta',
    );
    expect(step1.newlyUncoveredLines).toHaveLength(3);
    expect(step1.progress.scrollSteps).toBe(0);

    // Scroll reveals 1 overlapping line + 2 new lines
    const step2 = computePageReadingDelta(
      step1.progress,
      {
        browser: 'edge',
        windowHandle: '8001',
        tabTitle: 'AI Agents Docs',
        url: 'https://example.com/docs',
        incrementScroll: true,
      },
      'Paragraph Two line beta\nParagraph Three line gamma\nParagraph Four line delta',
    );
    expect(step2.newlyUncoveredLines).toEqual([
      'Paragraph Three line gamma',
      'Paragraph Four line delta',
    ]);
    expect(step2.progress.scrollSteps).toBe(1);
    expect(step2.progress.totalUniqueLinesRead).toBe(5);

    await withMockElectronBridge(
      {
        windows: [
          {
            handle: '8001',
            title: 'AI Agents Docs - Microsoft Edge',
            processName: 'msedge',
            pid: 8001,
            bounds: { x: 0, y: 0, width: 1280, height: 720 },
            isMinimized: false,
            isMaximized: true,
            isForeground: true,
            isResponding: true,
          },
        ],
        foregroundHandle: '8001',
      },
      async (st) => {
        await executeGuiTool(null, 'scroll_page', { mode: 'small_down', x: 640, y: 400 });
        await executeGuiTool(null, 'scroll_page', { mode: 'large_down', x: 640, y: 400 });
        await executeGuiTool(null, 'scroll_page', { mode: 'page_down' });
        await executeGuiTool(null, 'scroll_page', { mode: 'home' });
        await executeGuiTool(null, 'scroll_page', { mode: 'horizontal_right' });

        const mouseScrolls = st.trace.filter((t) => t.method === 'mouseAction' && t.payload.action === 'scroll');
        expect(mouseScrolls.map((m) => [m.payload.deltaX, m.payload.deltaY])).toEqual([
          [0, -3],
          [0, -8],
          [5, 0],
        ]);
        const keyScrolls = st.trace.filter((t) => t.method === 'keyboardAction');
        expect(keyScrolls.map((k) => k.payload.key)).toEqual(['pagedown', 'home']);
      },
    );
  });

  it('TEST 6-10 & 11: exposes new browser tools, separates Bing from browsers, and completes a multi-browser multi-tab research workflow', async () => {
    const tools = getGuiToolRegistry(null).map((t) => t.name);
    expect(tools).toContain('inspect_browser_context');
    expect(tools).toContain('mouse_action');
    expect(tools).toContain('scroll_page');

    // Verify Bing is NOT registered as a standalone desktop app in SmartAppCatalogue
    const bingLookup = appCatalogue.lookup('Bing');
    expect(bingLookup.exactMatch).toBeNull();
    expect(appCatalogue.lookup('edge').exactMatch?.processHints).toContain('msedge');
    expect(appCatalogue.lookup('chrome').exactMatch?.processHints).toContain('chrome');

    // Orchestrate an end-to-end multi-browser (Edge + Chrome) multi-tab research task
    let planStep = 0;
    const edgeWindow: WindowInfo = {
      handle: '9101',
      title: 'Bing - Microsoft Edge',
      processName: 'msedge',
      pid: 9101,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      isMinimized: false,
      isMaximized: true,
      isForeground: true,
      isResponding: true,
    };
    const chromeWindow: WindowInfo = {
      handle: '9201',
      title: 'Benchmark Study - Google Chrome',
      processName: 'chrome',
      pid: 9201,
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
      isMinimized: false,
      isMaximized: true,
      isForeground: false,
      isResponding: true,
    };

    const planSequence = [
      {
        done: false,
        stepTitle: 'Open Microsoft Edge via Start Search',
        summary: 'Opening Edge',
        actionType: 'launch_app',
        targetAppOrUrl: 'Microsoft Edge',
      },
      {
        done: false,
        stepTitle: 'Search Bing inside Microsoft Edge',
        summary: 'Searching Bing for battery efficiency comparison',
        actionType: 'browser_search_bing',
        targetBrowser: 'edge',
        text: 'battery efficiency architecture',
      },
      {
        done: false,
        stepTitle: 'Open first result in new Edge tab',
        summary: 'Opening result tab',
        actionType: 'browser_new_tab',
        targetBrowser: 'edge',
      },
      {
        done: false,
        stepTitle: 'Navigate second Edge tab to Source A',
        summary: 'Opening Source A URL',
        actionType: 'browser_navigate',
        targetBrowser: 'edge',
        targetAppOrUrl: 'https://source-a.example.org/review',
      },
      {
        done: false,
        stepTitle: 'Scroll down Source A',
        summary: 'Reading further down Source A',
        actionType: 'scroll_page',
        scrollMode: 'large_down',
      },
      {
        done: false,
        stepTitle: 'Record Edge Source A evidence',
        summary: 'Saved Source A findings',
        actionType: 'record_research_note',
        targetBrowser: 'edge',
        targetTabTitle: 'Source A Review',
        researchExcerpt: 'Source A reports 18h battery life.',
        researchKeyPoints: ['Edge Source A: 18h battery life', '42W sustained thermal envelope'],
      },
      {
        done: false,
        stepTitle: 'Open Google Chrome via Start Search',
        summary: 'Opening Chrome',
        actionType: 'launch_app',
        targetAppOrUrl: 'Google Chrome',
      },
      {
        done: false,
        stepTitle: 'Navigate Chrome to Source B',
        summary: 'Opening Source B in Chrome',
        actionType: 'browser_navigate',
        targetBrowser: 'chrome',
        targetAppOrUrl: 'https://source-b.example.com/benchmarks',
      },
      {
        done: false,
        stepTitle: 'Record Chrome Source B evidence',
        summary: 'Saved Source B findings',
        actionType: 'record_research_note',
        targetBrowser: 'chrome',
        targetTabTitle: 'Source B Benchmarks',
        researchExcerpt: 'Source B measured 16.5h under mixed load.',
        researchKeyPoints: ['Chrome Source B: 16.5h mixed load', 'Peak score 2850'],
      },
      {
        done: false,
        stepTitle: 'Switch back to Microsoft Edge Bing tab',
        summary: 'Switching back to Edge',
        actionType: 'browser_switch_tab',
        targetBrowser: 'edge',
        targetTabTitle: 'Bing Search',
      },
      {
        done: false,
        stepTitle: 'Record third comparative source in Edge',
        summary: 'Saved Edge Bing overview note',
        actionType: 'record_research_note',
        targetBrowser: 'edge',
        targetTabTitle: 'Bing Search',
        researchExcerpt: 'Bing overview aligns within 8% across both reviews.',
        researchKeyPoints: ['Cross-source variance ~8%', 'Both recommend firmware v2.1'],
      },
      {
        done: true,
        stepTitle: 'Finish multi-browser research comparison',
        summary:
          'Completed multi-browser comparison across Microsoft Edge (2 tabs) and Google Chrome (1 tab): Source A measured 18h vs Source B 16.5h mixed load (~8% variance).',
        actionType: 'complete',
      },
    ];

    vi.spyOn(aiRouter, 'hasAnyAiProviderConfigured').mockReturnValue(true);
    vi.spyOn(aiRouter, 'generateUnifiedContent').mockImplementation((async (
      _ai: unknown,
      req: { contents: unknown },
    ) => {
      const promptStr = JSON.stringify(req.contents);
      // App launch Vision verification call
      if (promptStr.includes('Verify visually whether')) {
        return {
          text: JSON.stringify({
            status: 'opened',
            confirmedApp: 'Browser Window',
            reason: 'Browser UI and tabs visible.',
          }),
        };
      }
      // App launch planner call
      if (promptStr.includes('Windows GUI Launch Planner')) {
        return {
          text: JSON.stringify({
            strategy: 'launch_via_windows_search',
            searchTerm: promptStr.includes('Chrome') ? 'Google Chrome' : 'Microsoft Edge',
            selectedTools: ['open_start_menu', 'capture_screen', 'type_text'],
            reasoning: 'Start Search launch',
          }),
        };
      }
      // Perception UI detection call (do not advance agent plan)
      if (promptStr.includes('Detect up to 24 visible interactive UI controls')) {
        return { text: '[]' };
      }
      const next = planSequence[Math.min(planStep, planSequence.length - 1)];
      planStep += 1;
      return { text: JSON.stringify(next) };
    }) as never);

    await withMockElectronBridge(
      {
        screenshotTag: 'research_frame',
        browserContexts: [
          {
            handle: '9101',
            browser: 'edge',
            windowTitle: 'Bing - Microsoft Edge',
            processName: 'msedge',
            activeTabTitle: 'Source A Review',
            activeUrl: 'https://source-a.example.org/review',
            tabs: [
              {
                index: 1,
                title: 'Bing Search',
                isActive: false,
                bounds: { x: 40, y: 12, width: 180, height: 32 },
              },
              {
                index: 2,
                title: 'Source A Review',
                isActive: true,
                bounds: { x: 230, y: 12, width: 180, height: 32 },
              },
            ],
            lastActiveAt: new Date().toISOString(),
          },
          {
            handle: '9201',
            browser: 'chrome',
            windowTitle: 'Benchmark Study - Google Chrome',
            processName: 'chrome',
            activeTabTitle: 'Source B Benchmarks',
            activeUrl: 'https://source-b.example.com/benchmarks',
            tabs: [
              {
                index: 1,
                title: 'Source B Benchmarks',
                isActive: true,
                bounds: { x: 40, y: 12, width: 200, height: 32 },
              },
            ],
            lastActiveAt: new Date().toISOString(),
          },
        ],
        onKeyboard: (payload, st) => {
          if (payload.action === 'type_and_enter') {
            st.searchOpen = false;
            const txt = String(payload.text || '');
            if (txt.includes('Edge')) {
              if (!st.windows.some((w) => w.handle === '9101')) st.windows.push(edgeWindow);
              st.foregroundHandle = '9101';
            } else if (txt.includes('Chrome')) {
              if (!st.windows.some((w) => w.handle === '9201')) st.windows.push(chromeWindow);
              st.foregroundHandle = '9201';
            }
          }
        },
        onAppControl: (payload, st) => {
          if (payload.action === 'focus_window' && payload.handle) {
            st.foregroundHandle = String(payload.handle);
          }
        },
      },
      async (st) => {
        const orbTransitions: string[] = [];
        const onOrbState = (snap: { state: string }) => orbTransitions.push(snap.state);
        orbStateController.on('state', onOrbState);
        try {
          const started = startAutonomousDesktopTask(
            null,
            'Open Edge, search Bing, open Chrome, read 3 sources, and compare results',
          );

          let finalTask = getDesktopTask(started.id);
          for (let i = 0; i < 60; i++) {
            finalTask = getDesktopTask(started.id);
            if (
              finalTask &&
              (finalTask.status === 'completed' ||
                finalTask.status === 'failed' ||
                finalTask.status === 'aborted')
            ) {
              break;
            }
            await new Promise((r) => setTimeout(r, 80));
          }

          expect(finalTask?.status).toBe('completed');
          expect(finalTask?.browserContexts?.length).toBe(2);
          expect(finalTask?.researchEvidence?.length).toBeGreaterThanOrEqual(3);
          const browsersUsed = new Set(finalTask?.researchEvidence?.map((r) => r.browser));
          expect(browsersUsed.has('edge')).toBe(true);
          expect(browsersUsed.has('chrome')).toBe(true);
          expect(finalTask?.readingProgress?.length).toBeGreaterThanOrEqual(1);
          expect(finalTask?.outcomeSummary).toContain('18h');
          expect(orbTransitions).toContain('desktop_action');

          // Confirm Ctrl+L address bar and Ctrl+T tab shortcuts were issued via visible GUI
          const hotkeys = st.trace
            .filter((t) => t.method === 'keyboardAction' && t.payload.action === 'hotkey')
            .map((t) => (t.payload.keys as string[]).join('+'));
          expect(hotkeys).toContain('ctrl+l');
          expect(hotkeys).toContain('ctrl+t');
        } finally {
          orbStateController.off('state', onOrbState);
        }
      },
    );
  }, 20000);

  it('TEST 12-14: recovers via Ultron gentle scroll/Escape, enforces Safety Gate, and supports Emergency Stop', async () => {
    expect(classifyDesktopFailure('Control focus mismatch: expected edit')).toBe('wrong_window_focus');

    await withMockElectronBridge({}, async (st) => {
      const elRec = await runUltronRecovery({
        stepId: 's_scroll',
        attempt: 1,
        maxAttempts: 3,
        failureKind: 'element_not_found',
        errorMessage: 'Element not found',
        reObserve: async () => null,
      });
      expect(elRec.recovered).toBe(true);
      expect(
        st.trace.some(
          (t) =>
            t.method === 'mouseAction' &&
            t.payload.action === 'scroll' &&
            t.payload.deltaY === -3,
        ),
      ).toBe(true);

      const modalRec = await runUltronRecovery({
        stepId: 's_modal',
        attempt: 1,
        maxAttempts: 3,
        failureKind: 'unexpected_popup_dialog',
        errorMessage: 'Unexpected popup blocked click',
        reObserve: async () => null,
      });
      expect(modalRec.recovered).toBe(true);
      expect(
        st.trace.some(
          (t) =>
            t.method === 'keyboardAction' &&
            t.payload.action === 'press_key' &&
            t.payload.key === 'escape',
        ),
      ).toBe(true);
    });

    expect(
      classifyDesktopActionSafety({ actionType: 'keyboard_hotkey', keys: ['shift', 'delete'] }).requiresApproval,
    ).toBe(true);
    expect(
      classifyDesktopActionSafety({ actionType: 'scroll_page' }).requiresApproval,
    ).toBe(false);

    const stopped = triggerGlobalEmergencyStop('Final verification drill');
    expect(stopped.emergencyStopped).toBe(true);
    expect(resetGlobalEmergencyStop().emergencyStopped).toBe(false);
  });
});
