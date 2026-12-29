import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Ear,
  Eye,
  MessageSquare,
  Mic,
  Power,
  Settings,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { OrbMenuCommand, OrbSettings, OrbStateSnapshot, OrbVisualState } from '../types/jarvis';

interface ElectronOrbBridge {
  getStateAndSettings?: () => Promise<{ state: OrbStateSnapshot | null; settings: OrbSettings }>;
  closeMenu?: () => Promise<unknown>;
  sendCommand?: (command: OrbMenuCommand, payload?: Record<string, unknown>) => Promise<unknown>;
  ackError?: (errorId?: string) => Promise<unknown>;
  onState?: (cb: (state: OrbStateSnapshot) => void) => () => void;
  onSettings?: (cb: (settings: OrbSettings) => void) => () => void;
}

interface OrbCompactMenuWindowProps {
  embedded?: boolean;
  externalState?: OrbStateSnapshot;
  externalSettings?: OrbSettings;
  onCommand?: (command: OrbMenuCommand) => void;
  onClose?: () => void;
}

const STATE_BADGE: Record<OrbVisualState, { label: string; dotClass: string }> = {
  idle: { label: 'IDLE · READY', dotClass: 'bg-blue-400' },
  listening: { label: 'LISTENING', dotClass: 'bg-cyan-400 animate-pulse' },
  thinking: { label: 'THINKING', dotClass: 'bg-indigo-400 animate-pulse' },
  desktop_action: { label: 'DESKTOP ACTION', dotClass: 'bg-purple-400 animate-pulse' },
  speaking: { label: 'SPEAKING', dotClass: 'bg-emerald-400 animate-pulse' },
  skill_forging: { label: 'SKILL FORGING', dotClass: 'bg-amber-400 animate-pulse' },
  error: { label: 'SYSTEM ERROR', dotClass: 'bg-rose-500 animate-pulse' },
};

export const OrbCompactMenuWindow: React.FC<OrbCompactMenuWindowProps> = ({
  embedded = false,
  externalState,
  externalSettings,
  onCommand,
  onClose,
}) => {
  const [orbState, setOrbState] = useState<OrbStateSnapshot>(
    externalState || {
      state: 'idle',
      priorityRank: 7,
      secondarySpeaking: false,
      audioLevel: 0,
      activeOperationLabel: 'Ready',
      activeOperationId: null,
      errorSequence: 0,
      activeCounts: { error: 0, desktop: 0, skill: 0, speaking: 0, listening: 0, thinking: 0 },
      updatedAt: new Date().toISOString(),
    },
  );
  const [settings, setSettings] = useState<OrbSettings>(
    externalSettings || {
      enabled: true,
      sizePx: 75,
      position: null,
      alwaysOnTop: true,
      quality: 'BALANCED',
      intensity: 1,
      reducedMotion: false,
      warningSoundEnabled: true,
      warningVolume: 0.35,
      webPreviewVisible: false,
    },
  );

  useEffect(() => {
    if (externalState) setOrbState(externalState);
  }, [externalState]);

  useEffect(() => {
    if (externalSettings) setSettings(externalSettings);
  }, [externalSettings]);

  useEffect(() => {
    if (embedded) return;
    const orbApi = (window as unknown as { jarvisOrb?: ElectronOrbBridge }).jarvisOrb;

    void fetch('/api/orb/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { state?: OrbStateSnapshot; settings?: OrbSettings } | null) => {
        if (data?.state) setOrbState(data.state);
        if (data?.settings) setSettings(data.settings);
      })
      .catch(() => undefined);

    if (orbApi?.getStateAndSettings) {
      void orbApi.getStateAndSettings().then((snap) => {
        if (snap?.state) setOrbState(snap.state);
        if (snap?.settings) setSettings(snap.settings);
      });
    }

    const unsubState = orbApi?.onState?.((s) => setOrbState(s));
    const unsubSettings = orbApi?.onSettings?.((st) => setSettings(st));

    const es = new EventSource('/api/orb/stream');
    es.onmessage = (evt) => {
      try {
        const packet = JSON.parse(evt.data) as {
          state?: OrbStateSnapshot;
          settings?: OrbSettings;
        };
        if (packet.state) setOrbState(packet.state);
        if (packet.settings) setSettings(packet.settings);
      } catch {
        // ignore
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void orbApi?.closeMenu?.();
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      unsubState?.();
      unsubSettings?.();
      es.close();
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [embedded, onClose]);

  const dispatchCommand = (cmd: OrbMenuCommand) => {
    if (embedded && onCommand) {
      onCommand(cmd);
      onClose?.();
      return;
    }

    const orbApi = (window as unknown as { jarvisOrb?: ElectronOrbBridge }).jarvisOrb;
    if (cmd === 'ack-error') {
      if (orbApi?.ackError) {
        void orbApi.ackError(orbState.errorId);
      } else {
        void fetch('/api/orb/error/ack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ errorId: orbState.errorId }),
        });
      }
      if (cmd === 'ack-error') {
        void orbApi?.closeMenu?.();
      }
      return;
    }

    if (orbApi?.sendCommand) {
      void orbApi.sendCommand(cmd);
    } else {
      void fetch('/api/orb/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd }),
      });
    }
    onClose?.();
  };

  const badge = STATE_BADGE[orbState.state];
  const isBusy =
    orbState.state === 'desktop_action' ||
    orbState.state === 'skill_forging' ||
    orbState.state === 'listening' ||
    orbState.state === 'thinking' ||
    orbState.state === 'speaking';

  return (
    <div
      className={
        embedded
          ? 'w-64 bg-[#0D131F]/95 border border-white/15 rounded-xl p-2.5 text-slate-100 shadow-2xl backdrop-blur-xl space-y-2'
          : 'w-screen h-screen p-1.5 bg-transparent flex items-stretch justify-stretch'
      }
    >
      <div
        className={
          embedded
            ? 'space-y-2'
            : 'w-full h-full bg-[#0D131F]/95 border border-white/15 rounded-xl p-2.5 text-slate-100 shadow-2xl flex flex-col justify-between space-y-2'
        }
      >
        <div className="px-2 py-1.5 rounded-lg bg-[#141C2B] border border-white/10 space-y-0.5">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full shrink-0 ${badge.dotClass}`} />
            <span className="text-[10px] font-mono tracking-wider text-slate-300 font-semibold truncate">
              {badge.label}
            </span>
          </div>
          <p className="text-xs text-white font-medium truncate" title={orbState.activeOperationLabel}>
            {orbState.activeOperationLabel}
          </p>
        </div>

        {orbState.state === 'error' && (
          <button
            type="button"
            onClick={() => dispatchCommand('ack-error')}
            className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 rounded-lg transition-colors cursor-pointer"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>Acknowledge Error</span>
          </button>
        )}

        <div className="space-y-1">
          <button
            type="button"
            onClick={() => dispatchCommand('open-chat')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5 text-blue-400 shrink-0" />
            <span>Open AI Chat</span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('activate-voice')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <span>
              {orbState.activeCounts.listening > 0 ? 'Stop Microphone' : 'Activate Microphone'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('toggle-hands-free')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            <Ear className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
            <span>Toggle Hands-Free Wake</span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('stop-operation')}
            disabled={!isBusy}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-rose-500/20 disabled:opacity-40 disabled:hover:bg-transparent rounded-lg transition-colors cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>Stop Current Operation</span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('view-task')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5 text-purple-400 shrink-0" />
            <span>View Current Task</span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('open-settings')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Open Settings</span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('toggle-mute')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            {settings.warningSoundEnabled ? (
              <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <VolumeX className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span>
              {settings.warningSoundEnabled ? 'Mute Warning Sounds' : 'Unmute Warning Sounds'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('toggle-camera')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-slate-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>Toggle Camera Vision</span>
          </button>

          <button
            type="button"
            onClick={() => dispatchCommand('quit-assistant')}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs text-rose-300 hover:text-rose-100 hover:bg-rose-500/20 rounded-lg transition-colors cursor-pointer"
          >
            <Power className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>Quit Assistant</span>
          </button>
        </div>
      </div>
    </div>
  );
};
