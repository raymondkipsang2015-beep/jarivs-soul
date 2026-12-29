import { describe, expect, it } from 'vitest';
import { parseFastVoiceIntent } from '../shared/fastVoiceIntent';
import { executeFastVoiceCommand } from '../server/desktop/voiceControlExecutor';
import { discoverPcFeatures } from '../server/desktop/pcDiscovery';
import { buildAutonomousPlan, listModularTools } from '../server/desktop/modularToolHub';
import {
  clampOrbPositionToDisplays,
  computeDefaultOrbPosition,
  computeOrbWindowSize,
} from '../electron/orbGeometry.mjs';

describe('Always-Awake Floating Jarvis Assistant', () => {
  it('parses camera and PC discovery voice intents accurately', () => {
    expect(parseFastVoiceIntent('Jarvis, open my camera')?.kind).toBe('open_camera');
    expect(parseFastVoiceIntent('activate the webcam')?.kind).toBe('open_camera');
    expect(parseFastVoiceIntent('stop my camera')?.kind).toBe('close_camera');
    expect(parseFastVoiceIntent('close the webcam')?.kind).toBe('close_camera');
    expect(parseFastVoiceIntent('look at what is happening')?.kind).toBe('describe_camera');
    expect(parseFastVoiceIntent('describe what you can see')?.kind).toBe('describe_camera');
    expect(parseFastVoiceIntent('discover my installed apps and hardware')?.kind).toBe(
      'discover_pc_features',
    );
    expect(parseFastVoiceIntent('check my hardware and devices')?.kind).toBe(
      'discover_pc_features',
    );
  });

  it('delegates camera intents to explicit user-permission client actions', async () => {
    const openRes = await executeFastVoiceCommand('open my camera');
    expect(openRes.ok).toBe(true);
    expect((openRes.data as { clientAction?: string })?.clientAction).toBe('open_camera');
    expect((openRes.data as { requiresUserPermission?: boolean })?.requiresUserPermission).toBe(true);

    const closeRes = await executeFastVoiceCommand('stop my camera');
    expect(closeRes.ok).toBe(true);
    expect((closeRes.data as { clientAction?: string })?.clientAction).toBe('close_camera');

    const descRes = await executeFastVoiceCommand('describe what you can see');
    expect(descRes.ok).toBe(true);
    expect((descRes.data as { clientAction?: string })?.clientAction).toBe('describe_camera');
  });

  it('discovers real host hardware, storage, network, dev tools, and active skills', async () => {
    const report = await discoverPcFeatures(process.cwd());
    expect(report.hardware.cpuCores).toBeGreaterThan(0);
    expect(report.hardware.totalRamGb).toBeGreaterThan(0);
    expect(report.storageDrives.length).toBeGreaterThan(0);
    expect(Array.isArray(report.devTools)).toBe(true);
    expect(Array.isArray(report.activeSkillNames)).toBe(true);
    expect(report.summary.length).toBeGreaterThan(20);
  });

  it('exposes system.discover_pc_features in the modular tool hub and autonomous planner', () => {
    const tools = listModularTools('system');
    expect(tools.some((t) => t.id === 'system.discover_pc_features' && t.availableNow)).toBe(true);

    const plan = buildAutonomousPlan('discover my webcam microphone and installed apps');
    expect(plan.intent).toBe('pc_discovery');
    expect(plan.recommendedTools).toContain('system.discover_pc_features');
  });

  it('positions the floating orb in the bottom-right corner and clamps offscreen coordinates', () => {
    const displays = [
      {
        id: 'primary',
        isPrimary: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1032 },
      },
    ];
    const winSize = computeOrbWindowSize(75);
    expect(winSize).toBe(111);

    const defPos = computeDefaultOrbPosition(displays, winSize, 20);
    expect(defPos.x).toBe(1920 - 111 - 20);
    expect(defPos.y).toBe(1032 - 111 - 20);

    const clamped = clampOrbPositionToDisplays({ x: 9999, y: -500 }, displays, winSize);
    expect(clamped.x).toBe(1920 - 111 - 4);
    expect(clamped.y).toBe(4);
  });
});
