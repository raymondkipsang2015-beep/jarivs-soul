import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, RefreshCw, RotateCcw, ShieldCheck, Trash2, Volume2 } from 'lucide-react';
import { speakSystemCue } from '../lib/handsFreeVoice';
import {
  DiagnosticSnapshot,
  OrbSettings,
  OrbStateSnapshot,
  ProviderId,
  ProviderRouterSnapshot,
} from '../types/jarvis';

interface DiagnosticsPanelProps {
  snapshot: DiagnosticSnapshot | null;
  onRefreshSnapshot: () => Promise<DiagnosticSnapshot>;
  orbState?: OrbStateSnapshot;
  orbSettings?: OrbSettings;
}

const PROVIDER_ENV_HINTS: Record<ProviderId, string> = {
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  nvidia: 'NVIDIA_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  huggingface: 'HUGGINGFACE_API_KEY',
  opper: 'OPPER_API_KEY',
  openai: 'OPENAI_API_KEY',
};

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  snapshot,
  onRefreshSnapshot,
  orbState,
  orbSettings,
}) => {
  const [running, setRunning] = useState(false);
  const [aiReport, setAiReport] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [providerSnap, setProviderSnap] = useState<ProviderRouterSnapshot | null>(null);
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [proactiveSnap, setProactiveSnap] = useState<{
    telemetry: {
      cpuUsagePct: number;
      cpuCores: number;
      memoryUsagePct: number;
      memoryUsedGb: number;
      memoryTotalGb: number;
      uptimeSeconds: number;
      batteryPercent: number | null;
      batteryCharging: boolean | null;
      diskFreeGb: number | null;
      diskTotalGb: number | null;
      activeWindowTitle: string | null;
      hostname: string;
      platform: string;
      windowsNativeAvailable: boolean;
    };
    config: {
      alertsEnabled: boolean;
      lowBatteryPct: number;
      highRamPct: number;
      highCpuPct: number;
      dailyBriefingEnabled: boolean;
      dailyBriefingTime: string;
    };
    routines: Array<{ id: string; label: string; timeHHMM: string; prompt: string; enabled: boolean }>;
    recentAlerts: Array<{ id: string; severity: string; title: string; message: string; timestamp: string }>;
    lastBriefing: { text: string; generatedBy: string; timestamp: string; routineLabel?: string } | null;
  } | null>(null);
  const [briefingBusy, setBriefingBusy] = useState(false);
  const [newRoutineLabel, setNewRoutineLabel] = useState('');
  const [newRoutineTime, setNewRoutineTime] = useState('09:00');
  const [proactiveError, setProactiveError] = useState<string | null>(null);

  const loadProviders = useCallback(async () => {
    try {
      const res = await fetch('/api/providers');
      if (!res.ok) return;
      const data = (await res.json()) as ProviderRouterSnapshot;
      setProviderSnap(data);
    } catch {
      // ignore transient poll error
    }
  }, []);

  const loadProactive = useCallback(async () => {
    try {
      const res = await fetch('/api/proactive/status');
      if (!res.ok) return;
      const data = await res.json();
      setProactiveSnap(data);
    } catch {
      // ignore transient poll error
    }
  }, []);

  useEffect(() => {
    void loadProviders();
    void loadProactive();
    const timer = setInterval(() => void loadProactive(), 15000);
    return () => clearInterval(timer);
  }, [loadProviders, loadProactive]);

  const readJsonSafe = async <T extends object = Record<string, unknown>>(
    res: Response,
  ): Promise<T & { error?: string }> => {
    try {
      const raw = await res.text();
      return (raw ? JSON.parse(raw) : {}) as T & { error?: string };
    } catch {
      return {} as T & { error?: string };
    }
  };

  const handleMoveProvider = async (index: number, direction: -1 | 1) => {
    if (!providerSnap || providerBusy) return;
    const nextOrder = [...providerSnap.order];
    const swapIdx = index + direction;
    if (swapIdx < 0 || swapIdx >= nextOrder.length) return;
    [nextOrder[index], nextOrder[swapIdx]] = [nextOrder[swapIdx], nextOrder[index]];

    setProviderBusy(true);
    setProviderError(null);
    try {
      const res = await fetch('/api/providers/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: nextOrder }),
      });
      const data = await readJsonSafe<ProviderRouterSnapshot>(res);
      if (!res.ok) throw new Error(data.error || `Failed to reorder providers (HTTP ${res.status}).`);
      setProviderSnap(data);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Unable to update priority order.');
    } finally {
      setProviderBusy(false);
    }
  };

  const handleResetCooldowns = async () => {
    if (providerBusy) return;
    setProviderBusy(true);
    setProviderError(null);
    try {
      const res = await fetch('/api/providers/reset-cooldowns', { method: 'POST' });
      const data = await readJsonSafe<ProviderRouterSnapshot>(res);
      if (!res.ok) throw new Error(data.error || `Failed to reset cooldowns (HTTP ${res.status}).`);
      setProviderSnap(data);
    } catch (err) {
      setProviderError(err instanceof Error ? err.message : 'Unable to reset cooldowns.');
    } finally {
      setProviderBusy(false);
    }
  };

  const handleRunDiagnostic = async () => {
    setRunning(true);
    setError(null);
    try {
      const fresh = await onRefreshSnapshot();
      await loadProviders();
      const res = await fetch('/api/diagnostics/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metrics: fresh }),
      });
      const data = await readJsonSafe<{ report?: string }>(res);
      if (!res.ok || !data.report) {
        throw new Error(data.error || `Diagnostic analysis failed (HTTP ${res.status}).`);
      }
      setAiReport(data.report);
      await loadProviders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run diagnostic.');
    } finally {
      setRunning(false);
    }
  };

  const rows = snapshot
    ? [
        { label: 'AI Neural Core Router', value: snapshot.geminiReady ? 'Ready' : 'Keys Missing', ok: snapshot.geminiReady },
        { label: 'Firestore Sync', value: snapshot.firestoreConnected ? 'Connected' : 'Offline', ok: snapshot.firestoreConnected },
        { label: 'WebGL Graphics', value: snapshot.webglReady ? 'Active' : 'Unavailable', ok: snapshot.webglReady },
        { label: 'WebGPU Adapter', value: snapshot.webgpuSupported ? 'Supported' : 'WebGL2 Fallback', ok: true },
        { label: 'GPU Renderer', value: snapshot.gpuRenderer, ok: snapshot.webglReady },
        { label: 'Audio Pipeline', value: snapshot.audioContextReady ? 'Initialized' : 'Standby', ok: snapshot.audioContextReady },
        { label: 'Microphone Access', value: snapshot.micPermission, ok: snapshot.micPermission !== 'denied' },
        { label: 'Screen Capture API', value: snapshot.screenShareSupported ? 'Supported' : 'Unsupported', ok: snapshot.screenShareSupported },
        { label: 'Camera API', value: snapshot.cameraSupported ? 'Supported' : 'Unsupported', ok: snapshot.cameraSupported },
        { label: 'Logical CPU Cores', value: String(snapshot.cpuCores), ok: true },
        { label: 'Device Memory', value: snapshot.memoryGb ? `${snapshot.memoryGb} GB` : 'Not Exposed', ok: true },
        { label: 'Network Status', value: snapshot.browserOnline ? 'Online' : 'Offline', ok: snapshot.browserOnline },
        { label: 'Viewport Geometry', value: snapshot.viewportSize, ok: true },
        ...(orbState && orbSettings
          ? [
              {
                label: 'Floating Neural Orb',
                value: `${orbSettings.enabled ? 'Enabled' : 'Disabled'} · ${orbState.state.toUpperCase()} · ${orbSettings.quality} (${orbSettings.sizePx}px)`,
                ok: orbState.state !== 'error',
              },
            ]
          : []),
      ]
    : [];

  const handleSpeakBriefing = async () => {
    setBriefingBusy(true);
    setProactiveError(null);
    try {
      const res = await fetch('/api/proactive/briefing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await readJsonSafe<{ briefing?: { text?: string } }>(res);
      if (!res.ok || !data.briefing?.text) {
        throw new Error(data.error || `Failed to generate briefing (HTTP ${res.status}).`);
      }
      speakSystemCue(data.briefing.text);
      await loadProactive();
    } catch (err) {
      setProactiveError(err instanceof Error ? err.message : 'Unable to generate briefing.');
    } finally {
      setBriefingBusy(false);
    }
  };

  const handleToggleProactiveConfig = async (patch: Record<string, unknown>) => {
    setProactiveError(null);
    try {
      const res = await fetch('/api/proactive/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const data = await readJsonSafe(res);
        throw new Error(data.error || 'Failed to update settings.');
      }
      await loadProactive();
    } catch (err) {
      setProactiveError(err instanceof Error ? err.message : 'Unable to update settings.');
    }
  };

  const handleAddRoutine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRoutineLabel.trim()) return;
    setProactiveError(null);
    try {
      const res = await fetch('/api/proactive/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: newRoutineLabel.trim(), timeHHMM: newRoutineTime }),
      });
      const data = await readJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Failed to add routine.');
      setNewRoutineLabel('');
      await loadProactive();
    } catch (err) {
      setProactiveError(err instanceof Error ? err.message : 'Unable to add routine.');
    }
  };

  const handleRemoveRoutine = async (id: string) => {
    setProactiveError(null);
    try {
      await fetch(`/api/proactive/routines/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await loadProactive();
    } catch {
      // ignore
    }
  };

  const formatUptimeShort = (secs: number) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`;
  };

  return (
    <div className="space-y-6">
      {proactiveSnap && (
        <section className="bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
            <div>
              <h2 className="text-lg font-semibold text-white">Live PC Telemetry & Proactive Briefings</h2>
              <p className="text-xs text-slate-400">
                Real-time system health, threshold alerts, and scheduled spoken briefings ({proactiveSnap.telemetry.hostname})
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void loadProactive()}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#192233] border border-white/10 text-slate-200 rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
              <button
                onClick={() => void handleSpeakBriefing()}
                disabled={briefingBusy}
                className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 rounded-lg cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                {briefingBusy ? 'Generating...' : 'Speak Briefing'}
              </button>
            </div>
          </div>

          {proactiveError && <p className="text-xs text-rose-400">{proactiveError}</p>}

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="bg-[#141B28] border border-white/10 rounded-lg p-3">
              <div className="text-slate-400">CPU Load</div>
              <div className="text-base font-semibold text-white font-mono tabular-nums mt-0.5">
                {proactiveSnap.telemetry.cpuUsagePct}%
              </div>
              <div className="text-[11px] text-slate-500">{proactiveSnap.telemetry.cpuCores} cores</div>
            </div>
            <div className="bg-[#141B28] border border-white/10 rounded-lg p-3">
              <div className="text-slate-400">Memory</div>
              <div className="text-base font-semibold text-white font-mono tabular-nums mt-0.5">
                {proactiveSnap.telemetry.memoryUsagePct}%
              </div>
              <div className="text-[11px] text-slate-500">
                {proactiveSnap.telemetry.memoryUsedGb}/{proactiveSnap.telemetry.memoryTotalGb} GB
              </div>
            </div>
            <div className="bg-[#141B28] border border-white/10 rounded-lg p-3">
              <div className="text-slate-400">Battery</div>
              <div className="text-base font-semibold text-white font-mono tabular-nums mt-0.5">
                {proactiveSnap.telemetry.batteryPercent !== null ? `${proactiveSnap.telemetry.batteryPercent}%` : 'AC / N/A'}
              </div>
              <div className="text-[11px] text-slate-500">
                {proactiveSnap.telemetry.batteryCharging === true ? 'Charging' : proactiveSnap.telemetry.batteryCharging === false ? 'Discharging' : 'Desktop / Preview'}
              </div>
            </div>
            <div className="bg-[#141B28] border border-white/10 rounded-lg p-3">
              <div className="text-slate-400">Disk Free</div>
              <div className="text-base font-semibold text-white font-mono tabular-nums mt-0.5">
                {proactiveSnap.telemetry.diskFreeGb !== null ? `${proactiveSnap.telemetry.diskFreeGb} GB` : '—'}
              </div>
              <div className="text-[11px] text-slate-500">
                {proactiveSnap.telemetry.diskTotalGb !== null ? `of ${proactiveSnap.telemetry.diskTotalGb} GB` : 'Windows C: via shell'}
              </div>
            </div>
            <div className="bg-[#141B28] border border-white/10 rounded-lg p-3">
              <div className="text-slate-400">Uptime</div>
              <div className="text-base font-semibold text-white font-mono tabular-nums mt-0.5">
                {formatUptimeShort(proactiveSnap.telemetry.uptimeSeconds)}
              </div>
              <div className="text-[11px] text-slate-500">{proactiveSnap.telemetry.platform}</div>
            </div>
            <div className="bg-[#141B28] border border-white/10 rounded-lg p-3">
              <div className="text-slate-400">Active Window</div>
              <div className="text-xs font-medium text-white truncate mt-1" title={proactiveSnap.telemetry.activeWindowTitle || 'None'}>
                {proactiveSnap.telemetry.activeWindowTitle || 'None observed'}
              </div>
              <div className="text-[11px] text-slate-500">
                {proactiveSnap.telemetry.windowsNativeAvailable ? 'Win32 Live' : 'Preview Mode'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300 border-t border-white/5 pt-4">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={proactiveSnap.config.alertsEnabled}
                onChange={(e) => void handleToggleProactiveConfig({ alertsEnabled: e.target.checked })}
                className="accent-amber-500"
              />
              Proactive health alerts (CPU ≥{proactiveSnap.config.highCpuPct}%, RAM ≥{proactiveSnap.config.highRamPct}%, Battery ≤{proactiveSnap.config.lowBatteryPct}%)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={proactiveSnap.config.dailyBriefingEnabled}
                onChange={(e) => void handleToggleProactiveConfig({ dailyBriefingEnabled: e.target.checked })}
                className="accent-cyan-500"
              />
              Daily briefing at
              <input
                type="time"
                value={proactiveSnap.config.dailyBriefingTime}
                onChange={(e) => void handleToggleProactiveConfig({ dailyBriefingTime: e.target.value })}
                className="bg-[#141B28] border border-white/10 rounded px-2 py-0.5 text-white font-mono"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
            <div className="bg-[#141B28]/60 border border-white/10 rounded-lg p-3.5 space-y-2.5">
              <div className="text-xs font-medium text-slate-200">Scheduled Routines</div>
              <div className="space-y-1.5">
                {proactiveSnap.routines.map((rt) => (
                  <div key={rt.id} className="flex items-center justify-between gap-2 text-xs text-slate-300 bg-[#0E131D] border border-white/5 rounded px-2.5 py-1.5">
                    <span className="font-mono text-cyan-300 shrink-0">{rt.timeHHMM}</span>
                    <span className="truncate flex-1">{rt.label}</span>
                    <button
                      type="button"
                      onClick={() => void handleRemoveRoutine(rt.id)}
                      aria-label={`Delete routine ${rt.label}`}
                      className="text-slate-500 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              <form onSubmit={(e) => void handleAddRoutine(e)} className="flex items-center gap-2">
                <input
                  type="time"
                  value={newRoutineTime}
                  onChange={(e) => setNewRoutineTime(e.target.value)}
                  className="bg-[#0E131D] border border-white/10 rounded px-2 py-1 text-xs text-white font-mono"
                />
                <input
                  type="text"
                  value={newRoutineLabel}
                  onChange={(e) => setNewRoutineLabel(e.target.value)}
                  placeholder="Add routine label..."
                  className="flex-1 bg-[#0E131D] border border-white/10 rounded px-2.5 py-1 text-xs text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1 text-xs font-medium bg-white/10 hover:bg-white/15 text-white rounded flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Add
                </button>
              </form>
            </div>

            <div className="bg-[#141B28]/60 border border-white/10 rounded-lg p-3.5 space-y-2">
              <div className="text-xs font-medium text-slate-200">Latest Briefing & Alerts</div>
              {proactiveSnap.lastBriefing ? (
                <p className="text-xs text-slate-300 leading-relaxed">{proactiveSnap.lastBriefing.text}</p>
              ) : (
                <p className="text-xs text-slate-500">Click Speak Briefing for an immediate spoken system report.</p>
              )}
              {proactiveSnap.recentAlerts.slice(0, 2).map((al) => (
                <div key={al.id} className="text-[11px] text-amber-300 border-t border-white/5 pt-1.5">
                  <strong>{al.title}:</strong> {al.message}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Multi-Provider AI Quota & Fallback Chain</h2>
            <p className="text-xs text-slate-400">
              Automatic sequential failover on quota or rate limits (keys read strictly from server Secrets / .env)
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => void loadProviders()}
              disabled={providerBusy}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#192233] border border-white/10 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <button
              onClick={() => void handleResetCooldowns()}
              disabled={providerBusy}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#192233] border border-white/10 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Cooldowns</span>
            </button>
          </div>
        </div>

        {providerError && <p className="text-xs text-rose-400">{providerError}</p>}

        {providerSnap && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-xs text-slate-400">
                  <th className="py-2.5 pr-3 font-medium">Priority</th>
                  <th className="py-2.5 px-3 font-medium">Provider</th>
                  <th className="py-2.5 px-3 font-medium">Model</th>
                  <th className="py-2.5 px-3 font-medium">Secret Env Var</th>
                  <th className="py-2.5 px-3 font-medium">Telemetry</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Order</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-xs">
                {providerSnap.providers.map((p, idx) => (
                  <tr key={p.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 pr-3 font-mono text-slate-400 tabular-nums">#{idx + 1}</td>
                    <td className="py-3 px-3 text-white font-medium">{p.label}</td>
                    <td className="py-3 px-3 font-mono text-slate-300 max-w-[200px] truncate" title={p.model}>
                      {p.model}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-400">{PROVIDER_ENV_HINTS[p.id]}</td>
                    <td className="py-3 px-3 font-mono text-slate-400 tabular-nums">
                      {p.totalCalls} calls · {p.totalFailures} err
                      {typeof p.lastLatencyMs === 'number' ? ` · ${p.lastLatencyMs}ms` : ''}
                      {p.lastError && (
                        <div className="text-[11px] text-rose-400/90 max-w-[260px] truncate" title={p.lastError}>
                          {p.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 font-medium whitespace-nowrap">
                      {p.status === 'ready' ? (
                        <span className="text-emerald-400">Ready</span>
                      ) : p.status === 'cooldown' ? (
                        <span className="text-amber-400 tabular-nums">
                          Cooldown ({p.cooldownSecondsRemaining}s)
                        </span>
                      ) : (
                        <span className="text-slate-500">Key Not Set</span>
                      )}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleMoveProvider(idx, -1)}
                          disabled={providerBusy || idx === 0}
                          aria-label={`Move ${p.label} up`}
                          className="p-1.5 rounded border border-white/10 text-slate-300 hover:text-white hover:bg-white/5 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleMoveProvider(idx, 1)}
                          disabled={providerBusy || idx === providerSnap.providers.length - 1}
                          aria-label={`Move ${p.label} down`}
                          className="p-1.5 rounded border border-white/10 text-slate-300 hover:text-white hover:bg-white/5 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Ultron Self-Diagnostic Protocol</h2>
            <p className="text-xs text-slate-400">
              Live hardware, audio-visual sensor, and backend readiness telemetry
            </p>
          </div>

          <button
            onClick={() => void handleRunDiagnostic()}
            disabled={running}
            className="flex items-center gap-2 px-4 py-2 text-xs font-medium bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
            <span>{running ? 'Running Probe...' : 'Run Self-Diagnostic'}</span>
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 text-xs text-slate-400">
                <th className="py-2.5 pr-4 font-medium">Subsystem</th>
                <th className="py-2.5 px-4 font-medium">Measured Reading</th>
                <th className="py-2.5 pl-4 font-medium text-right">State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {rows.map((row) => (
                <tr key={row.label} className="hover:bg-white/[0.02]">
                  <td className="py-3 pr-4 text-slate-300 font-medium">{row.label}</td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-200 max-w-md truncate">
                    {row.value}
                  </td>
                  <td className="py-3 pl-4 text-right font-medium">
                    <span className={row.ok ? 'text-emerald-400' : 'text-amber-400'}>
                      {row.ok ? 'Nominal' : 'Attention'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {(aiReport || error) && (
        <section className="bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-amber-400" />
            <span>Jarvis-Soul Diagnostic Assessment</span>
          </div>
          {error ? (
            <p className="text-xs text-rose-400">{error}</p>
          ) : (
            <div className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
              {aiReport}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
