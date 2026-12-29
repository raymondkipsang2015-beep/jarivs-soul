import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  auth,
  completeTaskDoc,
  createMemory,
  createSkillDoc,
  createTaskDoc,
  deleteDesktopTaskDoc,
  deleteMessageDoc,
  ensureUserAnchor,
  loadDesktopTasks,
  loadMemories,
  loadMessages,
  loadSkills,
  loadSoulConfig,
  loadTasks,
  PersistedDesktopTask,
  removeMemory,
  removeSkillDoc,
  removeTaskDoc,
  saveDesktopTaskDoc,
  saveMessageDoc,
  saveSoulConfig,
  signInWithGoogle,
  signOutUser,
  testFirestoreConnection,
  toggleSkillDoc,
} from './lib/firebase';
import { float32ToPcm16Base64, PcmAudioPlayer, resampleFloat32 } from './lib/liveAudio';
import { playErrorWarningBeep } from './lib/orbAudio';
import {
  isWakeWordSupported,
  playWakeChime,
  speakSystemCue,
  startStandbySpeechListener,
  warmUpSpeechVoices,
} from './lib/handsFreeVoice';
import {
  describeApprovalForSpeech,
  matchDesktopVoiceControl,
  matchWakePhrase,
} from '../shared/voiceCommands';
import { parseFastVoiceIntent } from '../shared/fastVoiceIntent';
import { NeuralOrbCanvas } from './components/NeuralOrbCanvas';
import { OrbCompactMenuWindow } from './components/OrbCompactMenuWindow';
import { SoulCoreViewport } from './components/SoulCoreViewport';
import { ChatPanel } from './components/ChatPanel';
import { DesktopAgentBar } from './components/DesktopAgentBar';
import { DesktopAgentPanel } from './components/DesktopAgentPanel';
import { SoulMemoryPanel } from './components/SoulMemoryPanel';
import { SkillForgePanel } from './components/SkillForgePanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import {
  ChatMessage,
  DEFAULT_SKILLS,
  DEFAULT_SOUL,
  DesktopRuntimeStatus,
  DesktopTaskRecord,
  DiagnosticSnapshot,
  ExecutionStep,
  ForgedSkill,
  GroundingSource,
  LaunchTelemetryRecord,
  MemoryCategory,
  MemoryEntry,
  OrbLifecycleEvent,
  OrbMenuCommand,
  OrbSettings,
  OrbStateSnapshot,
  PipelineRun,
  PresenceState,
  ProviderMeta,
  RobotActionCommand,
  RobotCommandRequest,
  SkillPermissionKey,
  SoulConfig,
  TaskItem,
  TaskPriority,
  VoiceName,
  WorkspaceTimer,
} from './types/jarvis';

const DEFAULT_ORB_SETTINGS: OrbSettings = {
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

const DEFAULT_ORB_STATE: OrbStateSnapshot = {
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

type ActiveTab = 'companion' | 'desktop' | 'soul' | 'skills' | 'diagnostics';

const LS_KEYS = {
  soul: 'jarvis_soul_v1_config',
  memories: 'jarvis_soul_v1_memories',
  skills: 'jarvis_soul_v1_skills',
  tasks: 'jarvis_soul_v1_tasks',
  messages: 'jarvis_soul_v1_messages',
  desktopTasks: 'jarvis_soul_v1_desktop_tasks',
  handsFree: 'jarvis_soul_v1_hands_free',
};

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode restriction errors
  }
}

function persistMessagesLocal(msgs: ChatMessage[]): void {
  const sanitized = msgs.slice(-60).map((m) =>
    m.imagePreview && m.imagePreview.length > 2048
      ? { ...m, imagePreview: undefined }
      : m,
  );
  writeLocal(LS_KEYS.messages, sanitized);
}

async function safeReadJson<T extends object = Record<string, unknown>>(
  res: Response,
): Promise<T & { error?: string }> {
  try {
    const text = await res.text();
    if (!text) return {} as T & { error?: string };
    return JSON.parse(text) as T & { error?: string };
  } catch {
    return {} as T & { error?: string };
  }
}

function formatUiError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const msg = err.message?.trim();
  if (!msg) return fallback;
  if (msg.startsWith('{') && msg.endsWith('}')) {
    try {
      const parsed = JSON.parse(msg) as { error?: string; operationType?: string };
      if (parsed.error && /permission|insufficient/i.test(parsed.error)) {
        return 'Permission denied syncing workspace. Check your account verification and permissions.';
      }
      if (parsed.error) return parsed.error;
    } catch {
      // fall through to raw message
    }
  }
  return msg;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('companion');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [firestoreConnected, setFirestoreConnected] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [soul, setSoul] = useState<SoulConfig>(() => {
    const saved = readLocal(LS_KEYS.soul, DEFAULT_SOUL);
    try {
      const migrated = localStorage.getItem('jarvis_voice_female_default_v1');
      if (!migrated) {
        localStorage.setItem('jarvis_voice_female_default_v1', '1');
        if (!saved.voiceName || saved.voiceName === 'Charon' || saved.voiceName === 'Fenrir' || saved.voiceName === 'Puck') {
          const next = { ...saved, voiceName: 'Kore' as VoiceName };
          localStorage.setItem(LS_KEYS.soul, JSON.stringify(next));
          return next;
        }
      }
    } catch {
      // ignore storage migration errors
    }
    return saved;
  });
  const [memories, setMemories] = useState<MemoryEntry[]>(() => readLocal(LS_KEYS.memories, []));
  const [skills, setSkills] = useState<ForgedSkill[]>(() => readLocal(LS_KEYS.skills, DEFAULT_SKILLS));
  const [tasks, setTasks] = useState<TaskItem[]>(() => readLocal(LS_KEYS.tasks, []));
  const [messages, setMessages] = useState<ChatMessage[]>(() => readLocal(LS_KEYS.messages, []));

  const [presenceState, setPresenceState] = useState<PresenceState>('idle');
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [liveConnecting, setLiveConnecting] = useState(false);
  const [handsFreeSupported] = useState<boolean>(() => isWakeWordSupported());
  const [handsFreeEnabled, setHandsFreeEnabled] = useState<boolean>(() =>
    readLocal(LS_KEYS.handsFree, false),
  );
  const [liveTranscriptUser, setLiveTranscriptUser] = useState('');
  const [liveTranscriptAssistant, setLiveTranscriptAssistant] = useState('');
  const [visionMode, setVisionMode] = useState<'off' | 'screen' | 'camera'>('off');
  const [standbyStatus, setStandbyStatus] = useState<'armed' | 'paused' | 'error' | 'stopped'>('stopped');
  const visionModeRef = useRef<'off' | 'screen' | 'camera'>('off');
  visionModeRef.current = visionMode;
  const toggleVisionRef = useRef<(mode: 'screen' | 'camera') => Promise<void>>(async () => undefined);
  const stopVisionRef = useRef<() => void>(() => undefined);
  const describeCameraRef = useRef<(prompt: string) => Promise<void>>(async () => undefined);

  // Share real mic/camera privacy status with the separate transparent floating orb window
  useEffect(() => {
    try {
      localStorage.setItem(
        'jarvis_privacy_status',
        JSON.stringify({
          micArmed: liveConnected || liveConnecting || (handsFreeEnabled && standbyStatus === 'armed'),
          cameraActive: visionMode === 'camera',
        }),
      );
    } catch {
      // ignore storage errors
    }
  }, [liveConnected, liveConnecting, handsFreeEnabled, standbyStatus, visionMode]);
  const [diagnosticSnapshot, setDiagnosticSnapshot] = useState<DiagnosticSnapshot | null>(null);
  const [workspaceTimer, setWorkspaceTimer] = useState<WorkspaceTimer | null>(null);
  const [activePipelineRun, setActivePipelineRun] = useState<PipelineRun | null>(null);
  const [pipelineRuns, setPipelineRuns] = useState<PipelineRun[]>([]);
  const [robotCommands, setRobotCommands] = useState<RobotCommandRequest[]>([]);
  const [desktopStatus, setDesktopStatus] = useState<DesktopRuntimeStatus | null>(null);
  const [desktopTasksHistory, setDesktopTasksHistory] = useState<PersistedDesktopTask[]>(() =>
    readLocal(LS_KEYS.desktopTasks, []),
  );
  const desktopStatusRef = useRef<DesktopRuntimeStatus | null>(null);
  desktopStatusRef.current = desktopStatus;
  const handsFreeEnabledRef = useRef<boolean>(handsFreeEnabled);
  handsFreeEnabledRef.current = handsFreeEnabled;
  const pendingWakeCommandRef = useRef<string>('');
  const lastAnnouncedApprovalIdRef = useRef<string | null>(null);
  const lastStandbyControlAtRef = useRef<number>(0);
  const lastStandbyControlKeyRef = useRef<string>('');
  const toggleLiveSessionRef = useRef<() => Promise<void>>(async () => undefined);
  const wakeTriggeredAtRef = useRef<number>(0);
  const [orbState, setOrbState] = useState<OrbStateSnapshot>(DEFAULT_ORB_STATE);
  const [orbSettings, setOrbSettings] = useState<OrbSettings>(DEFAULT_ORB_SETTINGS);
  const [webOrbMenuOpen, setWebOrbMenuOpen] = useState(false);
  const [webOrbPos, setWebOrbPos] = useState<{ x: number; y: number } | null>(null);
  const isElectron = Boolean(
    (window as unknown as { jarvisOrb?: { isElectron?: boolean } }).jarvisOrb?.isElectron,
  );

  const liveTurnStepsRef = useRef<ExecutionStep[]>([]);
  const lastSavedDesktopSigRef = useRef<Map<string, string>>(new Map());
  const orbStateRef = useRef<OrbStateSnapshot>(DEFAULT_ORB_STATE);
  orbStateRef.current = orbState;
  const orbSettingsRef = useRef<OrbSettings>(DEFAULT_ORB_SETTINGS);
  orbSettingsRef.current = orbSettings;
  const lastOrbErrorSeqRef = useRef<number>(0);
  const lastAudioEmitAtRef = useRef<number>(0);
  const liveSpeechOpIdRef = useRef<string | null>(null);
  const liveSpeechSilentSinceRef = useRef<number>(0);
  const ttsSpeechOpIdRef = useRef<string | null>(null);

  const audioLevelRef = useRef<number>(0);
  const liveSessionTokenRef = useRef<number>(0);
  const playerRef = useRef<PcmAudioPlayer | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);

  const visionStreamRef = useRef<MediaStream | null>(null);
  const visionVideoRef = useRef<HTMLVideoElement | null>(null);
  const visionIntervalRef = useRef<number | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const liveTranscriptUserRef = useRef('');
  const liveTranscriptAssistantRef = useRef('');

  // Keep refs fresh for callbacks
  const userRef = useRef<User | null>(null);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const soulRef = useRef(soul);
  useEffect(() => {
    soulRef.current = soul;
    if (!user) {
      writeLocal(LS_KEYS.soul, soul);
    }
  }, [soul, user]);

  useEffect(() => {
    if (!user) writeLocal(LS_KEYS.memories, memories);
  }, [memories, user]);

  useEffect(() => {
    if (!user) writeLocal(LS_KEYS.skills, skills);
  }, [skills, user]);

  useEffect(() => {
    if (!user) writeLocal(LS_KEYS.tasks, tasks);
  }, [tasks, user]);

  useEffect(() => {
    if (!user) persistMessagesLocal(messages);
  }, [messages, user]);

  useEffect(() => {
    if (!user) writeLocal(LS_KEYS.desktopTasks, desktopTasksHistory);
  }, [desktopTasksHistory, user]);

  useEffect(() => {
    writeLocal(LS_KEYS.handsFree, handsFreeEnabled);
  }, [handsFreeEnabled]);

  const syncDesktopTaskToVault = useCallback(async (task: DesktopTaskRecord) => {
    const stepsSummary = task.steps
      .map((s) => `${s.index}. [${s.status}] ${s.title}${s.verificationSummary ? ` (${s.verificationSummary})` : ''}`)
      .join('\n')
      .slice(0, 4000);
    const recoverySummary = task.recoveryLog
      .map((r) => `${r.failureKind} #${r.attempt}: ${r.strategyApplied}`)
      .join('\n')
      .slice(0, 2000);
    const persisted: PersistedDesktopTask = {
      id: task.id,
      goal: task.goal,
      status: task.status,
      phase: task.phase,
      activeApp: task.activeApp,
      activeWindowTitle: task.activeWindowTitle,
      stepsSummary: stepsSummary || undefined,
      recoverySummary: recoverySummary || undefined,
      outcomeSummary: task.outcomeSummary,
      error: task.error,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };

    const sig = `${task.status}:${task.phase}:${task.steps.length}:${task.recoveryLog.length}:${task.outcomeSummary || ''}:${task.error || ''}`;
    if (lastSavedDesktopSigRef.current.get(task.id) === sig) return;
    lastSavedDesktopSigRef.current.set(task.id, sig);

    setDesktopTasksHistory((prev) => [
      persisted,
      ...prev.filter((item) => item.id !== persisted.id),
    ].slice(0, 30));

    if (userRef.current && (task.status !== 'running' || task.steps.length === 1)) {
      await saveDesktopTaskDoc(userRef.current.uid, persisted).catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    void fetch('/api/desktop/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: DesktopRuntimeStatus | null) => {
        if (data) setDesktopStatus(data);
      })
      .catch(() => undefined);

    const es = new EventSource('/api/desktop/stream');
    es.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as {
          status?: DesktopRuntimeStatus;
          task?: DesktopTaskRecord;
        };
        if (parsed.status) {
          setDesktopStatus(parsed.status);
          const activeT = parsed.status.activeTask;
          if (activeT?.status === 'running') {
            setPresenceState('executing');
          } else if (activeT && activeT.status !== 'awaiting_approval') {
            setPresenceState((curr) => (curr === 'executing' ? 'idle' : curr));
          }
          const pending = activeT?.pendingApproval;
          if (
            handsFreeEnabledRef.current &&
            pending?.id &&
            pending.status === 'pending' &&
            lastAnnouncedApprovalIdRef.current !== pending.id
          ) {
            lastAnnouncedApprovalIdRef.current = pending.id;
            speakSystemCue(describeApprovalForSpeech(pending.summary || 'Sensitive desktop action'));
          }
        }
        if (parsed.task) {
          void syncDesktopTaskToVault(parsed.task);
        }
      } catch {
        // ignore malformed SSE chunk
      }
    };

    const desktopApi = (window as unknown as {
      jarvisDesktop?: {
        onEmergencyStop?: (cb: (payload: { reason?: string }) => void) => () => void;
      };
    }).jarvisDesktop;
    const unsubElectronStop = desktopApi?.onEmergencyStop?.((payload) => {
      void fetch('/api/desktop/emergency-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: payload?.reason || 'Electron global emergency stop' }),
      }).catch(() => undefined);
    });

    const proactiveEs = new EventSource('/api/proactive/stream');
    proactiveEs.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as {
          type?: string;
          alert?: { title?: string; message?: string };
          briefing?: { text?: string };
        };
        if (!handsFreeEnabledRef.current) return;
        if (payload.type === 'alert' && payload.alert?.message) {
          speakSystemCue(`${payload.alert.title || 'System alert'}. ${payload.alert.message}`);
        } else if (payload.type === 'briefing' && payload.briefing?.text) {
          speakSystemCue(payload.briefing.text);
        }
      } catch {
        // ignore malformed SSE chunk
      }
    };

    return () => {
      es.close();
      proactiveEs.close();
      unsubElectronStop?.();
    };
  }, [syncDesktopTaskToVault]);

  const emitOrbEvent = useCallback((event: OrbLifecycleEvent) => {
    void fetch('/api/orb/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    }).catch(() => undefined);
  }, []);

  const handleUpdateOrbSettings = useCallback(async (patch: Partial<OrbSettings>) => {
    const orbApi = (window as unknown as {
      jarvisOrb?: { updateSettings?: (p: Partial<OrbSettings>) => Promise<OrbSettings> };
    }).jarvisOrb;
    if (orbApi?.updateSettings) {
      const updated = await orbApi.updateSettings(patch);
      if (updated) setOrbSettings(updated);
      return;
    }
    const res = await fetch('/api/orb/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await safeReadJson<{ settings?: OrbSettings }>(res);
      if (data.settings) setOrbSettings(data.settings);
    }
  }, []);

  const handleResetOrbPosition = useCallback(async () => {
    setWebOrbPos(null);
    const orbApi = (window as unknown as {
      jarvisOrb?: { resetPosition?: () => Promise<OrbSettings> };
    }).jarvisOrb;
    if (orbApi?.resetPosition) {
      const updated = await orbApi.resetPosition();
      if (updated) setOrbSettings(updated);
      return;
    }
    const res = await fetch('/api/orb/settings/reset-position', { method: 'POST' });
    if (res.ok) {
      const data = await safeReadJson<{ settings?: OrbSettings }>(res);
      if (data.settings) setOrbSettings(data.settings);
    }
  }, []);

  const handleAckOrbError = useCallback(async () => {
    setErrorBanner(null);
    const errId = orbStateRef.current.errorId;
    const orbApi = (window as unknown as {
      jarvisOrb?: { ackError?: (id?: string) => Promise<unknown> };
    }).jarvisOrb;
    if (orbApi?.ackError) {
      await orbApi.ackError(errId);
      return;
    }
    await fetch('/api/orb/error/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ errorId: errId }),
    }).catch(() => undefined);
  }, []);

  const orbCommandHandlerRef = useRef<(cmd: OrbMenuCommand) => void>(() => undefined);

  useEffect(() => {
    void fetch('/api/orb/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { state?: OrbStateSnapshot; settings?: OrbSettings } | null) => {
        if (data?.state) {
          lastOrbErrorSeqRef.current = data.state.errorSequence || 0;
          setOrbState(data.state);
        }
        if (data?.settings) setOrbSettings(data.settings);
      })
      .catch(() => undefined);

    const orbEs = new EventSource('/api/orb/stream');
    orbEs.onmessage = (evt) => {
      try {
        const packet = JSON.parse(evt.data) as {
          type?: string;
          state?: OrbStateSnapshot;
          settings?: OrbSettings;
          command?: OrbMenuCommand;
        };
        if (packet.state) setOrbState(packet.state);
        if (packet.settings) setOrbSettings(packet.settings);
        if (packet.type === 'command' && packet.command) {
          orbCommandHandlerRef.current(packet.command);
        }
      } catch {
        // ignore malformed SSE chunk
      }
    };

    const orbApi = (window as unknown as {
      jarvisOrb?: {
        onSettings?: (cb: (s: OrbSettings) => void) => () => void;
        onCommand?: (cb: (pkt: { command?: OrbMenuCommand }) => void) => () => void;
      };
    }).jarvisOrb;

    const unsubOrbSettings = orbApi?.onSettings?.((nextSettings) => {
      setOrbSettings(nextSettings);
    });
    const unsubOrbCommand = orbApi?.onCommand?.((pkt) => {
      if (pkt?.command) {
        orbCommandHandlerRef.current(pkt.command);
      }
    });

    return () => {
      orbEs.close();
      unsubOrbSettings?.();
      unsubOrbCommand?.();
    };
  }, []);

  useEffect(() => {
    if (orbState.errorSequence > lastOrbErrorSeqRef.current) {
      lastOrbErrorSeqRef.current = orbState.errorSequence;
      if (!isElectron && orbSettings.warningSoundEnabled) {
        playErrorWarningBeep(orbSettings.warningVolume);
      }
    }
  }, [isElectron, orbSettings.warningSoundEnabled, orbSettings.warningVolume, orbState.errorSequence]);

  useEffect(() => {
    playerRef.current = new PcmAudioPlayer();
    let raf = 0;
    const meterLoop = () => {
      const player = playerRef.current;
      const now = performance.now();
      if (player) {
        const outLvl = player.getOutputLevel();
        if (outLvl > 0.01) {
          audioLevelRef.current = outLvl;
        } else {
          audioLevelRef.current = Math.max(0, audioLevelRef.current * 0.85);
        }

        if (liveSpeechOpIdRef.current) {
          if (player.hasActiveAudio()) {
            liveSpeechSilentSinceRef.current = 0;
          } else {
            if (liveSpeechSilentSinceRef.current === 0) {
              liveSpeechSilentSinceRef.current = now;
            } else if (now - liveSpeechSilentSinceRef.current > 240) {
              const finishedId = liveSpeechOpIdRef.current;
              liveSpeechOpIdRef.current = null;
              liveSpeechSilentSinceRef.current = 0;
              emitOrbEvent({ type: 'voice:speech-finished', operationId: finishedId });
              setPresenceState((curr) => (curr === 'speaking' ? 'listening' : curr));
            }
          }
        }

        const isSpeechOrMicActive =
          Boolean(wsRef.current && wsRef.current.readyState === WebSocket.OPEN) ||
          Boolean(liveSpeechOpIdRef.current) ||
          Boolean(ttsSpeechOpIdRef.current) ||
          player.hasActiveAudio();

        if (isSpeechOrMicActive && now - lastAudioEmitAtRef.current >= 48) {
          lastAudioEmitAtRef.current = now;
          emitOrbEvent({
            type: 'voice:audio-level',
            level: Number(Math.min(1, Math.max(outLvl, audioLevelRef.current)).toFixed(3)),
            source: player.hasActiveAudio() ? 'tts' : 'mic',
          });
        }
      }
      raf = requestAnimationFrame(meterLoop);
    };
    raf = requestAnimationFrame(meterLoop);

    return () => {
      cancelAnimationFrame(raf);
      playerRef.current?.dispose();
    };
  }, [emitOrbEvent]);

  const collectDiagnostics = useCallback(async (): Promise<DiagnosticSnapshot> => {
    let geminiReady = false;
    try {
      const res = await fetch('/api/health');
      const data = await safeReadJson<{ anyAiConfigured?: boolean; geminiConfigured?: boolean }>(res);
      geminiReady = Boolean(data.anyAiConfigured ?? data.geminiConfigured);
    } catch {
      geminiReady = false;
    }

    let gpuRenderer = 'Unavailable';
    let webglReady = false;
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (gl) {
        webglReady = true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        gpuRenderer = ext
          ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
          : String(gl.getParameter(gl.RENDERER));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      webglReady = false;
    }

    let micPermission = 'prompt';
    try {
      if (navigator.permissions?.query) {
        const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        micPermission = status.state;
      }
    } catch {
      micPermission = 'unknown';
    }

    const navWithMem = navigator as Navigator & { deviceMemory?: number; gpu?: unknown };
    const snap: DiagnosticSnapshot = {
      timestamp: new Date().toISOString(),
      browserOnline: navigator.onLine,
      cpuCores: navigator.hardwareConcurrency || 1,
      memoryGb: navWithMem.deviceMemory || null,
      gpuRenderer,
      webglReady,
      webgpuSupported: Boolean(navWithMem.gpu),
      audioContextReady: typeof AudioContext !== 'undefined',
      micPermission,
      screenShareSupported: Boolean(navigator.mediaDevices?.getDisplayMedia),
      cameraSupported: Boolean(navigator.mediaDevices?.getUserMedia),
      firestoreConnected,
      geminiReady,
      viewportSize: `${window.innerWidth} x ${window.innerHeight}`,
    };
    setDiagnosticSnapshot(snap);
    return snap;
  }, [firestoreConnected]);

  const refreshPipelineRuns = useCallback(async () => {
    try {
      const res = await fetch('/api/skills/pipeline');
      if (!res.ok) return;
      const data = await safeReadJson<{ runs?: PipelineRun[] }>(res);
      if (Array.isArray(data.runs)) {
        setPipelineRuns(data.runs);
      }
    } catch {
      // ignore transient network error
    }
  }, []);

  useEffect(() => {
    void refreshPipelineRuns();
  }, [refreshPipelineRuns]);

  useEffect(() => {
    if (activeTab === 'skills') {
      void refreshPipelineRuns();
    }
  }, [activeTab, refreshPipelineRuns]);

  useEffect(() => {
    void testFirestoreConnection().then((ok) => {
      setFirestoreConnected(ok);
    });
  }, []);

  useEffect(() => {
    if (activeTab === 'diagnostics') {
      void collectDiagnostics();
    }
  }, [activeTab, collectDiagnostics]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) return;

      try {
        await ensureUserAnchor(nextUser);
        const [remoteSoul, remoteMems, remoteSkills, remoteTasks, remoteMsgs, remoteDesktopTasks] = await Promise.all([
          loadSoulConfig(nextUser.uid),
          loadMemories(nextUser.uid),
          loadSkills(nextUser.uid),
          loadTasks(nextUser.uid),
          loadMessages(nextUser.uid),
          loadDesktopTasks(nextUser.uid),
        ]);

        if (remoteSoul) {
          const alreadyMigrated = (() => {
            try {
              return localStorage.getItem('jarvis_voice_female_default_v2') === '1';
            } catch {
              return true;
            }
          })();
          if (
            !alreadyMigrated &&
            (remoteSoul.voiceName === 'Charon' ||
              remoteSoul.voiceName === 'Fenrir' ||
              remoteSoul.voiceName === 'Puck')
          ) {
            try {
              localStorage.setItem('jarvis_voice_female_default_v2', '1');
            } catch {
              // ignore
            }
            const migratedSoul: SoulConfig = { ...remoteSoul, voiceName: 'Kore' };
            setSoul(migratedSoul);
            void saveSoulConfig(nextUser.uid, migratedSoul).catch(() => undefined);
          } else {
            try {
              localStorage.setItem('jarvis_voice_female_default_v2', '1');
            } catch {
              // ignore
            }
            setSoul(remoteSoul);
          }
        } else {
          try {
            localStorage.setItem('jarvis_voice_female_default_v2', '1');
          } catch {
            // ignore
          }
          await saveSoulConfig(nextUser.uid, DEFAULT_SOUL);
          setSoul(DEFAULT_SOUL);
        }

        if (remoteSkills.length > 0) {
          setSkills(remoteSkills);
        } else {
          await Promise.all(DEFAULT_SKILLS.map((sk) => createSkillDoc(nextUser.uid, sk)));
          setSkills(DEFAULT_SKILLS);
        }

        setMemories(remoteMems);
        setTasks(remoteTasks);
        setMessages(remoteMsgs);
        setDesktopTasksHistory(remoteDesktopTasks);
      } catch (err) {
        setErrorBanner(formatUiError(err, 'Failed to synchronize workspace.'));
      }
    });
    return () => unsub();
  }, []);

  const addMemoryHandler = useCallback(
    async (fact: string, category: MemoryCategory, source: 'user' | 'jarvis' = 'user') => {
      const id = makeId('mem');
      const entry: MemoryEntry = {
        id,
        fact,
        category,
        source,
        createdAt: new Date().toISOString(),
      };
      setMemories((prev) => [entry, ...prev]);
      if (userRef.current) {
        await createMemory(userRef.current.uid, id, fact, category, source);
      }
    },
    [],
  );

  const createTaskHandler = useCallback(async (title: string, priority: TaskPriority) => {
    const id = makeId('task');
    const now = new Date().toISOString();
    const item: TaskItem = {
      id,
      title,
      status: 'open',
      priority,
      createdAt: now,
      updatedAt: now,
    };
    setTasks((prev) => [item, ...prev]);
    if (userRef.current) {
      await createTaskDoc(userRef.current.uid, id, title, priority);
    }
  }, []);

  const createSkillHandler = useCallback(
    async (
      name: string,
      description: string,
      instruction: string,
      extra?: Partial<Pick<ForgedSkill, 'kind' | 'code' | 'parametersJson' | 'testReport'>>,
    ) => {
      const now = new Date().toISOString();
      const skill: ForgedSkill = {
        id: makeId('skill'),
        name,
        description,
        instruction,
        kind: extra?.kind || 'directive',
        code: extra?.code,
        parametersJson: extra?.parametersJson,
        testReport: extra?.testReport,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      };
      setSkills((prev) => [...prev, skill]);
      if (userRef.current) {
        await createSkillDoc(userRef.current.uid, skill);
      }
      return skill;
    },
    [],
  );

  const buildSoulPayload = useCallback(
    () => ({
      name: soulRef.current.name,
      archetype: soulRef.current.archetype,
      autonomyLevel: soulRef.current.autonomyLevel,
      soulMarkdown: soulRef.current.soulMarkdown,
      memories: memories.slice(0, 20).map((m) => ({ fact: m.fact, category: m.category })),
      skills: skills.map((s) => ({
        name: s.name,
        description: s.description,
        instruction: s.instruction,
        kind: s.kind || 'directive',
        code: s.code,
        parametersJson: s.parametersJson,
        enabled: s.enabled,
      })),
      tasks: tasks.slice(0, 15).map((t) => ({
        title: t.title,
        status: t.status,
        priority: t.priority,
      })),
    }),
    [memories, skills, tasks],
  );

  const startPipelineHandler = useCallback(
    async (goal: string): Promise<PipelineRun> => {
      setPresenceState('thinking');
      try {
        const res = await fetch('/api/skills/pipeline/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ goal, soulContext: buildSoulPayload() }),
        });
        const data = await safeReadJson<{ run?: PipelineRun }>(res);
        if (!res.ok || !data.run) {
          throw new Error(data.error || `Failed to start skill engineering pipeline (HTTP ${res.status}).`);
        }
        const run = data.run;
        setActivePipelineRun(run);
        void refreshPipelineRuns();
        return run;
      } finally {
        setPresenceState('idle');
      }
    },
    [buildSoulPayload, refreshPipelineRuns],
  );

  const inventPipelineHandler = useCallback(async (): Promise<PipelineRun> => {
    setPresenceState('thinking');
    try {
      const res = await fetch('/api/skills/pipeline/invent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ soulContext: buildSoulPayload() }),
      });
      const data = await safeReadJson<{ run?: PipelineRun }>(res);
      if (!res.ok || !data.run) {
        throw new Error(data.error || `Autonomous skill invention failed (HTTP ${res.status}).`);
      }
      const run = data.run;
      setActivePipelineRun(run);
      void refreshPipelineRuns();
      return run;
    } finally {
      setPresenceState('idle');
    }
  }, [buildSoulPayload, refreshPipelineRuns]);

  const savedPipelineIdsRef = useRef<Set<string>>(new Set());

  const persistCompletedPipelineSkill = useCallback(
    async (run: PipelineRun) => {
      if (
        run.status === 'completed' &&
        run.finalSkill &&
        !savedPipelineIdsRef.current.has(run.id)
      ) {
        savedPipelineIdsRef.current.add(run.id);
        await createSkillHandler(
          run.finalSkill.name,
          run.finalSkill.description,
          run.finalSkill.instruction,
          {
            kind: run.finalSkill.kind,
            code: run.finalSkill.code,
            parametersJson: run.finalSkill.parametersJson,
            testReport: run.finalSkill.testReport,
          },
        );
      }
    },
    [createSkillHandler],
  );

  useEffect(() => {
    if (!activePipelineRun || activePipelineRun.status !== 'running') return;
    setPresenceState('executing');
    const id = window.setInterval(() => {
      void (async () => {
        try {
          const res = await fetch(
            `/api/skills/pipeline/${encodeURIComponent(activePipelineRun.id)}`,
          );
          if (!res.ok) return;
          const data = await safeReadJson<{ run?: PipelineRun }>(res);
          if (!data.run) return;
          setActivePipelineRun(data.run);
          setPipelineRuns((prev) =>
            prev.some((r) => r.id === data.run?.id)
              ? prev.map((r) => (r.id === data.run?.id ? data.run! : r))
              : [data.run!, ...prev],
          );
          if (data.run.status !== 'running') {
            setPresenceState('idle');
            await persistCompletedPipelineSkill(data.run);
            void refreshPipelineRuns();
          }
        } catch {
          // ignore transient poll error
        }
      })();
    }, 1200);
    return () => window.clearInterval(id);
  }, [
    activePipelineRun?.id,
    activePipelineRun?.status,
    persistCompletedPipelineSkill,
    refreshPipelineRuns,
  ]);

  const approvePipelineHandler = useCallback(
    async (
      runId: string,
      decision: {
        approvedDependencies: string[];
        rejectedDependencies: string[];
        restrictedPermissions: SkillPermissionKey[];
      },
    ): Promise<PipelineRun> => {
      setPresenceState('executing');
      const res = await fetch(`/api/skills/pipeline/${encodeURIComponent(runId)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(decision),
      });
      const data = await safeReadJson<{ run?: PipelineRun }>(res);
      if (!res.ok || !data.run) {
        setPresenceState('idle');
        throw new Error(data.error || `Pipeline execution failed (HTTP ${res.status}).`);
      }
      const run = data.run;
      setActivePipelineRun(run);
      void refreshPipelineRuns();
      if (run.status !== 'running') {
        setPresenceState('idle');
        await persistCompletedPipelineSkill(run);
      }
      return run;
    },
    [persistCompletedPipelineSkill, refreshPipelineRuns],
  );

  const revisePipelineHandler = useCallback(
    async (
      runId: string,
      feedback: {
        modificationNotes?: string;
        rejectedDependencies?: string[];
        restrictedPermissions?: SkillPermissionKey[];
      },
    ): Promise<PipelineRun> => {
      setPresenceState('thinking');
      try {
        const res = await fetch(`/api/skills/pipeline/${encodeURIComponent(runId)}/revise`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(feedback),
        });
        const data = await safeReadJson<{ run?: PipelineRun }>(res);
        if (!res.ok || !data.run) {
          throw new Error(data.error || `Plan revision failed (HTTP ${res.status}).`);
        }
        const run = data.run;
        setActivePipelineRun(run);
        void refreshPipelineRuns();
        return run;
      } finally {
        setPresenceState('idle');
      }
    },
    [refreshPipelineRuns],
  );

  const rejectPipelineHandler = useCallback(
    async (runId: string, reason?: string): Promise<PipelineRun> => {
      const res = await fetch(`/api/skills/pipeline/${encodeURIComponent(runId)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await safeReadJson<{ run?: PipelineRun }>(res);
      if (!res.ok || !data.run) {
        throw new Error(data.error || `Plan rejection failed (HTTP ${res.status}).`);
      }
      const run = data.run;
      setActivePipelineRun(run);
      void refreshPipelineRuns();
      return run;
    },
    [refreshPipelineRuns],
  );

  useEffect(() => {
    if (!workspaceTimer?.running) return;
    const id = window.setInterval(() => {
      setWorkspaceTimer((prev) => {
        if (!prev || !prev.running) return prev;
        if (prev.remainingSeconds <= 1) {
          return { ...prev, remainingSeconds: 0, running: false };
        }
        return { ...prev, remainingSeconds: prev.remainingSeconds - 1 };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [workspaceTimer?.running]);

  const appendMessage = useCallback(async (msg: ChatMessage) => {
    setMessages((prev) => [...prev, msg]);
    if (userRef.current) {
      await saveMessageDoc(userRef.current.uid, msg).catch(() => undefined);
    }
  }, []);

  const speakText = useCallback(
    async (text: string, voiceOverride?: VoiceName) => {
      const clean = text.trim();
      if (!clean) return;
      if (ttsSpeechOpIdRef.current) {
        emitOrbEvent({ type: 'voice:speech-finished', operationId: ttsSpeechOpIdRef.current });
        ttsSpeechOpIdRef.current = null;
      }
      const ttsOpId = makeId('tts');
      ttsSpeechOpIdRef.current = ttsOpId;
      try {
        playerRef.current?.prewarm();
        setPresenceState('speaking');
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: clean,
            voiceName: voiceOverride || soulRef.current.voiceName || 'Kore',
          }),
        });
        if (ttsSpeechOpIdRef.current !== ttsOpId) {
          return;
        }
        const data = await safeReadJson<{ audioBase64?: string }>(res);
        if (!res.ok || !data.audioBase64) {
          throw new Error(data.error || `Speech generation failed (HTTP ${res.status}).`);
        }
        if (ttsSpeechOpIdRef.current !== ttsOpId) {
          return;
        }
        emitOrbEvent({
          type: 'voice:speech-started',
          operationId: ttsOpId,
          label: 'Speaking (TTS)',
        });
        await playerRef.current?.playWavBase64(data.audioBase64, () => {
          if (ttsSpeechOpIdRef.current === ttsOpId) {
            ttsSpeechOpIdRef.current = null;
          }
          emitOrbEvent({ type: 'voice:speech-finished', operationId: ttsOpId });
          setPresenceState((curr) => (curr === 'speaking' ? 'idle' : curr));
        });
      } catch (err) {
        if (ttsSpeechOpIdRef.current !== ttsOpId) {
          return;
        }
        ttsSpeechOpIdRef.current = null;
        emitOrbEvent({ type: 'voice:speech-finished', operationId: ttsOpId });
        const errMsg = formatUiError(err, 'Unable to play speech.');
        emitOrbEvent({
          type: 'system:error',
          message: errMsg,
          code: 'TTS_ERROR',
          source: 'tts',
        });
        setPresenceState('idle');
        setErrorBanner(errMsg);
      }
    },
    [emitOrbEvent],
  );

  const executeToolActions = useCallback(
    async (actions: Array<{ type: string; args: Record<string, unknown> }>): Promise<string[]> => {
      const labels: string[] = [];
      for (const act of actions) {
        if (act.type === 'remember_fact') {
          const fact = String(act.args.fact || '').trim();
          const catRaw = String(act.args.category || 'other');
          const allowedCats: MemoryCategory[] = [
            'preference',
            'context',
            'project',
            'identity',
            'other',
          ];
          const category = allowedCats.includes(catRaw as MemoryCategory)
            ? (catRaw as MemoryCategory)
            : 'other';
          if (fact) {
            await addMemoryHandler(fact, category, 'jarvis');
            labels.push(`Saved memory: "${fact.slice(0, 48)}"`);
          }
        } else if (act.type === 'create_task') {
          const title = String(act.args.title || '').trim();
          const priRaw = String(act.args.priority || 'normal');
          const priority: TaskPriority =
            priRaw === 'low' || priRaw === 'high' ? priRaw : 'normal';
          if (title) {
            await createTaskHandler(title, priority);
            labels.push(`Queued task: "${title.slice(0, 48)}"`);
          }
        } else if (act.type === 'forge_skill') {
          const name = String(act.args.name || '').trim();
          const description = String(act.args.description || name).trim();
          const instruction = String(act.args.instruction || '').trim();
          if (name && instruction) {
            await createSkillHandler(name, description, instruction);
            labels.push(`Forged skill: "${name}"`);
          }
        } else if (act.type === 'skill_pipeline_proposal') {
          const proposedRun = act.args.run as PipelineRun | undefined;
          if (proposedRun) {
            setActivePipelineRun(proposedRun);
            setPipelineRuns((prev) => [
              proposedRun,
              ...prev.filter((r) => r.id !== proposedRun.id),
            ]);
            labels.push(
              `Stage 5 Approval Gate: "${proposedRun.plan?.skillName || 'New Skill'}" waiting for permission`,
            );
          }
        } else if (act.type === 'auto_forge_skill') {
          const forged = act.args.skill as
            | {
                name: string;
                description: string;
                instruction: string;
                kind: 'executable';
                code: string;
                parametersJson: string;
                testReport: string;
              }
            | undefined;
          if (forged?.name && forged?.code) {
            await createSkillHandler(forged.name, forged.description, forged.instruction, {
              kind: forged.kind,
              code: forged.code,
              parametersJson: forged.parametersJson,
              testReport: forged.testReport,
            });
            labels.push(`Auto-forged "${forged.name}" (${forged.testReport})`);
          }
        } else if (act.type === 'executed_forged_skill') {
          const name = String(act.args.name || 'Tool');
          const ok = Boolean(act.args.ok);
          const ms = Number(act.args.durationMs || 0);
          labels.push(`${ok ? 'Ran' : 'Error in'} "${name}" (${ms}ms)`);
        } else if (act.type === 'manage_timer') {
          const action = String(act.args.action || 'start');
          const secs = Math.max(5, Math.min(86400, Number(act.args.seconds || 300)));
          const label = String(act.args.label || 'Focus Timer').slice(0, 48);
          if (action === 'clear') {
            setWorkspaceTimer(null);
            labels.push('Cleared workspace timer');
          } else if (action === 'pause') {
            setWorkspaceTimer((prev) => (prev ? { ...prev, running: false } : prev));
            labels.push('Paused timer');
          } else if (action === 'resume') {
            setWorkspaceTimer((prev) => (prev ? { ...prev, running: true } : prev));
            labels.push('Resumed timer');
          } else if (action === 'reset') {
            setWorkspaceTimer((prev) =>
              prev ? { ...prev, remainingSeconds: prev.totalSeconds, running: false } : prev,
            );
            labels.push('Reset timer');
          } else {
            setWorkspaceTimer({
              id: makeId('timer'),
              label,
              totalSeconds: secs,
              remainingSeconds: secs,
              running: true,
            });
            labels.push(`Started timer "${label}" (${secs}s)`);
          }
        } else if (act.type === 'run_diagnostic') {
          await collectDiagnostics();
          labels.push('Ran live subsystem diagnostic');
        } else if (act.type === 'control_robot') {
          const allowedCmds = new Set<RobotActionCommand>([
            'walk_forward',
            'walk_backward',
            'strafe_left',
            'strafe_right',
            'turn_left',
            'turn_right',
            'run_forward',
            'stop',
            'come_closer',
            'wave',
            'sit',
            'stand',
            'kneel',
            'point',
            'look_at_user',
            'look_around',
          ]);
          const cmdRaw = String(act.args.command || '').trim() as RobotActionCommand;
          if (allowedCmds.has(cmdRaw)) {
            const dur =
              typeof act.args.durationSec === 'number' && act.args.durationSec > 0
                ? Math.min(act.args.durationSec, 8)
                : undefined;
            setRobotCommands((prev) => [
              ...prev.slice(-24),
              {
                id: makeId('rcmd'),
                command: cmdRaw,
                durationSec: dur,
              },
            ]);
            labels.push(`Robot action: ${cmdRaw.replace(/_/g, ' ')}`);
          }
        } else if (act.type === 'desktop_observed') {
          const activeWin = String(act.args.activeWindow || 'Screen');
          const count = Number(act.args.elementsCount || 0);
          labels.push(`Observed ${activeWin} (${count} UI elements)`);
        } else if (act.type === 'desktop_control_started') {
          const goal = String(act.args.goal || 'Desktop workflow');
          labels.push(`Started Desktop Agent: "${goal.slice(0, 48)}"`);
        }
      }
      return labels;
    },
    [addMemoryHandler, collectDiagnostics, createSkillHandler, createTaskHandler],
  );

  const handleSendMessage = async (
    text: string,
    attachment?: { base64: string; mimeType: string; preview: string } | null,
  ) => {
    setErrorBanner(null);
    const userMsg: ChatMessage = {
      id: makeId('msg'),
      role: 'user',
      content: text,
      imagePreview: attachment?.preview,
      createdAt: new Date().toISOString(),
    };
    await appendMessage(userMsg);
    setPresenceState('thinking');

    try {
      const historyPayload = messages.slice(-12).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history: historyPayload,
          imageBase64: attachment?.base64,
          imageMimeType: attachment?.mimeType,
          soulContext: {
            name: soul.name,
            archetype: soul.archetype,
            autonomyLevel: soul.autonomyLevel,
            soulMarkdown: soul.soulMarkdown,
            memories: memories.slice(0, 25).map((m) => ({ fact: m.fact, category: m.category })),
            skills: skills.map((s) => ({
              name: s.name,
              description: s.description,
              instruction: s.instruction,
              kind: s.kind || 'directive',
              code: s.code,
              parametersJson: s.parametersJson,
              enabled: s.enabled,
            })),
            tasks: tasks.slice(0, 20).map((t) => ({
              title: t.title,
              status: t.status,
              priority: t.priority,
            })),
          },
        }),
      });

      const data = await safeReadJson<{
        text?: string;
        toolActions?: Array<{ type: string; args: Record<string, unknown> }>;
        steps?: ExecutionStep[];
        sources?: GroundingSource[];
        providerMeta?: ProviderMeta;
      }>(res);

      if (!res.ok) {
        throw new Error(data.error || `Failed to get response from Jarvis-Soul (HTTP ${res.status}).`);
      }

      let toolSummary: string | undefined;
      if (data.toolActions && data.toolActions.length > 0) {
        setPresenceState('executing');
        const executed = await executeToolActions(data.toolActions);
        if (executed.length > 0) {
          toolSummary = executed.join(' · ');
        }
      }

      const pipelineRunId = data.steps?.find((s) => s.pipelineRunId)?.pipelineRunId;
      const replyText = data.text || 'Done.';
      const assistantMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'assistant',
        content: replyText,
        toolSummary,
        steps: data.steps,
        pipelineRunId,
        sources: data.sources,
        providerMeta: data.providerMeta,
        createdAt: new Date().toISOString(),
      };
      await appendMessage(assistantMsg);

      if (autoSpeak) {
        await speakText(replyText);
      } else {
        setPresenceState('idle');
      }
    } catch (err) {
      setPresenceState('idle');
      const errMsg = formatUiError(err, 'Request failed.');
      setErrorBanner(errMsg);
      emitOrbEvent({
        type: 'system:error',
        message: errMsg,
        code: 'CHAT_CLIENT_ERROR',
        source: 'chat',
      });
    }
  };

  // Vision Capture Helpers
  const stopVision = useCallback(() => {
    if (visionIntervalRef.current) {
      window.clearInterval(visionIntervalRef.current);
      visionIntervalRef.current = null;
    }
    visionStreamRef.current?.getTracks().forEach((t) => t.stop());
    visionStreamRef.current = null;
    if (visionVideoRef.current) {
      visionVideoRef.current.srcObject = null;
    }
    setVisionMode('off');
  }, []);

  const captureVisionFrame = useCallback((): {
    base64: string;
    mimeType: string;
    preview: string;
    width: number;
    height: number;
  } | null => {
    const video = visionVideoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
    if (!captureCanvasRef.current) {
      captureCanvasRef.current = document.createElement('canvas');
    }
    const canvas = captureCanvasRef.current;
    const maxW = 960;
    const scale = Math.min(1, maxW / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    return {
      base64: dataUrl.slice(commaIdx + 1),
      mimeType: 'image/jpeg',
      preview: dataUrl,
      width: canvas.width,
      height: canvas.height,
    };
  }, []);

  const toggleVision = async (requested: 'screen' | 'camera') => {
    setErrorBanner(null);
    if (visionMode === requested) {
      stopVision();
      return;
    }
    stopVision();
    try {
      const stream =
        requested === 'screen'
          ? await navigator.mediaDevices.getDisplayMedia({ video: true })
          : await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });

      visionStreamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      track.onended = () => stopVision();

      setVisionMode(requested);

      setTimeout(() => {
        if (visionVideoRef.current) {
          visionVideoRef.current.srcObject = stream;
          void visionVideoRef.current.play();
        }
      }, 50);

      // Stream max 1 FPS to Live API and Desktop Perception frame buffer (only while explicitly active)
      visionIntervalRef.current = window.setInterval(() => {
        const frame = captureVisionFrame();
        if (!frame) return;
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'video', video: frame.base64 }));
        }
        void fetch('/api/desktop/vision-frame', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base64: frame.base64,
            mimeType: frame.mimeType,
            width: frame.width,
            height: frame.height,
            scaleFactor: window.devicePixelRatio || 1,
            sourceLabel: requested === 'screen' ? 'Browser Screen Share' : 'Authorized Webcam Feed',
          }),
        }).catch(() => undefined);
      }, 1000);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : `Unable to access ${requested} feed.`,
      );
      stopVision();
    }
  };

  const describeCurrentCameraFrame = async (userPrompt: string) => {
    // Never secretly activate camera: explicitly call toggleVision('camera') which triggers browser permission prompt
    if (visionMode !== 'camera') {
      await toggleVision('camera');
      await new Promise((r) => window.setTimeout(r, 900));
    }
    const frame = captureVisionFrame();
    if (!frame) {
      speakSystemCue('Camera is active, but no video frame is ready yet. Please try again in a moment.');
      return;
    }
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: userPrompt || 'Look at this live camera image and briefly describe what is happening.',
          imageBase64: frame.base64,
          imageMimeType: frame.mimeType,
          history: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          soulContext: {
            name: soul.name,
            archetype: soul.archetype,
            autonomyLevel: soul.autonomyLevel,
            soulMarkdown: soul.soulMarkdown,
            memories: memories.slice(0, 12).map((m) => ({ fact: m.fact, category: m.category })),
            skills: [],
            tasks: [],
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { reply?: string; error?: string };
      if (!res.ok) {
        const msg =
          res.status === 429
            ? 'Vision analysis hit the AI quota limit right now. Please try again shortly.'
            : data.error || `Camera analysis failed (HTTP ${res.status}).`;
        setErrorBanner(msg);
        speakSystemCue(msg);
        return;
      }
      if (data.reply) {
        speakSystemCue(data.reply.slice(0, 260));
      }
    } catch {
      speakSystemCue('Could not reach the vision service right now.');
    }
  };
  toggleVisionRef.current = toggleVision;
  stopVisionRef.current = stopVision;
  describeCameraRef.current = describeCurrentCameraFrame;

  // Live Voice Session Helpers
  const stopLiveSession = useCallback(() => {
    liveSessionTokenRef.current += 1;
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
      void inputAudioCtxRef.current.close();
      inputAudioCtxRef.current = null;
    }
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;

    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (liveSpeechOpIdRef.current) {
      emitOrbEvent({ type: 'voice:speech-finished', operationId: liveSpeechOpIdRef.current });
      liveSpeechOpIdRef.current = null;
      liveSpeechSilentSinceRef.current = 0;
    }
    playerRef.current?.interrupt();
    setLiveConnected(false);
    setLiveConnecting(false);
    setLiveTranscriptUser('');
    setLiveTranscriptAssistant('');
    liveTranscriptUserRef.current = '';
    liveTranscriptAssistantRef.current = '';
    setPresenceState('idle');
  }, [emitOrbEvent]);

  const toggleLiveSession = async () => {
    setErrorBanner(null);
    if (liveConnected || liveConnecting) {
      stopLiveSession();
      return;
    }

    const sessionToken = ++liveSessionTokenRef.current;
    setLiveConnecting(true);
    try {
      playerRef.current?.ensureContext();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (liveSessionTokenRef.current !== sessionToken) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      micStreamRef.current = stream;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (liveSessionTokenRef.current !== sessionToken) {
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: 'init',
            voiceName: soulRef.current.voiceName,
            soulContext: {
              name: soulRef.current.name,
              archetype: soulRef.current.archetype,
              autonomyLevel: soulRef.current.autonomyLevel,
              soulMarkdown: soulRef.current.soulMarkdown,
              memories: memories.slice(0, 25).map((m) => ({ fact: m.fact, category: m.category })),
              skills: skills.map((s) => ({
                name: s.name,
                description: s.description,
                instruction: s.instruction,
                kind: s.kind || 'directive',
                code: s.code,
                parametersJson: s.parametersJson,
                enabled: s.enabled,
              })),
              tasks: tasks.slice(0, 20).map((t) => ({
                title: t.title,
                status: t.status,
                priority: t.priority,
              })),
            },
          }),
        );
      };

      ws.onmessage = async (event) => {
        let msg: {
          type: string;
          data?: string;
          text?: string;
          error?: string;
          message?: string;
          approvalId?: string;
          action?: string | { type: string; args: Record<string, unknown> };
        };
        try {
          msg = JSON.parse(String(event.data || '{}')) as typeof msg;
        } catch {
          return;
        }

        if (msg.type === 'ready') {
          setLiveConnecting(false);
          setLiveConnected(true);
          setPresenceState('listening');
          playerRef.current?.prewarm();

          const queuedWakeCmd = pendingWakeCommandRef.current.trim();
          if (queuedWakeCmd && ws.readyState === WebSocket.OPEN) {
            pendingWakeCommandRef.current = '';
            ws.send(JSON.stringify({ type: 'text', text: queuedWakeCmd }));
          }

          const inputCtx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
          if (inputCtx.state === 'suspended') {
            await inputCtx.resume().catch(() => undefined);
          }
          if (liveSessionTokenRef.current !== sessionToken) {
            void inputCtx.close();
            return;
          }
          inputAudioCtxRef.current = inputCtx;
          const source = inputCtx.createMediaStreamSource(stream);
          // 1024 samples @ 16kHz = 64ms packets (4x lower capture latency than 4096 / 256ms).
          const processor = inputCtx.createScriptProcessor(1024, 1, 1);
          const silentSink = inputCtx.createGain();
          silentSink.gain.value = 0;
          processorRef.current = processor;

          source.connect(processor);
          // Route through a zero-gain sink so onaudioprocess fires without blasting mic feedback to speakers.
          processor.connect(silentSink);
          silentSink.connect(inputCtx.destination);

          processor.onaudioprocess = (e) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            const rawChannel = e.inputBuffer.getChannelData(0);
            const pcm16k =
              inputCtx.sampleRate === 16000
                ? rawChannel
                : resampleFloat32(rawChannel, inputCtx.sampleRate, 16000);
            let sumSq = 0;
            for (let i = 0; i < pcm16k.length; i++) {
              sumSq += pcm16k[i] * pcm16k[i];
            }
            const rms = Math.sqrt(sumSq / pcm16k.length);
            if (rms > audioLevelRef.current) {
              audioLevelRef.current = Math.min(1, rms * 4.5);
            }
            const b64 = float32ToPcm16Base64(pcm16k);
            ws.send(JSON.stringify({ type: 'audio', audio: b64 }));
          };
        } else if (msg.type === 'audio' && msg.data) {
          setPresenceState('speaking');
          if (!liveSpeechOpIdRef.current) {
            const liveTtsId = makeId('live_tts');
            liveSpeechOpIdRef.current = liveTtsId;
            liveSpeechSilentSinceRef.current = 0;
            emitOrbEvent({
              type: 'voice:speech-started',
              operationId: liveTtsId,
              label: 'Speaking (Live Voice)',
            });
          }
          playerRef.current?.enqueuePcmChunk(msg.data);
        } else if (msg.type === 'inputTranscript' && msg.text) {
          liveTranscriptUserRef.current += msg.text;
          setLiveTranscriptUser(liveTranscriptUserRef.current);
        } else if (msg.type === 'outputTranscript' && msg.text) {
          liveTranscriptAssistantRef.current += msg.text;
          setLiveTranscriptAssistant(liveTranscriptAssistantRef.current);
        } else if (msg.type === 'interrupted') {
          playerRef.current?.interrupt();
          if (liveSpeechOpIdRef.current) {
            emitOrbEvent({ type: 'voice:speech-finished', operationId: liveSpeechOpIdRef.current });
            liveSpeechOpIdRef.current = null;
            liveSpeechSilentSinceRef.current = 0;
          }
          setPresenceState('listening');
        } else if (msg.type === 'turnComplete') {
          const uText = liveTranscriptUserRef.current.trim();
          const aText = liveTranscriptAssistantRef.current.trim();
          const turnSteps = [...liveTurnStepsRef.current];
          liveTranscriptUserRef.current = '';
          liveTranscriptAssistantRef.current = '';
          liveTurnStepsRef.current = [];
          setLiveTranscriptUser('');
          setLiveTranscriptAssistant('');
          if (uText) {
            await appendMessage({
              id: makeId('msg'),
              role: 'user',
              content: uText,
              createdAt: new Date().toISOString(),
            });
          }
          if (aText) {
            await appendMessage({
              id: makeId('msg'),
              role: 'assistant',
              content: aText,
              steps: turnSteps.length > 0 ? turnSteps : undefined,
              pipelineRunId: turnSteps.find((s) => s.pipelineRunId)?.pipelineRunId,
              createdAt: new Date().toISOString(),
            });
          }
          setPresenceState('listening');
        } else if (msg.type === 'desktopPrompt' && msg.text) {
          if (!msg.approvalId || lastAnnouncedApprovalIdRef.current !== msg.approvalId) {
            if (msg.approvalId) lastAnnouncedApprovalIdRef.current = msg.approvalId;
            speakSystemCue(msg.text);
          }
        } else if (msg.type === 'voiceControl' && typeof msg.action === 'string') {
          if (msg.message) speakSystemCue(msg.message);
          if (msg.action === 'sleep') {
            stopLiveSession();
          }
        } else if (msg.type === 'toolAction' && msg.action && typeof msg.action === 'object') {
          const toolAction = msg.action;
          setPresenceState('executing');
          const labels = await executeToolActions([toolAction]);
          const proposedRun =
            toolAction.type === 'skill_pipeline_proposal'
              ? (toolAction.args.run as PipelineRun | undefined)
              : undefined;
          liveTurnStepsRef.current.push({
            step: liveTurnStepsRef.current.length + 1,
            kind: toolAction.type,
            title: labels[0] || toolAction.type,
            status: proposedRun ? 'awaiting_approval' : 'completed',
            input: proposedRun ? { goal: proposedRun.goal } : toolAction.args,
            pipelineRunId: proposedRun?.id,
          });
        } else if (msg.type === 'error') {
          const errMsg = msg.error || 'Live voice session encountered an error.';
          setErrorBanner(errMsg);
          emitOrbEvent({
            type: 'system:error',
            message: errMsg,
            code: 'LIVE_WS_ERROR',
            source: 'live_voice',
          });
          stopLiveSession();
        } else if (msg.type === 'closed') {
          stopLiveSession();
        }
      };

      ws.onerror = () => {
        const errMsg = 'Live voice WebSocket connection failed.';
        setErrorBanner(errMsg);
        emitOrbEvent({
          type: 'system:error',
          message: errMsg,
          code: 'LIVE_WS_CONNECT_FAILED',
          source: 'live_voice',
        });
        stopLiveSession();
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          stopLiveSession();
        }
      };
    } catch (err) {
      const errMsg = formatUiError(err, 'Unable to start Live Voice.');
      setErrorBanner(errMsg);
      emitOrbEvent({
        type: 'system:error',
        message: errMsg,
        code: 'MIC_ACCESS_ERROR',
        source: 'microphone',
      });
      stopLiveSession();
    }
  };
  toggleLiveSessionRef.current = toggleLiveSession;

  const toggleHandsFree = useCallback(() => {
    if (!handsFreeSupported) {
      setErrorBanner('Hands-Free wake word requires a browser with Speech Recognition support.');
      return;
    }
    setErrorBanner(null);
    setHandsFreeEnabled((prev) => {
      const next = !prev;
      speakSystemCue(
        next
          ? `Hands-free mode armed. Say Hey ${soulRef.current.name || 'Jarvis'} anytime.`
          : 'Hands-free mode off.',
      );
      return next;
    });
  }, [handsFreeSupported]);

  // Standby wake-word & spoken approval/emergency-stop listener (active when Live Voice is off)
  useEffect(() => {
    warmUpSpeechVoices();
    if (!handsFreeEnabled || !handsFreeSupported || liveConnected || liveConnecting) {
      return;
    }

    const handle = startStandbySpeechListener({
      onTranscript: (text, isFinal) => {
        const status = desktopStatusRef.current;
        const activeTask = status?.activeTask;
        const hasPendingApproval = Boolean(activeTask?.pendingApproval?.status === 'pending');
        const hasActiveTask = Boolean(
          activeTask &&
            (activeTask.status === 'running' ||
              activeTask.status === 'paused' ||
              activeTask.status === 'awaiting_approval'),
        );

        const voiceAction = matchDesktopVoiceControl(text, {
          hasPendingApproval,
          hasActiveTask,
          emergencyStopped: status?.emergencyStopped,
        });
        if (voiceAction) {
          const now = Date.now();
          const key = `${voiceAction}:${activeTask?.pendingApproval?.id || activeTask?.id || 'global'}`;
          if (key === lastStandbyControlKeyRef.current && now - lastStandbyControlAtRef.current < 2500) {
            return;
          }
          lastStandbyControlKeyRef.current = key;
          lastStandbyControlAtRef.current = now;

          if (voiceAction === 'emergency_stop') {
            speakSystemCue('Emergency stop activated.');
            void fetch('/api/desktop/emergency-stop', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reason: 'Spoken emergency stop in hands-free mode' }),
            }).catch(() => undefined);
          } else if (voiceAction === 'freeze_screen') {
            void fetch('/api/desktop/freeze', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ frozen: true, reason: 'Spoken command: Freeze screen' }),
            })
              .then((r) => r.json())
              .then((d: { note?: string }) => speakSystemCue(d.note || 'Freeze overlay requested.'))
              .catch(() => speakSystemCue('Could not activate screen freeze.'));
          } else if (voiceAction === 'unfreeze_screen') {
            void fetch('/api/desktop/freeze', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ frozen: false, reason: 'Spoken command: Unfreeze screen' }),
            })
              .then(() => speakSystemCue('Screen unfrozen.'))
              .catch(() => speakSystemCue('Could not unfreeze screen.'));
          } else if (voiceAction === 'reset_emergency') {
            speakSystemCue('Emergency stop cleared.');
            void fetch('/api/desktop/emergency-reset', { method: 'POST' }).catch(() => undefined);
          } else if (voiceAction === 'approve' && activeTask?.id) {
            speakSystemCue('Approved. Continuing.');
            void fetch(`/api/desktop/agent/${encodeURIComponent(activeTask.id)}/approve`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ approved: true, approveAllSafeForTask: false }),
            }).catch(() => undefined);
          } else if (voiceAction === 'approve_safe_task' && activeTask?.id) {
            speakSystemCue('Approved for this task.');
            void fetch(`/api/desktop/agent/${encodeURIComponent(activeTask.id)}/approve`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ approved: true, approveAllSafeForTask: true }),
            }).catch(() => undefined);
          } else if (voiceAction === 'deny' && activeTask?.id) {
            speakSystemCue('Action rejected and stopped.');
            void fetch(`/api/desktop/agent/${encodeURIComponent(activeTask.id)}/approve`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ approved: false, approveAllSafeForTask: false }),
            }).catch(() => undefined);
          } else if (voiceAction === 'pause' && activeTask?.id) {
            speakSystemCue('Task paused.');
            void fetch(`/api/desktop/agent/${encodeURIComponent(activeTask.id)}/pause`, {
              method: 'POST',
            }).catch(() => undefined);
          } else if (voiceAction === 'resume' && activeTask?.id) {
            speakSystemCue('Task resumed.');
            void fetch(`/api/desktop/agent/${encodeURIComponent(activeTask.id)}/resume`, {
              method: 'POST',
            }).catch(() => undefined);
          }
          return;
        }

        const wake = matchWakePhrase(text, soulRef.current.name);
        if (!wake.matched) return;
        const now = Date.now();
        if (now - wakeTriggeredAtRef.current < 1800) return;

        // Wait briefly for final utterance if user is still speaking a trailing command
        if (!isFinal && wake.trailingCommand.length > 0 && wake.trailingCommand.length < 18) {
          return;
        }

        wakeTriggeredAtRef.current = now;
        const trailing = wake.trailingCommand.trim();
        // Fast-path: execute ordinary PC commands in milliseconds without waiting for a Live WS handshake.
        if (trailing && parseFastVoiceIntent(trailing)) {
          playWakeChime();
          void fetch('/api/desktop/voice-command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: trailing, approved: false }),
          })
            .then((r) => r.json())
            .then(
              (res: {
                spokenReply?: string;
                ok?: boolean;
                data?: { clientAction?: 'open_camera' | 'close_camera' | 'describe_camera' };
              }) => {
                const clientAction = res?.data?.clientAction;
                if (clientAction === 'open_camera') {
                  if (visionModeRef.current !== 'camera') void toggleVisionRef.current('camera');
                } else if (clientAction === 'close_camera') {
                  stopVisionRef.current();
                } else if (clientAction === 'describe_camera') {
                  void describeCameraRef.current(trailing);
                  return;
                }
                if (res?.spokenReply) {
                  speakSystemCue(res.spokenReply);
                }
              },
            )
            .catch(() => {
              speakSystemCue('Could not execute that command right now.');
            });
          return;
        }
        pendingWakeCommandRef.current = trailing;
        playWakeChime();
        void toggleLiveSessionRef.current();
      },
      onStatus: (status) => {
        setStandbyStatus(status);
      },
      onError: (code) => {
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setHandsFreeEnabled(false);
          setErrorBanner('Microphone permission blocked for Hands-Free wake mode.');
        }
      },
    });

    return () => {
      handle?.stop();
    };
  }, [handsFreeEnabled, handsFreeSupported, liveConnected, liveConnecting]);

  orbCommandHandlerRef.current = (cmd: OrbMenuCommand) => {
    if (cmd === 'open-chat') {
      setActiveTab('companion');
    } else if (cmd === 'activate-voice') {
      void toggleLiveSession();
    } else if (cmd === 'toggle-hands-free') {
      toggleHandsFree();
    } else if (cmd === 'toggle-camera') {
      void toggleVision('camera');
    } else if (cmd === 'quit-assistant') {
      stopVision();
      stopLiveSession();
      const orbApi = (window as unknown as { jarvisOrb?: { sendCommand?: (c: string) => Promise<unknown> } }).jarvisOrb;
      void orbApi?.sendCommand?.('quit-assistant');
    } else if (cmd === 'stop-operation') {
      if (liveConnected || liveConnecting) {
        stopLiveSession();
      }
      if (ttsSpeechOpIdRef.current) {
        emitOrbEvent({ type: 'voice:speech-finished', operationId: ttsSpeechOpIdRef.current });
        ttsSpeechOpIdRef.current = null;
      }
      playerRef.current?.interrupt();
      void fetch('/api/desktop/emergency-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Stopped from Floating Neural Orb' }),
      }).catch(() => undefined);
    } else if (cmd === 'view-task') {
      if (orbStateRef.current.state === 'skill_forging') {
        setActiveTab('skills');
      } else {
        setActiveTab('desktop');
      }
    } else if (cmd === 'open-settings') {
      setActiveTab('soul');
      window.setTimeout(() => {
        document.getElementById('orb-settings-section')?.scrollIntoView({ behavior: 'smooth' });
      }, 80);
    } else if (cmd === 'toggle-mute') {
      void handleUpdateOrbSettings({
        warningSoundEnabled: !orbSettingsRef.current.warningSoundEnabled,
      });
    } else if (cmd === 'ack-error') {
      void handleAckOrbError();
    }
  };

  useEffect(() => {
    return () => {
      stopLiveSession();
      stopVision();
    };
  }, [stopLiveSession, stopVision]);

  const handleSaveSoul = async (next: SoulConfig) => {
    setSoul(next);
    if (user) {
      await saveSoulConfig(user.uid, next);
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'contextUpdate',
          soulContext: {
            name: next.name,
            archetype: next.archetype,
            autonomyLevel: next.autonomyLevel,
            soulMarkdown: next.soulMarkdown,
            memories: memories.slice(0, 25).map((m) => ({ fact: m.fact, category: m.category })),
            skills: skills.map((s) => ({
              name: s.name,
              description: s.description,
              instruction: s.instruction,
              kind: s.kind || 'directive',
              code: s.code,
              parametersJson: s.parametersJson,
              enabled: s.enabled,
            })),
            tasks: tasks.slice(0, 20).map((t) => ({
              title: t.title,
              status: t.status,
              priority: t.priority,
            })),
          },
        }),
      );
    }
  };

  const handleClearHistory = async () => {
    const prev = [...messages];
    setMessages([]);
    if (user) {
      await Promise.all(prev.map((m) => deleteMessageDoc(user.uid, m.id)));
    }
  };

  const handleAuthAction = async () => {
    setErrorBanner(null);
    try {
      if (user) {
        await signOutUser();
      } else {
        await signInWithGoogle();
      }
    } catch (err) {
      setErrorBanner(formatUiError(err, 'Authentication action failed.'));
    }
  };

  return (
    <div className="min-h-screen bg-[#090C12] text-slate-100 flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="h-16 px-6 border-b border-white/10 flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Brand Wordmark */}
        <button
          onClick={() => setActiveTab('companion')}
          className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          {soul.name || 'Jarvis-Soul'}
        </button>

        {/* Zone 2: 5 Clean Single-Line Nav Links */}
        <nav className="flex items-center gap-6 overflow-x-auto">
          {(
            [
              { id: 'companion', label: 'Companion' },
              { id: 'desktop', label: 'Desktop Agent' },
              { id: 'soul', label: 'Soul & Memory' },
              { id: 'skills', label: 'Skill Forge' },
              { id: 'diagnostics', label: 'Diagnostics' },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'text-white border-amber-500'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="shrink-0">
          <button
            onClick={() => void handleAuthAction()}
            disabled={!authReady}
            className="px-4 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-100 border border-white/15 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {user ? `Sign Out (${user.displayName?.split(' ')[0] || 'Synced'})` : 'Sign In to Sync'}
          </button>
        </div>
      </header>

      {/* Error Notice */}
      {(errorBanner || orbState.state === 'error') && (
        <div className="mx-6 mt-4 px-4 py-2.5 bg-rose-500/15 border border-rose-500/35 rounded-lg flex items-center justify-between gap-4 text-xs text-rose-200">
          <span>{errorBanner || orbState.errorMessage || 'System error alert active on Floating Neural Orb.'}</span>
          <button
            onClick={() => void handleAckOrbError()}
            className="text-rose-300 hover:text-white font-medium whitespace-nowrap cursor-pointer"
          >
            {orbState.state === 'error' ? 'Acknowledge Error' : 'Dismiss'}
          </button>
        </div>
      )}

      {/* Stage 5 Approval Gate Prompt when viewing another tab */}
      {activeTab !== 'skills' &&
        (activePipelineRun?.status === 'awaiting_plan_approval' ||
          activePipelineRun?.status === 'awaiting_dependency_approval') && (
          <div className="mx-6 mt-4 px-4 py-2.5 bg-amber-500/15 border border-amber-500/40 rounded-lg flex flex-wrap items-center justify-between gap-4 text-xs text-amber-200">
            <span>
              Approval Gate (Stage 5): Implementation plan ready for{' '}
              <strong className="text-white">
                {activePipelineRun.plan?.skillName || 'new skill'}
              </strong>
              . Nothing has been created or installed yet.
            </span>
            <button
              onClick={() => setActiveTab('skills')}
              className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold rounded-lg text-xs whitespace-nowrap cursor-pointer"
            >
              Review & Approve Plan
            </button>
          </div>
        )}

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto p-6">
        {activeTab === 'companion' && (
          <div className="flex flex-col h-[calc(100vh-7.5rem)] min-h-[600px]">
            <DesktopAgentBar
              status={desktopStatus}
              onOpenDesktopTab={() => setActiveTab('desktop')}
              onEmergencyStop={() => {
                void fetch('/api/desktop/emergency-stop', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ reason: 'Emergency Stop pressed in Companion bar' }),
                }).catch(() => undefined);
              }}
              onResetEmergencyStop={() => {
                void fetch('/api/desktop/emergency-reset', { method: 'POST' }).catch(() => undefined);
              }}
              onPauseTask={(taskId) => {
                void fetch(`/api/desktop/agent/${encodeURIComponent(taskId)}/pause`, {
                  method: 'POST',
                }).catch(() => undefined);
              }}
              onResumeTask={(taskId) => {
                void fetch(`/api/desktop/agent/${encodeURIComponent(taskId)}/resume`, {
                  method: 'POST',
                }).catch(() => undefined);
              }}
              onSpeakBriefing={() => {
                void fetch('/api/proactive/briefing', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({}),
                })
                  .then((r) => r.json())
                  .then((data: { briefing?: { text?: string } }) => {
                    if (data.briefing?.text) {
                      speakSystemCue(data.briefing.text);
                    }
                  })
                  .catch(() => undefined);
              }}
            />
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 min-h-0">
            {/* Left/Center Stage: 3D Jarvis-Soul Embodied Presence */}
            <div className="lg:col-span-7 relative h-full min-h-[420px]">
              <SoulCoreViewport
                presenceState={presenceState}
                audioLevelRef={audioLevelRef}
                liveConnected={liveConnected}
                liveConnecting={liveConnecting}
                handsFreeEnabled={handsFreeEnabled}
                handsFreeSupported={handsFreeSupported}
                visionMode={visionMode}
                autoSpeak={autoSpeak}
                onToggleLive={() => void toggleLiveSession()}
                onToggleHandsFree={toggleHandsFree}
                onToggleVision={(mode) => void toggleVision(mode)}
                onToggleAutoSpeak={() => setAutoSpeak((v) => !v)}
                soulName={soul.name || 'Jarvis-Soul'}
                voiceName={soul.voiceName}
                robotCommands={robotCommands}
              />

              {/* Live Workspace Timer (controlled via chat, voice, or direct clicks) */}
              {workspaceTimer && (
                <div className="absolute top-16 left-4 z-10 bg-[#10151F]/95 border border-white/12 rounded-xl px-3.5 py-2.5 space-y-1.5 min-w-[190px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium text-slate-200 truncate">
                      {workspaceTimer.label}
                    </span>
                    <button
                      onClick={() => setWorkspaceTimer(null)}
                      className="text-[11px] text-slate-500 hover:text-slate-200 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <div className="text-xl font-mono tabular-nums font-semibold text-amber-400">
                    {String(Math.floor(workspaceTimer.remainingSeconds / 60)).padStart(2, '0')}:
                    {String(workspaceTimer.remainingSeconds % 60).padStart(2, '0')}
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      onClick={() =>
                        setWorkspaceTimer((prev) =>
                          prev ? { ...prev, running: !prev.running } : prev,
                        )
                      }
                      className="text-slate-300 hover:text-white cursor-pointer"
                    >
                      {workspaceTimer.running ? 'Pause' : 'Resume'}
                    </button>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <button
                      onClick={() =>
                        setWorkspaceTimer((prev) =>
                          prev
                            ? { ...prev, remainingSeconds: prev.totalSeconds, running: false }
                            : prev,
                        )
                      }
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}

              {/* Clear privacy status indicators for Mic wake-word & active Camera */}
              <div className="absolute top-4 left-4 z-10 flex items-center gap-2 pointer-events-auto">
                <button
                  type="button"
                  onClick={toggleHandsFree}
                  title="Click to arm or disable wake-word listening"
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono cursor-pointer transition-colors ${
                    liveConnected
                      ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                      : handsFreeEnabled && standbyStatus === 'armed'
                        ? 'bg-blue-500/20 border-blue-400/40 text-blue-200'
                        : handsFreeEnabled && standbyStatus === 'paused'
                          ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                          : 'bg-[#0E131D]/90 border-white/15 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      liveConnected
                        ? 'bg-cyan-400 animate-pulse'
                        : handsFreeEnabled && standbyStatus === 'armed'
                          ? 'bg-sky-400 animate-pulse'
                          : handsFreeEnabled && standbyStatus === 'paused'
                            ? 'bg-amber-400'
                            : 'bg-slate-600'
                    }`}
                  />
                  <span>
                    {liveConnected
                      ? 'MIC LIVE'
                      : handsFreeEnabled
                        ? standbyStatus === 'armed'
                          ? 'MIC ARMED'
                          : standbyStatus === 'paused'
                            ? 'MIC RECOVERING'
                            : 'MIC ON'
                        : 'MIC OFF'}
                  </span>
                </button>

                {visionMode === 'camera' && (
                  <button
                    type="button"
                    onClick={stopVision}
                    title="Camera is active — click to stop"
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border bg-rose-500/20 border-rose-400/50 text-rose-200 text-[11px] font-mono cursor-pointer"
                  >
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                    <span>CAM ON</span>
                  </button>
                )}
              </div>

              {/* Subtle Picture-in-Picture preview when Screen or Camera Vision is active */}
              {visionMode !== 'off' && (
                <div className="absolute top-4 right-4 z-10 w-44 rounded-lg overflow-hidden border border-white/15 bg-[#090C12] shadow-lg">
                  <video
                    ref={visionVideoRef}
                    muted
                    playsInline
                    className="w-full aspect-video object-cover"
                  />
                  <div className="px-2.5 py-1 text-[10px] font-mono text-emerald-400 bg-[#0E131D] border-t border-white/10">
                    {visionMode === 'screen' ? 'Screen Vision Active' : 'Camera Vision Active'}
                  </div>
                </div>
              )}
            </div>

            {/* Right Stage: Dialogue & Tool Stream */}
            <div className="lg:col-span-5 h-full min-h-[420px]">
              <ChatPanel
                messages={messages}
                presenceState={presenceState}
                liveTranscriptUser={liveTranscriptUser}
                liveTranscriptAssistant={liveTranscriptAssistant}
                visionActive={visionMode !== 'off'}
                onCaptureVisionFrame={captureVisionFrame}
                onSendMessage={handleSendMessage}
                onSpeakText={(t) => speakText(t)}
                onClearHistory={() => void handleClearHistory()}
                onInspectPipelineRun={(runId) => {
                  if (runId) {
                    const match = pipelineRuns.find((r) => r.id === runId);
                    if (match) setActivePipelineRun(match);
                  }
                  setActiveTab('skills');
                }}
                soulName={soul.name || 'Jarvis-Soul'}
              />
            </div>
            </div>
          </div>
        )}

        {activeTab === 'desktop' && (
          <DesktopAgentPanel
            status={desktopStatus}
            persistedTasks={desktopTasksHistory}
            browserScreenShareActive={visionMode === 'screen'}
            onToggleBrowserScreenShare={() => void toggleVision('screen')}
            onObserve={async (opts) => {
              const res = await fetch('/api/desktop/observe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(opts),
              });
              const data = await safeReadJson(res);
              if (!res.ok) throw new Error(data.error || `Observation failed (HTTP ${res.status}).`);
            }}
            onStartTask={async (goal) => {
              const res = await fetch('/api/desktop/agent/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ goal }),
              });
              const data = await safeReadJson(res);
              if (!res.ok) throw new Error(data.error || `Unable to start desktop task (HTTP ${res.status}).`);
            }}
            onApproveTask={async (taskId, approved, approveAllSafeForTask) => {
              const res = await fetch(`/api/desktop/agent/${encodeURIComponent(taskId)}/approve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ approved, approveAllSafeForTask }),
              });
              const data = await safeReadJson(res);
              if (!res.ok) throw new Error(data.error || `Approval action failed (HTTP ${res.status}).`);
            }}
            onPauseTask={async (taskId) => {
              const res = await fetch(`/api/desktop/agent/${encodeURIComponent(taskId)}/pause`, {
                method: 'POST',
              });
              const data = await safeReadJson(res);
              if (!res.ok) throw new Error(data.error || `Pause failed (HTTP ${res.status}).`);
            }}
            onResumeTask={async (taskId) => {
              const res = await fetch(`/api/desktop/agent/${encodeURIComponent(taskId)}/resume`, {
                method: 'POST',
              });
              const data = await safeReadJson(res);
              if (!res.ok) throw new Error(data.error || `Resume failed (HTTP ${res.status}).`);
            }}
            onEmergencyStop={async () => {
              const res = await fetch('/api/desktop/emergency-stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: 'Emergency Stop clicked in Desktop Agent panel' }),
              });
              if (!res.ok) {
                const data = await safeReadJson(res);
                throw new Error(data.error || `Emergency stop failed (HTTP ${res.status}).`);
              }
            }}
            onResetEmergencyStop={async () => {
              const res = await fetch('/api/desktop/emergency-reset', { method: 'POST' });
              if (!res.ok) {
                const data = await safeReadJson(res);
                throw new Error(data.error || `Reset emergency stop failed (HTTP ${res.status}).`);
              }
            }}
            onDirectAction={async (kind, payload) => {
              const res = await fetch('/api/desktop/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ kind, payload }),
              });
              const data = await safeReadJson(res);
              if (!res.ok) throw new Error(data.error || `Desktop action failed (HTTP ${res.status}).`);
            }}
            onGuiLaunch={async (appName, forceFreshLaunch) => {
              const res = await fetch('/api/desktop/gui-launch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ appName, forceFreshLaunch }),
              });
              const data = await safeReadJson<{ telemetry?: LaunchTelemetryRecord }>(res);
              if (!res.ok || !data.telemetry) {
                throw new Error(data.error || `GUI launch request failed (HTTP ${res.status}).`);
              }
              return data.telemetry;
            }}
            onDeletePersistedTask={async (taskId) => {
              setDesktopTasksHistory((prev) => prev.filter((t) => t.id !== taskId));
              if (user) await deleteDesktopTaskDoc(user.uid, taskId);
            }}
          />
        )}

        {activeTab === 'soul' && (
          <SoulMemoryPanel
            soul={soul}
            memories={memories}
            orbState={orbState}
            orbSettings={orbSettings}
            isElectron={isElectron}
            onSaveSoul={handleSaveSoul}
            onAddMemory={(fact, cat) => addMemoryHandler(fact, cat, 'user')}
            onDeleteMemory={async (id) => {
              setMemories((prev) => prev.filter((m) => m.id !== id));
              if (user) await removeMemory(user.uid, id);
            }}
            onPreviewVoice={(v) =>
              speakText(`Jarvis-Soul audio calibration online. Voice profile ${v} ready.`, v)
            }
            onUpdateOrbSettings={handleUpdateOrbSettings}
            onResetOrbPosition={handleResetOrbPosition}
            onAckOrbError={handleAckOrbError}
          />
        )}

        {activeTab === 'skills' && (
          <SkillForgePanel
            skills={skills}
            tasks={tasks}
            activePipelineRun={activePipelineRun}
            pipelineRuns={pipelineRuns}
            onSelectPipelineRun={(run) => setActivePipelineRun(run)}
            onRefreshPipelineRuns={refreshPipelineRuns}
            onStartPipeline={startPipelineHandler}
            onInventPipeline={inventPipelineHandler}
            onApprovePipeline={approvePipelineHandler}
            onRevisePipeline={revisePipelineHandler}
            onRejectPipeline={rejectPipelineHandler}
            onClearPipelineRun={() => setActivePipelineRun(null)}
            onCreateSkill={(name, description, instruction) =>
              createSkillHandler(name, description, instruction).then(() => undefined)
            }
            onToggleSkill={async (id, enabled) => {
              setSkills((prev) =>
                prev.map((s) =>
                  s.id === id ? { ...s, enabled, updatedAt: new Date().toISOString() } : s,
                ),
              );
              if (user) await toggleSkillDoc(user.uid, id, enabled);
            }}
            onDeleteSkill={async (id) => {
              setSkills((prev) => prev.filter((s) => s.id !== id));
              if (user) await removeSkillDoc(user.uid, id);
            }}
            onCreateTask={createTaskHandler}
            onCompleteTask={async (id) => {
              setTasks((prev) =>
                prev.map((t) =>
                  t.id === id
                    ? { ...t, status: 'completed', updatedAt: new Date().toISOString() }
                    : t,
                ),
              );
              if (user) await completeTaskDoc(user.uid, id);
            }}
            onDeleteTask={async (id) => {
              setTasks((prev) => prev.filter((t) => t.id !== id));
              if (user) await removeTaskDoc(user.uid, id);
            }}
          />
        )}

        {activeTab === 'diagnostics' && (
          <DiagnosticsPanel
            snapshot={diagnosticSnapshot}
            onRefreshSnapshot={collectDiagnostics}
            orbState={orbState}
            orbSettings={orbSettings}
          />
        )}
      </main>

      {/* Optional Browser Preview Floating Orb Overlay when enabled outside Electron */}
      {!isElectron && orbSettings.enabled && orbSettings.webPreviewVisible && (
        <div
          className="fixed z-50"
          style={
            webOrbPos
              ? { left: webOrbPos.x, top: webOrbPos.y }
              : { right: 20, bottom: 20 }
          }
        >
          {webOrbMenuOpen && (
            <div className="mb-2 flex justify-end">
              <OrbCompactMenuWindow
                embedded
                externalState={orbState}
                externalSettings={orbSettings}
                onCommand={(cmd) => orbCommandHandlerRef.current(cmd)}
                onClose={() => setWebOrbMenuOpen(false)}
              />
            </div>
          )}
          <NeuralOrbCanvas
            visualState={orbState.state}
            audioLevel={orbState.audioLevel}
            secondarySpeaking={orbState.secondarySpeaking}
            sizePx={orbSettings.sizePx}
            quality={orbSettings.quality}
            intensity={orbSettings.intensity}
            reducedMotion={orbSettings.reducedMotion}
            label={orbState.activeOperationLabel}
            onPrimaryClick={() => {
              if (orbState.state === 'error') {
                void handleAckOrbError();
              } else {
                void toggleLiveSession();
              }
            }}
            onOpenMenu={() => setWebOrbMenuOpen((v) => !v)}
            onDragDelta={(dx, dy) => {
              setWebOrbPos((prev) => {
                const winW = window.innerWidth;
                const winH = window.innerHeight;
                const total = orbSettings.sizePx + 36;
                const start = prev || { x: winW - total - 20, y: winH - total - 20 };
                return {
                  x: Math.max(8, Math.min(winW - total - 8, start.x + dx)),
                  y: Math.max(8, Math.min(winH - total - 8, start.y + dy)),
                };
              });
            }}
            onDragEnd={() => undefined}
          />
        </div>
      )}
    </div>
  );
}
