import os from 'node:os';
import path from 'node:path';
import type { GoogleGenAI } from '@google/genai';
import {
  parseFastVoiceIntent,
  type ParsedFastVoiceIntent,
} from '../../shared/fastVoiceIntent';
import { searchInBrowser } from './desktopAgent';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import { smartLaunchAnyInstalledApp } from './guiToolRegistry';
import { observeDesktop } from './perceptionEngine';
import {
  diagnosePerformanceCulprits,
  runNetworkDiagnostics,
} from './systemOps';
import {
  executeCloseUnnecessaryWindows,
  findAndOpenProjectFolder,
} from './voicePcActions';
import { discoverPcFeatures } from './pcDiscovery';

const ALLOWLISTED_SETTINGS_TARGETS: Record<string, { target: string; label: string }> = {
  wifi: { target: 'ms-settings:network-wifi', label: 'Wi-Fi settings' },
  bluetooth: { target: 'ms-settings:bluetooth', label: 'Bluetooth settings' },
  display: { target: 'ms-settings:display', label: 'Display settings' },
  sound: { target: 'ms-settings:sound', label: 'Sound settings' },
  network: { target: 'ms-settings:network-status', label: 'Network settings' },
  battery: { target: 'ms-settings:powersleep', label: 'Power and battery settings' },
  update: { target: 'ms-settings:windowsupdate', label: 'Windows Update settings' },
  settings: { target: 'ms-settings:', label: 'Windows Settings' },
  taskmgr: { target: 'taskmgr.exe', label: 'Task Manager' },
  controlpanel: { target: 'control.exe', label: 'Control Panel' },
};

const ALLOWLISTED_USER_FOLDERS = new Set([
  'Downloads',
  'Documents',
  'Desktop',
  'Pictures',
  'Music',
  'Videos',
]);

export interface FastVoiceExecResult {
  matched: boolean;
  handled: boolean;
  ok: boolean;
  requiresApproval?: boolean;
  intent?: ParsedFastVoiceIntent;
  spokenReply: string;
  durationMs: number;
  data?: unknown;
  error?: string;
}

export async function executeFastVoiceCommand(
  utterance: string,
  options?: { ai?: GoogleGenAI | null; approved?: boolean; skillsRootDir?: string },
): Promise<FastVoiceExecResult> {
  const t0 = Date.now();
  const intent = parseFastVoiceIntent(utterance);
  if (!intent) {
    return {
      matched: false,
      handled: false,
      ok: false,
      spokenReply: '',
      durationMs: Date.now() - t0,
    };
  }

  const approved = options?.approved === true;
  const connected = isElectronBridgeConnected();

  // Safety gate: never close user apps, close all windows, or lock workstation without explicit confirmation.
  if (intent.requiresApproval && !approved) {
    const label =
      intent.kind === 'close_app'
        ? `closing ${intent.target}`
        : intent.kind === 'cleanup_windows'
          ? 'closing all unnecessary windows'
          : 'locking your Windows PC';
    return {
      matched: true,
      handled: true,
      ok: false,
      requiresApproval: true,
      intent,
      spokenReply: `Please confirm before ${label}.`,
      durationMs: Date.now() - t0,
    };
  }

  try {
    switch (intent.kind) {
      case 'diagnose_performance': {
        const diag = await diagnosePerformanceCulprits(5);
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: diag.summary,
          durationMs: Date.now() - t0,
          data: diag,
        };
      }

      case 'network_diagnostics': {
        const netRes = await runNetworkDiagnostics('www.google.com');
        return {
          matched: true,
          handled: true,
          ok: netRes.ok,
          intent,
          spokenReply: netRes.summary,
          durationMs: Date.now() - t0,
          data: netRes,
        };
      }

      case 'find_project_folder': {
        const res = await findAndOpenProjectFolder(intent.query || '', { open: true });
        return {
          matched: true,
          handled: true,
          ok: res.ok,
          intent,
          spokenReply: res.note,
          durationMs: Date.now() - t0,
          data: res,
        };
      }

      case 'volume_up':
      case 'volume_down':
      case 'volume_mute':
      case 'media_play_pause':
      case 'media_next':
      case 'media_prev': {
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: 'Connect the Windows desktop app to control system volume and media.',
            durationMs: Date.now() - t0,
            error: 'Electron bridge not connected.',
          };
        }
        const keyMap: Record<string, string> = {
          volume_up: 'volume_up',
          volume_down: 'volume_down',
          volume_mute: 'volume_mute',
          media_play_pause: 'media_play_pause',
          media_next: 'media_next_track',
          media_prev: 'media_prev_track',
        };
        const reps = intent.kind === 'volume_up' || intent.kind === 'volume_down' ? 3 : 1;
        for (let i = 0; i < reps; i++) {
          await electronBridgeClient.keyboardAction({
            action: 'press_key',
            key: keyMap[intent.kind],
          });
        }
        const replyMap: Record<string, string> = {
          volume_up: 'Volume turned up.',
          volume_down: 'Volume turned down.',
          volume_mute: 'Audio mute toggled.',
          media_play_pause: 'Media playback toggled.',
          media_next: 'Skipped to next track.',
          media_prev: 'Returned to previous track.',
        };
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: replyMap[intent.kind],
          durationMs: Date.now() - t0,
        };
      }

      case 'show_desktop': {
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: 'Connect the Windows desktop app to minimize all windows.',
            durationMs: Date.now() - t0,
          };
        }
        await electronBridgeClient.keyboardAction({
          action: 'hotkey',
          keys: ['win', 'd'],
        });
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: 'Showing desktop.',
          durationMs: Date.now() - t0,
        };
      }

      case 'open_setting': {
        const entry = ALLOWLISTED_SETTINGS_TARGETS[intent.target || 'settings'];
        if (!entry) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: 'That Windows setting is not in the safe shortcut list.',
            durationMs: Date.now() - t0,
          };
        }
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: `Connect the Windows desktop app to open ${entry.label}.`,
            durationMs: Date.now() - t0,
          };
        }
        await electronBridgeClient.appControl({
          action: 'launch_app',
          target: entry.target,
        });
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: `Opening ${entry.label}.`,
          durationMs: Date.now() - t0,
        };
      }

      case 'open_user_folder': {
        const folderName = intent.target || '';
        if (!ALLOWLISTED_USER_FOLDERS.has(folderName)) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: 'That folder is not recognized.',
            durationMs: Date.now() - t0,
          };
        }
        const fullPath = path.join(os.homedir(), folderName);
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: `Your ${folderName} folder is at ${fullPath}. Connect the Windows desktop app to open File Explorer.`,
            durationMs: Date.now() - t0,
            data: { path: fullPath },
          };
        }
        await electronBridgeClient.appControl({
          action: 'launch_app',
          target: fullPath,
        });
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: `Opening your ${folderName} folder.`,
          durationMs: Date.now() - t0,
          data: { path: fullPath },
        };
      }

      case 'open_app': {
        const target = intent.target || '';
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: `Connect the Windows desktop app to launch ${target} on your PC.`,
            durationMs: Date.now() - t0,
          };
        }
        const launch = await smartLaunchAnyInstalledApp(options?.ai || null, target);
        return {
          matched: true,
          handled: true,
          ok: launch.ok,
          intent,
          spokenReply: launch.ok
            ? `Opened ${target}.`
            : `I could not launch ${target}: ${launch.error || 'app not found'}.`,
          durationMs: Date.now() - t0,
          data: launch,
          error: launch.error,
        };
      }

      case 'switch_window': {
        const target = intent.target || '';
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: `Connect the Windows desktop app to switch to ${target}.`,
            durationMs: Date.now() - t0,
          };
        }
        await electronBridgeClient.appControl({
          action: 'focus_window',
          target,
        });
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: `Switched to ${target}.`,
          durationMs: Date.now() - t0,
        };
      }

      case 'close_app': {
        const target = intent.target || '';
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: `Connect the Windows desktop app to close ${target}.`,
            durationMs: Date.now() - t0,
          };
        }
        await electronBridgeClient.appControl({
          action: 'close_window',
          target,
        });
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: `Closed ${target}.`,
          durationMs: Date.now() - t0,
        };
      }

      case 'browser_search': {
        const query = intent.query || '';
        const res = await searchInBrowser(options?.ai || null, {
          query,
          browserName: 'Google Chrome',
          engine: 'google',
        });
        return {
          matched: true,
          handled: true,
          ok: res.ok,
          intent,
          spokenReply: res.ok
            ? `Searching Chrome for ${query}.`
            : res.error || 'Connect the Windows desktop app to search Chrome.',
          durationMs: Date.now() - t0,
          data: res,
          error: res.error,
        };
      }

      case 'cleanup_windows': {
        const res = await executeCloseUnnecessaryWindows({
          mode: intent.mode || 'minimize',
          approved,
        });
        return {
          matched: true,
          handled: true,
          ok: res.ok,
          requiresApproval: res.requiresApproval,
          intent,
          spokenReply: res.requiresApproval
            ? res.safetyReason || 'Please approve closing windows first.'
            : res.ok
              ? `${res.actedTitles.length} window(s) ${intent.mode === 'close' ? 'closed' : 'minimized'}.`
              : res.error || 'Window cleanup unavailable.',
          durationMs: Date.now() - t0,
          data: res,
        };
      }

      case 'take_screenshot': {
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: 'Connect the Windows desktop app or share your screen so I can see it.',
            durationMs: Date.now() - t0,
          };
        }
        const snap = await observeDesktop(options?.ai || null, {
          objective: 'User requested live screen inspection by voice',
          runOcr: true,
          runVision: false,
        });
        const winTitle = snap.activeWindow?.title || 'desktop';
        const snippet = snap.ocrTextSummary ? snap.ocrTextSummary.slice(0, 180) : '';
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: snippet
            ? `Active window is ${winTitle}. On screen I see: ${snippet}`
            : `Captured ${winTitle}.`,
          durationMs: Date.now() - t0,
          data: {
            activeWindow: snap.activeWindow,
            windowsCount: snap.windows.length,
            elementsCount: snap.elements.length,
          },
        };
      }

      case 'open_camera': {
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: 'Opening your camera. Please allow camera access if prompted.',
          durationMs: Date.now() - t0,
          data: {
            clientAction: 'open_camera',
            requiresUserPermission: true,
          },
        };
      }

      case 'close_camera': {
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: 'Camera turned off.',
          durationMs: Date.now() - t0,
          data: {
            clientAction: 'close_camera',
          },
        };
      }

      case 'describe_camera': {
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: 'Checking your live camera view now.',
          durationMs: Date.now() - t0,
          data: {
            clientAction: 'describe_camera',
            requiresUserPermission: true,
          },
        };
      }

      case 'discover_pc_features': {
        const report = await discoverPcFeatures(options?.skillsRootDir || process.cwd());
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: report.summary,
          durationMs: Date.now() - t0,
          data: report,
        };
      }

      case 'lock_pc': {
        if (!connected) {
          return {
            matched: true,
            handled: true,
            ok: false,
            intent,
            spokenReply: 'Connect the Windows desktop app to lock your PC.',
            durationMs: Date.now() - t0,
          };
        }
        await electronBridgeClient.runPowerShell('rundll32.exe user32.dll,LockWorkStation', 4000);
        return {
          matched: true,
          handled: true,
          ok: true,
          intent,
          spokenReply: 'Windows locked.',
          durationMs: Date.now() - t0,
        };
      }

      default:
        return {
          matched: false,
          handled: false,
          ok: false,
          spokenReply: '',
          durationMs: Date.now() - t0,
        };
    }
  } catch (err) {
    return {
      matched: true,
      handled: true,
      ok: false,
      intent,
      spokenReply: err instanceof Error ? err.message : 'Unable to execute voice command.',
      durationMs: Date.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
