import {
  DesktopFailureKind,
  DesktopRecoveryEvent,
  PerceptionSnapshot,
  WindowInfo,
} from '../../shared/desktopTypes';
import { electronBridgeClient, isElectronBridgeConnected } from './electronBridgeClient';
import { serializedInputQueue } from './inputQueue';

export function classifyDesktopFailure(errorMsg: string, context?: {
  activeWindow?: WindowInfo | null;
  expectedWindowTitle?: string;
  screenChanged?: boolean;
}): DesktopFailureKind {
  const msg = (errorMsg || '').toLowerCase();

  if (
    msg.includes('focus mismatch') ||
    msg.includes('control focus mismatch') ||
    msg.includes('expected foreground window')
  ) {
    return 'wrong_window_focus';
  }
  if (msg.includes('not responding') || msg.includes('hung') || context?.activeWindow?.isResponding === false) {
    return 'application_not_responding';
  }
  if (msg.includes('popup') || msg.includes('dialog') || msg.includes('modal')) {
    return 'unexpected_popup_dialog';
  }
  if (msg.includes('not found') || msg.includes('no matching') || msg.includes('unable to locate')) {
    return 'element_not_found';
  }
  if (msg.includes('crash') || msg.includes('exited') || msg.includes('target closed')) {
    return 'process_crash';
  }
  if (msg.includes('permission') || msg.includes('denied') || msg.includes('unauthorized') || msg.includes('approval')) {
    return 'permission_denied';
  }
  if (msg.includes('404') || msg.includes('err_') || msg.includes('navigation') || msg.includes('dns')) {
    return 'navigation_error';
  }
  if (
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('429') ||
    msg.includes('all configured ai providers') ||
    msg.includes('provider')
  ) {
    return 'network_or_timeout';
  }
  if (msg.includes('timeout') || msg.includes('network') || msg.includes('econn')) {
    return 'network_or_timeout';
  }
  if (context?.screenChanged === false) {
    return 'failed_click_or_type';
  }
  return 'unexpected_screen_change';
}

export async function runUltronRecovery(params: {
  stepId: string;
  attempt: number;
  maxAttempts: number;
  failureKind: DesktopFailureKind;
  errorMessage: string;
  expectedWindowTitle?: string;
  beforeSnapshot?: PerceptionSnapshot | null;
  safeDialogButtons?: Array<{ label: string; x: number; y: number }>;
  isSecurityDialog?: boolean;
  reObserve: () => Promise<PerceptionSnapshot | null>;
}): Promise<DesktopRecoveryEvent> {
  const {
    stepId,
    attempt,
    maxAttempts,
    failureKind,
    errorMessage,
    expectedWindowTitle,
    reObserve,
  } = params;

  let diagnosis = errorMessage;
  let strategyApplied = 'Re-observing desktop state';
  let recovered = false;

  if (attempt > maxAttempts) {
    return {
      id: `rec_${Date.now()}`,
      stepId,
      failureKind,
      attempt,
      maxAttempts,
      diagnosis: `Exceeded bounded Ultron recovery limit (${maxAttempts} attempts).`,
      strategyApplied: 'Halted step retries to prevent runaway actions.',
      recovered: false,
      timestamp: new Date().toISOString(),
    };
  }

  try {
    switch (failureKind) {
      case 'wrong_window_focus': {
        strategyApplied = expectedWindowTitle
          ? `Re-focusing target window "${expectedWindowTitle}" and verifying active foreground title.`
          : 'Re-acquiring active window context before input.';
        if (isElectronBridgeConnected() && expectedWindowTitle) {
          await serializedInputQueue.enqueue(`Ultron focus recovery: ${expectedWindowTitle}`, () =>
            electronBridgeClient.appControl({
              action: 'focus_window',
              target: expectedWindowTitle,
            }),
          );
        }
        const snap = await reObserve();
        if (
          !expectedWindowTitle ||
          snap?.activeWindow?.title.toLowerCase().includes(expectedWindowTitle.toLowerCase())
        ) {
          recovered = true;
        }
        break;
      }

      case 'application_not_responding': {
        diagnosis = 'Target application window stopped responding to OS heartbeat.';
        strategyApplied = 'Pausing briefly for app responsiveness recovery and re-checking window health.';
        await new Promise((r) => setTimeout(r, 1200));
        const snap = await reObserve();
        recovered = Boolean(snap?.activeWindow?.isResponding !== false);
        break;
      }

      case 'unexpected_popup_dialog': {
        if (params.isSecurityDialog) {
          diagnosis = 'Security/UAC/SmartScreen dialog detected.';
          strategyApplied = 'Refused automatic dismissal of security prompt. Waiting for explicit user interaction.';
          recovered = false;
          break;
        }
        const safeBtn = params.safeDialogButtons?.[0];
        if (safeBtn && isElectronBridgeConnected()) {
          diagnosis = `Unexpected modal dialog detected with safe button "${safeBtn.label}".`;
          strategyApplied = `Clicked safe non-destructive button "${safeBtn.label}" at (${safeBtn.x},${safeBtn.y}) and refreshed observation.`;
          await serializedInputQueue.enqueue(`Ultron click safe dialog button "${safeBtn.label}"`, () =>
            electronBridgeClient.mouseAction({ action: 'click', x: safeBtn.x, y: safeBtn.y }),
          );
          await new Promise((r) => setTimeout(r, 200));
          await reObserve();
          recovered = true;
          break;
        }
        diagnosis = 'Unexpected modal dialog intercepted foreground interaction.';
        strategyApplied = 'Captured fresh dialog snapshot; attempting safe Escape key dismissal once.';
        if (isElectronBridgeConnected() && attempt === 1) {
          await serializedInputQueue.enqueue('Ultron dismiss safe modal (Escape)', () =>
            electronBridgeClient.keyboardAction({ action: 'press_key', key: 'escape' }),
          );
          await reObserve();
          recovered = true;
        } else {
          recovered = false;
        }
        break;
      }

      case 'element_not_found': {
        strategyApplied = 'Scrolling viewport gently and refreshing multimodal UIA/DOM/OCR/Vision perception snapshot.';
        if (isElectronBridgeConnected() && attempt <= 2) {
          await serializedInputQueue
            .enqueue('Ultron scroll to reveal element', () =>
              electronBridgeClient.mouseAction({ action: 'scroll', deltaY: -3 }),
            )
            .catch(() => undefined);
          await new Promise((r) => setTimeout(r, 150));
        }
        await reObserve();
        recovered = true;
        break;
      }

      case 'failed_click_or_type':
      case 'unexpected_screen_change': {
        strategyApplied = 'Refreshing multimodal UIA/DOM/OCR/Vision perception snapshot to re-ground target.';
        await reObserve();
        recovered = true;
        break;
      }

      case 'network_or_timeout': {
        const backoffMs = Math.min(3000, 600 * attempt);
        strategyApplied = `Transient timeout detected; waiting ${backoffMs}ms before bounded retry.`;
        await new Promise((r) => setTimeout(r, backoffMs));
        await reObserve();
        recovered = true;
        break;
      }

      case 'permission_denied':
      case 'process_crash':
      case 'navigation_error':
      default: {
        strategyApplied = 'Halting destructive retry and surfacing failure cleanly for user decision.';
        recovered = false;
        break;
      }
    }
  } catch (err) {
    diagnosis = err instanceof Error ? err.message : String(err);
    recovered = false;
  }

  return {
    id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    stepId,
    failureKind,
    attempt,
    maxAttempts,
    diagnosis,
    strategyApplied,
    recovered,
    timestamp: new Date().toISOString(),
  };
}
