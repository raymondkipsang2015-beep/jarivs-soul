import React, { useEffect, useState } from 'react';
import {
  Plus,
  Trash2,
  CheckCircle2,
  Circle,
  Play,
  Code2,
  Cpu,
  Sparkles,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  Clock,
  FolderGit2,
  Wrench,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import {
  ForgedSkill,
  PipelineRun,
  SkillPermissionKey,
  TaskItem,
  TaskPriority,
} from '../types/jarvis';

interface SkillForgePanelProps {
  skills: ForgedSkill[];
  tasks: TaskItem[];
  activePipelineRun: PipelineRun | null;
  pipelineRuns?: PipelineRun[];
  onSelectPipelineRun?: (run: PipelineRun) => void;
  onRefreshPipelineRuns?: () => Promise<void>;
  onStartPipeline: (goal: string) => Promise<PipelineRun>;
  onInventPipeline: () => Promise<PipelineRun>;
  onApprovePipeline: (
    runId: string,
    decision: {
      approvedDependencies: string[];
      rejectedDependencies: string[];
      restrictedPermissions: SkillPermissionKey[];
    },
  ) => Promise<PipelineRun>;
  onRevisePipeline: (
    runId: string,
    feedback: {
      modificationNotes?: string;
      rejectedDependencies?: string[];
      restrictedPermissions?: SkillPermissionKey[];
    },
  ) => Promise<PipelineRun>;
  onRejectPipeline: (runId: string, reason?: string) => Promise<PipelineRun>;
  onClearPipelineRun: () => void;
  onCreateSkill: (name: string, description: string, instruction: string) => Promise<void>;
  onToggleSkill: (id: string, enabled: boolean) => Promise<void>;
  onDeleteSkill: (id: string) => Promise<void>;
  onCreateTask: (title: string, priority: TaskPriority) => Promise<void>;
  onCompleteTask: (id: string) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
}

const FORGE_IDEAS = [
  'Workspace file organizer that categorizes files into typed folders, handles duplicates, and outputs a summary report',
  'Password strength & Shannon entropy analyzer',
  'Compound interest & savings growth calculator',
  'Cron schedule parser and human-readable explainer',
];

function buildDefaultArgsJson(parametersJson?: string): string {
  if (!parametersJson) return '{}';
  try {
    const schema = JSON.parse(parametersJson) as {
      properties?: Record<string, { type?: string }>;
    };
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(schema.properties || {})) {
      if (prop.type === 'NUMBER') out[key] = 100;
      else if (prop.type === 'BOOLEAN') out[key] = true;
      else out[key] = 'sample';
    }
    return JSON.stringify(out, null, 2);
  } catch {
    return '{}';
  }
}

function slugifyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export const SkillForgePanel: React.FC<SkillForgePanelProps> = ({
  skills,
  tasks,
  activePipelineRun,
  pipelineRuns = [],
  onSelectPipelineRun,
  onRefreshPipelineRuns,
  onStartPipeline,
  onInventPipeline,
  onApprovePipeline,
  onRevisePipeline,
  onRejectPipeline,
  onClearPipelineRun,
  onCreateSkill,
  onToggleSkill,
  onDeleteSkill,
  onCreateTask,
  onCompleteTask,
  onDeleteTask,
}) => {
  const [forgeMode, setForgeMode] = useState<'auto' | 'manual'>('auto');
  const [forgeGoal, setForgeGoal] = useState('');
  const [pipelineBusy, setPipelineBusy] = useState(false);
  const [inventing, setInventing] = useState(false);
  const [forgeError, setForgeError] = useState<string | null>(null);
  const [expandedStages, setExpandedStages] = useState<number[]>([1, 2, 3, 4, 5]);
  const [stagedArtifactTab, setStagedArtifactTab] = useState<
    'SKILL.md' | 'index.mjs' | 'skill.config.json' | 'README.md' | 'tests.json'
  >('index.mjs');
  const [refreshingRuns, setRefreshingRuns] = useState(false);

  // Approval gate local controls
  const [rejectedDeps, setRejectedDeps] = useState<string[]>([]);
  const [restrictedPerms, setRestrictedPerms] = useState<SkillPermissionKey[]>([]);
  const [modificationNotes, setModificationNotes] = useState('');

  // Manual directive state
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillInstruction, setSkillInstruction] = useState('');
  const [forgingManual, setForgingManual] = useState(false);

  // Inspector & Sandbox runner state
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [bundleFiles, setBundleFiles] = useState<Record<string, string> | null>(null);
  const [activeBundleTab, setActiveBundleTab] = useState<string>('index.mjs');
  const [sandboxArgsText, setSandboxArgsText] = useState<string>('{}');
  const [sandboxOutput, setSandboxOutput] = useState<string | null>(null);
  const [sandboxRunning, setSandboxRunning] = useState(false);

  // Tasks state
  const [taskTitle, setTaskTitle] = useState('');
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('normal');
  const [addingTask, setAddingTask] = useState(false);

  // Reset approval form controls and keep active/completed stages accessible when run updates
  useEffect(() => {
    setRejectedDeps([]);
    setRestrictedPerms([]);
    setModificationNotes('');
  }, [activePipelineRun?.id, activePipelineRun?.updatedAt]);

  useEffect(() => {
    if (!activePipelineRun) return;
    setExpandedStages((prev) => {
      const next = new Set(prev);
      for (const st of activePipelineRun.stages) {
        if (st.status !== 'pending' && st.status !== 'skipped') {
          next.add(st.stage);
        }
      }
      return Array.from(next).sort((a, b) => a - b);
    });
  }, [activePipelineRun?.id, activePipelineRun?.currentStage, activePipelineRun?.status]);

  const toggleStageExpanded = (stageNum: number) => {
    setExpandedStages((prev) =>
      prev.includes(stageNum) ? prev.filter((n) => n !== stageNum) : [...prev, stageNum],
    );
  };

  const allExpanded = expandedStages.length === 12;
  const toggleAllStages = () => {
    if (allExpanded) {
      setExpandedStages(activePipelineRun ? [activePipelineRun.currentStage] : []);
    } else {
      setExpandedStages([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    }
  };

  const handleRefreshRuns = async () => {
    if (!onRefreshPipelineRuns || refreshingRuns) return;
    setRefreshingRuns(true);
    try {
      await onRefreshPipelineRuns();
    } finally {
      setRefreshingRuns(false);
    }
  };

  // Auto-open inspector when pipeline finishes Stage 12
  useEffect(() => {
    if (activePipelineRun?.status === 'completed' && activePipelineRun.finalSkill) {
      const match = skills.find((s) => s.name === activePipelineRun.finalSkill?.name);
      if (match) {
        setInspectedId(match.id);
        setSandboxArgsText(buildDefaultArgsJson(match.parametersJson));
      }
    }
  }, [activePipelineRun?.status, activePipelineRun?.finalSkill, skills]);

  const handleStartPipeline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgeGoal.trim() || pipelineBusy || inventing) return;
    setPipelineBusy(true);
    setForgeError(null);
    try {
      await onStartPipeline(forgeGoal.trim());
      setForgeGoal('');
    } catch (err) {
      setForgeError(err instanceof Error ? err.message : 'Unable to start pipeline.');
    } finally {
      setPipelineBusy(false);
    }
  };

  const handleInventPipeline = async () => {
    if (pipelineBusy || inventing) return;
    setInventing(true);
    setForgeError(null);
    try {
      await onInventPipeline();
    } catch (err) {
      setForgeError(err instanceof Error ? err.message : 'Autonomous skill discovery failed.');
    } finally {
      setInventing(false);
    }
  };

  const handleApprove = async () => {
    if (!activePipelineRun?.plan || pipelineBusy) return;
    setPipelineBusy(true);
    setForgeError(null);
    try {
      const approvedDependencies = activePipelineRun.plan.dependencies
        .filter(
          (d) =>
            d.status !== 'replaced' &&
            d.status !== 'rejected' &&
            !rejectedDeps.includes(d.name),
        )
        .map((d) => d.name);

      await onApprovePipeline(activePipelineRun.id, {
        approvedDependencies,
        rejectedDependencies: rejectedDeps,
        restrictedPermissions: restrictedPerms,
      });
    } catch (err) {
      setForgeError(err instanceof Error ? err.message : 'Pipeline execution failed.');
    } finally {
      setPipelineBusy(false);
    }
  };

  const handleRevise = async () => {
    if (!activePipelineRun || pipelineBusy) return;
    setPipelineBusy(true);
    setForgeError(null);
    try {
      await onRevisePipeline(activePipelineRun.id, {
        modificationNotes: modificationNotes.trim() || undefined,
        rejectedDependencies: rejectedDeps,
        restrictedPermissions: restrictedPerms,
      });
      setModificationNotes('');
    } catch (err) {
      setForgeError(err instanceof Error ? err.message : 'Unable to revise plan.');
    } finally {
      setPipelineBusy(false);
    }
  };

  const handleReject = async () => {
    if (!activePipelineRun || pipelineBusy) return;
    setPipelineBusy(true);
    setForgeError(null);
    try {
      await onRejectPipeline(activePipelineRun.id, 'Rejected by user at Stage 5 Approval Gate.');
    } catch (err) {
      setForgeError(err instanceof Error ? err.message : 'Unable to reject plan.');
    } finally {
      setPipelineBusy(false);
    }
  };

  const toggleDepRejection = (name: string) => {
    setRejectedDeps((prev) =>
      prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name],
    );
  };

  const togglePermRestriction = (key: SkillPermissionKey) => {
    setRestrictedPerms((prev) =>
      prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key],
    );
  };

  const handleManualForge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!skillName.trim() || !skillInstruction.trim() || forgingManual) return;
    setForgingManual(true);
    try {
      await onCreateSkill(
        skillName.trim(),
        skillDesc.trim() || skillName.trim(),
        skillInstruction.trim(),
      );
      setSkillName('');
      setSkillDesc('');
      setSkillInstruction('');
    } finally {
      setForgingManual(false);
    }
  };

  const handleOpenInspector = async (skill: ForgedSkill) => {
    if (inspectedId === skill.id) {
      setInspectedId(null);
      setBundleFiles(null);
      return;
    }
    setInspectedId(skill.id);
    setSandboxArgsText(buildDefaultArgsJson(skill.parametersJson));
    setSandboxOutput(null);
    setBundleFiles(null);
    setActiveBundleTab('index.mjs');
    try {
      const res = await fetch(`/api/skills/files/${encodeURIComponent(slugifyName(skill.name))}`);
      if (res.ok) {
        const data = (await res.json()) as { files?: Record<string, string> };
        if (data.files) setBundleFiles(data.files);
      }
    } catch {
      // fallback to inline skill.code
    }
  };

  const handleRunSandbox = async (skill: ForgedSkill) => {
    if (!skill.code || sandboxRunning) return;
    setSandboxRunning(true);
    setSandboxOutput(null);
    try {
      const parsedArgs = JSON.parse(sandboxArgsText || '{}') as Record<string, unknown>;
      const res = await fetch('/api/skills/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: skill.code,
          args: parsedArgs,
          skillName: skill.name,
        }),
      });
      const raw = await res.text();
      let data: unknown = raw;
      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        data = { ok: res.ok, error: raw || `HTTP ${res.status}` };
      }
      setSandboxOutput(JSON.stringify(data, null, 2));
    } catch (err) {
      setSandboxOutput(
        err instanceof Error ? err.message : 'Invalid JSON arguments or sandbox error.',
      );
    } finally {
      setSandboxRunning(false);
    }
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim() || addingTask) return;
    setAddingTask(true);
    try {
      await onCreateTask(taskTitle.trim(), taskPriority);
      setTaskTitle('');
    } finally {
      setAddingTask(false);
    }
  };

  const openCount = tasks.filter((t) => t.status === 'open').length;
  const awaitingApproval =
    activePipelineRun?.status === 'awaiting_plan_approval' ||
    activePipelineRun?.status === 'awaiting_dependency_approval';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Column: 12-Stage Skill Engineering Pipeline + Active Skills */}
      <section className="lg:col-span-7 bg-[#0E131D] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Autonomous Skill Engineering Pipeline
            </h2>
            <p className="text-xs text-slate-400">
              12-stage staging pipeline with plan approval gate, dependency governance, and 10-attempt self-repair
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#141B28] rounded-lg">
            <button
              type="button"
              onClick={() => setForgeMode('auto')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                forgeMode === 'auto'
                  ? 'bg-[#222B3D] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              12-Stage Pipeline
            </button>
            <button
              type="button"
              onClick={() => setForgeMode('manual')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                forgeMode === 'manual'
                  ? 'bg-[#222B3D] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Manual Directive
            </button>
          </div>
        </div>

        {forgeMode === 'auto' ? (
          <div className="space-y-4">
            <form
              onSubmit={(e) => void handleStartPipeline(e)}
              className="p-4 bg-[#141B28] border border-white/10 rounded-xl space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <Cpu className="w-3.5 h-3.5 text-amber-400" />
                  <span>Stages 1–4 Plan First · Stage 5 Mandatory Approval</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleInventPipeline()}
                  disabled={pipelineBusy || inventing}
                  className="px-3 py-1.5 bg-[#0E131D] hover:bg-[#192233] border border-amber-500/35 text-amber-300 disabled:opacity-40 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{inventing ? 'Discovering & Planning...' : 'Let Jarvis Invent a Skill'}</span>
                </button>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={400}
                  value={forgeGoal}
                  onChange={(e) => setForgeGoal(e.target.value)}
                  placeholder="Describe a skill to engineer (e.g., workspace file organizer, analyzer, calculator)..."
                  className="flex-1 bg-[#090C12] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={!forgeGoal.trim() || pipelineBusy || inventing}
                  className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {pipelineBusy ? 'Planning...' : 'Draft Plan'}
                </button>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                {FORGE_IDEAS.map((idea) => (
                  <button
                    key={idea}
                    type="button"
                    onClick={() => setForgeGoal(idea)}
                    className="text-[11px] text-slate-400 hover:text-amber-300 transition-colors underline-offset-2 hover:underline cursor-pointer text-left"
                  >
                    {idea}
                  </button>
                ))}
              </div>

              {forgeError && <p className="text-xs text-rose-400">{forgeError}</p>}
            </form>

            {/* Pipeline Run History Selector */}
            {pipelineRuns.length > 0 && (
              <div className="p-3 bg-[#141B28] border border-white/10 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-200">
                    Pipeline Run History ({pipelineRuns.length})
                  </span>
                  {onRefreshPipelineRuns && (
                    <button
                      type="button"
                      onClick={() => void handleRefreshRuns()}
                      disabled={refreshingRuns}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingRuns ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {pipelineRuns.slice(0, 8).map((runItem) => {
                    const isSelected = activePipelineRun?.id === runItem.id;
                    const completedStages = runItem.stages.filter(
                      (s) => s.status === 'completed',
                    ).length;
                    return (
                      <button
                        key={runItem.id}
                        type="button"
                        onClick={() => onSelectPipelineRun?.(runItem)}
                        className={`px-2.5 py-1.5 text-left rounded-lg border text-[11px] transition-colors cursor-pointer max-w-[240px] ${
                          isSelected
                            ? 'bg-[#222B3D] border-amber-500/50 text-white'
                            : 'bg-[#090C12] border-white/10 text-slate-300 hover:border-white/25'
                        }`}
                      >
                        <div className="font-medium truncate">
                          {runItem.plan?.skillName || runItem.goal}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums truncate">
                          Stage {completedStages}/12 · {runItem.status.replace(/_/g, ' ')}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Active 12-Stage Pipeline Run Panel */}
            {activePipelineRun && (
              <div className="p-4 bg-[#141B28] border border-white/15 rounded-xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold text-white truncate">
                      {activePipelineRun.plan?.skillName || 'Engineering Pipeline'}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      Goal: {activePipelineRun.goal}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 tabular-nums">
                      <span>
                        Stage {activePipelineRun.currentStage} of 12
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">
                        {activePipelineRun.status.replace(/_/g, ' ')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Repairs: {activePipelineRun.repairAttempts.length}/
                        {activePipelineRun.maxRepairAttempts}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={toggleAllStages}
                      className="px-2.5 py-1.5 bg-[#090C12] hover:bg-[#1B2333] border border-white/10 text-slate-200 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer"
                    >
                      {allExpanded ? 'Collapse Pending' : 'Expand All 12 Steps'}
                    </button>
                    <button
                      type="button"
                      onClick={onClearPipelineRun}
                      className="text-[11px] text-slate-400 hover:text-white px-2 py-1.5 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </div>

                {/* Progress Strip */}
                <div className="grid grid-cols-12 gap-1" aria-label="12-stage progress bar">
                  {activePipelineRun.stages.map((st) => (
                    <button
                      key={`bar_${st.stage}`}
                      type="button"
                      title={`Stage ${st.stage}: ${st.name} (${st.status})`}
                      onClick={() => {
                        if (!expandedStages.includes(st.stage)) {
                          toggleStageExpanded(st.stage);
                        }
                      }}
                      className={`h-1.5 rounded-sm transition-colors cursor-pointer ${
                        st.status === 'completed'
                          ? 'bg-emerald-500'
                          : st.status === 'awaiting_approval'
                            ? 'bg-amber-400'
                            : st.status === 'running'
                              ? 'bg-sky-400'
                              : st.status === 'failed'
                                ? 'bg-rose-500'
                                : 'bg-white/10'
                      }`}
                    />
                  ))}
                </div>

                {/* Sequential 12-Stage Expandable Step-by-Step Inspector */}
                <div className="bg-[#090C12] border border-white/10 rounded-xl divide-y divide-white/10 overflow-hidden">
                  {activePipelineRun.stages.map((st) => {
                    const isOpen = expandedStages.includes(st.stage);
                    const icon =
                      st.status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : st.status === 'awaiting_approval' ? (
                        <Clock className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : st.status === 'failed' ? (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      ) : st.status === 'running' ? (
                        <Cpu className="w-4 h-4 text-sky-400 shrink-0" />
                      ) : (
                        <Circle className="w-4 h-4 text-slate-600 shrink-0" />
                      );

                    const statusLabel =
                      st.status === 'completed'
                        ? 'Completed'
                        : st.status === 'awaiting_approval'
                          ? 'Awaiting Approval'
                          : st.status === 'failed'
                            ? 'Failed'
                            : st.status === 'running'
                              ? 'Running'
                              : st.status === 'skipped'
                                ? 'Skipped'
                                : 'Pending';

                    const stagedArtifactMap = activePipelineRun.artifacts
                      ? {
                          'SKILL.md': activePipelineRun.artifacts.skillMd,
                          'index.mjs': activePipelineRun.artifacts.code,
                          'skill.config.json': activePipelineRun.artifacts.configJson,
                          'README.md': activePipelineRun.artifacts.readmeMd,
                          'tests.json': activePipelineRun.artifacts.testsJson,
                        }
                      : null;

                    return (
                      <div
                        key={st.stage}
                        className={
                          st.status === 'awaiting_approval'
                            ? 'bg-amber-500/[0.06]'
                            : st.status === 'failed'
                              ? 'bg-rose-500/[0.06]'
                              : ''
                        }
                      >
                        <button
                          type="button"
                          onClick={() => toggleStageExpanded(st.stage)}
                          aria-expanded={isOpen}
                          className="w-full px-3.5 py-3 flex items-start justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="mt-0.5">{icon}</span>
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-mono text-slate-400 tabular-nums">
                                  {String(st.stage).padStart(2, '0')}.
                                </span>
                                <span className="font-semibold text-white">{st.name}</span>
                                <span className="text-slate-600" aria-hidden="true">
                                  ·
                                </span>
                                <span
                                  className={`text-[11px] font-medium ${
                                    st.status === 'completed'
                                      ? 'text-emerald-400'
                                      : st.status === 'awaiting_approval'
                                        ? 'text-amber-300'
                                        : st.status === 'failed'
                                          ? 'text-rose-400'
                                          : st.status === 'running'
                                            ? 'text-sky-300'
                                            : 'text-slate-500'
                                  }`}
                                >
                                  {statusLabel}
                                </span>
                                {st.status !== 'pending' && (
                                  <>
                                    <span className="text-slate-600" aria-hidden="true">
                                      ·
                                    </span>
                                    <span className="text-[11px] text-slate-500 tabular-nums">
                                      {new Date(st.updatedAt).toLocaleTimeString([], {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                        second: '2-digit',
                                      })}
                                    </span>
                                  </>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-300 leading-relaxed">
                                {st.summary}
                              </p>
                            </div>
                          </div>
                          <span className="text-slate-500 mt-0.5 shrink-0">
                            {isOpen ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronRight className="w-4 h-4" />
                            )}
                          </span>
                        </button>

                        {isOpen && (
                          <div className="px-4 pb-3.5 pl-10 space-y-2.5 text-[11px]">
                            {st.details && (
                              <pre className="p-2.5 bg-[#10151F] border border-white/10 rounded-lg font-mono text-[11px] text-slate-300 whitespace-pre-wrap leading-relaxed overflow-x-auto">
                                {st.details}
                              </pre>
                            )}

                            {/* Stage 1 Inputs & Outputs */}
                            {st.stage === 1 && activePipelineRun.plan && !st.details && (
                              <div className="p-2.5 bg-[#10151F] border border-white/10 rounded-lg space-y-1 text-slate-300">
                                <div>Expected Inputs: {activePipelineRun.plan.expectedInputs}</div>
                                <div>Expected Outputs: {activePipelineRun.plan.expectedOutputs}</div>
                              </div>
                            )}

                            {/* Stage 2 Inspection Details */}
                            {st.stage === 2 &&
                              activePipelineRun.inspectionSummary &&
                              !st.details && (
                                <pre className="p-2.5 bg-[#10151F] border border-white/10 rounded-lg font-mono text-slate-300 whitespace-pre-wrap">
                                  {activePipelineRun.inspectionSummary}
                                </pre>
                              )}

                            {/* Stage 3 Research & npm links */}
                            {st.stage === 3 && activePipelineRun.plan && (
                              <div className="space-y-1 text-slate-300">
                                {activePipelineRun.plan.dependencies.map((d) => (
                                  <div key={d.name} className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-white">
                                      {d.name}@{d.version}
                                    </span>
                                    <span className="text-slate-500" aria-hidden="true">
                                      ·
                                    </span>
                                    <a
                                      href={d.sourceUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-amber-400 hover:underline"
                                    >
                                      {d.sourceUrl}
                                    </a>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Stage 7 Staged Artifacts Code & Files Viewer */}
                            {st.stage === 7 && stagedArtifactMap && (
                              <div className="space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-slate-400 font-medium">
                                    Generated Staged Files ({activePipelineRun.stagingDir || 'staging'})
                                  </span>
                                  <div className="flex flex-wrap gap-1">
                                    {(
                                      Object.keys(stagedArtifactMap) as Array<
                                        keyof typeof stagedArtifactMap
                                      >
                                    ).map((fname) => (
                                      <button
                                        key={fname}
                                        type="button"
                                        onClick={() => setStagedArtifactTab(fname)}
                                        className={`px-2 py-1 text-[10px] font-mono rounded cursor-pointer ${
                                          stagedArtifactTab === fname
                                            ? 'bg-[#222B3D] text-white'
                                            : 'bg-[#10151F] text-slate-400 hover:text-slate-200'
                                        }`}
                                      >
                                        {fname}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                                <pre className="p-2.5 bg-[#10151F] border border-white/10 rounded-lg font-mono text-[11px] text-slate-300 overflow-x-auto max-h-56">
                                  {stagedArtifactMap[stagedArtifactTab]}
                                </pre>
                              </div>
                            )}

                            {/* Stage 8 Security Checklist */}
                            {st.stage === 8 && activePipelineRun.securityChecks.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                                {activePipelineRun.securityChecks.map((chk, idx) => (
                                  <div
                                    key={idx}
                                    className="flex items-start gap-1.5 text-slate-300"
                                  >
                                    {chk.passed ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                                    ) : (
                                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                                    )}
                                    <span>
                                      <strong className="text-slate-200">{chk.check}:</strong>{' '}
                                      {chk.detail}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Stage 10 Sandbox Results */}
                            {st.stage === 10 && activePipelineRun.sandboxResults.length > 0 && (
                              <div className="space-y-2 pt-1">
                                {activePipelineRun.sandboxResults.map((res, idx) => (
                                  <div
                                    key={idx}
                                    className="p-2.5 bg-[#10151F] border border-white/10 rounded-lg space-y-1"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span
                                        className={
                                          res.passed
                                            ? 'font-medium text-emerald-400'
                                            : 'font-medium text-rose-400'
                                        }
                                      >
                                        {res.passed ? 'PASS' : 'FAIL'} · {res.label}
                                      </span>
                                      <span className="font-mono text-slate-500 tabular-nums">
                                        {res.durationMs}ms
                                      </span>
                                    </div>
                                    {res.error && <div className="text-rose-300">{res.error}</div>}
                                    {res.output !== undefined && (
                                      <pre className="font-mono text-[10px] text-slate-300 overflow-x-auto max-h-24">
                                        {JSON.stringify(res.output, null, 2)}
                                      </pre>
                                    )}
                                    {res.sandboxFilesAfter && res.sandboxFilesAfter.length > 0 && (
                                      <div className="text-[10px] font-mono text-amber-300/90">
                                        Sandbox workspace after test:{' '}
                                        {res.sandboxFilesAfter.join(', ')}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}

                            {/* Stage 11 Self-Repair History */}
                            {st.stage === 11 && activePipelineRun.repairAttempts.length > 0 && (
                              <div className="space-y-2 pt-1">
                                {activePipelineRun.repairAttempts.map((rep) => (
                                  <div
                                    key={rep.attempt}
                                    className="p-2.5 bg-[#10151F] border border-amber-500/25 rounded-lg space-y-1 text-slate-300"
                                  >
                                    <div className="flex items-center justify-between gap-2 font-mono text-amber-300">
                                      <span>
                                        Attempt #{rep.attempt} · Failed at Stage {rep.stageFailed}
                                      </span>
                                      <span
                                        className={
                                          rep.passedAfterFix
                                            ? 'text-emerald-400'
                                            : 'text-slate-400'
                                        }
                                      >
                                        {rep.passedAfterFix ? 'Verified After Fix' : 'Retried'}
                                      </span>
                                    </div>
                                    <div className="text-rose-300">Error: {rep.errorMessage}</div>
                                    <div>Root Cause: {rep.rootCauseAnalysis}</div>
                                    <div>Fix Applied: {rep.fixApplied}</div>
                                  </div>
                                ))}
                              </div>
                            )}

                            {!st.details && st.status === 'pending' && (
                              <p className="text-slate-500">
                                Waiting for preceding stages to reach step {st.stage}.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* STAGE 5 MANDATORY APPROVAL GATE */}
                {awaitingApproval && activePipelineRun.plan && (
                  <div className="p-4 bg-[#090C12] border border-amber-500/45 rounded-xl space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                        <ShieldCheck className="w-4 h-4" />
                        <span>
                          Stage 5 Approval Gate — Permission Required Before Creation or Install
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400">
                        Staging: skills-staging/{activePipelineRun.plan.slug}/
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-[#10151F] border border-white/10 rounded-lg space-y-1.5">
                        <div className="font-semibold text-slate-200">Architecture & Reuse</div>
                        <p className="text-slate-400 leading-relaxed">
                          {activePipelineRun.plan.architecture}
                        </p>
                        <p className="text-[11px] text-slate-400 pt-1">
                          Reuse check: {activePipelineRun.plan.reuseOrExtend}
                        </p>
                      </div>

                      <div className="p-3 bg-[#10151F] border border-white/10 rounded-lg space-y-1.5">
                        <div className="font-semibold text-slate-200">
                          Staged Files & Test Strategy
                        </div>
                        <ul className="text-[11px] font-mono text-slate-300 space-y-0.5">
                          {activePipelineRun.plan.filesToCreate.map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                        </ul>
                        <p className="text-[11px] text-slate-400 pt-1">
                          {activePipelineRun.plan.testingStrategy}
                        </p>
                      </div>
                    </div>

                    {/* Dependencies Approval Section */}
                    <div className="p-3 bg-[#10151F] border border-white/10 rounded-lg space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-200">
                          Dependencies (Approve, Reuse, or Reject to Find Alternative)
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          Source: registry.npmjs.org
                        </span>
                      </div>
                      {activePipelineRun.plan.dependencies.length === 0 ? (
                        <p className="text-[11px] text-emerald-400">
                          Zero external npm dependencies needed — uses Node ES2022 built-ins only.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {activePipelineRun.plan.dependencies.map((dep) => {
                            const isRejected = rejectedDeps.includes(dep.name);
                            const alreadyInstalled = dep.status === 'already_installed';
                            return (
                              <div
                                key={dep.name}
                                className="p-2.5 bg-[#090C12] border border-white/10 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="space-y-0.5 min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono font-semibold text-white">
                                      {dep.name}@{dep.version}
                                    </span>
                                    <span
                                      className={`text-[11px] ${
                                        alreadyInstalled
                                          ? 'text-emerald-400'
                                          : isRejected
                                            ? 'text-rose-400'
                                            : 'text-amber-300'
                                      }`}
                                    >
                                      {alreadyInstalled
                                        ? 'Already installed (reuse)'
                                        : isRejected
                                          ? 'Rejected (will seek alternative)'
                                          : 'Missing — requires approval'}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-400">{dep.purpose}</p>
                                  <p className="text-[10px] font-mono text-slate-500">
                                    {dep.installCommand}
                                  </p>
                                </div>
                                {!alreadyInstalled && dep.status !== 'replaced' && (
                                  <button
                                    type="button"
                                    onClick={() => toggleDepRejection(dep.name)}
                                    className={`px-2.5 py-1 text-[11px] rounded-md border cursor-pointer ${
                                      isRejected
                                        ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                        : 'bg-[#141B28] border-white/15 text-slate-300 hover:border-rose-400/50'
                                    }`}
                                  >
                                    {isRejected ? 'Will Find Alternative' : 'Reject Dependency'}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Permissions & Security Considerations */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 bg-[#10151F] border border-white/10 rounded-lg space-y-2">
                        <div className="font-semibold text-slate-200">Permissions Requested</div>
                        {activePipelineRun.plan.permissions.map((perm) => {
                          const restricted = restrictedPerms.includes(perm.key);
                          return (
                            <label
                              key={perm.key}
                              className="flex items-start gap-2 text-[11px] text-slate-300 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={!restricted && perm.granted}
                                disabled={perm.required}
                                onChange={() => togglePermRestriction(perm.key)}
                                className="mt-0.5 accent-amber-500"
                              />
                              <div>
                                <div className="font-medium text-white">
                                  {perm.label}{' '}
                                  {perm.required && (
                                    <span className="text-slate-500 font-normal">(Required)</span>
                                  )}
                                </div>
                                <div className="text-slate-400">{perm.reason}</div>
                              </div>
                            </label>
                          );
                        })}
                      </div>

                      <div className="p-3 bg-[#10151F] border border-white/10 rounded-lg space-y-1.5">
                        <div className="font-semibold text-slate-200">Security Considerations</div>
                        <ul className="list-disc pl-4 text-[11px] text-slate-400 space-y-1">
                          {activePipelineRun.plan.securityConsiderations.map((sec, idx) => (
                            <li key={idx}>{sec}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    {/* Plan Modification Input + Gate Actions */}
                    <div className="space-y-2.5 pt-1">
                      <input
                        type="text"
                        value={modificationNotes}
                        onChange={(e) => setModificationNotes(e.target.value)}
                        placeholder="Optional: request plan modifications or constraints before approving..."
                        className="w-full bg-[#10151F] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
                      />

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void handleReject()}
                          disabled={pipelineBusy}
                          className="px-3 py-2 bg-[#141B28] hover:bg-rose-500/15 border border-white/10 hover:border-rose-500/40 text-slate-300 hover:text-rose-200 rounded-lg text-xs font-medium cursor-pointer"
                        >
                          Reject Plan
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRevise()}
                          disabled={pipelineBusy}
                          className="px-3 py-2 bg-[#141B28] hover:bg-[#1E2738] border border-white/15 text-slate-200 rounded-lg text-xs font-medium cursor-pointer"
                        >
                          {rejectedDeps.length > 0
                            ? 'Find Alternative & Revise'
                            : 'Request Modifications'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleApprove()}
                          disabled={pipelineBusy}
                          className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg text-xs font-semibold cursor-pointer"
                        >
                          {pipelineBusy
                            ? 'Executing Stages 6–12...'
                            : rejectedDeps.length > 0
                              ? 'Re-plan Rejected Dependencies'
                              : 'Approve Plan & Run Stages 6–12'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {activePipelineRun.completionReport && (
                  <div className="p-3 bg-emerald-500/10 border border-emerald-500/35 rounded-lg space-y-1">
                    <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                      <FolderGit2 className="w-3.5 h-3.5" />
                      <span>Stage 12 Completion Report (Activated)</span>
                    </div>
                    <pre className="text-[11px] font-mono text-emerald-200/90 whitespace-pre-wrap leading-relaxed">
                      {activePipelineRun.completionReport}
                    </pre>
                  </div>
                )}

                {activePipelineRun.error && (
                  <div className="p-3 bg-rose-500/10 border border-rose-500/35 rounded-lg text-xs text-rose-300">
                    {activePipelineRun.error}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleManualForge(e)}
            className="p-4 bg-[#141B28] border border-white/10 rounded-xl space-y-3"
          >
            <div className="text-xs font-semibold text-slate-200">Add Directive Skill</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                maxLength={80}
                value={skillName}
                onChange={(e) => setSkillName(e.target.value)}
                placeholder="Skill name (e.g., Daily Standup Writer)"
                className="bg-[#090C12] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <input
                type="text"
                maxLength={300}
                value={skillDesc}
                onChange={(e) => setSkillDesc(e.target.value)}
                placeholder="Short description..."
                className="bg-[#090C12] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
            </div>
            <textarea
              rows={2}
              maxLength={2000}
              value={skillInstruction}
              onChange={(e) => setSkillInstruction(e.target.value)}
              placeholder="Operational directive for Jarvis-Soul when this skill is enabled..."
              className="w-full bg-[#090C12] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!skillName.trim() || !skillInstruction.trim() || forgingManual}
                className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{forgingManual ? 'Saving...' : 'Add Directive'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Active & Available Skills */}
        <div className="space-y-3">
          {skills.map((skill) => {
            const isExec = skill.kind === 'executable' && Boolean(skill.code);
            const isExpanded = inspectedId === skill.id;
            const fileTabs = bundleFiles ? Object.keys(bundleFiles) : ['index.mjs'];
            const displayedContent =
              bundleFiles && bundleFiles[activeBundleTab]
                ? bundleFiles[activeBundleTab]
                : skill.code;

            return (
              <div
                key={skill.id}
                className="p-4 bg-[#141B28] border border-white/10 rounded-lg space-y-3"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-white truncate">{skill.name}</h3>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="text-xs text-slate-400">
                        {isExec ? 'Executable Tool' : 'Directive'}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span
                        className={`text-xs font-medium ${
                          skill.enabled ? 'text-emerald-400' : 'text-slate-400'
                        }`}
                      >
                        {skill.enabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">{skill.description}</p>
                    {skill.testReport && (
                      <p className="text-[11px] font-mono text-amber-400">{skill.testReport}</p>
                    )}
                    <p className="text-xs font-mono text-slate-400 pt-0.5 break-words">
                      {skill.instruction}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isExec && (
                      <button
                        type="button"
                        onClick={() => void handleOpenInspector(skill)}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/10 bg-[#090C12] text-slate-300 hover:text-white flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Code2 className="w-3.5 h-3.5" />
                        <span>{isExpanded ? 'Hide' : 'Inspect & Test'}</span>
                      </button>
                    )}
                    <button
                      onClick={() => void onToggleSkill(skill.id, !skill.enabled)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        skill.enabled
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/25'
                          : 'bg-[#090C12] text-slate-300 border-white/10 hover:border-white/25'
                      }`}
                    >
                      {skill.enabled ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      onClick={() => void onDeleteSkill(skill.id)}
                      className="p-1.5 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
                      aria-label="Delete skill"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isExec && isExpanded && (
                  <div className="pt-3 border-t border-white/10 space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-slate-400">
                          Active Skill Bundle Files
                        </span>
                        <div className="flex flex-wrap gap-1">
                          {fileTabs.map((ft) => (
                            <button
                              key={ft}
                              type="button"
                              onClick={() => setActiveBundleTab(ft)}
                              className={`px-2 py-1 text-[10px] font-mono rounded cursor-pointer ${
                                activeBundleTab === ft
                                  ? 'bg-[#222B3D] text-white'
                                  : 'bg-[#090C12] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {ft}
                            </button>
                          ))}
                        </div>
                      </div>
                      <pre className="p-3 bg-[#090C12] border border-white/10 rounded-lg text-[11px] font-mono text-slate-300 overflow-x-auto max-h-56">
                        {displayedContent}
                      </pre>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-slate-400">
                          Sandbox Test Input (JSON)
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRunSandbox(skill)}
                          disabled={sandboxRunning}
                          className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          <span>{sandboxRunning ? 'Running...' : 'Run in Sandbox'}</span>
                        </button>
                      </div>
                      <textarea
                        rows={3}
                        value={sandboxArgsText}
                        onChange={(e) => setSandboxArgsText(e.target.value)}
                        className="w-full bg-[#090C12] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg p-2.5 text-[11px] font-mono text-slate-200"
                      />
                      {sandboxOutput && (
                        <pre className="p-3 bg-[#090C12] border border-emerald-500/25 rounded-lg text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-40">
                          {sandboxOutput}
                        </pre>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Action Queue / Tasks */}
      <section className="lg:col-span-5 bg-[#0E131D] border border-white/10 rounded-xl p-6 flex flex-col space-y-4">
        <div className="border-b border-white/10 pb-4">
          <h2 className="text-lg font-semibold text-white">Action Queue</h2>
          <p className="text-xs text-slate-400 tabular-nums">
            {openCount} open · {tasks.length - openCount} completed
          </p>
        </div>

        <form onSubmit={(e) => void handleAddTask(e)} className="flex gap-2">
          <input
            type="text"
            maxLength={240}
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder="Add an action item..."
            className="flex-1 bg-[#141B28] border border-white/10 focus:border-amber-500/50 focus:outline-none rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-500"
          />
          <select
            value={taskPriority}
            onChange={(e) => setTaskPriority(e.target.value as TaskPriority)}
            className="bg-[#141B28] border border-white/10 rounded-lg px-2.5 py-2 text-xs text-slate-200 focus:outline-none"
          >
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
          <button
            type="submit"
            disabled={!taskTitle.trim() || addingTask}
            className="px-3 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            Add
          </button>
        </form>

        <div className="flex-1 overflow-y-auto space-y-2.5 max-h-[500px] pr-1">
          {tasks.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm text-slate-300">Action queue is clear.</p>
              <p className="text-xs text-slate-500">
                Ask Jarvis-Soul to track a task or add one above.
              </p>
            </div>
          ) : (
            tasks.map((task) => {
              const done = task.status === 'completed';
              return (
                <div
                  key={task.id}
                  className="p-3.5 bg-[#141B28] border border-white/10 rounded-lg flex items-start justify-between gap-3"
                >
                  <button
                    type="button"
                    disabled={done}
                    onClick={() => void onCompleteTask(task.id)}
                    className={`mt-0.5 shrink-0 ${
                      done
                        ? 'text-emerald-400 cursor-default'
                        : 'text-slate-400 hover:text-amber-400 cursor-pointer'
                    }`}
                    aria-label={done ? 'Completed task' : 'Complete task'}
                  >
                    {done ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <Circle className="w-4 h-4" />
                    )}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <p
                      className={`text-xs leading-relaxed break-words ${
                        done ? 'line-through text-slate-500' : 'text-slate-100'
                      }`}
                    >
                      {task.title}
                    </p>
                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                      <span
                        className={
                          task.priority === 'high'
                            ? 'text-amber-400'
                            : task.priority === 'normal'
                              ? 'text-slate-300'
                              : 'text-slate-500'
                        }
                      >
                        Priority: {task.priority}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{task.status}</span>
                    </div>
                  </div>

                  <button
                    onClick={() => void onDeleteTask(task.id)}
                    className="p-1 text-slate-500 hover:text-rose-400 transition-colors shrink-0 cursor-pointer"
                    aria-label="Delete task"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
};
