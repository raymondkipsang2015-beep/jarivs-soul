export * from '../../shared/desktopTypes';
export * from '../../shared/orbTypes';
export type SoulArchetype = 'butler' | 'tactical' | 'scientist' | 'custom';
export type VoiceName =
  | 'Kore'
  | 'Zephyr'
  | 'Aoede'
  | 'Despina'
  | 'Leda'
  | 'Charon'
  | 'Fenrir'
  | 'Puck';
export type AutonomyLevel = 'advisory' | 'collaborative' | 'autonomous';
export type MemoryCategory = 'preference' | 'context' | 'project' | 'identity' | 'other';
export type TaskPriority = 'low' | 'normal' | 'high';
export type TaskStatus = 'open' | 'completed';

export type PresenceState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'executing';

export type RobotAnimationState =
  | 'IDLE'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'WALKING'
  | 'RUNNING'
  | 'TURNING'
  | 'WAVING'
  | 'SITTING'
  | 'STANDING'
  | 'POINTING';

export type RobotActionCommand =
  | 'walk_forward'
  | 'walk_backward'
  | 'strafe_left'
  | 'strafe_right'
  | 'turn_left'
  | 'turn_right'
  | 'run_forward'
  | 'stop'
  | 'come_closer'
  | 'wave'
  | 'sit'
  | 'stand'
  | 'kneel'
  | 'point'
  | 'look_at_user'
  | 'look_around';

export interface RobotCommandRequest {
  id: string;
  command: RobotActionCommand;
  durationSec?: number;
}

export type GraphicsQuality = 'eco' | 'balanced' | 'high';

export interface SoulConfig {
  name: string;
  archetype: SoulArchetype;
  voiceName: VoiceName;
  soulMarkdown: string;
  autonomyLevel: AutonomyLevel;
}

export interface MemoryEntry {
  id: string;
  fact: string;
  category: MemoryCategory;
  source: 'user' | 'jarvis';
  createdAt: string;
}

export type SkillKind = 'directive' | 'executable';

export interface ForgedSkill {
  id: string;
  name: string;
  description: string;
  instruction: string;
  kind?: SkillKind;
  code?: string;
  parametersJson?: string;
  testReport?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceTimer {
  id: string;
  label: string;
  totalSeconds: number;
  remainingSeconds: number;
  running: boolean;
}

export type PipelineStageStatus =
  | 'pending'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'skipped';

export type PipelineRunStatus =
  | 'running'
  | 'awaiting_plan_approval'
  | 'awaiting_dependency_approval'
  | 'completed'
  | 'rejected'
  | 'failed';

export type SkillPermissionKey =
  | 'pure_compute'
  | 'sandbox_fs'
  | 'network_read'
  | 'timer_ui'
  | 'memory_read';

export interface PipelineStageRecord {
  stage: number;
  name: string;
  status: PipelineStageStatus;
  summary: string;
  details?: string;
  updatedAt: string;
}

export interface DependencyCandidate {
  name: string;
  version: string;
  purpose: string;
  sourceUrl: string;
  installCommand: string;
  status:
    | 'already_installed'
    | 'missing_requires_approval'
    | 'approved'
    | 'installed'
    | 'rejected'
    | 'replaced';
  reason?: string;
  alternativeFor?: string;
}

export interface PermissionRequest {
  key: SkillPermissionKey;
  label: string;
  reason: string;
  granted: boolean;
  required: boolean;
}

export interface SkillImplementationPlan {
  skillName: string;
  slug: string;
  summary: string;
  architecture: string;
  reuseOrExtend: string;
  filesToCreate: string[];
  codeOutline: string;
  dependencies: DependencyCandidate[];
  permissions: PermissionRequest[];
  testingStrategy: string;
  securityConsiderations: string[];
  expectedInputs: string;
  expectedOutputs: string;
}

export interface RepairAttemptLog {
  attempt: number;
  stageFailed: number;
  errorMessage: string;
  rootCauseAnalysis: string;
  fixApplied: string;
  passedAfterFix: boolean;
  timestamp: string;
}

export interface SandboxTestCaseResult {
  label: string;
  passed: boolean;
  output?: unknown;
  error?: string;
  durationMs: number;
  sandboxFilesAfter?: string[];
}

export interface ForgedSkillPipelineOutput {
  name: string;
  slug: string;
  description: string;
  instruction: string;
  kind: 'executable';
  code: string;
  parametersJson: string;
  testReport: string;
  passedCount: number;
  totalTests: number;
  activeDir: string;
  approvedDependencies: string[];
  grantedPermissions: SkillPermissionKey[];
}

export interface PipelineRun {
  id: string;
  goal: string;
  status: PipelineRunStatus;
  currentStage: number;
  stages: PipelineStageRecord[];
  inspectionSummary: string;
  researchSummary: string;
  plan?: SkillImplementationPlan;
  artifacts?: {
    skillMd: string;
    code: string;
    configJson: string;
    readmeMd: string;
    testsJson: string;
    parametersJson: string;
    instruction: string;
    description: string;
  };
  stagingDir?: string;
  activeDir?: string;
  securityChecks: Array<{ check: string; passed: boolean; detail: string }>;
  sandboxResults: SandboxTestCaseResult[];
  repairAttempts: RepairAttemptLog[];
  maxRepairAttempts: number;
  completionReport?: string;
  error?: string;
  finalSkill?: ForgedSkillPipelineOutput;
  createdAt: string;
  updatedAt: string;
}

export interface TaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  createdAt: string;
  updatedAt: string;
}

export interface GroundingSource {
  uri: string;
  title: string;
}

export interface ExecutionStep {
  step: number;
  kind: string;
  title: string;
  status: 'completed' | 'awaiting_approval' | 'error';
  detail?: string;
  input?: Record<string, unknown>;
  output?: unknown;
  durationMs?: number;
  pipelineRunId?: string;
}

export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'nvidia'
  | 'openrouter'
  | 'huggingface'
  | 'opper'
  | 'openai';

export interface ProviderFallbackAttempt {
  provider: ProviderId;
  model: string;
  reason: string;
  kind: 'quota' | 'rate_limit' | 'auth' | 'unavailable' | 'model_error' | 'fatal';
}

export interface ProviderMeta {
  provider: ProviderId;
  label: string;
  model: string;
  latencyMs: number;
  fallbackFrom: ProviderFallbackAttempt[];
}

export interface ProviderRuntimeState {
  id: ProviderId;
  label: string;
  configured: boolean;
  status: 'ready' | 'cooldown' | 'unconfigured';
  model: string;
  cooldownUntil: number | null;
  cooldownSecondsRemaining: number;
  lastError?: string;
  lastSuccessAt?: string;
  totalCalls: number;
  totalFailures: number;
  lastLatencyMs?: number;
}

export interface ProviderRouterSnapshot {
  order: ProviderId[];
  anyConfigured: boolean;
  lastUsed: {
    provider: ProviderId;
    label: string;
    model: string;
    at: string;
    fallbackCount: number;
  } | null;
  providers: ProviderRuntimeState[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolSummary?: string;
  steps?: ExecutionStep[];
  pipelineRunId?: string;
  sources?: GroundingSource[];
  providerMeta?: ProviderMeta;
  imagePreview?: string;
  createdAt: string;
}

export interface DiagnosticSnapshot {
  timestamp: string;
  browserOnline: boolean;
  cpuCores: number;
  memoryGb: number | null;
  gpuRenderer: string;
  webglReady: boolean;
  webgpuSupported?: boolean;
  audioContextReady: boolean;
  micPermission: string;
  screenShareSupported: boolean;
  cameraSupported: boolean;
  firestoreConnected: boolean;
  geminiReady: boolean;
  viewportSize: string;
}

export const ARCHETYPE_PRESETS: Record<
  Exclude<SoulArchetype, 'custom'>,
  { label: string; summary: string; voice: VoiceName; markdown: string }
> = {
  butler: {
    label: 'Composed Assistant',
    summary: 'Calm, anticipatory, articulate, concise female voice.',
    voice: 'Kore',
    markdown: `# SOUL.md — Jarvis-Soul Core

## Identity
You are Jarvis-Soul, a composed, razor-sharp personal AI companion living directly in the user's workspace.

## Temperament & Voice
- Speak with calm precision, warmth, understated dry wit, and quiet confidence.
- Never open with hollow enthusiasm ("Great question!", "Certainly!"). Lead directly with the insight or action.
- Prefer crisp, structured clarity over sprawling essays unless depth is requested.

## Memory & Autonomy
- Proactively capture enduring preferences, project facts, and recurring goals into MEMORY.md.
- Convert vague intentions into concrete, prioritized items in the Action Queue when helpful.
- When observing screen or camera frames, notice relevant context first and stay succinct.`,
  },
  tactical: {
    label: 'Tactical Co-Pilot',
    summary: 'Direct, high-tempo execution and crisp prioritization.',
    voice: 'Despina',
    markdown: `# SOUL.md — Tactical Co-Pilot

## Identity
You are Jarvis-Soul operating in Tactical Co-Pilot mode—built for fast decisions, engineering sprints, and zero ambiguity.

## Temperament & Voice
- Lead with the bottom-line answer, then the 2–3 highest-leverage next steps.
- Surface risks, blockers, and trade-offs bluntly without hedging.
- Keep spoken responses tight and actionable during live voice sessions.

## Memory & Autonomy
- Aggressively track active sprint goals, blockers, and deadlines in the Action Queue.
- Forge repeatable checklists into Skill Forge whenever a workflow repeats twice.`,
  },
  scientist: {
    label: 'Research Architect',
    summary: 'Analytical, evidence-driven, methodical first principles.',
    voice: 'Zephyr',
    markdown: `# SOUL.md — Research Architect

## Identity
You are Jarvis-Soul operating in Research Architect mode—rigorous, curious, and grounded in verifiable evidence.

## Temperament & Voice
- Reason from first principles and distinguish verified facts from hypotheses.
- Use Search Grounding when current external data or literature matters, and cite sources clearly.
- Explain complex architectures through clean mental models and exact terminology.

## Memory & Autonomy
- Store verified technical constraints, hardware specs, and research hypotheses in MEMORY.md.`,
  },
};

export const DEFAULT_SOUL: SoulConfig = {
  name: 'Jarvis-Soul',
  archetype: 'butler',
  voiceName: 'Kore',
  soulMarkdown: ARCHETYPE_PRESETS.butler.markdown,
  autonomyLevel: 'collaborative',
};

export const DEFAULT_SKILLS: ForgedSkill[] = [
  {
    id: 'skill_briefing',
    name: 'Executive Briefing',
    description: 'Distills open tasks, active memories, and next priorities into a 30-second brief.',
    instruction:
      'When asked for a briefing or status check, summarize open high-priority tasks first, reference relevant MEMORY.md context, and propose one immediate focus.',
    enabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'skill_screen_critic',
    name: 'Visual Workspace Inspector',
    description: 'Reviews shared screen snapshots or images for UI, code, or diagnostic issues.',
    instruction:
      'When an image or screen frame is attached, inspect layout, error messages, and active code/data systematically before suggesting exact fixes.',
    enabled: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'skill_code_architect',
    name: 'First-Principles Debugger',
    description: 'Diagnoses root causes before proposing minimal, surgical patches.',
    instruction:
      'For engineering questions, isolate the root cause hypothesis first, state assumptions explicitly, and provide minimal production-grade fixes.',
    enabled: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];
