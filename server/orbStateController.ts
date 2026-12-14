import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ORB_SETTINGS,
  sanitizeOrbSettings,
} from '../electron/orbGeometry.mjs';
import {
  OrbLifecycleEvent,
  OrbMenuCommand,
  OrbSettings,
  OrbSkillStage,
  OrbStateSnapshot,
  OrbVisualState,
} from '../shared/orbTypes';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SETTINGS_FILE = path.resolve(__dirname, '..', '.jarvis-orb-settings.json');

interface ActiveOpEntry {
  id: string;
  label: string;
  detail?: string;
  stage?: OrbSkillStage;
  startedAt: number;
  updatedAt: number;
}

interface ErrorEntry {
  id: string;
  message: string;
  code?: string;
  source?: string;
  timestamp: string;
}

const PRIORITY_RANK: Record<OrbVisualState, number> = {
  error: 1,
  desktop_action: 2,
  skill_forging: 3,
  speaking: 4,
  listening: 5,
  thinking: 6,
  idle: 7,
};

export class OrbStateController extends EventEmitter {
  private errors = new Map<string, ErrorEntry>();
  private desktopOps = new Map<string, ActiveOpEntry>();
  private skillOps = new Map<string, ActiveOpEntry>();
  private speechOps = new Map<string, ActiveOpEntry>();
  private listeningOps = new Map<string, ActiveOpEntry>();
  private thinkingOps = new Map<string, ActiveOpEntry>();

  private audioLevel = 0;
  private lastAudioBroadcastAt = 0;
  private errorSequence = 0;
  private lastSignature = '';
  private settings: OrbSettings;
  private settingsFilePath: string | null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options?: { settingsFilePath?: string | null; enableWatchdog?: boolean }) {
    super();
    this.settingsFilePath =
      options && 'settingsFilePath' in options
        ? options.settingsFilePath ?? null
        : DEFAULT_SETTINGS_FILE;
    this.settings = this.loadSettings();

    if (options?.enableWatchdog !== false) {
      this.sweepTimer = setInterval(() => {
        this.sweepStaleOperations();
      }, 30000);
      this.sweepTimer.unref?.();
    }
  }

  private loadSettings(): OrbSettings {
    const base = sanitizeOrbSettings(DEFAULT_ORB_SETTINGS);
    if (!this.settingsFilePath) return base;
    try {
      if (fs.existsSync(this.settingsFilePath)) {
        const raw = fs.readFileSync(this.settingsFilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<OrbSettings>;
        return sanitizeOrbSettings(parsed, base);
      }
    } catch {
      // Keep safe default settings if file unreadable or corrupt
    }
    return base;
  }

  private saveSettings(): void {
    if (!this.settingsFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.settingsFilePath), { recursive: true });
      fs.writeFileSync(this.settingsFilePath, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch {
      // Ignore disk write failure in read-only environments
    }
  }

  public setPersistencePath(filePath: string | null): void {
    this.settingsFilePath = filePath;
    if (filePath) {
      this.settings = this.loadSettings();
    }
  }

  public getSettings(): OrbSettings {
    return {
      ...this.settings,
      position: this.settings.position ? { ...this.settings.position } : null,
    };
  }

  public updateSettings(patch: Partial<OrbSettings>): OrbSettings {
    const next = sanitizeOrbSettings(patch, this.settings);
    const changed = JSON.stringify(next) !== JSON.stringify(this.settings);
    this.settings = next;
    if (changed) {
      this.saveSettings();
      this.emit('settings', this.getSettings());
    }
    return this.getSettings();
  }

  public resetSettingsPosition(): OrbSettings {
    return this.updateSettings({ position: null });
  }

  public dispatchCommand(command: OrbMenuCommand, payload?: Record<string, unknown>): void {
    if (command === 'toggle-mute') {
      this.updateSettings({ warningSoundEnabled: !this.settings.warningSoundEnabled });
      return;
    }
    if (command === 'ack-error') {
      this.handleEvent({ type: 'system:error-acknowledged' });
      return;
    }
    this.emit('command', {
      command,
      payload: payload || {},
      timestamp: new Date().toISOString(),
    });
  }

  private latestEntry(map: Map<string, ActiveOpEntry>): ActiveOpEntry | undefined {
    let latest: ActiveOpEntry | undefined;
    for (const entry of map.values()) {
      if (!latest || entry.updatedAt >= latest.updatedAt) {
        latest = entry;
      }
    }
    return latest;
  }

  public getSnapshot(): OrbStateSnapshot {
    let state: OrbVisualState = 'idle';
    let activeOperationLabel = 'Ready';
    let activeOperationId: string | null = null;
    let desktopActionDetail: string | undefined;
    let skillStage: OrbSkillStage | undefined;
    let skillDetail: string | undefined;
    let latestError: ErrorEntry | undefined;

    for (const err of this.errors.values()) {
      latestError = err;
    }

    if (this.errors.size > 0 && latestError) {
      state = 'error';
      activeOperationLabel = latestError.message;
      activeOperationId = latestError.id;
    } else if (this.desktopOps.size > 0) {
      state = 'desktop_action';
      const op = this.latestEntry(this.desktopOps)!;
      activeOperationLabel = op.label;
      activeOperationId = op.id;
      desktopActionDetail = op.detail;
    } else if (this.skillOps.size > 0) {
      state = 'skill_forging';
      const op = this.latestEntry(this.skillOps)!;
      activeOperationLabel = op.label;
      activeOperationId = op.id;
      skillStage = op.stage || 'planning';
      skillDetail = op.detail;
    } else if (this.speechOps.size > 0) {
      state = 'speaking';
      const op = this.latestEntry(this.speechOps)!;
      activeOperationLabel = op.label;
      activeOperationId = op.id;
    } else if (this.listeningOps.size > 0) {
      state = 'listening';
      const op = this.latestEntry(this.listeningOps)!;
      activeOperationLabel = op.label;
      activeOperationId = op.id;
    } else if (this.thinkingOps.size > 0) {
      state = 'thinking';
      const op = this.latestEntry(this.thinkingOps)!;
      activeOperationLabel = op.label;
      activeOperationId = op.id;
    }

    const secondarySpeaking =
      this.speechOps.size > 0 && (state === 'desktop_action' || state === 'skill_forging');

    return {
      state,
      priorityRank: PRIORITY_RANK[state],
      secondarySpeaking,
      audioLevel:
        this.listeningOps.size > 0 || this.speechOps.size > 0
          ? Number(this.audioLevel.toFixed(3))
          : 0,
      activeOperationLabel,
      activeOperationId,
      desktopActionDetail,
      skillStage,
      skillDetail,
      errorMessage: latestError?.message,
      errorCode: latestError?.code,
      errorId: latestError?.id,
      errorTimestamp: latestError?.timestamp,
      errorSequence: this.errorSequence,
      activeCounts: {
        error: this.errors.size,
        desktop: this.desktopOps.size,
        skill: this.skillOps.size,
        speaking: this.speechOps.size,
        listening: this.listeningOps.size,
        thinking: this.thinkingOps.size,
      },
      updatedAt: new Date().toISOString(),
    };
  }

  private emitIfChanged(force = false): OrbStateSnapshot {
    const snap = this.getSnapshot();
    const sig = JSON.stringify({
      state: snap.state,
      secondarySpeaking: snap.secondarySpeaking,
      activeOperationLabel: snap.activeOperationLabel,
      activeOperationId: snap.activeOperationId,
      desktopActionDetail: snap.desktopActionDetail,
      skillStage: snap.skillStage,
      skillDetail: snap.skillDetail,
      errorMessage: snap.errorMessage,
      errorSequence: snap.errorSequence,
      activeCounts: snap.activeCounts,
    });
    if (force || sig !== this.lastSignature) {
      this.lastSignature = sig;
      this.emit('state', snap);
    }
    return snap;
  }

  public handleEvent(event: OrbLifecycleEvent): OrbStateSnapshot {
    const now = Date.now();
    this.emit('event', event);

    switch (event.type) {
      case 'desktop:action-started': {
        this.desktopOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || 'Desktop Action',
          detail: event.detail,
          startedAt: now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'desktop:action-progress': {
        const prev = this.desktopOps.get(event.operationId);
        this.desktopOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || prev?.label || 'Desktop Action',
          detail: event.detail ?? prev?.detail,
          startedAt: prev?.startedAt || now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'desktop:action-completed':
      case 'desktop:action-cancelled': {
        this.desktopOps.delete(event.operationId);
        return this.emitIfChanged();
      }
      case 'desktop:action-failed': {
        this.desktopOps.delete(event.operationId);
        if (event.emitError !== false) {
          this.recordError({
            id: `err_desktop_${event.operationId}`,
            message: event.error || 'Desktop operation failed',
            code: 'DESKTOP_ACTION_FAILED',
            source: 'desktop',
            timestamp: event.timestamp,
          });
        }
        return this.emitIfChanged();
      }

      case 'skill:creation-started': {
        this.skillOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || 'Forging Skill',
          detail: event.detail,
          stage: 'planning',
          startedAt: now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'skill:planning':
      case 'skill:generating':
      case 'skill:installing':
      case 'skill:testing': {
        const stageMap: Record<string, OrbSkillStage> = {
          'skill:planning': 'planning',
          'skill:generating': 'generating',
          'skill:installing': 'installing',
          'skill:testing': 'testing',
        };
        const prev = this.skillOps.get(event.operationId);
        this.skillOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || prev?.label || 'Forging Skill',
          detail: event.detail ?? prev?.detail,
          stage: stageMap[event.type],
          startedAt: prev?.startedAt || now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'skill:completed': {
        this.skillOps.delete(event.operationId);
        return this.emitIfChanged();
      }
      case 'skill:failed': {
        this.skillOps.delete(event.operationId);
        if (event.emitError !== false) {
          this.recordError({
            id: `err_skill_${event.operationId}`,
            message: event.error || 'Skill forging failed',
            code: 'SKILL_FORGE_FAILED',
            source: 'skill_forge',
            timestamp: event.timestamp,
          });
        }
        return this.emitIfChanged();
      }

      case 'voice:listening-started': {
        this.listeningOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || 'Listening...',
          startedAt: now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'voice:listening-ended': {
        this.listeningOps.delete(event.operationId);
        if (this.listeningOps.size === 0 && this.speechOps.size === 0) {
          this.audioLevel = 0;
        }
        return this.emitIfChanged();
      }
      case 'voice:speech-started': {
        this.speechOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || 'Speaking...',
          startedAt: now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'voice:speech-finished': {
        this.speechOps.delete(event.operationId);
        if (this.listeningOps.size === 0 && this.speechOps.size === 0) {
          this.audioLevel = 0;
        }
        return this.emitIfChanged();
      }
      case 'voice:audio-level': {
        const clamped = Math.max(0, Math.min(1, Number(event.level) || 0));
        this.audioLevel = clamped;
        if (
          (this.listeningOps.size > 0 || this.speechOps.size > 0) &&
          now - this.lastAudioBroadcastAt >= 36
        ) {
          this.lastAudioBroadcastAt = now;
          const snap = this.getSnapshot();
          this.emit('state', snap);
          return snap;
        }
        return this.getSnapshot();
      }

      case 'ai:thinking': {
        this.thinkingOps.set(event.operationId, {
          id: event.operationId,
          label: event.label || 'Thinking...',
          startedAt: now,
          updatedAt: now,
        });
        return this.emitIfChanged();
      }
      case 'ai:idle': {
        this.thinkingOps.delete(event.operationId);
        return this.emitIfChanged();
      }

      case 'system:error': {
        this.recordError({
          id: event.errorId || `err_${now}_${Math.random().toString(36).slice(2, 6)}`,
          message: event.message || 'Operational error occurred',
          code: event.code || 'SYSTEM_ERROR',
          source: event.source || 'system',
          timestamp: event.timestamp,
        });
        return this.emitIfChanged();
      }
      case 'system:error-acknowledged': {
        if (event.errorId) {
          this.errors.delete(event.errorId);
        } else {
          this.errors.clear();
        }
        return this.emitIfChanged();
      }
    }
  }

  private recordError(err: {
    id: string;
    message: string;
    code?: string;
    source?: string;
    timestamp?: string;
  }): void {
    const cleanMsg = String(err.message || 'System error').trim().slice(0, 320);
    const ts = err.timestamp || new Date().toISOString();
    this.errors.set(err.id, {
      id: err.id,
      message: cleanMsg,
      code: err.code,
      source: err.source,
      timestamp: ts,
    });
    if (this.errors.size > 12) {
      const oldestKey = this.errors.keys().next().value;
      if (oldestKey) this.errors.delete(oldestKey);
    }
    this.errorSequence += 1;
    console.error(`[OrbStateController][${err.source || 'system'}] ${err.code || 'ERROR'}: ${cleanMsg}`);
  }

  public clearTransientOperationsOnShutdown(): void {
    this.desktopOps.clear();
    this.skillOps.clear();
    this.speechOps.clear();
    this.listeningOps.clear();
    this.thinkingOps.clear();
    this.audioLevel = 0;
    this.emitIfChanged();
  }

  public sweepStaleOperations(nowMs = Date.now()): void {
    let changed = false;
    const sweepMap = (map: Map<string, ActiveOpEntry>, ttlMs: number) => {
      for (const [id, entry] of map.entries()) {
        if (nowMs - entry.updatedAt > ttlMs) {
          map.delete(id);
          changed = true;
        }
      }
    };
    sweepMap(this.thinkingOps, 3 * 60 * 1000);
    sweepMap(this.listeningOps, 12 * 60 * 1000);
    sweepMap(this.speechOps, 3 * 60 * 1000);
    sweepMap(this.desktopOps, 15 * 60 * 1000);
    sweepMap(this.skillOps, 15 * 60 * 1000);
    if (changed) {
      if (this.listeningOps.size === 0 && this.speechOps.size === 0) {
        this.audioLevel = 0;
      }
      this.emitIfChanged();
    }
  }

  public dispose(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.removeAllListeners();
  }
}

export const orbStateController = new OrbStateController();
