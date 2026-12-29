import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  Globe,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';

interface RecoveryStatusPayload {
  state?: {
    startupCount?: number;
    lastShutdownClean?: boolean;
    lastBootAt?: string;
    events?: Array<{
      id: string;
      level: 'info' | 'warn' | 'error';
      category: string;
      message: string;
      timestamp: string;
    }>;
  };
  interruptedTasks?: Array<{
    taskId: string;
    goal: string;
    status: string;
    safeToResume: boolean;
    interruptedReason?: string;
  }>;
  activeTasks?: Array<{ taskId: string; goal: string; status: string }>;
}

interface ResponsivenessDiagnosis {
  kind: string;
  affectedProcess: string | null;
  affectedWindowTitle: string | null;
  hasUnsavedWorkRisk: boolean;
  protectedProcess: boolean;
  recommendedStrategy: string;
  requiresApprovalToTerminate: boolean;
  explanation: string;
}

interface BrowserStatusData {
  available: boolean;
  executablePath: string | null;
  activeUrl: string | null;
  tabCount: number;
}

interface DesktopBridgeApi {
  isElectron?: boolean;
  getStartupSetting?: () => Promise<{ ok?: boolean; openAtLogin: boolean; error?: string }>;
  setStartupSetting?: (
    enabled: boolean,
  ) => Promise<{ ok?: boolean; openAtLogin: boolean; error?: string }>;
}

function getDesktopBridge(): DesktopBridgeApi | undefined {
  return (window as unknown as { jarvisDesktop?: DesktopBridgeApi }).jarvisDesktop;
}

export const WindowsDesktopControls: React.FC = () => {
  const bridge = getDesktopBridge();
  const isElectron = Boolean(bridge?.isElectron);

  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [startupNote, setStartupNote] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryStatusPayload | null>(null);
  const [diagnosis, setDiagnosis] = useState<ResponsivenessDiagnosis | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BrowserStatusData | null>(null);
  const [filePathInput, setFilePathInput] = useState('');
  const [acceptInput, setAcceptInput] = useState('.pdf,.docx,.png,.csv');
  const [fileCheckMsg, setFileCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadStatuses = useCallback(async () => {
    setBusy('refresh');
    try {
      const [recRes, brRes] = await Promise.all([
        fetch('/api/desktop/recovery/status'),
        fetch('/api/desktop/browser-advanced', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'status' }),
        }),
      ]);
      if (recRes.ok) {
        setRecovery((await recRes.json()) as RecoveryStatusPayload);
      }
      if (brRes.ok) {
        const brJson = (await brRes.json()) as { data?: BrowserStatusData };
        if (brJson.data) setBrowserStatus(brJson.data);
      }
      if (bridge?.getStartupSetting) {
        const s = await bridge.getStartupSetting();
        setOpenAtLogin(Boolean(s.openAtLogin));
        if (s.error) setStartupNote(s.error);
      }
    } catch {
      // keep existing UI state
    } finally {
      setBusy(null);
    }
  }, [bridge]);

  useEffect(() => {
    void loadStatuses();
  }, [loadStatuses]);

  const handleToggleStartup = async (next: boolean) => {
    if (!bridge?.setStartupSetting) {
      setStartupNote('Available inside the Windows 11 Electron desktop app.');
      return;
    }
    setBusy('startup');
    setStartupNote(null);
    try {
      const res = await bridge.setStartupSetting(next);
      setOpenAtLogin(Boolean(res.openAtLogin));
      if (res.ok === false && res.error) {
        setStartupNote(res.error);
      } else {
        setStartupNote(
          res.openAtLogin
            ? 'Jarvis-Soul will launch automatically when you sign in to Windows.'
            : 'Automatic Windows startup disabled.',
        );
      }
      void loadStatuses();
    } catch (err) {
      setStartupNote(err instanceof Error ? err.message : 'Could not update Windows startup setting.');
    } finally {
      setBusy(null);
    }
  };

  const handleCheckResponsiveness = async () => {
    setBusy('resp');
    try {
      const res = await fetch('/api/desktop/responsiveness', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const json = (await res.json()) as { diagnosis?: ResponsivenessDiagnosis };
        if (json.diagnosis) setDiagnosis(json.diagnosis);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleValidateFile = async () => {
    const trimmed = filePathInput.trim();
    if (!trimmed) {
      setFileCheckMsg({ ok: false, text: 'Enter one or more file paths (comma-separated).' });
      return;
    }
    setBusy('file');
    try {
      const filePaths = trimmed
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const res = await fetch('/api/desktop/file-dialog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'validate',
          filePaths,
          accept: acceptInput.trim() || undefined,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        validPaths?: string[];
        rejected?: Array<{ filePath: string; reason: string }>;
        totalBytes?: number;
      };
      if (json.ok) {
        setFileCheckMsg({
          ok: true,
          text: `Ready: ${json.validPaths?.length || 0} file(s), ${json.totalBytes || 0} bytes.`,
        });
      } else {
        setFileCheckMsg({
          ok: false,
          text: json.rejected?.[0]?.reason || 'One or more files failed validation.',
        });
      }
    } catch (err) {
      setFileCheckMsg({ ok: false, text: err instanceof Error ? err.message : 'Validation failed.' });
    } finally {
      setBusy(null);
    }
  };

  const interrupted = recovery?.interruptedTasks || [];
  const latestEvents = (recovery?.state?.events || []).slice(0, 4);

  return (
    <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
        <div>
          <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-sky-400" />
            Windows 11 Readiness &amp; Recovery Controls
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Startup configuration, crash/restart task recovery, window health diagnostics, and upload pre-checks
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadStatuses()}
          disabled={busy === 'refresh'}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-[#141B28] hover:bg-[#1C2638] border border-white/10 rounded-lg text-slate-200 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="p-3.5 rounded-lg bg-[#141B28] border border-white/8 space-y-2">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-white">Launch at Windows Startup</div>
              <div className="text-[11px] text-slate-400">
                {isElectron
                  ? 'Start Jarvis-Soul automatically when signing in'
                  : 'Requires the Windows Electron desktop app'}
              </div>
            </div>
            <input
              type="checkbox"
              checked={openAtLogin}
              disabled={!isElectron || busy === 'startup'}
              onChange={(e) => void handleToggleStartup(e.target.checked)}
              className="w-4 h-4 accent-sky-500 cursor-pointer disabled:opacity-40"
            />
          </label>
          {startupNote && <div className="text-[11px] text-slate-300">{startupNote}</div>}
        </div>

        <div className="p-3.5 rounded-lg bg-[#141B28] border border-white/8 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-white flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-cyan-400" />
              Browser Automation (Playwright)
            </span>
            <span className={browserStatus?.available ? 'text-emerald-300 text-[11px]' : 'text-amber-300 text-[11px]'}>
              {browserStatus?.available ? 'Ready' : 'No Chromium/Edge'}
            </span>
          </div>
          <div className="text-[11px] text-slate-400 font-mono truncate">
            {browserStatus?.executablePath || 'Install Chrome or Edge on Windows 11 for DOM automation'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <div className="p-3.5 rounded-lg bg-[#141B28] border border-white/8 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-white flex items-center gap-1.5">
              <RotateCcw className="w-3.5 h-3.5 text-indigo-400" />
              Restart Recovery Journal
            </span>
            <span className="text-[11px] font-mono tabular-nums text-slate-400">
              Boots: {recovery?.state?.startupCount ?? 0} · Interrupted: {interrupted.length}
            </span>
          </div>
          {interrupted.length > 0 ? (
            <div className="space-y-1.5">
              {interrupted.map((t) => (
                <div
                  key={t.taskId}
                  className="px-2.5 py-2 rounded bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 space-y-0.5"
                >
                  <div className="font-medium flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                    <span className="truncate">{t.goal}</span>
                  </div>
                  <div className="text-amber-300/80">
                    {t.status} · {t.safeToResume ? 'Safe to resume' : 'Uncertain step — review first'}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-emerald-300/90 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              No interrupted tasks awaiting review.
            </div>
          )}
          {latestEvents.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-white/5">
              {latestEvents.map((ev) => (
                <div key={ev.id} className="text-[11px] text-slate-400 truncate">
                  <span className="font-mono text-slate-500">[{ev.category}]</span> {ev.message}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-3.5 rounded-lg bg-[#141B28] border border-white/8 space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-white flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-emerald-400" />
                App Responsiveness Check
              </span>
              <button
                type="button"
                onClick={() => void handleCheckResponsiveness()}
                disabled={busy === 'resp'}
                className="px-2.5 py-1 text-[11px] bg-[#1C2638] hover:bg-[#243147] border border-white/10 rounded text-slate-200 cursor-pointer disabled:opacity-50"
              >
                {busy === 'resp' ? 'Checking...' : 'Check Now'}
              </button>
            </div>
            {diagnosis && (
              <div className="text-[11px] text-slate-300 bg-[#090C12] border border-white/8 rounded px-2.5 py-1.5 space-y-0.5">
                <div className="font-mono text-sky-300">
                  {diagnosis.kind} · {diagnosis.recommendedStrategy}
                  {diagnosis.hasUnsavedWorkRisk ? ' · unsaved work risk' : ''}
                </div>
                <div className="text-slate-400">{diagnosis.explanation}</div>
              </div>
            )}
          </div>

          <div className="space-y-1.5 pt-2 border-t border-white/5">
            <div className="text-xs font-medium text-white flex items-center gap-1.5">
              <FileCheck2 className="w-3.5 h-3.5 text-amber-400" />
              File Upload Pre-Check
            </div>
            <div className="flex flex-wrap gap-1.5">
              <input
                type="text"
                value={filePathInput}
                onChange={(e) => setFilePathInput(e.target.value)}
                placeholder="C:\Users\...\report.pdf"
                className="flex-1 min-w-[140px] px-2.5 py-1 text-[11px] bg-[#090C12] border border-white/10 rounded text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-sky-500/50"
              />
              <input
                type="text"
                value={acceptInput}
                onChange={(e) => setAcceptInput(e.target.value)}
                placeholder=".pdf,.csv"
                className="w-24 px-2 py-1 text-[11px] bg-[#090C12] border border-white/10 rounded text-slate-200 font-mono focus:outline-none focus:border-sky-500/50"
              />
              <button
                type="button"
                onClick={() => void handleValidateFile()}
                disabled={busy === 'file'}
                className="px-2.5 py-1 text-[11px] bg-[#1C2638] hover:bg-[#243147] border border-white/10 rounded text-slate-200 cursor-pointer disabled:opacity-50"
              >
                Validate
              </button>
            </div>
            {fileCheckMsg && (
              <div
                className={`text-[11px] ${fileCheckMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}
              >
                {fileCheckMsg.text}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
