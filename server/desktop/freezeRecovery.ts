import type { WindowInfo } from '../../shared/desktopTypes';

export type UnresponsivenessKind =
  | 'healthy'
  | 'frozen_app'
  | 'overloaded_app'
  | 'unresponsive_renderer'
  | 'system_freeze';

export interface ResponsivenessDiagnosis {
  kind: UnresponsivenessKind;
  affectedProcess: string | null;
  affectedWindowTitle: string | null;
  hasUnsavedWorkRisk: boolean;
  protectedProcess: boolean;
  recommendedStrategy:
    | 'none'
    | 'wait_and_recheck'
    | 'send_escape_cancel'
    | 'retry_with_backoff'
    | 'reload_electron_renderer'
    | 'request_reopen_approval'
    | 'trigger_emergency_recovery';
  requiresApprovalToTerminate: true;
  explanation: string;
}

const PROTECTED_SYSTEM_PROCESSES = new Set([
  'explorer',
  'explorer.exe',
  'winlogon',
  'winlogon.exe',
  'csrss',
  'csrss.exe',
  'lsass',
  'lsass.exe',
  'dwm',
  'dwm.exe',
  'services',
  'services.exe',
  'svchost',
  'svchost.exe',
  'system',
  'smss.exe',
  'wininit.exe',
]);

export function hasLikelyUnsavedWork(windowTitle?: string): boolean {
  const t = (windowTitle || '').trim();
  if (!t) return false;
  return (
    /^\*\S|^\*\s|\s\*(\s|$)|\*\s*-/.test(t) ||
    /\b(unsaved|untitled|draft|modified|document\d+|book\d+)\b/i.test(t)
  );
}

export function isProtectedSystemProcess(processName?: string): boolean {
  if (!processName) return false;
  return PROTECTED_SYSTEM_PROCESSES.has(processName.trim().toLowerCase());
}

export function classifyResponsiveness(input: {
  windows: WindowInfo[];
  targetWindowTitle?: string;
  cpuPercent?: number;
  ramUsedPercent?: number;
  ipcResponsive?: boolean;
  electronRendererUnresponsive?: boolean;
}): ResponsivenessDiagnosis {
  // 1. Electron renderer stall takes priority when explicitly flagged
  if (input.electronRendererUnresponsive) {
    return {
      kind: 'unresponsive_renderer',
      affectedProcess: 'electron-renderer',
      affectedWindowTitle: 'Jarvis-Soul Desktop Window',
      hasUnsavedWorkRisk: false,
      protectedProcess: true,
      recommendedStrategy: 'reload_electron_renderer',
      requiresApprovalToTerminate: true,
      explanation:
        'The Jarvis-Soul Electron renderer stopped responding while the main process and background bridge remain alive.',
    };
  }

  const unresponsiveWindows = (input.windows || []).filter((w) => w.isResponding === false);
  const ipcStalled = input.ipcResponsive === false;

  // 2. Windows-wide system freeze: IPC heartbeat stalled OR >=3 distinct windows hung
  if (ipcStalled || unresponsiveWindows.length >= 3) {
    return {
      kind: 'system_freeze',
      affectedProcess: null,
      affectedWindowTitle: null,
      hasUnsavedWorkRisk: true,
      protectedProcess: true,
      recommendedStrategy: 'trigger_emergency_recovery',
      requiresApprovalToTerminate: true,
      explanation: ipcStalled
        ? 'Desktop bridge heartbeat stalled alongside UI delays — possible Windows-wide freeze.'
        : `${unresponsiveWindows.length} separate application windows stopped responding simultaneously — possible system-wide freeze.`,
    };
  }

  // 3. Single frozen application
  const targetLow = (input.targetWindowTitle || '').toLowerCase();
  const hungTarget =
    (targetLow
      ? unresponsiveWindows.find((w) => w.title.toLowerCase().includes(targetLow))
      : undefined) || unresponsiveWindows[0];

  if (hungTarget) {
    const unsaved = hasLikelyUnsavedWork(hungTarget.title);
    const prot = isProtectedSystemProcess(hungTarget.processName);
    return {
      kind: 'frozen_app',
      affectedProcess: hungTarget.processName || null,
      affectedWindowTitle: hungTarget.title || null,
      hasUnsavedWorkRisk: unsaved,
      protectedProcess: prot,
      recommendedStrategy: prot
        ? 'wait_and_recheck'
        : unsaved
          ? 'send_escape_cancel'
          : 'request_reopen_approval',
      requiresApprovalToTerminate: true,
      explanation: unsaved
        ? `Application "${hungTarget.title}" is frozen and may have unsaved work. Prefer waiting or Escape before asking to reopen.`
        : prot
          ? `Protected Windows process "${hungTarget.processName}" is not responding. Waiting safely without termination.`
          : `Application "${hungTarget.title}" (${hungTarget.processName}) stopped responding. Safe recovery: wait/cancel first, then request approval before closing or reopening.`,
    };
  }

  // 4. Overloaded but still functioning application / host
  const highCpu = typeof input.cpuPercent === 'number' && input.cpuPercent >= 85;
  const highRam = typeof input.ramUsedPercent === 'number' && input.ramUsedPercent >= 88;
  if (highCpu || highRam) {
    return {
      kind: 'overloaded_app',
      affectedProcess: targetLow ? input.targetWindowTitle || null : null,
      affectedWindowTitle: targetLow ? input.targetWindowTitle || null : null,
      hasUnsavedWorkRisk: false,
      protectedProcess: false,
      recommendedStrategy: 'retry_with_backoff',
      requiresApprovalToTerminate: true,
      explanation: `System is overloaded (${highCpu ? `CPU ${input.cpuPercent}%` : ''}${highCpu && highRam ? ', ' : ''}${highRam ? `RAM ${input.ramUsedPercent}%` : ''}) but windows are still responding. Backing off instead of restarting apps.`,
    };
  }

  return {
    kind: 'healthy',
    affectedProcess: null,
    affectedWindowTitle: null,
    hasUnsavedWorkRisk: false,
    protectedProcess: false,
    recommendedStrategy: 'none',
    requiresApprovalToTerminate: true,
    explanation: 'All monitored application windows and the desktop bridge are responding normally.',
  };
}
