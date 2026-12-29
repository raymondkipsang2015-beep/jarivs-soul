import React, { useEffect, useRef, useState } from 'react';
import { NeuralOrbCanvas } from './NeuralOrbCanvas';
import { playErrorWarningBeep } from '../lib/orbAudio';
import { OrbSettings, OrbStateSnapshot } from '../types/jarvis';

interface ElectronOrbBridge {
  isElectron?: boolean;
  getStateAndSettings?: () => Promise<{ state: OrbStateSnapshot | null; settings: OrbSettings }>;
  moveBy?: (dx: number, dy: number) => Promise<unknown>;
  endDrag?: () => Promise<OrbSettings>;
  openMenu?: () => Promise<unknown>;
  setIgnoreMouseEvents?: (ignore: boolean) => Promise<unknown>;
  sendCommand?: (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
  ackError?: (errorId?: string) => Promise<unknown>;
  onState?: (cb: (state: OrbStateSnapshot) => void) => () => void;
  onSettings?: (cb: (settings: OrbSettings) => void) => () => void;
}

const DEFAULT_SETTINGS: OrbSettings = {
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
};

const DEFAULT_STATE: OrbStateSnapshot = {
  state: 'idle',
  priorityRank: 7,
  secondarySpeaking: false,
  audioLevel: 0,
  activeOperationLabel: 'Ready',
  activeOperationId: null,
  errorSequence: 0,
  activeCounts: { error: 0, desktop: 0, skill: 0, speaking: 0, listening: 0, thinking: 0 },
  updatedAt: new Date().toISOString(),
};

export const FloatingOrbWindow: React.FC = () => {
  const [orbState, setOrbState] = useState<OrbStateSnapshot>(DEFAULT_STATE);
  const [settings, setSettings] = useState<OrbSettings>(DEFAULT_SETTINGS);
  const [privacyStatus, setPrivacyStatus] = useState<{ micArmed: boolean; cameraActive: boolean }>({
    micArmed: false,
    cameraActive: false,
  });
  const lastErrorSeqRef = useRef<number>(0);

  useEffect(() => {
    const readPrivacy = () => {
      try {
        const raw = localStorage.getItem('jarvis_privacy_status');
        if (raw) {
          const parsed = JSON.parse(raw) as { micArmed?: boolean; cameraActive?: boolean };
          setPrivacyStatus({
            micArmed: Boolean(parsed.micArmed),
            cameraActive: Boolean(parsed.cameraActive),
          });
        }
      } catch {
        // ignore storage errors
      }
    };
    readPrivacy();
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'jarvis_privacy_status') readPrivacy();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const orbApi = (window as unknown as { jarvisOrb?: ElectronOrbBridge }).jarvisOrb;
    // Start click-through outside the circular orb hit target
    void orbApi?.setIgnoreMouseEvents?.(true);

    void fetch('/api/orb/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { state?: OrbStateSnapshot; settings?: OrbSettings } | null) => {
        if (data?.state) {
          lastErrorSeqRef.current = data.state.errorSequence || 0;
          setOrbState(data.state);
        }
        if (data?.settings) setSettings(data.settings);
      })
      .catch(() => undefined);

    if (orbApi?.getStateAndSettings) {
      void orbApi.getStateAndSettings().then((snap) => {
        if (snap?.state) {
          lastErrorSeqRef.current = snap.state.errorSequence || 0;
          setOrbState(snap.state);
        }
        if (snap?.settings) setSettings(snap.settings);
      });
    }

    const unsubState = orbApi?.onState?.((nextState) => {
      setOrbState(nextState);
    });
    const unsubSettings = orbApi?.onSettings?.((nextSettings) => {
      setSettings(nextSettings);
    });

    const es = new EventSource('/api/orb/stream');
    es.onmessage = (evt) => {
      try {
        const packet = JSON.parse(evt.data) as {
          type?: string;
          state?: OrbStateSnapshot;
          settings?: OrbSettings;
        };
        if (packet.state) setOrbState(packet.state);
        if (packet.settings) setSettings(packet.settings);
      } catch {
        // Ignore malformed SSE packet
      }
    };

    return () => {
      unsubState?.();
      unsubSettings?.();
      es.close();
    };
  }, []);

  useEffect(() => {
    if (orbState.errorSequence > lastErrorSeqRef.current) {
      lastErrorSeqRef.current = orbState.errorSequence;
      if (settings.warningSoundEnabled) {
        playErrorWarningBeep(settings.warningVolume);
      }
    }
  }, [orbState.errorSequence, settings.warningSoundEnabled, settings.warningVolume]);

  const orbApi = (window as unknown as { jarvisOrb?: ElectronOrbBridge }).jarvisOrb;

  const handlePrimaryClick = () => {
    if (orbState.state === 'error') {
      if (orbApi?.ackError) {
        void orbApi.ackError(orbState.errorId);
      } else {
        void fetch('/api/orb/error/ack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ errorId: orbState.errorId }),
        }).catch(() => undefined);
      }
      return;
    }

    if (orbApi?.sendCommand) {
      void orbApi.sendCommand('activate-voice');
    } else {
      void fetch('/api/orb/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'activate-voice' }),
      }).catch(() => undefined);
    }
  };

  const handleOpenMenu = () => {
    if (orbApi?.openMenu) {
      void orbApi.openMenu();
    }
  };

  return (
    <div className="w-screen h-screen flex items-center justify-center bg-transparent overflow-hidden">
      <NeuralOrbCanvas
        visualState={orbState.state}
        audioLevel={orbState.audioLevel}
        secondarySpeaking={orbState.secondarySpeaking}
        sizePx={settings.sizePx}
        quality={settings.quality}
        intensity={settings.intensity}
        reducedMotion={settings.reducedMotion}
        label={orbState.activeOperationLabel}
        micActive={
          orbState.activeCounts.listening > 0 ||
          orbState.state === 'listening' ||
          privacyStatus.micArmed
        }
        cameraActive={privacyStatus.cameraActive}
        onHoverOrbChange={(insideOrb) => {
          void orbApi?.setIgnoreMouseEvents?.(!insideOrb);
        }}
        onPrimaryClick={handlePrimaryClick}
        onOpenMenu={handleOpenMenu}
        onDragDelta={(dx, dy) => {
          void orbApi?.moveBy?.(dx, dy);
        }}
        onDragEnd={() => {
          void orbApi?.endDrag?.();
        }}
      />
    </div>
  );
};
