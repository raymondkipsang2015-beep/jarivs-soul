import os from 'node:os';
import type { GoogleGenAI } from '@google/genai';
import { generateUnifiedContent, hasAnyAiProviderConfigured } from './aiProviderRouter';
import { electronBridgeClient, isElectronBridgeConnected } from './desktop/electronBridgeClient';
import { getDesktopRuntimeStatus } from './desktop/desktopAgent';

export interface WindowsHardwareStats {
  batteryPercent?: number | null;
  batteryCharging?: boolean | null;
  diskFreeGb?: number | null;
  diskTotalGb?: number | null;
  diskUsedPct?: number | null;
}

export interface PcTelemetrySnapshot {
  timestamp: string;
  hostname: string;
  platform: string;
  release: string;
  arch: string;
  uptimeSeconds: number;
  cpuCores: number;
  cpuUsagePct: number;
  memoryTotalGb: number;
  memoryUsedGb: number;
  memoryFreeGb: number;
  memoryUsagePct: number;
  batteryPercent: number | null;
  batteryCharging: boolean | null;
  diskFreeGb: number | null;
  diskTotalGb: number | null;
  diskUsedPct: number | null;
  activeWindowTitle: string | null;
  openWindowsCount: number;
  desktopTaskStatus: string | null;
  desktopTaskGoal: string | null;
  electronConnected: boolean;
  windowsNativeAvailable: boolean;
}

export interface ProactiveAlert {
  id: string;
  key: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  timestamp: string;
}

export interface ProactiveRoutine {
  id: string;
  label: string;
  timeHHMM: string;
  prompt: string;
  enabled: boolean;
  lastFiredDate?: string;
}

export interface ProactiveConfig {
  alertsEnabled: boolean;
  lowBatteryPct: number;
  highRamPct: number;
  highCpuPct: number;
  dailyBriefingEnabled: boolean;
  dailyBriefingTime: string;
}

export interface ProactiveEventPayload {
  type: 'telemetry' | 'alert' | 'briefing' | 'config' | 'routine';
  timestamp: string;
  telemetry?: PcTelemetrySnapshot;
  alert?: ProactiveAlert;
  briefing?: { text: string; generatedBy: 'ai' | 'factual_fallback'; routineLabel?: string };
  config?: ProactiveConfig;
  routines?: ProactiveRoutine[];
}

export interface ProactiveStatusResponse {
  telemetry: PcTelemetrySnapshot;
  config: ProactiveConfig;
  routines: ProactiveRoutine[];
  recentAlerts: ProactiveAlert[];
  lastBriefing: {
    text: string;
    generatedBy: 'ai' | 'factual_fallback';
    timestamp: string;
    routineLabel?: string;
  } | null;
}

let prevCpuTimes: { idle: number; total: number } | null = null;
let lastTelemetry: PcTelemetrySnapshot | null = null;
let lastBriefing: ProactiveStatusResponse['lastBriefing'] = null;
const recentAlerts: ProactiveAlert[] = [];
const alertCooldowns = new Map<string, number>();
const listeners = new Set<(event: ProactiveEventPayload) => void>();
let monitorTimer: ReturnType<typeof setInterval> | null = null;
let lastDailyBriefingDate = '';

const DEFAULT_CONFIG: ProactiveConfig = {
  alertsEnabled: true,
  lowBatteryPct: 20,
  highRamPct: 90,
  highCpuPct: 90,
  dailyBriefingEnabled: true,
  dailyBriefingTime: '08:00',
};

let config: ProactiveConfig = { ...DEFAULT_CONFIG };

const routines: ProactiveRoutine[] = [
  {
    id: 'rt_morning_briefing',
    label: 'Morning System Briefing',
    timeHHMM: '08:00',
    prompt: 'Summarize PC health, battery/storage, active windows, and top focus priorities for the day.',
    enabled: true,
  },
];

const ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_ALERTS_HISTORY = 25;

function sampleCpuUsagePct(): number {
  const cpus = os.cpus();
  if (!cpus || cpus.length === 0) return 0;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  if (!prevCpuTimes) {
    prevCpuTimes = { idle, total };
    // Approximate load average fallback on first sample
    const load1 = os.loadavg()[0] || 0;
    const est = cpus.length > 0 ? (load1 / cpus.length) * 100 : 0;
    return Math.max(0, Math.min(100, Math.round(est)));
  }
  const deltaIdle = Math.max(0, idle - prevCpuTimes.idle);
  const deltaTotal = Math.max(0, total - prevCpuTimes.total);
  prevCpuTimes = { idle, total };
  if (deltaTotal === 0) return lastTelemetry?.cpuUsagePct ?? 0;
  return Math.max(0, Math.min(100, Math.round((1 - deltaIdle / deltaTotal) * 100)));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export async function collectPcTelemetry(): Promise<PcTelemetrySnapshot> {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const memTotalGb = round1(totalBytes / 1024 ** 3);
  const memFreeGb = round1(freeBytes / 1024 ** 3);
  const memUsedGb = round1(usedBytes / 1024 ** 3);
  const memUsagePct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;

  let desktopStatus: ReturnType<typeof getDesktopRuntimeStatus> | null = null;
  try {
    desktopStatus = getDesktopRuntimeStatus();
  } catch {
    desktopStatus = null;
  }

  let winStats: WindowsHardwareStats | null = null;
  if (isElectronBridgeConnected() && desktopStatus?.capabilities.windowsNativeAvailable) {
    try {
      winStats = await electronBridgeClient.getSystemStats();
    } catch {
      winStats = null;
    }
  }

  const snap: PcTelemetrySnapshot = {
    timestamp: new Date().toISOString(),
    hostname: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    uptimeSeconds: Math.round(os.uptime()),
    cpuCores: os.cpus().length || 1,
    cpuUsagePct: sampleCpuUsagePct(),
    memoryTotalGb: memTotalGb,
    memoryUsedGb: memUsedGb,
    memoryFreeGb: memFreeGb,
    memoryUsagePct: memUsagePct,
    batteryPercent:
      typeof winStats?.batteryPercent === 'number' && Number.isFinite(winStats.batteryPercent)
        ? Math.max(0, Math.min(100, Math.round(winStats.batteryPercent)))
        : null,
    batteryCharging: typeof winStats?.batteryCharging === 'boolean' ? winStats.batteryCharging : null,
    diskFreeGb:
      typeof winStats?.diskFreeGb === 'number' && Number.isFinite(winStats.diskFreeGb)
        ? round1(winStats.diskFreeGb)
        : null,
    diskTotalGb:
      typeof winStats?.diskTotalGb === 'number' && Number.isFinite(winStats.diskTotalGb)
        ? round1(winStats.diskTotalGb)
        : null,
    diskUsedPct:
      typeof winStats?.diskUsedPct === 'number' && Number.isFinite(winStats.diskUsedPct)
        ? Math.round(winStats.diskUsedPct)
        : null,
    activeWindowTitle:
      desktopStatus?.activeTask?.activeWindowTitle ||
      desktopStatus?.latestSnapshotMeta?.activeWindow?.title ||
      null,
    openWindowsCount: desktopStatus?.latestSnapshotMeta?.windowsCount ?? 0,
    desktopTaskStatus: desktopStatus?.activeTask?.status || null,
    desktopTaskGoal: desktopStatus?.activeTask?.goal || null,
    electronConnected: Boolean(desktopStatus?.capabilities.electronConnected),
    windowsNativeAvailable: Boolean(desktopStatus?.capabilities.windowsNativeAvailable),
  };

  lastTelemetry = snap;
  return snap;
}

export function evaluateTelemetryAlerts(
  telemetry: PcTelemetrySnapshot,
  cfg: ProactiveConfig,
): ProactiveAlert[] {
  if (!cfg.alertsEnabled) return [];
  const alerts: ProactiveAlert[] = [];
  const nowIso = telemetry.timestamp || new Date().toISOString();

  if (
    telemetry.batteryPercent !== null &&
    telemetry.batteryCharging === false &&
    telemetry.batteryPercent <= cfg.lowBatteryPct
  ) {
    alerts.push({
      id: `al_bat_${Date.now()}`,
      key: 'low_battery',
      severity: telemetry.batteryPercent <= 10 ? 'critical' : 'warning',
      title: 'Low Battery',
      message: `Battery is down to ${telemetry.batteryPercent}% and not charging. Consider plugging in power.`,
      timestamp: nowIso,
    });
  }

  if (telemetry.memoryUsagePct >= cfg.highRamPct) {
    alerts.push({
      id: `al_ram_${Date.now()}`,
      key: 'high_ram',
      severity: telemetry.memoryUsagePct >= 95 ? 'critical' : 'warning',
      title: 'High Memory Usage',
      message: `Memory usage reached ${telemetry.memoryUsagePct}% (${telemetry.memoryUsedGb} of ${telemetry.memoryTotalGb} GB used).`,
      timestamp: nowIso,
    });
  }

  if (telemetry.cpuUsagePct >= cfg.highCpuPct) {
    alerts.push({
      id: `al_cpu_${Date.now()}`,
      key: 'high_cpu',
      severity: 'warning',
      title: 'High CPU Load',
      message: `CPU load is at ${telemetry.cpuUsagePct}% across ${telemetry.cpuCores} cores.`,
      timestamp: nowIso,
    });
  }

  if (telemetry.diskUsedPct !== null && telemetry.diskUsedPct >= 92) {
    alerts.push({
      id: `al_disk_${Date.now()}`,
      key: 'low_disk',
      severity: telemetry.diskUsedPct >= 97 ? 'critical' : 'warning',
      title: 'Low Disk Space',
      message: `System drive is ${telemetry.diskUsedPct}% full (${telemetry.diskFreeGb ?? '?'} GB remaining).`,
      timestamp: nowIso,
    });
  }

  return alerts;
}

export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function buildFactualBriefing(
  telemetry: PcTelemetrySnapshot,
  extraContext?: string,
  routineLabel?: string,
): string {
  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.';
  const parts: string[] = [
    routineLabel ? `${greeting} ${routineLabel}.` : `${greeting} Here is your live system briefing.`,
    `CPU is at ${telemetry.cpuUsagePct}% across ${telemetry.cpuCores} cores, and memory is at ${telemetry.memoryUsagePct}% (${telemetry.memoryUsedGb} of ${telemetry.memoryTotalGb} GB used).`,
    `Uptime is ${formatUptime(telemetry.uptimeSeconds)} on ${telemetry.hostname} (${telemetry.platform}).`,
  ];

  if (telemetry.batteryPercent !== null) {
    parts.push(
      `Battery is at ${telemetry.batteryPercent}%${telemetry.batteryCharging ? ' and charging' : ' on battery power'}.`,
    );
  }
  if (telemetry.diskFreeGb !== null && telemetry.diskTotalGb !== null) {
    parts.push(
      `System drive has ${telemetry.diskFreeGb} GB free out of ${telemetry.diskTotalGb} GB.`,
    );
  }
  if (telemetry.activeWindowTitle) {
    parts.push(`Focused window is ${telemetry.activeWindowTitle}.`);
  }
  if (telemetry.desktopTaskGoal && telemetry.desktopTaskStatus) {
    parts.push(`Active desktop task is ${telemetry.desktopTaskStatus}: ${telemetry.desktopTaskGoal}.`);
  }
  if (telemetry.electronConnected && telemetry.windowsNativeAvailable) {
    parts.push('Windows desktop control bridge is online and ready.');
  } else {
    parts.push('Running in server preview mode; connect the Windows desktop shell for live OS control.');
  }
  if (extraContext && extraContext.trim()) {
    parts.push(`Note: ${extraContext.trim()}`);
  }
  return parts.join(' ');
}

export async function generateProactiveBriefing(
  ai: GoogleGenAI | null,
  options?: { extraContext?: string; routineLabel?: string },
): Promise<{
  text: string;
  generatedBy: 'ai' | 'factual_fallback';
  telemetry: PcTelemetrySnapshot;
  timestamp: string;
  routineLabel?: string;
}> {
  const telemetry = await collectPcTelemetry();
  const factual = buildFactualBriefing(telemetry, options?.extraContext, options?.routineLabel);
  let text = factual;
  let generatedBy: 'ai' | 'factual_fallback' = 'factual_fallback';

  if (ai || hasAnyAiProviderConfigured()) {
    try {
      const prompt = [
        'You are JARVIS giving a concise, crisp, natural spoken system briefing (3-4 short sentences max, no markdown, no bullets, no emojis).',
        'Only state verified numbers from the telemetry JSON below.',
        options?.routineLabel ? `Routine trigger: ${options.routineLabel}` : '',
        options?.extraContext ? `Focus instruction: ${options.extraContext}` : '',
        `Telemetry: ${JSON.stringify(telemetry)}`,
      ]
        .filter(Boolean)
        .join('\n');

      const resp = await generateUnifiedContent(ai, {
        model: 'gemini-3.1-flash-lite',
        contents: prompt,
        timeoutMs: 8000,
      });
      const candidate = (resp.text || '').trim().replace(/[*#`_]/g, '');
      if (candidate.length >= 20) {
        text = candidate;
        generatedBy = 'ai';
      }
    } catch {
      // keep factual fallback
    }
  }

  const timestamp = new Date().toISOString();
  lastBriefing = {
    text,
    generatedBy,
    timestamp,
    routineLabel: options?.routineLabel,
  };
  emitProactiveEvent({
    type: 'briefing',
    timestamp,
    telemetry,
    briefing: { text, generatedBy, routineLabel: options?.routineLabel },
  });
  return { text, generatedBy, telemetry, timestamp, routineLabel: options?.routineLabel };
}

function emitProactiveEvent(event: ProactiveEventPayload): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // ignore closed SSE listeners
    }
  }
}

export function subscribeProactiveEvents(
  listener: (event: ProactiveEventPayload) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isValidHHMM(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function getProactiveConfig(): ProactiveConfig {
  return { ...config };
}

export function updateProactiveConfig(patch: Partial<ProactiveConfig>): ProactiveConfig {
  const next: ProactiveConfig = { ...config };
  if (typeof patch.alertsEnabled === 'boolean') next.alertsEnabled = patch.alertsEnabled;
  if (typeof patch.lowBatteryPct === 'number' && Number.isFinite(patch.lowBatteryPct)) {
    next.lowBatteryPct = Math.max(5, Math.min(50, Math.round(patch.lowBatteryPct)));
  }
  if (typeof patch.highRamPct === 'number' && Number.isFinite(patch.highRamPct)) {
    next.highRamPct = Math.max(50, Math.min(99, Math.round(patch.highRamPct)));
  }
  if (typeof patch.highCpuPct === 'number' && Number.isFinite(patch.highCpuPct)) {
    next.highCpuPct = Math.max(50, Math.min(99, Math.round(patch.highCpuPct)));
  }
  if (typeof patch.dailyBriefingEnabled === 'boolean') {
    next.dailyBriefingEnabled = patch.dailyBriefingEnabled;
  }
  if (typeof patch.dailyBriefingTime === 'string' && isValidHHMM(patch.dailyBriefingTime.trim())) {
    next.dailyBriefingTime = patch.dailyBriefingTime.trim();
  }
  config = next;
  emitProactiveEvent({
    type: 'config',
    timestamp: new Date().toISOString(),
    config: { ...config },
  });
  return { ...config };
}

export function listProactiveRoutines(): ProactiveRoutine[] {
  return routines.map((r) => ({ ...r }));
}

export function addOrUpdateRoutine(input: {
  id?: string;
  label: string;
  timeHHMM: string;
  prompt?: string;
  enabled?: boolean;
}): ProactiveRoutine {
  const cleanLabel = String(input.label || '').trim().slice(0, 80);
  const cleanTime = String(input.timeHHMM || '').trim();
  if (!cleanLabel) throw new Error('Routine label is required.');
  if (!isValidHHMM(cleanTime)) throw new Error('Routine time must use 24-hour HH:MM format (e.g. 08:30).');

  const existing = input.id ? routines.find((r) => r.id === input.id) : undefined;
  if (existing) {
    existing.label = cleanLabel;
    existing.timeHHMM = cleanTime;
    existing.prompt = String(input.prompt || existing.prompt || '').trim().slice(0, 240);
    if (typeof input.enabled === 'boolean') existing.enabled = input.enabled;
    emitProactiveEvent({
      type: 'routine',
      timestamp: new Date().toISOString(),
      routines: listProactiveRoutines(),
    });
    return { ...existing };
  }

  const created: ProactiveRoutine = {
    id: `rt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    label: cleanLabel,
    timeHHMM: cleanTime,
    prompt:
      String(input.prompt || '').trim().slice(0, 240) ||
      `Deliver a brief status update for "${cleanLabel}".`,
    enabled: input.enabled ?? true,
  };
  routines.push(created);
  emitProactiveEvent({
    type: 'routine',
    timestamp: new Date().toISOString(),
    routines: listProactiveRoutines(),
  });
  return { ...created };
}

export function removeProactiveRoutine(id: string): boolean {
  const idx = routines.findIndex((r) => r.id === id);
  if (idx === -1) return false;
  routines.splice(idx, 1);
  emitProactiveEvent({
    type: 'routine',
    timestamp: new Date().toISOString(),
    routines: listProactiveRoutines(),
  });
  return true;
}

export function getProactiveStatusSnapshot(telemetry?: PcTelemetrySnapshot): ProactiveStatusResponse {
  return {
    telemetry: telemetry || lastTelemetry || {
      timestamp: new Date().toISOString(),
      hostname: os.hostname(),
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      uptimeSeconds: Math.round(os.uptime()),
      cpuCores: os.cpus().length || 1,
      cpuUsagePct: 0,
      memoryTotalGb: round1(os.totalmem() / 1024 ** 3),
      memoryUsedGb: round1((os.totalmem() - os.freemem()) / 1024 ** 3),
      memoryFreeGb: round1(os.freemem() / 1024 ** 3),
      memoryUsagePct: Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100),
      batteryPercent: null,
      batteryCharging: null,
      diskFreeGb: null,
      diskTotalGb: null,
      diskUsedPct: null,
      activeWindowTitle: null,
      openWindowsCount: 0,
      desktopTaskStatus: null,
      desktopTaskGoal: null,
      electronConnected: isElectronBridgeConnected(),
      windowsNativeAvailable: false,
    },
    config: getProactiveConfig(),
    routines: listProactiveRoutines(),
    recentAlerts: recentAlerts.slice(0, MAX_ALERTS_HISTORY),
    lastBriefing,
  };
}

function getLocalDateAndHHMM(date = new Date()): { dateKey: string; hhmm: string } {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return { dateKey: `${y}-${m}-${d}`, hhmm: `${hh}:${mm}` };
}

export async function runProactiveTick(ai: GoogleGenAI | null): Promise<void> {
  const telemetry = await collectPcTelemetry();
  emitProactiveEvent({ type: 'telemetry', timestamp: telemetry.timestamp, telemetry });

  const nowMs = Date.now();
  const candidateAlerts = evaluateTelemetryAlerts(telemetry, config);
  for (const alert of candidateAlerts) {
    const lastFired = alertCooldowns.get(alert.key) || 0;
    if (nowMs - lastFired < ALERT_COOLDOWN_MS) continue;
    alertCooldowns.set(alert.key, nowMs);
    recentAlerts.unshift(alert);
    if (recentAlerts.length > MAX_ALERTS_HISTORY) {
      recentAlerts.length = MAX_ALERTS_HISTORY;
    }
    emitProactiveEvent({ type: 'alert', timestamp: alert.timestamp, telemetry, alert });
  }

  const { dateKey, hhmm } = getLocalDateAndHHMM();
  if (
    config.dailyBriefingEnabled &&
    config.dailyBriefingTime === hhmm &&
    lastDailyBriefingDate !== dateKey
  ) {
    lastDailyBriefingDate = dateKey;
    await generateProactiveBriefing(ai, { routineLabel: 'Scheduled Daily Briefing' });
  }

  for (const routine of routines) {
    if (routine.enabled && routine.timeHHMM === hhmm && routine.lastFiredDate !== dateKey) {
      routine.lastFiredDate = dateKey;
      await generateProactiveBriefing(ai, {
        extraContext: routine.prompt,
        routineLabel: routine.label,
      });
    }
  }
}

export function startProactiveMonitor(getAi: () => GoogleGenAI | null, intervalMs = 30000): void {
  if (monitorTimer) return;
  // Seed CPU baseline immediately
  sampleCpuUsagePct();
  void collectPcTelemetry().catch(() => undefined);
  monitorTimer = setInterval(() => {
    void runProactiveTick(getAi()).catch(() => undefined);
  }, Math.max(5000, intervalMs));
  if (typeof monitorTimer.unref === 'function') {
    monitorTimer.unref();
  }
}

export function stopProactiveMonitor(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
}
