import React from 'react';
import { OctagonAlert, Pause, Play, RotateCcw, Monitor, Volume2 } from 'lucide-react';
import { DesktopRuntimeStatus } from '../types/jarvis';

interface DesktopAgentBarProps {
  status: DesktopRuntimeStatus | null;
  onOpenDesktopTab: () => void;
  onEmergencyStop: () => void;
  onResetEmergencyStop: () => void;
  onPauseTask: (taskId: string) => void;
  onResumeTask: (taskId: string) => void;
  onSpeakBriefing?: () => void;
}

export const DesktopAgentBar: React.FC<DesktopAgentBarProps> = ({
  status,
  onOpenDesktopTab,
  onEmergencyStop,
  onResetEmergencyStop,
  onPauseTask,
  onResumeTask,
  onSpeakBriefing,
}) => {
  const caps = status?.capabilities;
  const task = status?.activeTask;
  const stopped = Boolean(status?.emergencyStopped);
  const completedSteps = task ? task.steps.filter((s) => s.status === 'completed').length : 0;
  const totalSteps = task ? task.steps.length : 0;

  const modeLabel = caps?.windowsNativeAvailable
    ? 'Windows Native Bridge'
    : caps?.electronConnected
      ? 'Electron Shell'
      : caps?.playwrightAvailable
        ? 'Playwright Browser Mode'
        : caps?.browserVisionAvailable
          ? 'Browser Screen Vision'
          : 'Web Preview Mode';

  return (
    <div className="mb-4 px-4 py-2.5 bg-[#0E131D] border border-white/10 rounded-xl flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <Monitor className="w-4 h-4 text-cyan-400 shrink-0" />
        <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
          <button
            onClick={onOpenDesktopTab}
            className="font-medium text-white hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Desktop Agent
          </button>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="text-slate-300 whitespace-nowrap">{modeLabel}</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          {stopped ? (
            <span className="text-rose-400 font-medium truncate">
              Emergency Stop Active ({status?.emergencyStopReason || 'Input halted'})
            </span>
          ) : task ? (
            <span className="text-slate-300 truncate max-w-[460px]">
              <strong className="text-cyan-300 font-medium">{task.phase.replace(/_/g, ' ')}</strong>
              {' — '}
              {task.goal}
              {totalSteps > 0 && (
                <span className="ml-2 font-mono tabular-nums text-slate-400">
                  ({completedSteps}/{totalSteps})
                </span>
              )}
              {task.activeWindowTitle && (
                <span className="ml-2 text-slate-500">[{task.activeWindowTitle}]</span>
              )}
            </span>
          ) : status?.latestSnapshotMeta?.activeWindow ? (
            <span className="text-slate-400 truncate max-w-[420px]">
              Focused: {status.latestSnapshotMeta.activeWindow.title}
            </span>
          ) : (
            <span className="text-slate-400 truncate">
              Idle — ready for screen observation or desktop automation
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {task?.status === 'awaiting_approval' && (
          <button
            onClick={onOpenDesktopTab}
            className="px-3 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            Review Approval
          </button>
        )}

        {task?.status === 'running' && (
          <button
            onClick={() => onPauseTask(task.id)}
            className="px-3 py-1.5 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-200 border border-white/12 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Pause className="w-3.5 h-3.5" />
            Pause
          </button>
        )}

        {task?.status === 'paused' && (
          <button
            onClick={() => onResumeTask(task.id)}
            className="px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            Resume
          </button>
        )}

        {onSpeakBriefing && (
          <button
            onClick={onSpeakBriefing}
            className="px-3 py-1.5 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-cyan-300 border border-cyan-500/20 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Briefing
          </button>
        )}

        <button
          onClick={onOpenDesktopTab}
          className="px-3 py-1.5 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-200 border border-white/12 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          Open Controls
        </button>

        {stopped ? (
          <button
            onClick={onResetEmergencyStop}
            className="px-3 py-1.5 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Stop
          </button>
        ) : (
          <button
            onClick={onEmergencyStop}
            className="px-3 py-1.5 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <OctagonAlert className="w-3.5 h-3.5" />
            Emergency Stop
          </button>
        )}
      </div>
    </div>
  );
};
