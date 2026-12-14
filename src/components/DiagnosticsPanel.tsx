import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react';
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

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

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

  return (
    <div className="space-y-6">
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
