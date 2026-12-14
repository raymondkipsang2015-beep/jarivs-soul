import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import vm from 'node:vm';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  Behavior,
  Content,
  FunctionDeclaration,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  Part,
  Type,
} from '@google/genai';
import {
  executeApprovedPipeline,
  executeSkillCodeInSandbox,
  getActiveSkillConfigByName,
  getActiveSkillFiles,
  getPipelineDirs,
  getPipelineRun,
  listPipelineRuns,
  rejectSkillPlan,
  resolveInside,
  reviseSkillPlan,
  SkillPermissionKey,
  startSkillPipeline,
} from './server/skillPipeline';
import {
  desktopEvents,
  executeAppControl,
  executeDirectKeyboardAction,
  executeDirectMouseAction,
  getDesktopCapabilities,
  getDesktopRuntimeStatus,
  getDesktopTask,
  listDesktopTasks,
  pauseDesktopTask,
  resetGlobalEmergencyStop,
  resolveDesktopApproval,
  resumeDesktopTask,
  startAutonomousDesktopTask,
  triggerGlobalEmergencyStop,
} from './server/desktop/desktopAgent';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
  pushBrowserVisionFrame,
  registerElectronBridge,
} from './server/desktop/electronBridgeClient';
import { observeDesktop } from './server/desktop/perceptionEngine';
import type {
  AppControlParams,
  KeyboardActionParams,
  MouseActionParams,
} from './shared/desktopTypes';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

process.on('unhandledRejection', (reason) => {
  console.error('Handled unhandledRejection in server:', reason);
});

const PORT = Number(process.env.PORT) || 3000;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const rememberFactDecl: FunctionDeclaration = {
  name: 'remember_fact',
  description:
    'Save a persistent fact, user preference, project detail, or identity note to MEMORY.md so Jarvis-Soul remembers it across future sessions.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      fact: {
        type: Type.STRING,
        description: 'Concise factual statement to store in MEMORY.md.',
      },
      category: {
        type: Type.STRING,
        description: 'One of: preference, context, project, identity, other.',
      },
    },
    required: ['fact', 'category'],
  },
};

const createTaskDecl: FunctionDeclaration = {
  name: 'create_task',
  description:
    'Add an actionable task or reminder to the user action queue.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: {
        type: Type.STRING,
        description: 'Clear, concise action item title.',
      },
      priority: {
        type: Type.STRING,
        description: 'One of: low, normal, high.',
      },
    },
    required: ['title', 'priority'],
  },
};

const forgeSkillDecl: FunctionDeclaration = {
  name: 'forge_skill',
  description:
    'Create a new reusable custom skill in Skill Forge when the user asks Jarvis-Soul to learn a new recurring behavior, workflow, or capability.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      name: {
        type: Type.STRING,
        description: 'Short skill title (2-4 words).',
      },
      description: {
        type: Type.STRING,
        description: 'One-sentence summary of what the skill does.',
      },
      instruction: {
        type: Type.STRING,
        description: 'Operational prompt instruction executed when this skill is active.',
      },
    },
    required: ['name', 'description', 'instruction'],
  },
};

const triggerDiagnosticDecl: FunctionDeclaration = {
  name: 'run_diagnostic',
  description:
    'Trigger a live system and sensory readiness diagnostic check on the user workspace.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      scope: {
        type: Type.STRING,
        description: 'Diagnostic scope, e.g. full, audio, vision, storage.',
      },
    },
    required: ['scope'],
  },
};

const autoForgeSkillDecl: FunctionDeclaration = {
  name: 'auto_forge_skill',
  description:
    'Start the 12-stage Autonomous Skill Engineering Pipeline (Stages 1-4: understand, inspect, research, plan) and pause at Stage 5 Approval Gate so the user can review and approve the implementation plan, dependencies, and permissions before anything is created or installed.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      goal: {
        type: Type.STRING,
        description: 'Clear specification of the tool capability to plan and engineer.',
      },
    },
    required: ['goal'],
  },
};

const manageTimerDecl: FunctionDeclaration = {
  name: 'manage_timer',
  description:
    'Start, pause, resume, or reset a live countdown timer widget in the user workspace.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      action: {
        type: Type.STRING,
        description: 'One of: start, pause, resume, reset, clear.',
      },
      seconds: {
        type: Type.NUMBER,
        description: 'Duration in seconds when action is start.',
      },
      label: {
        type: Type.STRING,
        description: 'Timer label such as Focus Sprint or Tea Steep.',
      },
    },
    required: ['action'],
  },
};

const controlRobotDecl: FunctionDeclaration = {
  name: 'control_robot',
  description:
    'Physically move or animate your 3D humanoid robot body in the studio bay (walk, turn, run, stop, come closer, wave, sit, stand, kneel, point, look at user, or look around).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: {
        type: Type.STRING,
        description:
          'One of: walk_forward, walk_backward, strafe_left, strafe_right, turn_left, turn_right, run_forward, stop, come_closer, wave, sit, stand, kneel, point, look_at_user, look_around.',
      },
      durationSec: {
        type: Type.NUMBER,
        description: 'Optional duration in seconds for timed walking or gestures (default 1.5-2.5s).',
      },
    },
    required: ['command'],
  },
};

const desktopObserveDecl: FunctionDeclaration = {
  name: 'desktop_observe',
  description:
    'Capture a fresh desktop or browser screenshot, inspect open Windows applications and UI elements (UIA + DOM + OCR + Gemini Vision), and return what is currently on screen.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      scope: {
        type: Type.STRING,
        description: 'One of: full, window.',
      },
      objective: {
        type: Type.STRING,
        description: 'Optional focus objective to prioritize detected UI controls.',
      },
    },
  },
};

const desktopControlDecl: FunctionDeclaration = {
  name: 'desktop_control',
  description:
    'Run an autonomous multi-step Windows desktop or browser workflow (open apps, click buttons, type text, switch windows, navigate pages, complete cross-app tasks) with safety approval gates and verification.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      goal: {
        type: Type.STRING,
        description: 'Clear end-to-end desktop task instruction.',
      },
    },
    required: ['goal'],
  },
};

const liveRememberFactDecl: FunctionDeclaration = {
  ...rememberFactDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveCreateTaskDecl: FunctionDeclaration = {
  ...createTaskDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveManageTimerDecl: FunctionDeclaration = {
  ...manageTimerDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveAutoForgeSkillDecl: FunctionDeclaration = {
  ...autoForgeSkillDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveControlRobotDecl: FunctionDeclaration = {
  ...controlRobotDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveDesktopObserveDecl: FunctionDeclaration = {
  ...desktopObserveDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveDesktopControlDecl: FunctionDeclaration = {
  ...desktopControlDecl,
  behavior: Behavior.NON_BLOCKING,
};

interface SkillPayloadItem {
  id?: string;
  name: string;
  description: string;
  instruction: string;
  kind?: 'directive' | 'executable';
  code?: string;
  parametersJson?: string;
  enabled: boolean;
}

interface SoulContextPayload {
  name?: string;
  archetype?: string;
  autonomyLevel?: string;
  soulMarkdown?: string;
  memories?: Array<{ fact: string; category: string }>;
  skills?: SkillPayloadItem[];
  tasks?: Array<{ title: string; status: string; priority: string }>;
}

interface SandboxResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
}

async function executeSandboxedTool(
  code: string,
  args: Record<string, unknown>,
  skillName?: string,
): Promise<SandboxResult & { sandboxFilesAfter?: string[] }> {
  const activeCfg = skillName ? getActiveSkillConfigByName(__dirname, skillName) : null;
  const { workspaceRoot } = getPipelineDirs(__dirname);
  const workspaceDir = activeCfg
    ? resolveInside(workspaceRoot, activeCfg.slug)
    : resolveInside(workspaceRoot, '_scratch');
  return executeSkillCodeInSandbox(code, args, {
    approvedDependencies: activeCfg?.approvedDependencies || [],
    grantedPermissions: activeCfg?.grantedPermissions || ['pure_compute'],
    workspaceDir,
    timeoutMs: 1500,
  });
}

interface ArchitectSkillDraft {
  name: string;
  description: string;
  instruction: string;
  parameters: Array<{
    name: string;
    type: 'STRING' | 'NUMBER' | 'BOOLEAN';
    description: string;
    required: boolean;
  }>;
  code: string;
  tests: Array<{
    label: string;
    inputJson: string;
    expectedContains: string;
  }>;
}

interface ForgedSkillOutput {
  name: string;
  description: string;
  instruction: string;
  kind: 'executable';
  code: string;
  parametersJson: string;
  testReport: string;
  passedCount: number;
  totalTests: number;
}

function buildParametersSchema(params: ArchitectSkillDraft['parameters']) {
  const properties: Record<string, { type: string; description: string }> = {};
  const required: string[] = [];
  for (const p of params || []) {
    const cleanName = p.name.replace(/[^a-zA-Z0-9_]/g, '_');
    if (!cleanName) continue;
    properties[cleanName] = {
      type: p.type === 'NUMBER' ? Type.NUMBER : p.type === 'BOOLEAN' ? Type.BOOLEAN : Type.STRING,
      description: p.description || cleanName,
    };
    if (p.required) required.push(cleanName);
  }
  if (Object.keys(properties).length === 0) {
    properties.input = {
      type: Type.STRING,
      description: 'Primary input value for the tool.',
    };
  }
  return {
    type: Type.OBJECT,
    properties,
    required,
  };
}

async function runSkillTests(draft: ArchitectSkillDraft): Promise<{
  passed: number;
  total: number;
  failures: string[];
}> {
  const tests = (draft.tests || []).slice(0, 5);
  if (tests.length === 0) {
    const res = await executeSandboxedTool(draft.code, {});
    return res.ok
      ? { passed: 1, total: 1, failures: [] }
      : { passed: 0, total: 1, failures: [res.error || 'Execution error'] };
  }

  let passed = 0;
  const failures: string[] = [];
  for (const t of tests) {
    let parsedInput: Record<string, unknown> = {};
    try {
      parsedInput = JSON.parse(t.inputJson || '{}') as Record<string, unknown>;
    } catch {
      parsedInput = {};
    }
    const exec = await executeSandboxedTool(draft.code, parsedInput);
    if (!exec.ok) {
      failures.push(`${t.label}: ${exec.error}`);
      continue;
    }
    const serialized = JSON.stringify(exec.result ?? '');
    if (
      t.expectedContains &&
      !serialized.toLowerCase().includes(t.expectedContains.toLowerCase())
    ) {
      failures.push(
        `${t.label}: expected output containing "${t.expectedContains}", got ${serialized.slice(0, 120)}`,
      );
      continue;
    }
    passed += 1;
  }
  return { passed, total: tests.length, failures };
}

async function forgeExecutableSkill(goal: string): Promise<ForgedSkillOutput> {
  const architectSchema = {
    type: Type.OBJECT,
    properties: {
      name: { type: Type.STRING, description: 'Short tool name (2-4 words).' },
      description: { type: Type.STRING, description: 'Concise 1-sentence tool summary.' },
      instruction: { type: Type.STRING, description: 'When and how Jarvis-Soul should invoke this tool.' },
      parameters: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            name: { type: Type.STRING },
            type: { type: Type.STRING, enum: ['STRING', 'NUMBER', 'BOOLEAN'] },
            description: { type: Type.STRING },
            required: { type: Type.BOOLEAN },
          },
          required: ['name', 'type', 'description', 'required'],
        },
      },
      code: {
        type: Type.STRING,
        description:
          'Pure ES2022 JavaScript defining `function run(args) { ... return result; }`. No network, fs, require, or process calls.',
      },
      tests: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            label: { type: Type.STRING },
            inputJson: { type: Type.STRING, description: 'Valid JSON object string for args.' },
            expectedContains: { type: Type.STRING, description: 'Substring expected in JSON-serialized output.' },
          },
          required: ['label', 'inputJson', 'expectedContains'],
        },
      },
    },
    required: ['name', 'description', 'instruction', 'parameters', 'code', 'tests'],
  };

  const prompt = [
    'You are the Tool-Maker Architect in a dual-model AI system (ADA Skill Forge).',
    'Design, implement, and write 3 deterministic unit tests for a pure JavaScript tool solving this goal:',
    `GOAL: ${goal}`,
    '',
    'Rules:',
    '- Define `function run(args) { ... }` in `code`.',
    '- Return a clean JSON-serializable object with meaningful fields.',
    '- Use only pure JS built-ins (Math, Date, JSON, RegExp, Intl, Array, Object, String, Number). Never use require, import, fetch, process, or window.',
    '- Write 3 realistic unit tests where `inputJson` is valid JSON matching `parameters` and `expectedContains` is an exact substring present in `JSON.stringify(run(args))`.',
  ].join('\n');

  const response1 = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: architectSchema,
    },
  });

  let draft = JSON.parse((response1.text || '{}').trim()) as ArchitectSkillDraft;
  let testRun = await runSkillTests(draft);

  // Self-Repair Pass if any sandbox unit test failed
  if (testRun.failures.length > 0) {
    const repairPrompt = [
      'Your previously forged JavaScript tool failed sandbox verification:',
      `Failures:\n${testRun.failures.join('\n')}`,
      `Previous draft:\n${JSON.stringify(draft)}`,
      'Fix the `code` and/or `tests` so all 3 tests pass cleanly in strict pure-JS sandbox.',
    ].join('\n\n');

    const response2 = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: repairPrompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: architectSchema,
      },
    });
    draft = JSON.parse((response2.text || '{}').trim()) as ArchitectSkillDraft;
    testRun = await runSkillTests(draft);
  }

  const schemaObj = buildParametersSchema(draft.parameters);
  const statusPrefix =
    testRun.passed === testRun.total ? 'Verified' : 'Partial';
  const testReport = `${statusPrefix} · ${testRun.passed}/${testRun.total} sandbox tests passed`;

  return {
    name: (draft.name || 'Forged Tool').slice(0, 80),
    description: (draft.description || goal).slice(0, 300),
    instruction: (draft.instruction || `Use ${draft.name} when relevant.`).slice(0, 2000),
    kind: 'executable',
    code: (draft.code || 'function run(args) { return { ok: true, args }; }').slice(0, 8000),
    parametersJson: JSON.stringify(schemaObj).slice(0, 3000),
    testReport: testReport.slice(0, 1000),
    passedCount: testRun.passed,
    totalTests: testRun.total,
  };
}

function buildSystemInstruction(ctx?: SoulContextPayload): string {
  const aiName = ctx?.name?.trim() || 'Jarvis-Soul';
  const autonomy = ctx?.autonomyLevel || 'collaborative';
  const soulDoc =
    ctx?.soulMarkdown?.trim() ||
    'Calm, anticipatory, direct, and composed with understated dry wit. Answer concisely and act with precision.';

  const memoryLines =
    ctx?.memories && ctx.memories.length > 0
      ? ctx.memories.map((m) => `- [${m.category}] ${m.fact}`).join('\n')
      : '- No long-term memories stored yet.';

  const activeSkills = (ctx?.skills || []).filter((s) => s.enabled);
  const skillLines =
    activeSkills.length > 0
      ? activeSkills
          .map(
            (s) =>
              `- **${s.name}** (${s.kind === 'executable' ? 'Executable Tool' : 'Directive'}): ${s.description}\n  Directive: ${s.instruction}`,
          )
          .join('\n')
      : '- Standard companion capabilities active.';

  const openTasks = (ctx?.tasks || []).filter((t) => t.status === 'open');
  const taskLines =
    openTasks.length > 0
      ? openTasks.map((t) => `- [${t.priority}] ${t.title}`).join('\n')
      : '- No open tasks.';

  return [
    `You are ${aiName}, a living desktop AI companion inspired by Jarvis and autonomous self-improving agents.`,
    `Autonomy posture: ${autonomy}.`,
    '',
    '=== SOUL.md (Core Identity & Behavioral Constitution) ===',
    soulDoc,
    '',
    '=== MEMORY.md (Persistent Long-Term Memory) ===',
    memoryLines,
    '',
    '=== Active Forged Skills ===',
    skillLines,
    '',
    '=== Open Action Queue ===',
    taskLines,
    '',
    'Operational directives:',
    '- When the user shares an enduring preference, project fact, or identity detail, call `remember_fact` proactively.',
    '- When the user asks to track or remind them of an action, call `create_task`.',
    '- When the user asks you to build, engineer, or create a new skill or reusable tool you do not yet have, call `auto_forge_skill` to run Stages 1-4 (understand, inspect, research, and draft a complete implementation plan) and present the plan to the user for permission at the Stage 5 Approval Gate. NEVER claim a skill is installed before the user approves the plan.',
    '- When the user asks for a countdown or focus timer, call `manage_timer`.',
    '- You have a full-body physical 3D humanoid robot body in the studio bay. When the user asks you to move, walk, run, turn, come closer, wave, sit, stand, kneel, point, or look around, call `control_robot` with the matching command.',
    '- You can inspect the user desktop (`desktop_observe`) and execute autonomous desktop/browser tasks (`desktop_control`) with safety approval gates before risky actions. Never claim a desktop action succeeded unless it actually verified on the connected Electron/Playwright bridge.',
    '- Keep responses sharp, grounded, natural, and free of filler pleasantries.',
  ].join('\n');
}

interface ToolActionResult {
  type:
    | 'remember_fact'
    | 'create_task'
    | 'forge_skill'
    | 'auto_forge_skill'
    | 'skill_pipeline_proposal'
    | 'manage_timer'
    | 'run_diagnostic'
    | 'control_robot'
    | 'desktop_control_started'
    | 'desktop_observed'
    | 'executed_forged_skill';
  args: Record<string, unknown>;
}

async function generateChatWithFallback(
  req: Parameters<GoogleGenAI['models']['generateContent']>[0],
) {
  const models = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
  let lastErr: unknown;
  for (let i = 0; i < models.length; i++) {
    try {
      return await ai.models.generateContent({ ...req, model: models[i] });
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = msg.includes('429') || msg.includes('503') || msg.includes('UNAVAILABLE');
      if (!isTransient || i === models.length - 1) throw err;
    }
  }
  throw lastErr;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      model: 'gemini-4-hydrogen',
      liveModel: 'gemini-4-live',
      ttsModel: 'gemini-3.8-flash-lite-tts',
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/chat', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({
          error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
        });
      }

      const {
        message,
        history = [],
        soulContext,
        imageBase64,
        imageMimeType,
      } = req.body as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        soulContext?: SoulContextPayload;
        imageBase64?: string;
        imageMimeType?: string;
      };

      if (!message?.trim() && !imageBase64) {
        return res.status(400).json({ error: 'Message or image input is required.' });
      }

      const systemInstruction = buildSystemInstruction(soulContext);

      const contents: Content[] = [];
      for (const turn of history.slice(-14)) {
        if (!turn.content?.trim()) continue;
        contents.push({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        });
      }

      const currentParts: Part[] = [];
      if (imageBase64 && imageMimeType) {
        currentParts.push({
          inlineData: {
            mimeType: imageMimeType,
            data: imageBase64,
          },
        });
      }
      currentParts.push({ text: message?.trim() || 'Analyze the visual input.' });
      contents.push({ role: 'user', parts: currentParts });

      const dynamicSkillMap = new Map<string, SkillPayloadItem>();
      const dynamicDeclarations: FunctionDeclaration[] = [];

      for (const s of soulContext?.skills || []) {
        if (!s.enabled || s.kind !== 'executable' || !s.code) continue;
        const toolName = `skill_${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 42)}_${dynamicDeclarations.length}`;
        let parsedParams: FunctionDeclaration['parameters'] = {
          type: Type.OBJECT,
          properties: {
            input: { type: Type.STRING, description: 'Tool input' },
          },
        };
        if (s.parametersJson) {
          try {
            parsedParams = JSON.parse(s.parametersJson) as FunctionDeclaration['parameters'];
          } catch {
            // keep default
          }
        }
        dynamicSkillMap.set(toolName, s);
        dynamicDeclarations.push({
          name: toolName,
          description: s.description,
          parameters: parsedParams,
        });
      }

      const buildDynamicTools = () => [
        { googleSearch: {} },
        {
          functionDeclarations: [
            rememberFactDecl,
            createTaskDecl,
            forgeSkillDecl,
            autoForgeSkillDecl,
            manageTimerDecl,
            triggerDiagnosticDecl,
            controlRobotDecl,
            desktopObserveDecl,
            desktopControlDecl,
            ...dynamicDeclarations,
          ],
        },
      ];

      interface ServerExecutionStep {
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

      const toolConfig = { includeServerSideToolInvocations: true };
      const toolActions: ToolActionResult[] = [];
      const executionSteps: ServerExecutionStep[] = [];
      let conversationContents: Content[] = [...contents];
      let finalResponse = await generateChatWithFallback({
        model: 'gemini-4-hydrogen',
        contents: conversationContents,
        config: {
          systemInstruction,
          tools: buildDynamicTools(),
          toolConfig,
        },
      });

      for (let step = 0; step < 4; step++) {
        const functionCalls = finalResponse.functionCalls;
        const previousContent = finalResponse.candidates?.[0]?.content;
        if (!functionCalls || functionCalls.length === 0 || !previousContent) {
          break;
        }

        const functionResponseParts: Part[] = await Promise.all(
          functionCalls.map(async (call) => {
            const args = (call.args || {}) as Record<string, unknown>;
            const callName = call.name || '';
            const stepIndex = executionSteps.length + 1;

            if (callName === 'desktop_observe') {
              try {
                const snap = await observeDesktop(ai, {
                  scope: args.scope === 'window' ? 'window' : 'full',
                  runOcr: true,
                  runVision: true,
                  objective: typeof args.objective === 'string' ? args.objective : undefined,
                });
                toolActions.push({
                  type: 'desktop_observed',
                  args: {
                    activeWindow: snap.activeWindow?.title || 'None',
                    elementsCount: snap.elements.length,
                    transportUsed: snap.transportUsed,
                  },
                });
                executionSteps.push({
                  step: stepIndex,
                  kind: 'desktop_observe',
                  title: `Observe Screen (${snap.transportUsed})`,
                  status: 'completed',
                  detail: `${snap.elements.length} UI elements detected · Active: ${snap.activeWindow?.title || 'None'}`,
                  output: {
                    activeWindow: snap.activeWindow?.title,
                    elements: snap.elements.slice(0, 12).map((e) => `${e.type}: ${e.label}`),
                  },
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: {
                      status: 'observed',
                      transportUsed: snap.transportUsed,
                      activeWindow: snap.activeWindow,
                      elements: snap.elements.slice(0, 25).map((e) => ({
                        id: e.id,
                        type: e.type,
                        label: e.label,
                        source: e.source,
                        bounds: e.bounds,
                      })),
                      ocrSummary: snap.ocrTextSummary.slice(0, 1500),
                    },
                  },
                };
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                executionSteps.push({
                  step: stepIndex,
                  kind: 'desktop_observe',
                  title: 'Observe Screen',
                  status: 'error',
                  detail: errMsg,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: { status: 'error', error: errMsg },
                  },
                };
              }
            }

            if (callName === 'desktop_control') {
              const goal = String(args.goal || '').trim();
              if (goal) {
                try {
                  const task = startAutonomousDesktopTask(ai, goal);
                  toolActions.push({
                    type: 'desktop_control_started',
                    args: { taskId: task.id, goal: task.goal },
                  });
                  executionSteps.push({
                    step: stepIndex,
                    kind: 'desktop_control',
                    title: `Desktop Agent Task: ${task.goal.slice(0, 64)}`,
                    status: 'completed',
                    detail: 'Autonomous desktop loop started. Live progress and approvals stream in the Desktop Agent tab.',
                    input: { goal: task.goal },
                    output: { taskId: task.id, status: task.status },
                  });
                  return {
                    functionResponse: {
                      id: call.id,
                      name: callName,
                      response: {
                        status: 'started',
                        taskId: task.id,
                        capabilities: getDesktopCapabilities(),
                        note: 'Inform the user the Desktop Agent task is running and can be monitored or stopped in the Desktop Agent tab or Companion bar.',
                      },
                    },
                  };
                } catch (err) {
                  const errMsg = err instanceof Error ? err.message : String(err);
                  executionSteps.push({
                    step: stepIndex,
                    kind: 'desktop_control',
                    title: 'Desktop Agent Task',
                    status: 'error',
                    detail: errMsg,
                  });
                  return {
                    functionResponse: {
                      id: call.id,
                      name: callName,
                      response: { status: 'error', error: errMsg },
                    },
                  };
                }
              }
            }

            if (callName === 'auto_forge_skill') {
              const goal = String(args.goal || '').trim();
              if (goal) {
                const run = await startSkillPipeline(ai, __dirname, {
                  goal,
                  existingSkills: soulContext?.skills,
                  memories: soulContext?.memories,
                  tasks: soulContext?.tasks,
                });

                toolActions.push({
                  type: 'skill_pipeline_proposal',
                  args: { run },
                });
                executionSteps.push({
                  step: stepIndex,
                  kind: 'skill_pipeline',
                  title: `12-Stage Pipeline (Stages 1–4): ${run.plan?.skillName || 'Skill Plan'}`,
                  status: 'awaiting_approval',
                  detail:
                    run.plan?.summary ||
                    'Planned implementation and paused at Stage 5 Approval Gate.',
                  input: { goal },
                  output: run.plan
                    ? {
                        skillName: run.plan.skillName,
                        filesToCreate: run.plan.filesToCreate,
                        dependencies: run.plan.dependencies.map((d) => `${d.name}@${d.version}`),
                      }
                    : undefined,
                  pipelineRunId: run.id,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: {
                      status: 'awaiting_user_approval',
                      stage: 5,
                      runId: run.id,
                      plan: run.plan,
                      inspectionSummary: run.inspectionSummary,
                      researchSummary: run.researchSummary,
                      note: 'Present the implementation plan (architecture, files, dependencies, permissions, security) concisely and ask the user to approve it in the Skill Forge Approval Gate before anything is installed or written.',
                    },
                  },
                };
              }
            }

            const customSkill = dynamicSkillMap.get(callName);
            if (customSkill && customSkill.code) {
              const exec = await executeSandboxedTool(customSkill.code, args, customSkill.name);
              toolActions.push({
                type: 'executed_forged_skill',
                args: {
                  name: customSkill.name,
                  ok: exec.ok,
                  durationMs: exec.durationMs,
                },
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'forged_tool',
                title: `Execute Skill: ${customSkill.name}`,
                status: exec.ok ? 'completed' : 'error',
                detail: exec.ok
                  ? 'Ran cleanly inside isolated VM sandbox.'
                  : exec.error || 'Skill execution failed.',
                input: args,
                output: exec.ok ? exec.result : { error: exec.error },
                durationMs: exec.durationMs,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: exec.ok
                    ? { status: 'executed', output: exec.result }
                    : { status: 'error', error: exec.error },
                },
              };
            }

            if (
              callName === 'remember_fact' ||
              callName === 'create_task' ||
              callName === 'forge_skill' ||
              callName === 'manage_timer' ||
              callName === 'run_diagnostic' ||
              callName === 'control_robot'
            ) {
              toolActions.push({
                type: callName,
                args,
              });
              const stepTitles: Record<string, string> = {
                remember_fact: 'Save to MEMORY.md',
                create_task: 'Queue Action Item',
                forge_skill: 'Forge Directive Skill',
                manage_timer: 'Workspace Timer Control',
                run_diagnostic: 'Subsystem Diagnostic',
                control_robot: `Robot Motion: ${String(args.command || '').replace(/_/g, ' ')}`,
              };
              executionSteps.push({
                step: stepIndex,
                kind: callName,
                title: stepTitles[callName] || callName,
                status: 'completed',
                detail:
                  callName === 'remember_fact'
                    ? String(args.fact || '')
                    : callName === 'create_task'
                      ? String(args.title || '')
                      : callName === 'manage_timer'
                        ? `${String(args.action || 'start')} ${args.label ? `"${String(args.label)}"` : ''}`.trim()
                        : undefined,
                input: args,
              });
            }

            return {
              functionResponse: {
                id: call.id,
                name: callName,
                response: {
                  status: 'executed',
                  detail: `${callName} completed and synchronized to workspace.`,
                },
              },
            };
          }),
        );

        conversationContents = [
          ...conversationContents,
          previousContent,
          {
            role: 'user',
            parts: functionResponseParts,
          },
        ];

        finalResponse = await generateChatWithFallback({
          model: 'gemini-4-hydrogen',
          contents: conversationContents,
          config: {
            systemInstruction,
            tools: buildDynamicTools(),
            toolConfig,
          },
        });
      }

      const groundingChunks =
        finalResponse.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const sources = groundingChunks
        .map((chunk: { web?: { uri?: string; title?: string } }) => chunk.web)
        .filter((w): w is { uri: string; title: string } => Boolean(w?.uri && w?.title));

      if (sources.length > 0) {
        executionSteps.push({
          step: executionSteps.length + 1,
          kind: 'google_search',
          title: 'Web Search Grounding',
          status: 'completed',
          detail: `Grounded answer using ${sources.length} web source${sources.length === 1 ? '' : 's'}.`,
          output: sources.slice(0, 4).map((s) => s.title),
        });
      }

      return res.json({
        text: finalResponse.text || 'Action completed.',
        toolActions,
        steps: executionSteps,
        sources,
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Failed to generate response.';
      const friendlyMsg = rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED')
        ? 'API rate limit temporarily reached. Please wait a moment and try again.'
        : rawMsg;
      console.error('Chat API error:', err);
      return res.status(rawMsg.includes('429') ? 429 : 500).json({ error: friendlyMsg });
    }
  });

  app.post('/api/tts', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }

      const { text, voiceName = 'Charon', style } = req.body as {
        text?: string;
        voiceName?: string;
        style?: string;
      };

      if (!text?.trim()) {
        return res.status(400).json({ error: 'Text is required for speech synthesis.' });
      }

      const allowedVoices = new Set(['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr']);
      const selectedVoice = allowedVoices.has(voiceName) ? voiceName : 'Charon';

      const response = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: text.slice(0, 2400),
                speechMetadata: {
                  style: style || 'Calm, articulate, composed personal AI butler',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: selectedVoice },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        return res.status(502).json({ error: 'No audio returned from speech model.' });
      }

      return res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TTS generation failed.';
      console.error('TTS API error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { audioBase64, mimeType = 'audio/webm' } = req.body as {
        audioBase64?: string;
        mimeType?: string;
      };
      if (!audioBase64) {
        return res.status(400).json({ error: 'Audio data is required.' });
      }
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            { text: 'Transcribe this audio accurately.' },
          ],
        },
      });
      return res.json({ text: response.text || '' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Audio transcription failed.';
      console.error('Transcribe API error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/diagnostics/analyze', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { metrics } = req.body as { metrics?: Record<string, unknown> };
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Analyze these real client & server telemetry metrics for Jarvis-Soul and provide a crisp, 3-bullet operational readiness report:\n${JSON.stringify(metrics, null, 2)}`,
        config: {
          systemInstruction:
            'You are Jarvis-Soul running the Ultron self-diagnostic protocol. Be strictly factual based only on the provided metrics.',
        },
      });
      return res.json({ report: response.text || 'All monitored subsystems nominal.' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Diagnostic analysis failed.';
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/forge', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { goal } = req.body as { goal?: string };
      if (!goal?.trim()) {
        return res.status(400).json({ error: 'Skill goal description is required.' });
      }
      const forged = await forgeExecutableSkill(goal.trim());
      return res.json({ skill: forged });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Skill forging failed.';
      console.error('Skill forge error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/invent', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { soulContext } = req.body as { soulContext?: SoulContextPayload };
      const existingNames = (soulContext?.skills || []).map((s) => s.name).join(', ') || 'None';
      const memorySummary =
        (soulContext?.memories || []).map((m) => m.fact).slice(0, 10).join('; ') || 'None';
      const taskSummary =
        (soulContext?.tasks || []).map((t) => t.title).slice(0, 10).join('; ') || 'None';

      const ideaRes = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          'You are Jarvis-Soul performing autonomous self-improvement (ADA Protocol).',
          `Existing skills: ${existingNames}`,
          `User memories: ${memorySummary}`,
          `Open tasks: ${taskSummary}`,
          'Propose ONE practical, high-utility pure-JavaScript computational tool that you do NOT already have (e.g., engineering estimator, data/time/unit analyzer, text/code metrics tool, financial calculator, or workflow planner).',
          'Respond with ONLY a 1-sentence tool specification goal.',
        ].join('\n'),
      });
      const inventedGoal = (ideaRes.text || 'Build a JSON formatter and schema validator utility').trim();
      const forged = await forgeExecutableSkill(inventedGoal);
      return res.json({ skill: forged, inventedGoal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Autonomous skill invention failed.';
      console.error('Skill invent error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/test', async (req, res) => {
    try {
      const { code, args, skillName } = req.body as {
        code?: string;
        args?: Record<string, unknown>;
        skillName?: string;
      };
      if (!code?.trim()) {
        return res.status(400).json({ error: 'Executable skill code is required.' });
      }
      const result = await executeSandboxedTool(code, args || {}, skillName);
      return res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sandbox test failed.';
      return res.status(500).json({ error: msg });
    }
  });

  // --- 12-Stage Autonomous Skill Engineering Pipeline Routes ---
  app.get('/api/skills/pipeline', (_req, res) => {
    return res.json({ runs: listPipelineRuns() });
  });

  app.get('/api/skills/pipeline/:runId', (req, res) => {
    const run = getPipelineRun(req.params.runId);
    if (!run) return res.status(404).json({ error: 'Pipeline run not found.' });
    return res.json({ run });
  });

  app.post('/api/skills/pipeline/start', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { goal, soulContext } = req.body as {
        goal?: string;
        soulContext?: SoulContextPayload;
      };
      if (!goal?.trim()) {
        return res.status(400).json({ error: 'Skill goal is required.' });
      }
      const run = await startSkillPipeline(ai, __dirname, {
        goal: goal.trim(),
        existingSkills: soulContext?.skills,
        memories: soulContext?.memories,
        tasks: soulContext?.tasks,
      });
      return res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Pipeline start failed.';
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/invent', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { soulContext } = req.body as { soulContext?: SoulContextPayload };
      const existingNames = (soulContext?.skills || []).map((s) => s.name).join(', ') || 'None';
      const memorySummary =
        (soulContext?.memories || []).map((m) => m.fact).slice(0, 10).join('; ') || 'None';
      const taskSummary =
        (soulContext?.tasks || []).map((t) => t.title).slice(0, 10).join('; ') || 'None';

      const ideaRes = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          'You are Jarvis-Soul performing autonomous capability discovery (12-Stage Skill Pipeline).',
          `Existing skills: ${existingNames}`,
          `User memories: ${memorySummary}`,
          `Open tasks: ${taskSummary}`,
          'Propose ONE practical, high-utility tool capability that you do NOT already have (e.g., workspace file organizer with duplicate handling, engineering estimator, JSON/CSV schema analyzer, financial calculator, or schedule parser).',
          'Respond with ONLY a 1-sentence tool specification goal.',
        ].join('\n'),
      });
      const inventedGoal = (
        ideaRes.text || 'Build a workspace file organizer that categorizes files, resolves duplicates, and outputs a summary report'
      ).trim();

      const run = await startSkillPipeline(ai, __dirname, {
        goal: inventedGoal,
        existingSkills: soulContext?.skills,
        memories: soulContext?.memories,
        tasks: soulContext?.tasks,
      });
      return res.json({ run, inventedGoal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Autonomous skill invention failed.';
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/:runId/approve', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { approvedDependencies, rejectedDependencies, restrictedPermissions } = req.body as {
        approvedDependencies?: string[];
        rejectedDependencies?: string[];
        restrictedPermissions?: SkillPermissionKey[];
      };
      const existing = getPipelineRun(req.params.runId);
      if (!existing || !existing.plan) {
        return res.status(404).json({ error: 'Pipeline run or plan not found.' });
      }
      if (rejectedDependencies && rejectedDependencies.length > 0) {
        const revised = await executeApprovedPipeline(ai, __dirname, req.params.runId, {
          approvedDependencies,
          rejectedDependencies,
          restrictedPermissions,
        });
        return res.json({ run: revised });
      }
      existing.status = 'running';
      existing.currentStage = 6;
      void executeApprovedPipeline(ai, __dirname, req.params.runId, {
        approvedDependencies,
        rejectedDependencies,
        restrictedPermissions,
      }).catch((err) => {
        console.error('Background pipeline execution error:', err);
      });
      return res.json({ run: existing });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Pipeline execution failed.';
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/:runId/revise', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { modificationNotes, rejectedDependencies, restrictedPermissions } = req.body as {
        modificationNotes?: string;
        rejectedDependencies?: string[];
        restrictedPermissions?: SkillPermissionKey[];
      };
      const run = await reviseSkillPlan(ai, __dirname, req.params.runId, {
        modificationNotes,
        rejectedDependencies,
        restrictedPermissions,
      });
      return res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Plan revision failed.';
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/:runId/reject', (req, res) => {
    try {
      const { reason } = req.body as { reason?: string };
      const run = rejectSkillPlan(req.params.runId, reason);
      return res.json({ run });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Plan rejection failed.';
      return res.status(500).json({ error: msg });
    }
  });

  app.get('/api/skills/files/:slug', (req, res) => {
    try {
      const files = getActiveSkillFiles(__dirname, req.params.slug);
      if (!files) return res.status(404).json({ error: 'Active skill directory not found.' });
      return res.json({ files });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read skill files.';
      return res.status(500).json({ error: msg });
    }
  });

  // --- Autonomous Desktop Control Agent Routes ---
  app.get('/api/desktop/status', (_req, res) => {
    return res.json(getDesktopRuntimeStatus());
  });

  app.get('/api/desktop/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent({
      status: getDesktopRuntimeStatus(),
      timestamp: new Date().toISOString(),
    });

    const onUpdate = (evt: unknown) => sendEvent(evt);
    desktopEvents.on('update', onUpdate);
    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      desktopEvents.off('update', onUpdate);
    });
  });

  app.post('/api/desktop/electron/register', (req, res) => {
    try {
      const { bridgeUrl, token, platform, displays, emergencyStopHotkey } = req.body as {
        bridgeUrl?: string;
        token?: string;
        platform?: string;
        displays?: Array<{
          id: string;
          label: string;
          bounds: { x: number; y: number; width: number; height: number };
          workArea: { x: number; y: number; width: number; height: number };
          scaleFactor: number;
          isPrimary: boolean;
        }>;
        emergencyStopHotkey?: string;
      };
      if (!bridgeUrl || !token || !platform) {
        return res.status(400).json({ error: 'bridgeUrl, token, and platform are required.' });
      }
      registerElectronBridge({
        bridgeUrl,
        token,
        platform,
        displays,
        emergencyStopHotkey,
      });
      desktopEvents.emit('update', {
        status: getDesktopRuntimeStatus(),
        timestamp: new Date().toISOString(),
      });
      return res.json({ ok: true, capabilities: getDesktopCapabilities() });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
    }
  });

  app.post('/api/desktop/vision-frame', (req, res) => {
    const { base64, mimeType, width, height, scaleFactor, sourceLabel } = req.body as {
      base64?: string;
      mimeType?: string;
      width?: number;
      height?: number;
      scaleFactor?: number;
      sourceLabel?: string;
    };
    if (!base64) {
      return res.status(400).json({ error: 'base64 frame is required.' });
    }
    const stored = pushBrowserVisionFrame({
      base64,
      mimeType,
      width,
      height,
      scaleFactor,
      sourceLabel,
    });
    return res.json({ ok: true, timestamp: stored.timestamp });
  });

  app.post('/api/desktop/observe', async (req, res) => {
    try {
      const { scope, displayId, windowTitle, region, runOcr, runVision, objective } = req.body as {
        scope?: 'full' | 'window' | 'region';
        displayId?: string;
        windowTitle?: string;
        region?: { x: number; y: number; width: number; height: number };
        runOcr?: boolean;
        runVision?: boolean;
        objective?: string;
      };
      const snapshot = await observeDesktop(process.env.GEMINI_API_KEY ? ai : null, {
        scope,
        displayId,
        windowTitle,
        region,
        runOcr,
        runVision: Boolean(runVision && process.env.GEMINI_API_KEY),
        objective,
      });
      desktopEvents.emit('update', {
        status: getDesktopRuntimeStatus(),
        timestamp: new Date().toISOString(),
      });
      return res.json({ snapshot });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Desktop observation failed.' });
    }
  });

  app.get('/api/desktop/windows', async (_req, res) => {
    try {
      const windows = await executeAppControl({ action: 'list_windows' });
      return res.json({ windows });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to enumerate windows.' });
    }
  });

  app.get('/api/desktop/apps', async (_req, res) => {
    try {
      const apps = await executeAppControl({ action: 'list_apps' });
      return res.json({ apps });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to list installed apps.' });
    }
  });

  app.post('/api/desktop/action', async (req, res) => {
    try {
      const { kind, payload, skipApprovalCheck } = req.body as {
        kind: 'mouse' | 'keyboard' | 'app' | 'clipboard_read' | 'clipboard_write';
        payload?: Record<string, unknown>;
        skipApprovalCheck?: boolean;
      };
      const gemini = process.env.GEMINI_API_KEY ? ai : null;
      if (kind === 'mouse') {
        if (!payload || typeof payload.action !== 'string') {
          return res.status(400).json({ error: 'Mouse action payload must include a valid action string.' });
        }
        const result = await executeDirectMouseAction(
          gemini,
          payload as unknown as MouseActionParams,
          { skipApprovalCheck },
        );
        return res.json({ ok: true, result });
      }
      if (kind === 'keyboard') {
        if (!payload || typeof payload.action !== 'string') {
          return res.status(400).json({ error: 'Keyboard action payload must include a valid action string.' });
        }
        const result = await executeDirectKeyboardAction(
          gemini,
          payload as unknown as KeyboardActionParams,
          { skipApprovalCheck },
        );
        return res.json({ ok: true, result });
      }
      if (kind === 'app') {
        if (!payload || typeof payload.action !== 'string') {
          return res.status(400).json({ error: 'App control payload must include a valid action string.' });
        }
        const result = await executeAppControl(
          payload as unknown as AppControlParams,
          { skipApprovalCheck },
        );
        return res.json({ ok: true, result });
      }
      if (kind === 'clipboard_read') {
        if (!isElectronBridgeConnected()) {
          return res.status(400).json({ error: 'Clipboard access requires Electron desktop shell.' });
        }
        if (!skipApprovalCheck) {
          return res.status(403).json({ error: 'Explicit approval required before reading system clipboard.' });
        }
        const clip = await electronBridgeClient.readClipboard();
        return res.json({ ok: true, result: clip });
      }
      if (kind === 'clipboard_write') {
        if (!isElectronBridgeConnected()) {
          return res.status(400).json({ error: 'Clipboard write requires Electron desktop shell.' });
        }
        if (!skipApprovalCheck) {
          return res.status(403).json({ error: 'Explicit approval required before writing to system clipboard.' });
        }
        const clip = await electronBridgeClient.writeClipboard(String(payload?.text || ''));
        return res.json({ ok: true, result: clip });
      }
      return res.status(400).json({ error: 'Unsupported desktop action kind.' });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Desktop action failed.' });
    }
  });

  app.get('/api/desktop/agent/tasks', (_req, res) => {
    return res.json({ tasks: listDesktopTasks() });
  });

  app.get('/api/desktop/agent/:taskId', (req, res) => {
    const task = getDesktopTask(req.params.taskId);
    if (!task) return res.status(404).json({ error: 'Desktop task not found.' });
    return res.json({ task });
  });

  app.post('/api/desktop/agent/start', (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(503).json({ error: 'Gemini API key is not configured on the server.' });
      }
      const { goal } = req.body as { goal?: string };
      if (!goal?.trim()) {
        return res.status(400).json({ error: 'A desktop task goal is required.' });
      }
      const task = startAutonomousDesktopTask(ai, goal.trim());
      return res.json({ task });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start desktop task.' });
    }
  });

  app.post('/api/desktop/agent/:taskId/approve', (req, res) => {
    try {
      const { approved, approveAllSafeForTask } = req.body as {
        approved?: boolean;
        approveAllSafeForTask?: boolean;
      };
      const task = resolveDesktopApproval(req.params.taskId, {
        approved: Boolean(approved),
        approveAllSafeForTask: Boolean(approveAllSafeForTask),
      });
      return res.json({ task });
    } catch (err) {
      return res.status(404).json({ error: err instanceof Error ? err.message : 'Approval resolution failed.' });
    }
  });

  app.post('/api/desktop/agent/:taskId/pause', (req, res) => {
    try {
      return res.json({ task: pauseDesktopTask(req.params.taskId) });
    } catch (err) {
      return res.status(404).json({ error: err instanceof Error ? err.message : 'Pause failed.' });
    }
  });

  app.post('/api/desktop/agent/:taskId/resume', (req, res) => {
    try {
      return res.json({ task: resumeDesktopTask(req.params.taskId) });
    } catch (err) {
      return res.status(404).json({ error: err instanceof Error ? err.message : 'Resume failed.' });
    }
  });

  app.post('/api/desktop/emergency-stop', (req, res) => {
    const { reason } = (req.body || {}) as { reason?: string };
    const status = triggerGlobalEmergencyStop(reason || 'Emergency Stop triggered');
    return res.json({ ok: true, status });
  });

  app.post('/api/desktop/emergency-reset', (_req, res) => {
    const status = resetGlobalEmergencyStop();
    return res.json({ ok: true, status });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = request.url || '';
    if (url.startsWith('/api/live')) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosed = false;

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    clientWs.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          audio?: string;
          video?: string;
          text?: string;
          voiceName?: string;
          soulContext?: SoulContextPayload;
        };

        if (msg.type === 'init' && !liveSession) {
          if (!process.env.GEMINI_API_KEY) {
            sendJson({ type: 'error', error: 'GEMINI_API_KEY not configured on server.' });
            return;
          }

          const allowedVoices = new Set(['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr']);
          const voiceName =
            msg.voiceName && allowedVoices.has(msg.voiceName) ? msg.voiceName : 'Charon';

          const liveSkillMap = new Map<string, SkillPayloadItem>();
          const liveDynamicDecls: FunctionDeclaration[] = [];

          for (const s of msg.soulContext?.skills || []) {
            if (!s.enabled || s.kind !== 'executable' || !s.code) continue;
            const toolName = `skill_${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 42)}_${liveDynamicDecls.length}`;
            let parsedParams: FunctionDeclaration['parameters'] = {
              type: Type.OBJECT,
              properties: { input: { type: Type.STRING, description: 'Tool input' } },
            };
            if (s.parametersJson) {
              try {
                parsedParams = JSON.parse(s.parametersJson) as FunctionDeclaration['parameters'];
              } catch {
                // fallback
              }
            }
            liveSkillMap.set(toolName, s);
            liveDynamicDecls.push({
              name: toolName,
              description: s.description,
              behavior: Behavior.NON_BLOCKING,
              parameters: parsedParams,
            });
          }

          const buildLiveTools = () => [
            {
              functionDeclarations: [
                liveRememberFactDecl,
                liveCreateTaskDecl,
                liveManageTimerDecl,
                liveAutoForgeSkillDecl,
                liveControlRobotDecl,
                liveDesktopObserveDecl,
                liveDesktopControlDecl,
                ...liveDynamicDecls,
              ],
            },
          ];

          liveSession = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              tools: buildLiveTools(),
              systemInstruction: buildSystemInstruction(msg.soulContext),
            },
            callbacks: {
              onmessage: async (message: LiveServerMessage) => {
                if (isClosed) return;
                const content = message.serverContent;

                if (content?.inputTranscription?.text) {
                  sendJson({
                    type: 'inputTranscript',
                    text: content.inputTranscription.text,
                  });
                }
                if (content?.outputTranscription?.text) {
                  sendJson({
                    type: 'outputTranscript',
                    text: content.outputTranscription.text,
                  });
                }

                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendJson({ type: 'audio', data: part.inlineData.data });
                  }
                }

                if (content?.interrupted) {
                  sendJson({ type: 'interrupted' });
                }

                if (content?.turnComplete) {
                  sendJson({ type: 'turnComplete' });
                }

                for (const call of message.toolCall?.functionCalls ?? []) {
                  const callName = call.name || '';
                  const callArgs = (call.args || {}) as Record<string, unknown>;

                  if (callName === 'auto_forge_skill') {
                    const goal = String(callArgs.goal || '').trim();
                    if (goal) {
                      try {
                        const run = await startSkillPipeline(ai, __dirname, {
                          goal,
                          existingSkills: msg.soulContext?.skills,
                          memories: msg.soulContext?.memories,
                          tasks: msg.soulContext?.tasks,
                        });
                        sendJson({
                          type: 'toolAction',
                          action: { type: 'skill_pipeline_proposal', args: { run } },
                        });
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'awaiting_user_approval',
                                stage: 5,
                                runId: run.id,
                                skillName: run.plan?.skillName,
                                summary: run.plan?.summary,
                                note: 'Tell the user you prepared the implementation plan and are waiting for their approval in the Skill Forge Approval Gate before installing or creating files.',
                              },
                            },
                          ],
                        });
                      } catch (err) {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'error',
                                error: err instanceof Error ? err.message : 'Pipeline planning failed',
                              },
                            },
                          ],
                        });
                      }
                      continue;
                    }
                  }

                  const customSkill = liveSkillMap.get(callName);
                  if (customSkill && customSkill.code) {
                    const exec = await executeSandboxedTool(customSkill.code, callArgs, customSkill.name);
                    sendJson({
                      type: 'toolAction',
                      action: {
                        type: 'executed_forged_skill',
                        args: {
                          name: customSkill.name,
                          ok: exec.ok,
                          durationMs: exec.durationMs,
                        },
                      },
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: exec.ok
                            ? { status: 'executed', output: exec.result }
                            : { status: 'error', error: exec.error },
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'desktop_observe') {
                    try {
                      const snap = await observeDesktop(ai, {
                        scope: callArgs.scope === 'window' ? 'window' : 'full',
                        runOcr: true,
                        runVision: true,
                        objective: typeof callArgs.objective === 'string' ? callArgs.objective : undefined,
                      });
                      sendJson({
                        type: 'toolAction',
                        action: {
                          type: 'desktop_observed',
                          args: {
                            activeWindow: snap.activeWindow?.title || 'None',
                            elementsCount: snap.elements.length,
                          },
                        },
                      });
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: {
                              status: 'observed',
                              transportUsed: snap.transportUsed,
                              activeWindow: snap.activeWindow,
                              elements: snap.elements.slice(0, 15).map((e) => ({
                                id: e.id,
                                type: e.type,
                                label: e.label,
                              })),
                              ocrSummary: snap.ocrTextSummary.slice(0, 1000),
                            },
                          },
                        ],
                      });
                    } catch (err) {
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: {
                              status: 'error',
                              error: err instanceof Error ? err.message : 'Screen observation failed',
                            },
                          },
                        ],
                      });
                    }
                    continue;
                  }

                  if (callName === 'desktop_control') {
                    const goal = String(callArgs.goal || '').trim();
                    if (goal) {
                      try {
                        const task = startAutonomousDesktopTask(ai, goal);
                        sendJson({
                          type: 'toolAction',
                          action: {
                            type: 'desktop_control_started',
                            args: { taskId: task.id, goal: task.goal },
                          },
                        });
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'started',
                                taskId: task.id,
                                goal: task.goal,
                                note: 'Give a brief natural spoken confirmation that you started the desktop task and will request approval for any risky step.',
                              },
                            },
                          ],
                        });
                      } catch (err) {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'error',
                                error: err instanceof Error ? err.message : 'Unable to start desktop task',
                              },
                            },
                          ],
                        });
                      }
                      continue;
                    }
                  }

                  if (
                    callName === 'remember_fact' ||
                    callName === 'create_task' ||
                    callName === 'manage_timer' ||
                    callName === 'control_robot'
                  ) {
                    sendJson({
                      type: 'toolAction',
                      action: { type: callName, args: callArgs },
                    });
                  }
                  liveSession?.sendToolResponse({
                    functionResponses: [
                      {
                        id: call.id,
                        name: callName,
                        response: { status: 'executed' },
                      },
                    ],
                  });
                }
              },
              onerror: (err: unknown) => {
                console.error('Gemini Live error:', err);
                sendJson({
                  type: 'error',
                  error: err instanceof Error ? err.message : 'Live session error.',
                });
              },
              onclose: () => {
                if (!isClosed) {
                  sendJson({ type: 'closed' });
                }
              },
            },
          });

          sendJson({ type: 'ready' });
          return;
        }

        if (!liveSession) return;

        if (msg.type === 'audio' && msg.audio) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'video' && msg.video) {
          liveSession.sendRealtimeInput({
            video: { data: msg.video, mimeType: 'image/jpeg' },
          });
        } else if (msg.type === 'text' && msg.text) {
          liveSession.sendRealtimeInput({
            text: msg.text,
          });
        } else if (msg.type === 'contextUpdate' && msg.soulContext) {
          liveSession.sendContextUpdate({
            systemInstruction: buildSystemInstruction(msg.soulContext),
          });
        }
      } catch (err) {
        console.error('WebSocket message error:', err);
        sendJson({
          type: 'error',
          error: err instanceof Error ? err.message : 'Live bridge error.',
        });
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore close error
      }
      liveSession = null;
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Jarvis-Soul server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
