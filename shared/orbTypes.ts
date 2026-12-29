export type OrbVisualState =
  | 'idle'
  | 'thinking'
  | 'listening'
  | 'speaking'
  | 'desktop_action'
  | 'skill_forging'
  | 'error';

export type OrbQualityTier = 'LOW' | 'BALANCED' | 'HIGH';

export type OrbSkillStage = 'planning' | 'generating' | 'installing' | 'testing';

export interface OrbPosition {
  x: number;
  y: number;
  displayId?: string;
}

export interface OrbSettings {
  enabled: boolean;
  sizePx: number;
  position: OrbPosition | null;
  alwaysOnTop: boolean;
  quality: OrbQualityTier;
  intensity: number;
  reducedMotion: boolean;
  warningSoundEnabled: boolean;
  warningVolume: number;
  webPreviewVisible: boolean;
}

export interface OrbStateSnapshot {
  state: OrbVisualState;
  priorityRank: number;
  secondarySpeaking: boolean;
  audioLevel: number;
  activeOperationLabel: string;
  activeOperationId: string | null;
  desktopActionDetail?: string;
  skillStage?: OrbSkillStage;
  skillDetail?: string;
  errorMessage?: string;
  errorCode?: string;
  errorId?: string;
  errorTimestamp?: string;
  errorSequence: number;
  activeCounts: {
    error: number;
    desktop: number;
    skill: number;
    speaking: number;
    listening: number;
    thinking: number;
  };
  updatedAt: string;
}

export type OrbLifecycleEvent =
  | {
      type: 'desktop:action-started';
      operationId: string;
      label: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'desktop:action-progress';
      operationId: string;
      label?: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'desktop:action-completed';
      operationId: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'desktop:action-failed';
      operationId: string;
      error: string;
      emitError?: boolean;
      timestamp?: string;
    }
  | {
      type: 'desktop:action-cancelled';
      operationId: string;
      reason?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:creation-started';
      operationId: string;
      label: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:planning';
      operationId: string;
      label?: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:generating';
      operationId: string;
      label?: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:installing';
      operationId: string;
      label?: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:testing';
      operationId: string;
      label?: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:completed';
      operationId: string;
      detail?: string;
      timestamp?: string;
    }
  | {
      type: 'skill:failed';
      operationId: string;
      error: string;
      emitError?: boolean;
      timestamp?: string;
    }
  | {
      type: 'voice:listening-started';
      operationId: string;
      label?: string;
      timestamp?: string;
    }
  | {
      type: 'voice:listening-ended';
      operationId: string;
      timestamp?: string;
    }
  | {
      type: 'voice:speech-started';
      operationId: string;
      label?: string;
      timestamp?: string;
    }
  | {
      type: 'voice:speech-finished';
      operationId: string;
      timestamp?: string;
    }
  | {
      type: 'voice:audio-level';
      level: number;
      source?: 'mic' | 'tts';
      timestamp?: string;
    }
  | {
      type: 'ai:thinking';
      operationId: string;
      label?: string;
      timestamp?: string;
    }
  | {
      type: 'ai:idle';
      operationId: string;
      timestamp?: string;
    }
  | {
      type: 'system:error';
      errorId?: string;
      message: string;
      code?: string;
      source?: string;
      timestamp?: string;
    }
  | {
      type: 'system:error-acknowledged';
      errorId?: string;
      timestamp?: string;
    };

export type OrbMenuCommand =
  | 'open-chat'
  | 'activate-voice'
  | 'toggle-hands-free'
  | 'toggle-camera'
  | 'stop-operation'
  | 'view-task'
  | 'open-settings'
  | 'toggle-mute'
  | 'ack-error'
  | 'quit-assistant';

export const ORB_QUALITY_PRESETS: Record<
  OrbQualityTier,
  {
    label: string;
    targetFps: number;
    nodeCount: number;
    particleCount: number;
    maxConnections: number;
    maxDpr: number;
    glowBlur: number;
  }
> = {
  LOW: {
    label: 'Low (Battery / Eco)',
    targetFps: 24,
    nodeCount: 18,
    particleCount: 14,
    maxConnections: 2,
    maxDpr: 1,
    glowBlur: 6,
  },
  BALANCED: {
    label: 'Balanced (Recommended UHD 620)',
    targetFps: 45,
    nodeCount: 30,
    particleCount: 24,
    maxConnections: 3,
    maxDpr: 1.25,
    glowBlur: 12,
  },
  HIGH: {
    label: 'High (60 FPS Full Detail)',
    targetFps: 60,
    nodeCount: 44,
    particleCount: 40,
    maxConnections: 4,
    maxDpr: 1.5,
    glowBlur: 16,
  },
};
