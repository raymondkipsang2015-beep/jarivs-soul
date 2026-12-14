import React from 'react';
import { AlertTriangle, RotateCcw, Sparkles, Volume2 } from 'lucide-react';
import {
  ORB_QUALITY_PRESETS,
  OrbQualityTier,
  OrbSettings,
  OrbStateSnapshot,
  OrbVisualState,
} from '../types/jarvis';
import { playErrorWarningBeep } from '../lib/orbAudio';

interface OrbSettingsSectionProps {
  orbState: OrbStateSnapshot;
  settings: OrbSettings;
  isElectron: boolean;
  onUpdateSettings: (patch: Partial<OrbSettings>) => Promise<void>;
  onResetPosition: () => Promise<void>;
  onAckError: () => Promise<void>;
}

const STATE_COLOR_LABEL: Record<OrbVisualState, { label: string; dot: string }> = {
  idle: { label: 'Blue · Idle', dot: 'bg-blue-400' },
  listening: { label: 'Cyan · Listening', dot: 'bg-cyan-400' },
  thinking: { label: 'Indigo · Thinking', dot: 'bg-indigo-400' },
  desktop_action: { label: 'Purple · Desktop Action', dot: 'bg-purple-400' },
  speaking: { label: 'Green · Speaking', dot: 'bg-emerald-400' },
  skill_forging: { label: 'Gold · Skill Forging', dot: 'bg-amber-400' },
  error: { label: 'Red · System Error', dot: 'bg-rose-500' },
};

export const OrbSettingsSection: React.FC<OrbSettingsSectionProps> = ({
  orbState,
  settings,
  isElectron,
  onUpdateSettings,
  onResetPosition,
  onAckError,
}) => {
  const badge = STATE_COLOR_LABEL[orbState.state];
  const qualities: OrbQualityTier[] = ['LOW', 'BALANCED', 'HIGH'];

  return (
    <section
      id="orb-settings-section"
      className="bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-400" />
            <h2 className="text-lg font-semibold text-white">Floating Neural AI Orb</h2>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Always-on-top translucent desktop sphere synced to live voice, desktop automation, skill forging, and system alerts
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#141B28] border border-white/10 text-xs text-slate-200">
            <span className={`w-2 h-2 rounded-full ${badge.dot}`} />
            <span className="font-mono">{badge.label}</span>
          </div>

          {orbState.state === 'error' && (
            <button
              type="button"
              onClick={() => void onAckError()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 rounded-lg transition-colors cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
              <span>Acknowledge Error</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#141B28] border border-white/10 cursor-pointer">
          <div>
            <div className="text-xs font-medium text-white">Enable Floating Orb</div>
            <div className="text-[11px] text-slate-400">
              {isElectron
                ? 'Show separate transparent Electron desktop orb'
                : 'Allow floating orb state & preview'}
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => void onUpdateSettings({ enabled: e.target.checked })}
            className="w-4 h-4 accent-amber-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#141B28] border border-white/10 cursor-pointer">
          <div>
            <div className="text-xs font-medium text-white">Always On Top</div>
            <div className="text-[11px] text-slate-400">
              Keep orb visible above all Windows applications
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.alwaysOnTop}
            onChange={(e) => void onUpdateSettings({ alwaysOnTop: e.target.checked })}
            className="w-4 h-4 accent-amber-500 cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#141B28] border border-white/10 cursor-pointer">
          <div>
            <div className="text-xs font-medium text-white">Reduced Motion</div>
            <div className="text-[11px] text-slate-400">
              Calm neural speed & eliminate warning jitter
            </div>
          </div>
          <input
            type="checkbox"
            checked={settings.reducedMotion}
            onChange={(e) => void onUpdateSettings({ reducedMotion: e.target.checked })}
            className="w-4 h-4 accent-amber-500 cursor-pointer"
          />
        </label>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="p-4 rounded-lg bg-[#141B28] border border-white/10 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-200">Orb Diameter</span>
            <span className="font-mono tabular-nums text-amber-400">{settings.sizePx} × {settings.sizePx} px</span>
          </div>
          <input
            type="range"
            min={56}
            max={112}
            step={1}
            value={settings.sizePx}
            onChange={(e) => void onUpdateSettings({ sizePx: Number(e.target.value) })}
            className="w-full accent-amber-500 cursor-pointer"
          />
          <div className="flex justify-between text-[11px] text-slate-500">
            <span>56 px Compact</span>
            <span>75 px Default</span>
            <span>112 px Large</span>
          </div>
        </div>

        <div className="p-4 rounded-lg bg-[#141B28] border border-white/10 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-200">Animation & Glow Intensity</span>
            <span className="font-mono tabular-nums text-amber-400">{Math.round(settings.intensity * 100)}%</span>
          </div>
          <input
            type="range"
            min={0.4}
            max={1.5}
            step={0.05}
            value={settings.intensity}
            onChange={(e) => void onUpdateSettings({ intensity: Number(e.target.value) })}
            className="w-full accent-amber-500 cursor-pointer"
          />
          <div className="flex justify-between text-[11px] text-slate-500">
            <span>40% Subtle</span>
            <span>100% Standard</span>
            <span>150% Vivid</span>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <span className="text-xs font-medium text-slate-300 block">
          Performance & Hardware Quality Preset
        </span>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {qualities.map((tier) => {
            const info = ORB_QUALITY_PRESETS[tier];
            const active = settings.quality === tier;
            return (
              <button
                key={tier}
                type="button"
                onClick={() => void onUpdateSettings({ quality: tier })}
                className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                  active
                    ? 'bg-amber-500/15 border-amber-500/50 text-white'
                    : 'bg-[#141B28] border-white/10 text-slate-300 hover:border-white/25'
                }`}
              >
                <div className="text-xs font-semibold">{tier}</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {info.targetFps} FPS · {info.nodeCount} nodes · {info.particleCount} particles
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
        <div className="p-4 rounded-lg bg-[#141B28] border border-white/10 space-y-3">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.warningSoundEnabled}
                onChange={(e) =>
                  void onUpdateSettings({ warningSoundEnabled: e.target.checked })
                }
                className="w-4 h-4 accent-amber-500 cursor-pointer"
              />
              <span>Error Warning Sound (Crimson Beep)</span>
            </label>
            <button
              type="button"
              onClick={() => playErrorWarningBeep(settings.warningVolume)}
              className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:text-amber-300 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>Test Beep</span>
            </button>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-slate-400 w-14">Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              disabled={!settings.warningSoundEnabled}
              value={settings.warningVolume}
              onChange={(e) => void onUpdateSettings({ warningVolume: Number(e.target.value) })}
              className="flex-1 accent-amber-500 disabled:opacity-40 cursor-pointer"
            />
            <span className="text-[11px] font-mono tabular-nums text-slate-300 w-10 text-right">
              {Math.round(settings.warningVolume * 100)}%
            </span>
          </div>
        </div>

        <div className="p-4 rounded-lg bg-[#141B28] border border-white/10 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-200">Orb Screen Position</div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                {settings.position
                  ? `Saved at (${settings.position.x}, ${settings.position.y})`
                  : 'Default bottom-right corner'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void onResetPosition()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1C2638] hover:bg-[#243147] border border-white/10 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Position</span>
            </button>
          </div>

          {!isElectron && (
            <label className="flex items-center justify-between gap-3 pt-2 border-t border-white/10 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-200">
                  Browser Preview Overlay
                </div>
                <div className="text-[11px] text-slate-400">
                  Show draggable preview orb in web browser mode
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.webPreviewVisible}
                onChange={(e) =>
                  void onUpdateSettings({ webPreviewVisible: e.target.checked })
                }
                className="w-4 h-4 accent-amber-500 cursor-pointer"
              />
            </label>
          )}
        </div>
      </div>
    </section>
  );
};
