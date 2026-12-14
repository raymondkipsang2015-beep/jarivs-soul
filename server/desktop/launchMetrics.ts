import { performance } from 'node:perf_hooks';
import {
  AppBenchmarkSummary,
  LaunchStageTimings,
  LaunchTelemetryRecord,
} from '../../shared/desktopTypes';

const MAX_TELEMETRY_HISTORY = 40;
const telemetryHistory: LaunchTelemetryRecord[] = [];

export class LaunchStageTimer {
  private readonly startPerf = performance.now();
  readonly requestReceivedAt = new Date().toISOString();
  private stages: Required<Omit<LaunchStageTimings, 'requestReceivedAt' | 'totalLaunchMs'>> = {
    aiDecisionMs: 0,
    toolSelectionMs: 0,
    startOpenMs: 0,
    screenshotCaptureMs: 0,
    ocrMs: 0,
    searchReadinessMs: 0,
    keyboardExecutionMs: 0,
    appStartupMs: 0,
    windowVerificationMs: 0,
    visionVerificationMs: 0,
  };

  async measure<K extends keyof typeof this.stages, R>(stage: K, fn: () => Promise<R>): Promise<R> {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      this.stages[stage] += Math.max(0, Math.round(performance.now() - t0));
    }
  }

  addStageMs<K extends keyof typeof this.stages>(stage: K, ms: number): void {
    this.stages[stage] += Math.max(0, Math.round(ms));
  }

  finish(): LaunchStageTimings {
    return {
      requestReceivedAt: this.requestReceivedAt,
      ...this.stages,
      totalLaunchMs: Math.max(0, Math.round(performance.now() - this.startPerf)),
    };
  }
}

export function recordLaunchTelemetry(record: LaunchTelemetryRecord): LaunchTelemetryRecord {
  telemetryHistory.unshift(record);
  if (telemetryHistory.length > MAX_TELEMETRY_HISTORY) {
    telemetryHistory.length = MAX_TELEMETRY_HISTORY;
  }
  return record;
}

export function getLatestLaunchTelemetry(): LaunchTelemetryRecord | null {
  return telemetryHistory[0] || null;
}

export function getRecentLaunchTelemetry(limit = 15): LaunchTelemetryRecord[] {
  return telemetryHistory.slice(0, Math.max(1, limit));
}

export function clearLaunchTelemetry(): void {
  telemetryHistory.length = 0;
}

export function computeBenchmarkSummary(
  appName: string,
  searchTerm: string,
  runs: LaunchTelemetryRecord[],
): AppBenchmarkSummary {
  const successfulDurations = runs
    .filter((r) => r.status === 'succeeded' || r.status === 'focused_existing')
    .map((r) => r.timings.totalLaunchMs)
    .sort((a, b) => a - b);

  const allDurations = runs.map((r) => r.timings.totalLaunchMs).sort((a, b) => a - b);
  const sample = successfulDurations.length > 0 ? successfulDurations : allDurations;

  let medianMs = 0;
  let fastestMs = 0;
  let slowestMs = 0;

  if (sample.length > 0) {
    const mid = Math.floor(sample.length / 2);
    medianMs =
      sample.length % 2 === 1
        ? sample[mid]
        : Math.round((sample[mid - 1] + sample[mid]) / 2);
    fastestMs = sample[0];
    slowestMs = sample[sample.length - 1];
  }

  return {
    appName,
    searchTerm,
    runs,
    medianMs,
    slowestMs,
    fastestMs,
    successCount: runs.filter((r) => r.status === 'succeeded' || r.status === 'focused_existing').length,
    totalRuns: runs.length,
  };
}
