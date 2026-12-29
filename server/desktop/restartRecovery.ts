import fs from 'node:fs';
import path from 'node:path';

export type RecoverableTaskStatus =
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'interrupted_needs_review';

export interface JournalStepRecord {
  stepId: string;
  idempotencyKey: string;
  description: string;
  status: 'in_flight' | 'completed' | 'failed' | 'outcome_unknown';
  startedAt: string;
  completedAt?: string;
  detail?: string;
}

export interface RecoverableTaskRecord {
  taskId: string;
  goal: string;
  status: RecoverableTaskStatus;
  startedAt: string;
  updatedAt: string;
  conversationSummary?: string;
  steps: JournalStepRecord[];
  interruptedReason?: string;
  safeToResume: boolean;
}

export interface RecoveryLogEntry {
  id: string;
  level: 'info' | 'warn' | 'error';
  category: 'boot' | 'crash' | 'freeze' | 'renderer' | 'task' | 'startup';
  message: string;
  timestamp: string;
}

export interface RecoveryJournalState {
  version: 1;
  lastBootAt: string;
  lastShutdownClean: boolean;
  startupCount: number;
  tasks: RecoverableTaskRecord[];
  events: RecoveryLogEntry[];
}

const MAX_TASKS = 40;
const MAX_EVENTS = 120;

function getJournalPath(dataDir: string): string {
  return path.join(dataDir, 'recovery-journal.json');
}

function emptyState(): RecoveryJournalState {
  return {
    version: 1,
    lastBootAt: new Date().toISOString(),
    lastShutdownClean: true,
    startupCount: 0,
    tasks: [],
    events: [],
  };
}

export function loadRecoveryJournal(dataDir: string): RecoveryJournalState {
  const filePath = getJournalPath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return emptyState();
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<RecoveryJournalState>;
    return {
      version: 1,
      lastBootAt: typeof parsed.lastBootAt === 'string' ? parsed.lastBootAt : new Date().toISOString(),
      lastShutdownClean: parsed.lastShutdownClean !== false,
      startupCount: typeof parsed.startupCount === 'number' ? parsed.startupCount : 0,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks.slice(0, MAX_TASKS) : [],
      events: Array.isArray(parsed.events) ? parsed.events.slice(0, MAX_EVENTS) : [],
    };
  } catch {
    return emptyState();
  }
}

function saveRecoveryJournal(dataDir: string, state: RecoveryJournalState): void {
  const filePath = getJournalPath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    state.tasks = state.tasks.slice(0, MAX_TASKS);
    state.events = state.events.slice(0, MAX_EVENTS);
    // Atomic write-then-rename prevents half-written journals on abrupt power loss
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function appendRecoveryEvent(
  dataDir: string,
  entry: Omit<RecoveryLogEntry, 'id' | 'timestamp'>,
): RecoveryLogEntry {
  const state = loadRecoveryJournal(dataDir);
  const record: RecoveryLogEntry = {
    id: `rcv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  state.events.unshift(record);
  saveRecoveryJournal(dataDir, state);
  return record;
}

export function reconcileInterruptedTasksOnBoot(dataDir: string): {
  uncleanPreviousShutdown: boolean;
  interruptedTaskIds: string[];
  unknownStepCount: number;
} {
  const state = loadRecoveryJournal(dataDir);
  const uncleanPreviousShutdown = !state.lastShutdownClean;
  const interruptedTaskIds: string[] = [];
  let unknownStepCount = 0;

  for (const task of state.tasks) {
    if (
      task.status === 'running' ||
      task.status === 'paused' ||
      task.status === 'awaiting_approval'
    ) {
      // Never falsely claim an interrupted task completed
      task.status = 'interrupted_needs_review';
      task.updatedAt = new Date().toISOString();
      task.interruptedReason = uncleanPreviousShutdown
        ? 'Previous session ended unexpectedly (possible Windows restart or crash).'
        : 'Task was left incomplete when the server stopped.';
      let hasUnknownStep = false;
      for (const step of task.steps) {
        if (step.status === 'in_flight') {
          step.status = 'outcome_unknown';
          unknownStepCount += 1;
          hasUnknownStep = true;
        }
      }
      task.safeToResume = !hasUnknownStep;
      interruptedTaskIds.push(task.taskId);
    }
  }

  state.lastBootAt = new Date().toISOString();
  state.lastShutdownClean = false;
  state.startupCount += 1;
  state.events.unshift({
    id: `rcv_boot_${Date.now()}`,
    level: uncleanPreviousShutdown || interruptedTaskIds.length > 0 ? 'warn' : 'info',
    category: 'boot',
    message:
      interruptedTaskIds.length > 0
        ? `Recovered after restart/stop: ${interruptedTaskIds.length} interrupted task(s) flagged for review (${unknownStepCount} uncertain step(s)).`
        : 'Clean startup reconciled — no interrupted tasks found.',
    timestamp: state.lastBootAt,
  });
  saveRecoveryJournal(dataDir, state);

  return { uncleanPreviousShutdown, interruptedTaskIds, unknownStepCount };
}

export function markCleanShutdown(dataDir: string): void {
  const state = loadRecoveryJournal(dataDir);
  state.lastShutdownClean = true;
  state.events.unshift({
    id: `rcv_shut_${Date.now()}`,
    level: 'info',
    category: 'boot',
    message: 'Graceful shutdown completed.',
    timestamp: new Date().toISOString(),
  });
  saveRecoveryJournal(dataDir, state);
}

export function checkpointTaskStart(
  dataDir: string,
  params: { taskId: string; goal: string; conversationSummary?: string },
): RecoverableTaskRecord {
  const state = loadRecoveryJournal(dataDir);
  const now = new Date().toISOString();
  const existing = state.tasks.find((t) => t.taskId === params.taskId);
  if (existing) {
    existing.status = 'running';
    existing.updatedAt = now;
    if (params.conversationSummary) existing.conversationSummary = params.conversationSummary;
    saveRecoveryJournal(dataDir, state);
    return existing;
  }
  const record: RecoverableTaskRecord = {
    taskId: params.taskId,
    goal: params.goal.slice(0, 300),
    status: 'running',
    startedAt: now,
    updatedAt: now,
    conversationSummary: params.conversationSummary?.slice(0, 500),
    steps: [],
    safeToResume: true,
  };
  state.tasks.unshift(record);
  saveRecoveryJournal(dataDir, state);
  return record;
}

export function shouldSkipDuplicateStep(
  dataDir: string,
  taskId: string,
  idempotencyKey: string,
): { skip: boolean; reason?: string; previousStatus?: JournalStepRecord['status'] } {
  const state = loadRecoveryJournal(dataDir);
  const task = state.tasks.find((t) => t.taskId === taskId);
  if (!task) return { skip: false };
  const hit = task.steps.find((s) => s.idempotencyKey === idempotencyKey);
  if (!hit) return { skip: false };
  if (hit.status === 'completed') {
    return {
      skip: true,
      previousStatus: 'completed',
      reason: `Step "${hit.description}" already completed — skipped to prevent duplicate action.`,
    };
  }
  if (hit.status === 'outcome_unknown' || hit.status === 'in_flight') {
    return {
      skip: true,
      previousStatus: hit.status,
      reason: `Step "${hit.description}" has uncertain completion state after restart — inspect before retrying.`,
    };
  }
  return { skip: false };
}

export function checkpointStepStart(
  dataDir: string,
  taskId: string,
  step: { stepId: string; idempotencyKey: string; description: string },
): void {
  const state = loadRecoveryJournal(dataDir);
  const task = state.tasks.find((t) => t.taskId === taskId);
  if (!task) return;
  const now = new Date().toISOString();
  task.updatedAt = now;
  const existing = task.steps.find((s) => s.stepId === step.stepId);
  if (existing) {
    existing.status = 'in_flight';
    existing.startedAt = now;
  } else {
    task.steps.push({
      stepId: step.stepId,
      idempotencyKey: step.idempotencyKey,
      description: step.description.slice(0, 200),
      status: 'in_flight',
      startedAt: now,
    });
  }
  saveRecoveryJournal(dataDir, state);
}

export function checkpointStepFinish(
  dataDir: string,
  taskId: string,
  stepId: string,
  status: 'completed' | 'failed',
  detail?: string,
): void {
  const state = loadRecoveryJournal(dataDir);
  const task = state.tasks.find((t) => t.taskId === taskId);
  if (!task) return;
  const step = task.steps.find((s) => s.stepId === stepId);
  const now = new Date().toISOString();
  task.updatedAt = now;
  if (step) {
    step.status = status;
    step.completedAt = now;
    if (detail) step.detail = detail.slice(0, 240);
  }
  saveRecoveryJournal(dataDir, state);
}

export function checkpointTaskFinish(
  dataDir: string,
  taskId: string,
  status: 'completed' | 'failed' | 'paused' | 'awaiting_approval',
): void {
  const state = loadRecoveryJournal(dataDir);
  const task = state.tasks.find((t) => t.taskId === taskId);
  if (!task) return;
  task.status = status;
  task.updatedAt = new Date().toISOString();
  saveRecoveryJournal(dataDir, state);
}

export function getRecoveryStatus(dataDir: string): {
  state: RecoveryJournalState;
  interruptedTasks: RecoverableTaskRecord[];
  activeTasks: RecoverableTaskRecord[];
} {
  const state = loadRecoveryJournal(dataDir);
  return {
    state,
    interruptedTasks: state.tasks.filter((t) => t.status === 'interrupted_needs_review'),
    activeTasks: state.tasks.filter(
      (t) =>
        t.status === 'running' ||
        t.status === 'paused' ||
        t.status === 'awaiting_approval',
    ),
  };
}
