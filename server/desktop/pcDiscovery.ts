import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';
import { listActiveSkills } from '../skillPipeline';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
} from './electronBridgeClient';

const execFileAsync = promisify(execFile);

export interface DiscoveredDevTool {
  name: string;
  available: boolean;
  version?: string;
}

export interface DiscoveredStorageDrive {
  mount: string;
  freeGb: number | null;
  totalGb: number | null;
}

export interface DiscoveredHardwareDevices {
  cameras: string[];
  audioDevices: string[];
  bluetoothDevices: string[];
  source: 'windows_pnp' | 'unavailable_no_electron';
}

export interface PcCapabilitiesReport {
  ok: boolean;
  generatedAt: string;
  durationMs: number;
  platform: string;
  electronConnected: boolean;
  hardware: {
    cpuModel: string;
    cpuCores: number;
    totalRamGb: number;
    freeRamGb: number;
    hostname: string;
    osRelease: string;
    batteryPercent: number | null;
    batteryCharging: boolean | null;
  };
  storageDrives: DiscoveredStorageDrive[];
  networkInterfaces: Array<{ name: string; address: string; family: string }>;
  devTools: DiscoveredDevTool[];
  devices: DiscoveredHardwareDevices;
  installedAppsCount: number;
  installedAppsSample: Array<{ name: string; source: string }>;
  activeSkillsCount: number;
  activeSkillNames: string[];
  summary: string;
}

const SAFE_DEV_PROBES: Array<{ name: string; bin: string; args: string[] }> = [
  { name: 'Node.js', bin: 'node', args: ['-v'] },
  { name: 'npm', bin: 'npm', args: ['-v'] },
  { name: 'Git', bin: 'git', args: ['--version'] },
  { name: 'Python', bin: 'python3', args: ['--version'] },
  { name: 'VS Code', bin: 'code', args: ['--version'] },
];

async function probeDevTool(spec: { name: string; bin: string; args: string[] }): Promise<DiscoveredDevTool> {
  try {
    const { stdout } = await execFileAsync(spec.bin, spec.args, {
      timeout: 1800,
      windowsHide: true,
    });
    const firstLine = String(stdout || '').trim().split(/\r?\n/)[0]?.slice(0, 60);
    return { name: spec.name, available: true, version: firstLine || undefined };
  } catch {
    return { name: spec.name, available: false };
  }
}

function getLocalStorageInfo(): DiscoveredStorageDrive[] {
  const drives: DiscoveredStorageDrive[] = [];
  const rootPath = process.platform === 'win32' ? 'C:\\' : '/';
  try {
    const stat = fs.statfsSync(rootPath);
    const total = (stat.blocks * stat.bsize) / (1024 ** 3);
    const free = (stat.bavail * stat.bsize) / (1024 ** 3);
    drives.push({
      mount: rootPath,
      totalGb: Math.round(total * 10) / 10,
      freeGb: Math.round(free * 10) / 10,
    });
  } catch {
    // ignore if statfs unsupported
  }
  return drives;
}

export async function discoverPcFeatures(skillsRootDir: string): Promise<PcCapabilitiesReport> {
  const t0 = Date.now();
  const cpus = os.cpus();
  const totalRamGb = Math.round((os.totalmem() / (1024 ** 3)) * 100) / 100;
  const freeRamGb = Math.round((os.freemem() / (1024 ** 3)) * 100) / 100;

  const netIfs: Array<{ name: string; address: string; family: string }> = [];
  const rawNets = os.networkInterfaces();
  for (const [name, list] of Object.entries(rawNets)) {
    for (const entry of list || []) {
      if (entry.internal) continue;
      netIfs.push({ name, address: entry.address, family: entry.family });
    }
  }

  const devTools = await Promise.all(SAFE_DEV_PROBES.map((spec) => probeDevTool(spec)));
  const storageDrives = getLocalStorageInfo();
  const activeSkills = listActiveSkills(skillsRootDir);
  const connected = isElectronBridgeConnected();

  let batteryPercent: number | null = null;
  let batteryCharging: boolean | null = null;
  let installedAppsCount = 0;
  let installedAppsSample: Array<{ name: string; source: string }> = [];
  const devices: DiscoveredHardwareDevices = {
    cameras: [],
    audioDevices: [],
    bluetoothDevices: [],
    source: 'unavailable_no_electron',
  };

  if (connected) {
    const [statsRes, appsRes, pnpRes] = await Promise.allSettled([
      electronBridgeClient.getSystemStats(),
      electronBridgeClient.discoverInstalledApps(),
      electronBridgeClient.runPowerShell(
        "$out = @{ cameras = @(); audio = @(); bluetooth = @() }; " +
          "try { $out.cameras = @(Get-PnpDevice -Class Camera,Image -Status OK -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName | Select-Object -First 10) } catch {}; " +
          "try { $out.audio = @(Get-PnpDevice -Class AudioEndpoint -Status OK -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName | Select-Object -First 16) } catch {}; " +
          "try { $out.bluetooth = @(Get-PnpDevice -Class Bluetooth -Status OK -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName | Select-Object -First 16) } catch {}; " +
          "$out | ConvertTo-Json -Compress",
        6000,
      ),
    ]);

    if (statsRes.status === 'fulfilled' && statsRes.value) {
      batteryPercent = statsRes.value.batteryPercent ?? null;
      batteryCharging = statsRes.value.batteryCharging ?? null;
      if (typeof statsRes.value.diskTotalGb === 'number' && typeof statsRes.value.diskFreeGb === 'number') {
        storageDrives.splice(0, storageDrives.length, {
          mount: 'C:\\',
          totalGb: statsRes.value.diskTotalGb,
          freeGb: statsRes.value.diskFreeGb,
        });
      }
    }

    if (appsRes.status === 'fulfilled' && Array.isArray(appsRes.value)) {
      installedAppsCount = appsRes.value.length;
      installedAppsSample = appsRes.value.slice(0, 20).map((a) => ({
        name: a.name,
        source: a.source,
      }));
    }

    if (pnpRes.status === 'fulfilled' && pnpRes.value.ok && pnpRes.value.stdout) {
      try {
        const parsed = JSON.parse(pnpRes.value.stdout) as {
          cameras?: string[] | string;
          audio?: string[] | string;
          bluetooth?: string[] | string;
        };
        const toArr = (v: unknown) =>
          Array.isArray(v) ? v.map(String).filter(Boolean) : typeof v === 'string' && v ? [v] : [];
        devices.cameras = toArr(parsed.cameras);
        devices.audioDevices = toArr(parsed.audio);
        devices.bluetoothDevices = toArr(parsed.bluetooth);
        devices.source = 'windows_pnp';
      } catch {
        // leave empty if unparseable
      }
    }
  }

  const rawModel = (cpus[0]?.model || '').trim();
  const cleanCpuModel = rawModel && rawModel.toLowerCase() !== 'unknown' ? rawModel : 'CPU';
  const availTools = devTools.filter((d) => d.available).map((d) => d.name);
  const summaryParts = [
    `${cleanCpuModel} (${cpus.length} cores), ${freeRamGb} GB free of ${totalRamGb} GB RAM`,
    `${availTools.length} dev tool${availTools.length === 1 ? '' : 's'} (${availTools.join(', ') || 'none'})`,
    `${activeSkills.length} active forged skill${activeSkills.length === 1 ? '' : 's'}`,
  ];
  if (connected) {
    summaryParts.push(
      `${installedAppsCount} installed apps, ${devices.cameras.length} camera(s), ${devices.audioDevices.length} audio device(s), ${devices.bluetoothDevices.length} Bluetooth device(s)`,
    );
  } else {
    summaryParts.push('Connect the Windows desktop app to enumerate installed apps, cameras, audio, and Bluetooth devices');
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    platform: process.platform,
    electronConnected: connected,
    hardware: {
      cpuModel: cleanCpuModel,
      cpuCores: cpus.length,
      totalRamGb,
      freeRamGb,
      hostname: os.hostname(),
      osRelease: os.release(),
      batteryPercent,
      batteryCharging,
    },
    storageDrives,
    networkInterfaces: netIfs,
    devTools,
    devices,
    installedAppsCount,
    installedAppsSample,
    activeSkillsCount: activeSkills.length,
    activeSkillNames: activeSkills.map((s) => s.name),
    summary: summaryParts.join('; ') + '.',
  };
}
