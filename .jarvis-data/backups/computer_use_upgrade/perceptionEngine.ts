import { GoogleGenAI, Type } from '@google/genai';
import { createWorker, Worker } from 'tesseract.js';
import { generateUnifiedContent, hasAnyAiProviderConfigured } from '../aiProviderRouter';
import {
  DisplayInfo,
  PerceptionSnapshot,
  ScreenCaptureMeta,
  UiBoundingBox,
  UiElementNode,
  WindowInfo,
} from '../../shared/desktopTypes';
import {
  electronBridgeClient,
  getLatestBrowserVisionFrame,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import { playwrightDriver } from './playwrightDriver';
import { detectSensitiveWindow, wrapUntrustedScreenContext } from './safetyGate';

let ocrWorkerPromise: Promise<Worker> | null = null;
let lastFrameHash = '';
let latestSnapshot: PerceptionSnapshot | null = null;

export function computeFrameHash(base64OrBuffer: string | Buffer): string {
  const buf = typeof base64OrBuffer === 'string'
    ? Buffer.from(base64OrBuffer.slice(0, 65536), 'utf8')
    : base64OrBuffer;
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(buf.length / 2048));
  for (let i = 0; i < buf.length; i += step) {
    hash ^= buf[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function logicalToPhysical(x: number, y: number, scaleFactor = 1): { x: number; y: number } {
  const s = Math.max(0.5, scaleFactor || 1);
  return { x: Math.round(x * s), y: Math.round(y * s) };
}

export function physicalToLogical(x: number, y: number, scaleFactor = 1): { x: number; y: number } {
  const s = Math.max(0.5, scaleFactor || 1);
  return { x: Math.round(x / s), y: Math.round(y / s) };
}

export function imageToVirtualScreenCoords(
  x: number,
  y: number,
  capture?: {
    width: number;
    height: number;
    physWidth?: number;
    physHeight?: number;
    displayOriginX?: number;
    displayOriginY?: number;
  } | null,
): { x: number; y: number } {
  if (!capture || !capture.width || !capture.height) {
    return { x: Math.round(x), y: Math.round(y) };
  }
  const scaleX = capture.physWidth ? capture.physWidth / capture.width : 1;
  const scaleY = capture.physHeight ? capture.physHeight / capture.height : 1;
  const ox = capture.displayOriginX || 0;
  const oy = capture.displayOriginY || 0;
  return {
    x: Math.round(x * scaleX + ox),
    y: Math.round(y * scaleY + oy),
  };
}

export function normalized1000ToPixel(
  ymin: number,
  xmin: number,
  ymax: number,
  xmax: number,
  width: number,
  height: number,
): UiBoundingBox {
  const x0 = Math.max(0, Math.min(width - 1, Math.round((xmin / 1000) * width)));
  const y0 = Math.max(0, Math.min(height - 1, Math.round((ymin / 1000) * height)));
  const x1 = Math.max(x0 + 2, Math.min(width, Math.round((xmax / 1000) * width)));
  const y1 = Math.max(y0 + 2, Math.min(height, Math.round((ymax / 1000) * height)));
  return {
    x: x0,
    y: y0,
    width: Math.max(2, x1 - x0),
    height: Math.max(2, y1 - y0),
  };
}

export function resolveElementClickCenter(
  elements: UiElementNode[],
  query: { elementId?: string; label?: string },
): { x: number; y: number; element: UiElementNode } | null {
  if (!elements || elements.length === 0) return null;
  let match: UiElementNode | undefined;
  if (query.elementId) {
    match = elements.find((e) => e.id === query.elementId);
  }
  if (!match && query.label) {
    const q = query.label.trim().toLowerCase();
    match =
      elements.find((e) => e.label.toLowerCase() === q) ||
      elements.find((e) => e.label.toLowerCase().includes(q)) ||
      elements.find((e) => q.includes(e.label.toLowerCase()) && e.label.length >= 3);
  }
  if (!match) return null;
  if (match.bounds.width <= 0 || match.bounds.height <= 0) return null;
  return {
    x: Math.round(match.bounds.x + match.bounds.width / 2),
    y: Math.round(match.bounds.y + match.bounds.height / 2),
    element: match,
  };
}

async function getOcrWorker(): Promise<Worker> {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = createWorker('eng', 1, {
      errorHandler: () => {
        // Prevent uncaught Worker exception on malformed frames
      },
    });
  }
  return ocrWorkerPromise;
}

export async function terminateOcrWorker(): Promise<void> {
  if (ocrWorkerPromise) {
    const w = await ocrWorkerPromise.catch(() => null);
    ocrWorkerPromise = null;
    if (w) await w.terminate().catch(() => undefined);
  }
}

function isSupportedImageBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 24) return false;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isBmp = buf[0] === 0x42 && buf[1] === 0x4d;
  const isWebp = buf.slice(0, 4).toString('ascii') === 'RIFF';
  return isPng || isJpeg || isBmp || isWebp;
}

export async function extractOcrElements(
  base64: string,
  timeoutMs = 12000,
): Promise<{ text: string; elements: UiElementNode[] }> {
  const buf = Buffer.from(base64, 'base64');
  if (!isSupportedImageBuffer(buf)) {
    return { text: '', elements: [] };
  }
  const worker = await getOcrWorker();

  const result = await Promise.race([
    worker.recognize(buf, {}, { blocks: true, text: true }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('OCR recognition timed out')), timeoutMs),
    ),
  ]);

  const rawText = (result.data.text || '').trim();
  const elements: UiElementNode[] = [];
  let idx = 0;

  for (const block of result.data.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        const clean = (line.text || '').replace(/\s+/g, ' ').trim();
        if (!clean || clean.length < 2) continue;
        const { x0, y0, x1, y1 } = line.bbox;
        const w = Math.max(2, x1 - x0);
        const h = Math.max(2, y1 - y0);
        idx++;
        elements.push({
          id: `ocr_${idx}`,
          type: 'text',
          label: clean.slice(0, 120),
          bounds: { x: x0, y: y0, width: w, height: h },
          confidence: Math.max(0, Math.min(1, (line.confidence || 0) / 100)),
          source: 'ocr',
        });
        if (elements.length >= 60) break;
      }
      if (elements.length >= 60) break;
    }
    if (elements.length >= 60) break;
  }

  return { text: rawText.slice(0, 4000), elements };
}

export async function detectVisionElementsWithGemini(
  ai: GoogleGenAI | null,
  imageBase64: string,
  mimeType: string,
  width: number,
  height: number,
  objective?: string,
): Promise<UiElementNode[]> {
  const schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        type: { type: Type.STRING, description: 'button, input, link, menu, tab, icon, dialog, text' },
        label: { type: Type.STRING, description: 'Exact visible text or clear UI control name' },
        box_2d: {
          type: Type.ARRAY,
          items: { type: Type.NUMBER },
          description: 'Normalized [ymin, xmin, ymax, xmax] coordinates on 0..1000 scale',
        },
        confidence: { type: Type.NUMBER, description: 'Confidence 0..1' },
      },
      required: ['type', 'label', 'box_2d', 'confidence'],
    },
  };

  const prompt = [
    'Detect up to 24 visible interactive UI controls (buttons, inputs, menus, links, tabs, icons, dialog buttons) in this desktop/browser screenshot.',
    objective ? `Prioritize controls relevant to: ${objective}` : '',
    'Return ONLY elements you can clearly see. Output normalized [ymin, xmin, ymax, xmax] box_2d values on a 0 to 1000 scale.',
    'If nothing interactive is clearly visible, return [].',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await generateUnifiedContent(ai, {
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          { inlineData: { mimeType, data: imageBase64 } },
          { text: prompt },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
    });
    const parsed = JSON.parse((response.text || '[]').trim()) as Array<{
      type?: string;
      label?: string;
      box_2d?: number[];
      confidence?: number;
    }>;
    if (!Array.isArray(parsed)) return [];
    const out: UiElementNode[] = [];
    for (const item of parsed) {
      if (!Array.isArray(item.box_2d) || item.box_2d.length !== 4) continue;
      const [ymin, xmin, ymax, xmax] = item.box_2d.map(Number);
      if ([ymin, xmin, ymax, xmax].some((n) => Number.isNaN(n))) continue;
      const conf = Math.max(0, Math.min(1, Number(item.confidence ?? 0.75)));
      if (conf < 0.35) continue;
      const bounds = normalized1000ToPixel(ymin, xmin, ymax, xmax, width, height);
      out.push({
        id: `vis_${out.length + 1}`,
        type: String(item.type || 'control').slice(0, 32),
        label: String(item.label || 'Control').slice(0, 120),
        bounds,
        confidence: conf,
        source: 'vision',
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function getLatestPerceptionSnapshot(): PerceptionSnapshot | null {
  return latestSnapshot;
}

export async function captureFastStartFrame(options: {
  scope?: 'full' | 'window' | 'region';
  displayId?: string;
  region?: UiBoundingBox;
  format?: 'jpeg' | 'png';
} = {}): Promise<{
  base64: string;
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  scaleFactor: number;
  frameHash: string;
  source: 'electron' | 'playwright' | 'browser_vision';
}> {
  if (isElectronBridgeConnected()) {
    const cap = await electronBridgeClient.captureScreen({
      scope: options.scope || 'full',
      displayId: options.displayId,
      region: options.region,
      format: options.format || 'jpeg',
    });
    const frameHash = computeFrameHash(cap.base64);
    lastFrameHash = frameHash;
    return {
      base64: cap.base64,
      mimeType: cap.mimeType,
      dataUrl: cap.dataUrl,
      width: cap.width,
      height: cap.height,
      scaleFactor: cap.scaleFactor || 1,
      frameHash,
      source: 'electron',
    };
  }
  if (playwrightDriver.hasActivePage()) {
    const domCap = await playwrightDriver.captureDomAndScreenshot();
    const frameHash = computeFrameHash(domCap.base64);
    lastFrameHash = frameHash;
    return {
      base64: domCap.base64,
      mimeType: domCap.mimeType,
      dataUrl: domCap.dataUrl,
      width: domCap.width,
      height: domCap.height,
      scaleFactor: 1,
      frameHash,
      source: 'playwright',
    };
  }
  const frame = getLatestBrowserVisionFrame();
  if (frame) {
    const frameHash = computeFrameHash(frame.base64);
    lastFrameHash = frameHash;
    return {
      base64: frame.base64,
      mimeType: frame.mimeType,
      dataUrl: `data:${frame.mimeType};base64,${frame.base64}`,
      width: frame.width,
      height: frame.height,
      scaleFactor: frame.scaleFactor,
      frameHash,
      source: 'browser_vision',
    };
  }
  throw new Error('No visual capture source connected.');
}

export async function observeDesktop(
  ai: GoogleGenAI | null,
  options: {
    scope?: 'full' | 'window' | 'region';
    displayId?: string;
    windowTitle?: string;
    region?: UiBoundingBox;
    runOcr?: boolean;
    runVision?: boolean;
    skipUia?: boolean;
    format?: 'png' | 'jpeg';
    objective?: string;
  } = {},
): Promise<PerceptionSnapshot> {
  const scope = options.scope || 'full';
  let base64 = '';
  let mimeType = 'image/png';
  let dataUrl = '';
  let width = 1280;
  let height = 720;
  let scaleFactor = 1;
  let displayOriginX = 0;
  let displayOriginY = 0;
  let physWidth: number | undefined;
  let physHeight: number | undefined;
  let physScaleX = 1;
  let physScaleY = 1;
  let displayId = options.displayId || 'primary';
  let displays: DisplayInfo[] = [];
  let windows: WindowInfo[] = [];
  let activeWindow: WindowInfo | null = null;
  let elements: UiElementNode[] = [];
  let transportUsed: PerceptionSnapshot['transportUsed'] = 'browser_vision';

  if (isElectronBridgeConnected()) {
    transportUsed = 'electron_windows';
    const [cap, winList, uiaEls] = await Promise.all([
      electronBridgeClient.captureScreen({
        scope,
        displayId: options.displayId,
        windowTitle: options.windowTitle,
        region: options.region,
        format: options.format,
      }),
      electronBridgeClient.listWindows().catch(() => []),
      options.skipUia ? Promise.resolve([]) : electronBridgeClient.queryUiaElements(75).catch(() => []),
    ]);
    base64 = cap.base64;
    mimeType = cap.mimeType;
    dataUrl = cap.dataUrl;
    width = cap.width;
    height = cap.height;
    physWidth = cap.physWidth || cap.width;
    physHeight = cap.physHeight || cap.height;
    scaleFactor = cap.scaleFactor || 1;
    displayOriginX = cap.displayOriginX || 0;
    displayOriginY = cap.displayOriginY || 0;
    if (physWidth && cap.width > 0) physScaleX = physWidth / cap.width;
    if (physHeight && cap.height > 0) physScaleY = physHeight / cap.height;
    displayId = cap.displayId;
    displays = cap.displays || [];
    windows = winList;
    activeWindow = windows.find((w) => w.isForeground) || windows[0] || null;
    // UIA returns virtual screen physical pixel coords; align into screenshot bounds for UI/clicking parity
    elements.push(
      ...uiaEls.map((el) => ({
        ...el,
        bounds: {
          x: Math.round((el.bounds.x - displayOriginX) / physScaleX),
          y: Math.round((el.bounds.y - displayOriginY) / physScaleY),
          width: Math.max(2, Math.round(el.bounds.width / physScaleX)),
          height: Math.max(2, Math.round(el.bounds.height / physScaleY)),
        },
      })),
    );
  } else if (playwrightDriver.hasActivePage()) {
    transportUsed = 'playwright_dom';
    const domCap = await playwrightDriver.captureDomAndScreenshot();
    base64 = domCap.base64;
    mimeType = domCap.mimeType;
    dataUrl = domCap.dataUrl;
    width = domCap.width;
    height = domCap.height;
    activeWindow = {
      handle: 'playwright_tab',
      title: domCap.title || domCap.url,
      processName: 'chromium',
      pid: 0,
      bounds: { x: 0, y: 0, width, height },
      isMinimized: false,
      isMaximized: false,
      isForeground: true,
      isResponding: true,
    };
    windows = [activeWindow];
    elements.push(...domCap.elements);
  } else {
    const frame = getLatestBrowserVisionFrame();
    if (!frame) {
      throw new Error(
        'No active visual source available. Connect Electron on Windows, open a URL in Playwright fallback, or enable Screen Vision in the Companion bar.',
      );
    }
    transportUsed = 'browser_vision';
    base64 = frame.base64;
    mimeType = frame.mimeType;
    dataUrl = `data:${frame.mimeType};base64,${frame.base64}`;
    width = frame.width;
    height = frame.height;
    scaleFactor = frame.scaleFactor;
    activeWindow = {
      handle: 'browser_share',
      title: frame.sourceLabel,
      processName: 'screen_share',
      pid: 0,
      bounds: { x: 0, y: 0, width, height },
      isMinimized: false,
      isMaximized: false,
      isForeground: true,
      isResponding: true,
    };
    windows = [activeWindow];
  }

  const sensCheck = detectSensitiveWindow(activeWindow?.title, activeWindow?.processName);
  const frameHash = computeFrameHash(base64);
  const changedSincePrevious = frameHash !== lastFrameHash;
  lastFrameHash = frameHash;

  let ocrTextSummary = '';
  if (options.runOcr !== false && !sensCheck.sensitive) {
    try {
      const ocr = await extractOcrElements(base64);
      ocrTextSummary = ocr.text;
      elements.push(...ocr.elements);
    } catch {
      // OCR optional on degraded frames
    }
  }

  if (options.runVision && (ai || hasAnyAiProviderConfigured()) && !sensCheck.sensitive) {
    const visEls = await detectVisionElementsWithGemini(
      ai,
      base64,
      mimeType,
      width,
      height,
      options.objective,
    );
    elements.push(...visEls);
  }

  const capture: ScreenCaptureMeta = {
    timestamp: new Date().toISOString(),
    displayId,
    width,
    height,
    physWidth,
    physHeight,
    displayOriginX,
    displayOriginY,
    scaleFactor,
    scope,
    region: options.region,
    frameHash,
    changedSincePrevious,
    redacted: sensCheck.sensitive,
    redactionReason: sensCheck.reason,
  };

  const snapshot: PerceptionSnapshot = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    capture,
    activeWindow,
    windows,
    displays,
    elements: sensCheck.sensitive ? [] : elements.slice(0, 120),
    ocrTextSummary: sensCheck.sensitive
      ? '[REDACTED: Sensitive application window active]'
      : wrapUntrustedScreenContext(ocrTextSummary),
    imageDataUrl: sensCheck.sensitive ? undefined : dataUrl,
    transportUsed,
  };

  latestSnapshot = snapshot;
  return snapshot;
}
