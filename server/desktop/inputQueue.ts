import { FocusedControlInfo, WindowInfo } from '../../shared/desktopTypes';

type QueueTask<T> = {
  id: string;
  label: string;
  run: (signal: AbortSignal) => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

export function validateWindowFocus(
  expectedWindowTitle: string | undefined,
  activeWindow: WindowInfo | null,
): { ok: boolean; reason?: string } {
  if (!expectedWindowTitle || !expectedWindowTitle.trim()) {
    return { ok: true };
  }
  if (!activeWindow) {
    return {
      ok: false,
      reason: `Expected foreground window matching "${expectedWindowTitle}", but no active window was detected.`,
    };
  }
  const expected = expectedWindowTitle.trim().toLowerCase();
  const actual = `${activeWindow.title} ${activeWindow.processName}`.toLowerCase();
  if (!actual.includes(expected)) {
    return {
      ok: false,
      reason: `Focus mismatch: expected "${expectedWindowTitle}", but active window is "${activeWindow.title}" (${activeWindow.processName}).`,
    };
  }
  return { ok: true };
}

const NON_EDITABLE_CONTROL_TYPES = new Set([
  'button',
  'tabitem',
  'menuitem',
  'hyperlink',
  'link',
  'scrollbar',
  'thumb',
  'checkbox',
  'radiobutton',
  'image',
  'none',
]);

export function validateInputFocus(params: {
  expectedWindowTitle?: string;
  requireEditableFocus?: boolean;
  expectedControlType?: string;
  activeWindow: WindowInfo | null;
  focusedControl?: FocusedControlInfo | null;
}): { ok: boolean; reason?: string } {
  const winRes = validateWindowFocus(params.expectedWindowTitle, params.activeWindow);
  if (!winRes.ok) return winRes;

  const fc = params.focusedControl;
  if (!fc) {
    return { ok: true };
  }

  if (params.expectedControlType) {
    const exp = params.expectedControlType.trim().toLowerCase();
    const got = (fc.controlType || '').trim().toLowerCase();
    if (got !== exp && !got.includes(exp)) {
      return {
        ok: false,
        reason: `Control focus mismatch: expected "${params.expectedControlType}" control, but "${fc.controlType}" (${fc.name || 'unnamed'}) has focus.`,
      };
    }
  }

  if (params.requireEditableFocus) {
    const ct = (fc.controlType || 'none').trim().toLowerCase();
    if (!fc.hasKeyboardFocus || !fc.isEnabled || NON_EDITABLE_CONTROL_TYPES.has(ct)) {
      return {
        ok: false,
        reason: `Control focus mismatch: no editable text box or document has keyboard focus (focused control: "${ct}" "${fc.name || 'unnamed'}"). Focus or click the target text input first.`,
      };
    }
  }

  return { ok: true };
}

export class EmergencyStopController {
  private stopped = false;
  private reason: string | undefined;
  private abortController = new AbortController();
  private listeners = new Set<(stopped: boolean, reason?: string) => void>();

  isStopped(): boolean {
    return this.stopped;
  }

  getReason(): string | undefined {
    return this.reason;
  }

  getSignal(): AbortSignal {
    return this.abortController.signal;
  }

  trigger(reason = 'Emergency Stop activated by user'): void {
    this.stopped = true;
    this.reason = reason;
    if (!this.abortController.signal.aborted) {
      this.abortController.abort(new Error(reason));
    }
    for (const cb of this.listeners) {
      try {
        cb(true, reason);
      } catch {
        // ignore listener failure
      }
    }
  }

  reset(): void {
    this.stopped = false;
    this.reason = undefined;
    this.abortController = new AbortController();
    for (const cb of this.listeners) {
      try {
        cb(false, undefined);
      } catch {
        // ignore listener failure
      }
    }
  }

  subscribe(cb: (stopped: boolean, reason?: string) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

export class SerializedInputQueue {
  private queue: Array<QueueTask<unknown>> = [];
  private activeLabel: string | null = null;
  private processing = false;
  private onReleaseInputs?: () => Promise<void>;

  constructor(
    private readonly emergencyController: EmergencyStopController,
    onReleaseInputs?: () => Promise<void>,
  ) {
    this.onReleaseInputs = onReleaseInputs;
    this.emergencyController.subscribe((stopped, reason) => {
      if (stopped) {
        this.clearPending(reason || 'Emergency stop triggered');
        void this.onReleaseInputs?.().catch(() => undefined);
      }
    });
  }

  setReleaseHook(fn: () => Promise<void>): void {
    this.onReleaseInputs = fn;
  }

  getDepth(): number {
    return this.queue.length + (this.activeLabel ? 1 : 0);
  }

  getActiveLabel(): string | null {
    return this.activeLabel;
  }

  clearPending(reason = 'Cleared by Emergency Stop'): void {
    const pending = this.queue.splice(0, this.queue.length);
    for (const item of pending) {
      item.reject(new Error(reason));
    }
  }

  enqueue<T>(label: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.emergencyController.isStopped()) {
      return Promise.reject(
        new Error(this.emergencyController.getReason() || 'Emergency Stop is active. Reset before issuing input.'),
      );
    }

    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        id: `in_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label,
        run: run as (signal: AbortSignal) => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        if (this.emergencyController.isStopped()) {
          this.clearPending(this.emergencyController.getReason() || 'Emergency Stop triggered');
          break;
        }
        const next = this.queue.shift()!;
        this.activeLabel = next.label;
        try {
          const signal = this.emergencyController.getSignal();
          const result = await next.run(signal);
          next.resolve(result);
        } catch (err) {
          next.reject(err);
        } finally {
          this.activeLabel = null;
        }
      }
    } finally {
      this.processing = false;
    }
  }
}

export const desktopEmergencyStop = new EmergencyStopController();
export const serializedInputQueue = new SerializedInputQueue(desktopEmergencyStop);
