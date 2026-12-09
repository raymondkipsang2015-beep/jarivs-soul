import React, { useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { DiagnosticSnapshot } from '../types/jarvis';

interface DiagnosticsPanelProps {
  snapshot: DiagnosticSnapshot | null;
  onRefreshSnapshot: () => Promise<DiagnosticSnapshot>;
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({
  snapshot,
  onRefreshSnapshot,
}) => {
  const [running, setRunning] = useState(false);
  const [aiReport, setAiReport] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRunDiagnostic = async () => {
    setRunning(true);
    setError(null);
    try {
      const fresh = await onRefreshSnapshot();
      const res = await fetch('/api/diagnostics/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ metrics: fresh }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Diagnostic analysis failed.');
      }
      setAiReport(data.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run diagnostic.');
    } finally {
      setRunning(false);
    }
  };

  const rows = snapshot
    ? [
        { label: 'Gemini Neural Core', value: snapshot.geminiReady ? 'Ready' : 'Key Missing', ok: snapshot.geminiReady },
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
      ]
    : [];

  return (
    <div className="space-y-6">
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
