import fs from 'fs';
import path from 'path';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { GoogleGenAI, Type } from '@google/genai';
import { generateUnifiedContent, safeParseAiJson } from './aiProviderRouter';
import { orbStateController } from './orbStateController';

const execFileAsync = promisify(execFile);
const nodeRequire = createRequire(import.meta.url);

export type StageStatus =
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
  status: StageStatus;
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

export interface SkillTestCase {
  label: string;
  inputJson: string;
  expectedContains: string;
}

export interface SampleSandboxFile {
  relativePath: string;
  content: string;
}

export interface SkillParameterDef {
  name: string;
  type: 'STRING' | 'NUMBER' | 'BOOLEAN';
  description: string;
  required: boolean;
}

export interface GeneratedArtifacts {
  skillMd: string;
  code: string;
  configJson: string;
  readmeMd: string;
  testsJson: string;
  parametersJson: string;
  instruction: string;
  description: string;
  sampleFiles: SampleSandboxFile[];
  tests: SkillTestCase[];
}

export interface SecurityCheckResult {
  check: string;
  passed: boolean;
  detail: string;
}

export interface SandboxTestCaseResult {
  label: string;
  passed: boolean;
  output?: unknown;
  error?: string;
  durationMs: number;
  sandboxFilesAfter?: string[];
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

export interface ForgedSkillPayload {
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
  artifacts?: GeneratedArtifacts;
  stagingDir?: string;
  activeDir?: string;
  securityChecks: SecurityCheckResult[];
  sandboxResults: SandboxTestCaseResult[];
  repairAttempts: RepairAttemptLog[];
  maxRepairAttempts: number;
  completionReport?: string;
  error?: string;
  finalSkill?: ForgedSkillPayload;
  createdAt: string;
  updatedAt: string;
}

export interface ExistingSkillSummary {
  name: string;
  description: string;
  kind?: string;
  enabled: boolean;
}

const STAGE_TITLES: Array<{ stage: number; name: string }> = [
  { stage: 1, name: 'Understand Request' },
  { stage: 2, name: 'Inspect Skill System' },
  { stage: 3, name: 'Research Technology' },
  { stage: 4, name: 'Create Implementation Plan' },
  { stage: 5, name: 'Approval Gate' },
  { stage: 6, name: 'Resolve & Install Dependencies' },
  { stage: 7, name: 'Generate Skill Files & Code' },
  { stage: 8, name: 'Code Inspection & Security Review' },
  { stage: 9, name: 'Integrate into Skill Registry' },
  { stage: 10, name: 'Sandbox Testing' },
  { stage: 11, name: 'Self-Repair Loop (Max 10)' },
  { stage: 12, name: 'Final Validation & Activation' },
];

const NPM_PKG_REGEX = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const runsStore = new Map<string, PipelineRun>();

async function generateWithRetry(
  ai: GoogleGenAI | null,
  req: Parameters<GoogleGenAI['models']['generateContent']>[0],
  maxAttempts = 3,
  perAttemptTimeoutMs = 45000,
) {
  let lastErr: unknown;
  const attempts = Math.max(1, Math.min(4, maxAttempts));
  for (let i = 1; i <= attempts; i++) {
    try {
      return await generateUnifiedContent(ai, {
        model: typeof req.model === 'string' ? req.model : 'gemini-4-hydrogen',
        contents: req.contents,
        config: req.config as {
          systemInstruction?: string;
          responseMimeType?: string;
          responseSchema?: unknown;
          tools?: unknown[];
          toolConfig?: unknown;
        },
        timeoutMs: perAttemptTimeoutMs,
      });
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = /timeout|timed out|503|429|unavailable|overloaded|econnreset|fetch failed/i.test(msg);
      if (!retryable || i >= attempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 900 * i));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Skill Forge AI generation failed.');
}

export function getPipelineDirs(rootDir: string) {
  return {
    rootDir,
    stagingRoot: path.resolve(rootDir, 'skills-staging'),
    activeRoot: path.resolve(rootDir, 'skills-active'),
    sandboxRoot: path.resolve(rootDir, 'sandbox-runs'),
    workspaceRoot: path.resolve(rootDir, 'skills-workspace'),
  };
}

export function resolveInside(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, ...segments);
  if (target !== resolvedBase && !target.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal blocked outside confined directory: ${segments.join('/')}`);
  }
  return target;
}

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || `skill-${Date.now()}`;
}

function makeInitialStages(): PipelineStageRecord[] {
  const now = new Date().toISOString();
  return STAGE_TITLES.map((s) => ({
    stage: s.stage,
    name: s.name,
    status: 'pending',
    summary: 'Waiting',
    updatedAt: now,
  }));
}

function updateStage(
  run: PipelineRun,
  stageNum: number,
  status: StageStatus,
  summary: string,
  details?: string,
) {
  const now = new Date().toISOString();
  run.currentStage = stageNum;
  run.updatedAt = now;
  const idx = run.stages.findIndex((s) => s.stage === stageNum);
  if (idx >= 0) {
    run.stages[idx] = {
      ...run.stages[idx],
      status,
      summary,
      details,
      updatedAt: now,
    };
  }
}

function readPackageJsonDeps(rootDir: string): Record<string, string> {
  const candidates = [
    path.resolve(rootDir, 'package.json'),
    process.env.JARVIS_APP_ROOT ? path.resolve(process.env.JARVIS_APP_ROOT, 'package.json') : '',
    path.resolve(process.cwd(), 'package.json'),
  ].filter(Boolean);
  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue;
      const raw = fs.readFileSync(pkgPath, 'utf8');
      const pkg = JSON.parse(raw) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      return {
        ...(pkg.dependencies || {}),
        ...(pkg.devDependencies || {}),
      };
    } catch {
      // try next candidate
    }
  }
  return {};
}

function listDirectoriesSafe(dirPath: string): string[] {
  try {
    if (!fs.existsSync(dirPath)) return [];
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

async function fetchNpmPackageInfo(
  pkgName: string,
): Promise<{ found: boolean; version?: string; description?: string; sourceUrl: string }> {
  const clean = pkgName.trim();
  if (!NPM_PKG_REGEX.test(clean)) {
    return { found: false, sourceUrl: 'invalid-package-name' };
  }
  const sourceUrl = `https://registry.npmjs.org/${encodeURIComponent(clean).replace('%40', '@')}/latest`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(sourceUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      return { found: false, sourceUrl };
    }
    const data = (await resp.json()) as { version?: string; description?: string };
    return {
      found: true,
      version: data.version || 'latest',
      description: data.description,
      sourceUrl: `https://www.npmjs.com/package/${clean}`,
    };
  } catch {
    return { found: false, sourceUrl: `https://www.npmjs.com/package/${clean}` };
  }
}

function buildParametersSchema(params: SkillParameterDef[]) {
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

function coercePathInput(p: unknown): string {
  if (p && typeof p === 'object' && 'name' in p) {
    return String((p as { name: unknown }).name ?? '');
  }
  return String(p ?? '');
}

function createConfinedFs(workspaceDir: string) {
  fs.mkdirSync(workspaceDir, { recursive: true });
  const listRelativeFiles = (dir: string, prefix = ''): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out.push(`${rel}/`);
        out.push(...listRelativeFiles(path.join(dir, entry.name), rel));
      } else {
        out.push(rel);
      }
    }
    return out;
  };

  return {
    root: '.',
    exists: (relPath: unknown) =>
      fs.existsSync(resolveInside(workspaceDir, coercePathInput(relPath) || '.')),
    mkdir: (relPath: unknown) => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath));
      fs.mkdirSync(target, { recursive: true });
      return true;
    },
    readdir: (relPath: unknown = '.', opts?: { withFileTypes?: boolean }) => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath) || '.');
      if (opts?.withFileTypes) {
        return fs.readdirSync(target, { withFileTypes: true }).map((d) => ({
          name: d.name,
          isDirectory: () => d.isDirectory(),
          isFile: () => d.isFile(),
        }));
      }
      return fs.readdirSync(target);
    },
    readdirEntries: (relPath: unknown = '.') => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath) || '.');
      return fs.readdirSync(target, { withFileTypes: true }).map((d) => ({
        name: d.name,
        isDirectory: d.isDirectory(),
        isFile: d.isFile(),
      }));
    },
    stat: (relPath: unknown) => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath));
      const st = fs.statSync(target);
      return {
        size: st.size,
        isDirectory: () => st.isDirectory(),
        isFile: () => st.isFile(),
        mtimeMs: st.mtimeMs,
      };
    },
    readFile: (relPath: unknown) => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath));
      return fs.readFileSync(target, 'utf8');
    },
    writeFile: (relPath: unknown, content: unknown) => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath));
      const text = String(content ?? '');
      if (Buffer.byteLength(text, 'utf8') > 512 * 1024) {
        throw new Error('Sandbox writeFile limit exceeded (max 512 KB per file).');
      }
      if (!fs.existsSync(target) && listRelativeFiles(workspaceDir).length >= 100) {
        throw new Error('Sandbox workspace file count limit exceeded (max 100 entries).');
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, 'utf8');
      return true;
    },
    rename: (fromRel: unknown, toRel: unknown) => {
      const src = resolveInside(workspaceDir, coercePathInput(fromRel));
      const dst = resolveInside(workspaceDir, coercePathInput(toRel));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst);
      return true;
    },
    copyFile: (fromRel: unknown, toRel: unknown) => {
      const src = resolveInside(workspaceDir, coercePathInput(fromRel));
      const dst = resolveInside(workspaceDir, coercePathInput(toRel));
      const st = fs.statSync(src);
      if (st.size > 512 * 1024) {
        throw new Error('Sandbox copyFile limit exceeded (max 512 KB).');
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      return true;
    },
    unlink: (relPath: unknown) => {
      const target = resolveInside(workspaceDir, coercePathInput(relPath));
      fs.unlinkSync(target);
      return true;
    },
    listTree: () => listRelativeFiles(workspaceDir),
    extname: (p: unknown) => path.extname(coercePathInput(p)),
    basename: (p: unknown, ext?: string) => path.basename(coercePathInput(p), ext),
    dirname: (p: unknown) => path.dirname(coercePathInput(p)),
    join: (...parts: unknown[]) => path.posix.join(...parts.map(coercePathInput)),
  };
}

export interface SandboxExecutionOptions {
  approvedDependencies?: string[];
  grantedPermissions?: SkillPermissionKey[];
  workspaceDir?: string;
  timeoutMs?: number;
}

export async function executeSkillCodeInSandbox(
  code: string,
  args: Record<string, unknown>,
  options: SandboxExecutionOptions = {},
): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
  sandboxFilesAfter?: string[];
}> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 1500;
  const approvedSet = new Set(options.approvedDependencies || []);
  const permissions = new Set<SkillPermissionKey>(options.grantedPermissions || ['pure_compute']);
  const confinedFs =
    permissions.has('sandbox_fs') && options.workspaceDir
      ? createConfinedFs(options.workspaceDir)
      : undefined;

  const hardenVmCallable = <T extends (...callArgs: never[]) => unknown>(fn: T): T => {
    try {
      Object.setPrototypeOf(fn, null);
      Object.freeze(fn);
    } catch {
      // ignore if non-configurable
    }
    return fn;
  };

  const hardenedFs = confinedFs
    ? (() => {
        const obj = Object.create(null) as Record<string, unknown>;
        for (const [k, v] of Object.entries(confinedFs)) {
          obj[k] =
            typeof v === 'function'
              ? hardenVmCallable(v as (...callArgs: never[]) => unknown)
              : v;
        }
        return Object.freeze(obj);
      })()
    : undefined;

  const requirePkg = hardenVmCallable((pkgName: string) => {
    if (!approvedSet.has(pkgName)) {
      throw new Error(
        `Dependency "${pkgName}" is not approved for this skill. Approved: [${Array.from(approvedSet).join(', ')}]`,
      );
    }
    return nodeRequire(pkgName);
  });

  try {
    const argsJson = JSON.stringify(args || {});
    const permissionsJson = JSON.stringify(Array.from(permissions));
    const sandbox: Record<string, unknown> = {
      __argsJson: argsJson,
      __permissionsJson: permissionsJson,
      __hostFs: hardenedFs,
      __hostRequirePkg: requirePkg,
    };

    const sanitizedCode = code
      .replace(/^\s*export\s+default\s+/gm, '')
      .replace(/^\s*export\s+(?=async\s+function\s+run\b|function\s+run\b)/gm, '');

    const context = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false },
    });
    const wrapped = `(function() {
      "use strict";
      const __args = JSON.parse(__argsJson);
      const __perms = Object.freeze(JSON.parse(__permissionsJson));
      const __hFs = __hostFs;
      const __hRequirePkg = __hostRequirePkg;
      __argsJson = undefined;
      __permissionsJson = undefined;
      __hostFs = undefined;
      __hostRequirePkg = undefined;

      const __copyStrArr = (arr) => {
        const out = [];
        for (let i = 0; i < arr.length; i++) out.push(String(arr[i]));
        return out;
      };
      const __vmFs = __hFs ? Object.freeze({
        root: '.',
        exists: (p) => Boolean(__hFs.exists(p)),
        mkdir: (p) => Boolean(__hFs.mkdir(p)),
        readdir: (p, opts) => {
          const raw = __hFs.readdir(p, opts);
          if (opts && opts.withFileTypes) {
            const out = [];
            for (let i = 0; i < raw.length; i++) {
              const e = raw[i];
              const isDir = Boolean(e.isDirectory());
              const isF = Boolean(e.isFile());
              out.push({ name: String(e.name), isDirectory: () => isDir, isFile: () => isF });
            }
            return out;
          }
          return __copyStrArr(raw);
        },
        readdirEntries: (p) => {
          const raw = __hFs.readdirEntries(p);
          const out = [];
          for (let i = 0; i < raw.length; i++) {
            const e = raw[i];
            const isDir = Boolean(e.isDirectory());
            const isF = Boolean(e.isFile());
            out.push({ name: String(e.name), isDirectory: () => isDir, isFile: () => isF });
          }
          return out;
        },
        stat: (p) => {
          const s = __hFs.stat(p);
          const isDir = Boolean(s.isDirectory());
          const isF = Boolean(s.isFile());
          return { size: Number(s.size), mtimeMs: Number(s.mtimeMs), isDirectory: () => isDir, isFile: () => isF };
        },
        readFile: (p) => String(__hFs.readFile(p)),
        writeFile: (p, c) => Boolean(__hFs.writeFile(p, c)),
        rename: (a, b) => Boolean(__hFs.rename(a, b)),
        copyFile: (a, b) => Boolean(__hFs.copyFile(a, b)),
        unlink: (p) => Boolean(__hFs.unlink(p)),
        listTree: () => __copyStrArr(__hFs.listTree()),
        extname: (p) => String(__hFs.extname(p)),
        basename: (p, ext) => String(__hFs.basename(p, ext)),
        dirname: (p) => String(__hFs.dirname(p)),
        join: (...parts) => String(__hFs.join(...parts)),
      }) : undefined;
      const __vmCtx = Object.freeze({
        fs: __vmFs,
        requirePkg: (pkg) => __hRequirePkg(pkg),
        permissions: __perms,
      });

      ${sanitizedCode}
      if (typeof run !== "function") {
        throw new Error("Skill code must define function run(args, ctx)");
      }
      return run(__args, __vmCtx);
    })()`;

    const rawResult = vm.runInContext(wrapped, context, { timeout: timeoutMs });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const resolvedResult = await Promise.race([
      Promise.resolve(rawResult),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Execution timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    const safeResult =
      resolvedResult === undefined ? null : JSON.parse(JSON.stringify(resolvedResult));
    return {
      ok: true,
      result: safeResult,
      durationMs: Date.now() - started,
      sandboxFilesAfter: confinedFs ? confinedFs.listTree() : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - started,
      sandboxFilesAfter: confinedFs ? confinedFs.listTree() : undefined,
    };
  }
}

export function runStaticSecurityInspection(
  artifacts: GeneratedArtifacts,
  plan: SkillImplementationPlan,
): { passed: boolean; checks: SecurityCheckResult[] } {
  const checks: SecurityCheckResult[] = [];
  const code = artifacts.code || '';
  const approvedDeps = new Set(
    plan.dependencies
      .filter((d) => d.status === 'already_installed' || d.status === 'installed' || d.status === 'approved')
      .map((d) => d.name),
  );
  const hasFsPerm = plan.permissions.some((p) => p.key === 'sandbox_fs' && p.granted);

  // 1. Syntax check
  const sanitized = code
    .replace(/^\s*export\s+default\s+/gm, '')
    .replace(/^\s*export\s+(?=async\s+function\s+run\b|function\s+run\b)/gm, '');
  try {
    new vm.Script(`"use strict";\n${sanitized}`);
    checks.push({ check: 'ES2022 Syntax Validation', passed: true, detail: 'Valid JavaScript syntax.' });
  } catch (err) {
    checks.push({
      check: 'ES2022 Syntax Validation',
      passed: false,
      detail: err instanceof Error ? err.message : 'Syntax error',
    });
  }

  // 2. Entry point check
  const hasRunFn = /\bfunction\s+run\s*\(/.test(sanitized);
  checks.push({
    check: 'Entrypoint Signature (function run)',
    passed: hasRunFn,
    detail: hasRunFn ? 'Defines function run(args, ctx).' : 'Missing required function run(args, ctx).',
  });

  // 3. Dangerous primitives check
  const forbiddenPatterns: Array<{ re: RegExp; label: string }> = [
    { re: /\bchild_process\b/, label: 'child_process access' },
    { re: /\bprocess\.exit\b|\bprocess\.env\b|\bprocess\.kill\b|\bprocess\.binding\b/, label: 'process access' },
    { re: /\beval\s*\(|\bnew\s+Function\s*\(/, label: 'dynamic code evaluation (eval/Function)' },
    { re: /\.constructor\b|\[\s*['"]constructor['"]\s*\]/, label: 'constructor prototype reflection' },
    { re: /\bglobalThis\b|\bWebAssembly\b/, label: 'global scope / wasm escape' },
    { re: /\bimport\s*\(/, label: 'dynamic import() call' },
    { re: /\brequire\s*\(\s*['"](fs|node:fs|os|net|http|https|dgram|cluster|vm|worker_threads)['"]\s*\)/, label: 'raw Node core module import' },
    { re: /\bimport\s+.*['"](fs|node:fs|child_process|os|net|http|https|vm|worker_threads)['"]/, label: 'raw ES import of restricted Node module' },
  ];
  const badHits = forbiddenPatterns.filter((p) => p.re.test(code)).map((p) => p.label);
  checks.push({
    check: 'Unsafe Operation & Privilege Boundary',
    passed: badHits.length === 0,
    detail:
      badHits.length === 0
        ? 'No shell, env, dynamic eval, or raw core module access.'
        : `Blocked unsafe patterns: ${badHits.join(', ')}`,
  });

  // 4. Dependency import compliance
  const pkgCalls = Array.from(code.matchAll(/ctx\.requirePkg\s*\(\s*['"]([^'"]+)['"]\s*\)/g)).map(
    (m) => m[1],
  );
  const unapprovedCalls = pkgCalls.filter((pkg) => !approvedDeps.has(pkg));
  checks.push({
    check: 'Approved Dependency Compliance',
    passed: unapprovedCalls.length === 0,
    detail:
      unapprovedCalls.length === 0
        ? pkgCalls.length > 0
          ? `All package loads approved (${pkgCalls.join(', ')}).`
          : 'Uses zero unapproved external dependencies.'
        : `Unapproved dependencies referenced: ${unapprovedCalls.join(', ')}`,
  });

  // 5. Filesystem permission check
  const usesCtxFs = /\bctx\.fs\b/.test(code);
  const fsPermOk = !usesCtxFs || hasFsPerm;
  checks.push({
    check: 'Filesystem Permission Enforcement',
    passed: fsPermOk,
    detail: fsPermOk
      ? usesCtxFs
        ? 'Uses confined ctx.fs within authorized sandbox_fs permission.'
        : 'Does not touch filesystem.'
      : 'Code uses ctx.fs but sandbox_fs permission was restricted/denied.',
  });

  // 6. Path traversal literals check
  const hasTraversalLiteral = /(['"`])\.\.[\\/]/.test(code);
  checks.push({
    check: 'Path Traversal Guard',
    passed: !hasTraversalLiteral,
    detail: !hasTraversalLiteral
      ? 'No parent-directory traversal patterns found.'
      : 'Detected "../" path traversal literal in skill code.',
  });

  // 7. Cloud persistence size check
  const sizeOk = code.length <= 7800;
  checks.push({
    check: 'Skill Bundle Size Limit',
    passed: sizeOk,
    detail: sizeOk
      ? `Code size ${code.length} chars (within 7800-char limit).`
      : `Code size ${code.length} chars exceeds 7800-char limit; must be refactored concisely.`,
  });

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
}

function writeStagingBundle(stagingDir: string, plan: SkillImplementationPlan, artifacts: GeneratedArtifacts) {
  fs.mkdirSync(stagingDir, { recursive: true });
  fs.writeFileSync(path.join(stagingDir, 'SKILL.md'), artifacts.skillMd, 'utf8');
  fs.writeFileSync(path.join(stagingDir, 'index.mjs'), artifacts.code, 'utf8');
  fs.writeFileSync(path.join(stagingDir, 'skill.config.json'), artifacts.configJson, 'utf8');
  fs.writeFileSync(path.join(stagingDir, 'README.md'), artifacts.readmeMd, 'utf8');
  fs.writeFileSync(path.join(stagingDir, 'tests.json'), artifacts.testsJson, 'utf8');
}

function verifyRegistryBundle(bundleDir: string): { ok: boolean; error?: string; skillName?: string } {
  try {
    const requiredFiles = ['SKILL.md', 'index.mjs', 'skill.config.json', 'README.md', 'tests.json'];
    for (const f of requiredFiles) {
      const fp = path.join(bundleDir, f);
      if (!fs.existsSync(fp)) {
        return { ok: false, error: `Missing required skill file: ${f}` };
      }
    }
    const skillMd = fs.readFileSync(path.join(bundleDir, 'SKILL.md'), 'utf8');
    if (!skillMd.includes('name:')) {
      return { ok: false, error: 'SKILL.md missing required frontmatter name field.' };
    }
    const config = JSON.parse(fs.readFileSync(path.join(bundleDir, 'skill.config.json'), 'utf8')) as {
      name?: string;
      slug?: string;
      parametersJson?: string;
    };
    if (!config.name || !config.slug) {
      return { ok: false, error: 'skill.config.json missing name or slug.' };
    }
    JSON.parse(config.parametersJson || '{}');
    JSON.parse(fs.readFileSync(path.join(bundleDir, 'tests.json'), 'utf8'));
    return { ok: true, skillName: config.name };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Registry verification failed.' };
  }
}

export function getPipelineRun(runId: string): PipelineRun | undefined {
  return runsStore.get(runId);
}

export function listPipelineRuns(): PipelineRun[] {
  return Array.from(runsStore.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function getActiveSkillFiles(rootDir: string, slug: string): Record<string, string> | null {
  const { activeRoot } = getPipelineDirs(rootDir);
  const safeSlug = slugify(slug);
  const targetDir = resolveInside(activeRoot, safeSlug);
  if (!fs.existsSync(targetDir)) return null;
  const out: Record<string, string> = {};
  for (const name of ['SKILL.md', 'index.mjs', 'skill.config.json', 'README.md', 'tests.json']) {
    const fp = path.join(targetDir, name);
    if (fs.existsSync(fp)) {
      out[name] = fs.readFileSync(fp, 'utf8');
    }
  }
  return out;
}

export interface ActiveSkillRecord {
  name: string;
  slug: string;
  version: string;
  description: string;
  instruction: string;
  kind: 'executable';
  code: string;
  parametersJson: string;
  approvedDependencies: string[];
  grantedPermissions: SkillPermissionKey[];
  activeDir: string;
  enabled: boolean;
}

export function listActiveSkills(rootDir: string): ActiveSkillRecord[] {
  const { activeRoot } = getPipelineDirs(rootDir);
  const dirs = listDirectoriesSafe(activeRoot);
  const skills: ActiveSkillRecord[] = [];

  for (const dirName of dirs) {
    try {
      const bundleDir = resolveInside(activeRoot, dirName);
      const check = verifyRegistryBundle(bundleDir);
      if (!check.ok) continue;

      const cfg = JSON.parse(fs.readFileSync(path.join(bundleDir, 'skill.config.json'), 'utf8')) as {
        name?: string;
        slug?: string;
        version?: string;
        description?: string;
        instruction?: string;
        approvedDependencies?: string[];
        grantedPermissions?: SkillPermissionKey[];
        parametersJson?: string;
      };
      const code = fs.readFileSync(path.join(bundleDir, 'index.mjs'), 'utf8');
      if (!cfg.name || !cfg.slug || !code.trim()) continue;

      skills.push({
        name: String(cfg.name).slice(0, 80),
        slug: slugify(cfg.slug),
        version: String(cfg.version || '1.0.0'),
        description: String(cfg.description || cfg.name).slice(0, 300),
        instruction: String(cfg.instruction || `Invoke ${cfg.name} when appropriate.`).slice(0, 2000),
        kind: 'executable',
        code: code.slice(0, 8000),
        parametersJson: String(cfg.parametersJson || '{"type":"OBJECT","properties":{}}').slice(0, 3000),
        approvedDependencies: Array.isArray(cfg.approvedDependencies) ? cfg.approvedDependencies : [],
        grantedPermissions:
          Array.isArray(cfg.grantedPermissions) && cfg.grantedPermissions.length > 0
            ? cfg.grantedPermissions
            : ['pure_compute'],
        activeDir: `skills-active/${dirName}`,
        enabled: true,
      });
    } catch {
      // skip invalid bundle
    }
  }

  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

export async function executeActiveSkillBySlug(
  rootDir: string,
  slugOrName: string,
  args: Record<string, unknown> = {},
  timeoutMs = 1500,
): Promise<{
  ok: boolean;
  found: boolean;
  skill?: { name: string; slug: string; version: string };
  result?: unknown;
  error?: string;
  durationMs: number;
  sandboxFilesAfter?: string[];
}> {
  const needle = slugOrName.trim().toLowerCase();
  const needleSlug = slugify(slugOrName);
  const match = listActiveSkills(rootDir).find(
    (s) => s.slug === needleSlug || s.name.toLowerCase() === needle,
  );
  if (!match) {
    return {
      ok: false,
      found: false,
      error: `Active skill "${slugOrName}" was not found in skills-active/.`,
      durationMs: 0,
    };
  }
  const { workspaceRoot } = getPipelineDirs(rootDir);
  const workspaceDir = resolveInside(workspaceRoot, match.slug);
  const execRes = await executeSkillCodeInSandbox(match.code, args, {
    approvedDependencies: match.approvedDependencies,
    grantedPermissions: match.grantedPermissions,
    workspaceDir,
    timeoutMs,
  });
  return {
    ...execRes,
    found: true,
    skill: { name: match.name, slug: match.slug, version: match.version },
  };
}

export function getActiveSkillConfigByName(
  rootDir: string,
  skillName: string,
): { approvedDependencies: string[]; grantedPermissions: SkillPermissionKey[]; slug: string } | null {
  const { activeRoot } = getPipelineDirs(rootDir);
  const dirs = listDirectoriesSafe(activeRoot);
  for (const dirName of dirs) {
    try {
      const cfgPath = path.join(activeRoot, dirName, 'skill.config.json');
      if (!fs.existsSync(cfgPath)) continue;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        name?: string;
        slug?: string;
        approvedDependencies?: string[];
        grantedPermissions?: SkillPermissionKey[];
      };
      if (
        cfg.name?.toLowerCase() === skillName.toLowerCase() ||
        cfg.slug === slugify(skillName)
      ) {
        return {
          slug: cfg.slug || dirName,
          approvedDependencies: cfg.approvedDependencies || [],
          grantedPermissions: cfg.grantedPermissions || ['pure_compute'],
        };
      }
    } catch {
      // ignore invalid config
    }
  }
  return null;
}

export async function startSkillPipeline(
  ai: GoogleGenAI | null,
  rootDir: string,
  params: {
    goal: string;
    existingSkills?: ExistingSkillSummary[];
    memories?: Array<{ fact: string; category: string }>;
    tasks?: Array<{ title: string; status: string; priority: string }>;
  },
): Promise<PipelineRun> {
  const { stagingRoot, activeRoot } = getPipelineDirs(rootDir);
  fs.mkdirSync(stagingRoot, { recursive: true });
  fs.mkdirSync(activeRoot, { recursive: true });

  const id = `pipe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  const run: PipelineRun = {
    id,
    goal: params.goal.trim(),
    status: 'running',
    currentStage: 1,
    stages: makeInitialStages(),
    inspectionSummary: '',
    researchSummary: '',
    securityChecks: [],
    sandboxResults: [],
    repairAttempts: [],
    maxRepairAttempts: 10,
    createdAt: now,
    updatedAt: now,
  };
  runsStore.set(id, run);
  if (runsStore.size > 25) {
    const oldestKey = runsStore.keys().next().value;
    if (oldestKey) runsStore.delete(oldestKey);
  }

  orbStateController.handleEvent({
    type: 'skill:creation-started',
    operationId: id,
    label: `Forging: ${run.goal.slice(0, 56)}`,
    detail: 'Stages 1–2: Understanding & inspecting skill registry',
  });

  try {
    // STAGE 1 & STAGE 2: Local inspection + unified Stages 1/3/4 structured engineering plan
    updateStage(run, 1, 'running', 'Analyzing goal, inputs, outputs, and capabilities...');
    updateStage(run, 2, 'running', 'Inspecting active/staged skills, package.json, and conventions...');
    orbStateController.handleEvent({
      type: 'skill:planning',
      operationId: id,
      label: `Planning Skill`,
      detail: 'Stages 1–4: Researching & creating implementation plan',
    });

    const installedPkgDeps = readPackageJsonDeps(rootDir);
    const activeSlugs = listDirectoriesSafe(activeRoot);
    const stagingSlugs = listDirectoriesSafe(stagingRoot);
    const workspaceSkillNames = (params.existingSkills || []).map(
      (s) => `${s.name} (${s.kind || 'directive'}${s.enabled ? ', active' : ', disabled'}): ${s.description}`,
    );

    run.inspectionSummary = [
      `Installed npm packages (${Object.keys(installedPkgDeps).length}): ${Object.keys(installedPkgDeps).slice(0, 20).join(', ')}`,
      `Active skill folders: ${activeSlugs.length > 0 ? activeSlugs.join(', ') : 'None yet'}`,
      `Staging folders: ${stagingSlugs.length > 0 ? stagingSlugs.join(', ') : 'Empty'}`,
      `Registered skills: ${workspaceSkillNames.length > 0 ? workspaceSkillNames.join(' | ') : 'None'}`,
    ].join('\n');

    updateStage(
      run,
      2,
      'completed',
      `Scanned ${workspaceSkillNames.length} skills, ${activeSlugs.length} active dirs, ${Object.keys(installedPkgDeps).length} installed packages.`,
      run.inspectionSummary,
    );

    const unifiedPlanSchema = {
      type: Type.OBJECT,
      properties: {
        purpose: { type: Type.STRING },
        capabilities: { type: Type.ARRAY, items: { type: Type.STRING } },
        expectedInputs: { type: Type.STRING },
        expectedOutputs: { type: Type.STRING },
        needsFilesystemSandbox: { type: Type.BOOLEAN },
        approachSummary: { type: Type.STRING },
        recommendedNpmPackages: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              purpose: { type: Type.STRING },
            },
            required: ['name', 'purpose'],
          },
        },
        limitations: { type: Type.ARRAY, items: { type: Type.STRING } },
        skillName: { type: Type.STRING },
        summary: { type: Type.STRING },
        architecture: { type: Type.STRING },
        reuseOrExtend: { type: Type.STRING },
        codeOutline: { type: Type.STRING },
        testingStrategy: { type: Type.STRING },
        securityConsiderations: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'purpose',
        'capabilities',
        'expectedInputs',
        'expectedOutputs',
        'needsFilesystemSandbox',
        'approachSummary',
        'recommendedNpmPackages',
        'limitations',
        'skillName',
        'summary',
        'architecture',
        'reuseOrExtend',
        'codeOutline',
        'testingStrategy',
        'securityConsiderations',
      ],
    };

    const planRes = await generateWithRetry(ai, {
      model: 'gemini-4-hydrogen',
      contents: [
        'Execute Stages 1, 3, and 4 of the 12-Stage Autonomous Skill Engineering Pipeline concisely.',
        `USER REQUEST: ${run.goal}`,
        `EXISTING SYSTEM INSPECTION:\n${run.inspectionSummary}`,
        'Rules:',
        '- Prefer Node v22 / ES2022 built-ins and confined ctx.fs sandbox helpers whenever sufficient (keep recommendedNpmPackages empty [] unless an npm library genuinely helps, e.g. `zod`, `marked`, `yaml`).',
        '- Keep all descriptions crisp and actionable (1-3 sentences per field).',
      ].join('\n\n'),
      config: { responseMimeType: 'application/json', responseSchema: unifiedPlanSchema },
    });

    const p = safeParseAiJson<{
      purpose: string;
      capabilities: string[];
      expectedInputs: string;
      expectedOutputs: string;
      needsFilesystemSandbox: boolean;
      approachSummary: string;
      recommendedNpmPackages: Array<{ name: string; purpose: string }>;
      limitations: string[];
      skillName: string;
      summary: string;
      architecture: string;
      reuseOrExtend: string;
      codeOutline: string;
      testingStrategy: string;
      securityConsiderations: string[];
    }>(planRes.text, {} as never);
    if (!p.purpose && !p.skillName) {
      throw new Error('AI planner returned malformed Stage 1-4 JSON.');
    }

    updateStage(
      run,
      1,
      'completed',
      p.purpose || 'Analyzed purpose, inputs, and outputs.',
      [
        `Purpose: ${p.purpose || 'N/A'}`,
        `Capabilities: ${(p.capabilities || []).join('; ') || 'N/A'}`,
        `Expected Inputs: ${p.expectedInputs || 'N/A'}`,
        `Expected Outputs: ${p.expectedOutputs || 'N/A'}`,
        `Confined Sandbox FS Needed: ${p.needsFilesystemSandbox ? 'Yes' : 'No (pure ES2022 compute)'}`,
      ].join('\n'),
    );

    const depCandidates: DependencyCandidate[] = [];
    for (const pkg of p.recommendedNpmPackages || []) {
      const cleanName = pkg.name.trim();
      if (!NPM_PKG_REGEX.test(cleanName)) continue;
      if (installedPkgDeps[cleanName]) {
        depCandidates.push({
          name: cleanName,
          version: installedPkgDeps[cleanName],
          purpose: pkg.purpose,
          sourceUrl: `https://www.npmjs.com/package/${cleanName}`,
          installCommand: 'Already installed in package.json (reused)',
          status: 'already_installed',
        });
      } else {
        const info = await fetchNpmPackageInfo(cleanName);
        if (info.found) {
          depCandidates.push({
            name: cleanName,
            version: info.version || 'latest',
            purpose: pkg.purpose,
            sourceUrl: info.sourceUrl,
            installCommand: `npm install ${cleanName}@${info.version || 'latest'}`,
            status: 'missing_requires_approval',
          });
        }
      }
    }

    run.researchSummary = [
      p.approachSummary,
      `Candidate external dependencies: ${depCandidates.length > 0 ? depCandidates.map((d) => `${d.name}@${d.version} (${d.status})`).join(', ') : 'None needed (pure ES2022 + confined sandbox helpers)'}`,
      `Limitations: ${(p.limitations || []).join('; ') || 'Confined sandbox execution with 1.5s timeout'}`,
    ].join('\n');

    updateStage(
      run,
      3,
      'completed',
      p.approachSummary || 'Technology research completed.',
      run.researchSummary,
    );

    const skillName = (p.skillName || 'Engineered Skill').slice(0, 80);
    const slug = slugify(skillName);
    const permissions: PermissionRequest[] = [
      {
        key: 'pure_compute',
        label: 'Pure JavaScript Computation',
        reason: 'Run deterministic ES2022 calculations and data transforms inside isolated VM.',
        granted: true,
        required: true,
      },
    ];
    if (p.needsFilesystemSandbox) {
      permissions.push({
        key: 'sandbox_fs',
        label: 'Confined Sandbox Workspace Filesystem',
        reason:
          'Create, read, organize, and report files strictly inside an isolated workspace/sandbox directory (never real user files).',
        granted: true,
        required: false,
      });
    }

    run.plan = {
      skillName,
      slug,
      summary: p.summary || p.purpose,
      architecture: p.architecture,
      reuseOrExtend: p.reuseOrExtend,
      filesToCreate: [
        `skills-staging/${slug}/SKILL.md`,
        `skills-staging/${slug}/index.mjs`,
        `skills-staging/${slug}/skill.config.json`,
        `skills-staging/${slug}/README.md`,
        `skills-staging/${slug}/tests.json`,
      ],
      codeOutline: p.codeOutline,
      dependencies: depCandidates,
      permissions,
      testingStrategy: p.testingStrategy,
      securityConsiderations: p.securityConsiderations || [
        'Staging isolation before activation',
        'Strict path traversal & VM execution limits',
      ],
      expectedInputs: p.expectedInputs,
      expectedOutputs: p.expectedOutputs,
    };

    updateStage(
      run,
      4,
      'completed',
      `Prepared plan for "${run.plan.skillName}" (${run.plan.filesToCreate.length} staged files, ${run.plan.dependencies.length} deps).`,
      [
        `Architecture: ${run.plan.architecture}`,
        `Reuse Check: ${run.plan.reuseOrExtend}`,
        `Staged Files: ${run.plan.filesToCreate.join(', ')}`,
        `Code Outline: ${run.plan.codeOutline}`,
        `Testing Strategy: ${run.plan.testingStrategy}`,
        `Staging Target: skills-staging/${run.plan.slug}/ -> Active Target: skills-active/${run.plan.slug}/`,
      ].join('\n'),
    );

    // STAGE 5: Mandatory Approval Gate
    run.status = 'awaiting_plan_approval';
    const pendingDepNames = run.plan.dependencies
      .filter((d) => d.status === 'missing_requires_approval')
      .map((d) => `${d.name}@${d.version}`);
    updateStage(
      run,
      5,
      'awaiting_approval',
      'Waiting for your permission to proceed with dependencies, staging files, and sandbox tests.',
      [
        `Plan: ${run.plan.skillName} (skills-staging/${run.plan.slug}/)`,
        `Permissions requested: ${run.plan.permissions.map((perm) => `${perm.label}${perm.required ? ' [required]' : ''}`).join(', ')}`,
        `External dependencies needing approval: ${pendingDepNames.length > 0 ? pendingDepNames.join(', ') : 'None (zero new installs)'}`,
      ].join('\n'),
    );

    // Release active Gold forging pulse cleanly while waiting on human Stage 5 review
    orbStateController.handleEvent({
      type: 'skill:completed',
      operationId: id,
      detail: 'Paused at Stage 5 Approval Gate',
    });

    return run;
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : 'Pipeline initialization failed.';
    updateStage(run, run.currentStage, 'failed', run.error);
    orbStateController.handleEvent({
      type: 'skill:failed',
      operationId: id,
      error: run.error,
    });
    return run;
  }
}

async function generateImplementationPlan(
  ai: GoogleGenAI | null,
  input: {
    goal: string;
    understood: {
      purpose: string;
      capabilities: string[];
      expectedInputs: string;
      expectedOutputs: string;
      needsFilesystemSandbox: boolean;
    };
    inspectionSummary: string;
    researchSummary: string;
    depCandidates: DependencyCandidate[];
    needsFilesystemSandbox: boolean;
    modificationFeedback?: string;
    rejectedDeps?: string[];
  },
): Promise<SkillImplementationPlan> {
  const planSchema = {
    type: Type.OBJECT,
    properties: {
      skillName: { type: Type.STRING },
      summary: { type: Type.STRING },
      architecture: { type: Type.STRING },
      reuseOrExtend: { type: Type.STRING },
      codeOutline: { type: Type.STRING },
      testingStrategy: { type: Type.STRING },
      securityConsiderations: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      'skillName',
      'summary',
      'architecture',
      'reuseOrExtend',
      'codeOutline',
      'testingStrategy',
      'securityConsiderations',
    ],
  };

  const res = await generateWithRetry(ai, {
    model: 'gemini-4-hydrogen',
    contents: [
      'Create Stage 4 Complete Implementation Plan for Jarvis-Soul Autonomous Skill Engineering Pipeline.',
      `Goal: ${input.goal}`,
      `Purpose: ${input.understood.purpose}`,
      `Capabilities: ${(input.understood.capabilities || []).join(', ')}`,
      `Existing System Inspection:\n${input.inspectionSummary}`,
      `Technology Research:\n${input.researchSummary}`,
      input.modificationFeedback
        ? `User Requested Modifications:\n${input.modificationFeedback}`
        : '',
      input.rejectedDeps && input.rejectedDeps.length > 0
        ? `Rejected Dependencies (MUST NOT USE, replace with pure JS or alternative): ${input.rejectedDeps.join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    config: { responseMimeType: 'application/json', responseSchema: planSchema },
  });

  const drafted = safeParseAiJson<{
    skillName: string;
    summary: string;
    architecture: string;
    reuseOrExtend: string;
    codeOutline: string;
    testingStrategy: string;
    securityConsiderations: string[];
  }>(res.text, {} as never);
  if (!drafted.skillName && !drafted.summary) {
    throw new Error('AI planner returned malformed Stage 4 implementation plan.');
  }

  const skillName = (drafted.skillName || 'Engineered Skill').slice(0, 80);
  const slug = slugify(skillName);

  const permissions: PermissionRequest[] = [
    {
      key: 'pure_compute',
      label: 'Pure JavaScript Computation',
      reason: 'Run deterministic ES2022 calculations and data transforms inside isolated VM.',
      granted: true,
      required: true,
    },
  ];
  if (input.needsFilesystemSandbox) {
    permissions.push({
      key: 'sandbox_fs',
      label: 'Confined Sandbox Workspace Filesystem',
      reason:
        'Create, read, organize, and report files strictly inside an isolated workspace/sandbox directory (never real user files).',
      granted: true,
      required: false,
    });
  }

  return {
    skillName,
    slug,
    summary: drafted.summary || input.understood.purpose,
    architecture: drafted.architecture,
    reuseOrExtend: drafted.reuseOrExtend,
    filesToCreate: [
      `skills-staging/${slug}/SKILL.md`,
      `skills-staging/${slug}/index.mjs`,
      `skills-staging/${slug}/skill.config.json`,
      `skills-staging/${slug}/README.md`,
      `skills-staging/${slug}/tests.json`,
    ],
    codeOutline: drafted.codeOutline,
    dependencies: input.depCandidates,
    permissions,
    testingStrategy: drafted.testingStrategy,
    securityConsiderations: drafted.securityConsiderations || [
      'Staging isolation before activation',
      'Strict path traversal & VM execution limits',
    ],
    expectedInputs: input.understood.expectedInputs,
    expectedOutputs: input.understood.expectedOutputs,
  };
}

export async function reviseSkillPlan(
  ai: GoogleGenAI | null,
  rootDir: string,
  runId: string,
  feedback: {
    modificationNotes?: string;
    rejectedDependencies?: string[];
    restrictedPermissions?: SkillPermissionKey[];
  },
): Promise<PipelineRun> {
  const run = runsStore.get(runId);
  if (!run || !run.plan) {
    throw new Error('Pipeline run or plan not found.');
  }

  const rejectedSet = new Set(feedback.rejectedDependencies || []);
  const restrictedSet = new Set(feedback.restrictedPermissions || []);

  updateStage(run, 4, 'running', 'Revising plan & researching alternatives per your feedback...');
  run.status = 'running';
  orbStateController.handleEvent({
    type: 'skill:planning',
    operationId: run.id,
    label: `Revising Plan: ${run.plan.skillName}`,
    detail: feedback.modificationNotes || 'Updating implementation plan & permissions',
  });

  try {
    // If dependencies were rejected, search/replace with alternatives or pure JS
    const updatedDeps: DependencyCandidate[] = [];
    for (const dep of run.plan.dependencies) {
      if (rejectedSet.has(dep.name)) {
        updatedDeps.push({
          ...dep,
          status: 'replaced',
          reason: 'Rejected by user; replaced with zero-dependency ES2022 implementation.',
        });
      } else {
        updatedDeps.push(dep);
      }
    }

    // Ask Gemini if an alternative package or pure-JS approach is best
    if (rejectedSet.size > 0 || feedback.modificationNotes) {
      const newPlan = await generateImplementationPlan(ai, {
        goal: run.goal,
        understood: {
          purpose: run.plan.summary,
          capabilities: [run.plan.architecture],
          expectedInputs: run.plan.expectedInputs,
          expectedOutputs: run.plan.expectedOutputs,
          needsFilesystemSandbox:
            run.plan.permissions.some((p) => p.key === 'sandbox_fs') &&
            !restrictedSet.has('sandbox_fs'),
        },
        inspectionSummary: run.inspectionSummary,
        researchSummary: run.researchSummary,
        depCandidates: updatedDeps.filter((d) => d.status !== 'replaced'),
        needsFilesystemSandbox:
          run.plan.permissions.some((p) => p.key === 'sandbox_fs') &&
          !restrictedSet.has('sandbox_fs'),
        modificationFeedback: feedback.modificationNotes,
        rejectedDeps: Array.from(rejectedSet),
      });

      // Apply permission restrictions explicitly
      newPlan.permissions = newPlan.permissions.map((p) => ({
        ...p,
        granted: restrictedSet.has(p.key) ? false : p.granted,
      }));
      run.plan = newPlan;
    } else {
      run.plan.permissions = run.plan.permissions.map((p) => ({
        ...p,
        granted: restrictedSet.has(p.key) ? false : p.granted,
      }));
    }

    updateStage(
      run,
      4,
      'completed',
      `Revised plan for "${run.plan.skillName}" honoring your feedback.`,
      [
        feedback.modificationNotes ? `User Feedback: ${feedback.modificationNotes}` : 'Applied permission/dependency updates.',
        `Architecture: ${run.plan.architecture}`,
        `Staged Files: ${run.plan.filesToCreate.join(', ')}`,
        `Code Outline: ${run.plan.codeOutline}`,
      ].join('\n'),
    );
    run.status = 'awaiting_plan_approval';
    updateStage(
      run,
      5,
      'awaiting_approval',
      'Updated plan ready. Review changes and approve to begin execution.',
      `Plan updated for ${run.plan.skillName}. Permissions: ${run.plan.permissions.map((p) => `${p.label}=${p.granted ? 'granted' : 'restricted'}`).join(', ')}`,
    );
    orbStateController.handleEvent({
      type: 'skill:completed',
      operationId: run.id,
      detail: 'Revised plan awaiting Stage 5 approval',
    });
    return run;
  } catch (err) {
    orbStateController.handleEvent({
      type: 'skill:failed',
      operationId: run.id,
      error: err instanceof Error ? err.message : 'Skill plan revision failed',
    });
    throw err;
  }
}

export function rejectSkillPlan(runId: string, reason?: string): PipelineRun {
  const run = runsStore.get(runId);
  if (!run) throw new Error('Pipeline run not found.');
  run.status = 'rejected';
  run.error = reason?.trim() || 'Plan rejected by user at Approval Gate.';
  updateStage(run, 5, 'failed', run.error);
  for (let s = 6; s <= 12; s++) {
    updateStage(run, s, 'skipped', 'Skipped after plan rejection.');
  }
  orbStateController.handleEvent({
    type: 'skill:completed',
    operationId: run.id,
    detail: 'Plan rejected by user',
  });
  return run;
}

export async function executeApprovedPipeline(
  ai: GoogleGenAI | null,
  rootDir: string,
  runId: string,
  decision: {
    approvedDependencies?: string[];
    rejectedDependencies?: string[];
    restrictedPermissions?: SkillPermissionKey[];
  },
): Promise<PipelineRun> {
  const run = runsStore.get(runId);
  if (!run || !run.plan) {
    throw new Error('Pipeline run or plan not found.');
  }

  const rejectedDeps = decision.rejectedDependencies || [];
  if (rejectedDeps.length > 0) {
    // Intelligent pipeline rule: "If the user rejects a dependency, investigate a compatible alternative. Never silently bypass approval."
    return reviseSkillPlan(ai, rootDir, runId, {
      rejectedDependencies: rejectedDeps,
      restrictedPermissions: decision.restrictedPermissions,
      modificationNotes: `User rejected dependencies: ${rejectedDeps.join(', ')}. Switched to compatible pure-JS alternative.`,
    });
  }

  const restrictedSet = new Set(decision.restrictedPermissions || []);
  run.plan.permissions = run.plan.permissions.map((p) => ({
    ...p,
    granted: restrictedSet.has(p.key) ? false : p.granted,
  }));

  const approvedSet = new Set(decision.approvedDependencies || []);
  run.status = 'running';
  updateStage(
    run,
    5,
    'completed',
    'User approved implementation plan & permissions.',
    [
      `Approved dependencies: ${approvedSet.size > 0 ? Array.from(approvedSet).join(', ') : 'None requested'}`,
      `Granted permissions: ${run.plan.permissions.filter((p) => p.granted).map((p) => p.key).join(', ') || 'none'}`,
      restrictedSet.size > 0 ? `Restricted permissions: ${Array.from(restrictedSet).join(', ')}` : 'No permissions restricted.',
    ].join('\n'),
  );

  const { stagingRoot, activeRoot, sandboxRoot } = getPipelineDirs(rootDir);

  try {
    // STAGE 6: Resolve and install dependencies
    updateStage(run, 6, 'running', 'Checking installed packages and resolving dependencies...');
    orbStateController.handleEvent({
      type: 'skill:installing',
      operationId: run.id,
      label: `Forging: ${run.plan.skillName}`,
      detail: 'Stage 6: Resolving & verifying dependencies',
    });
    const installedPkgDeps = readPackageJsonDeps(rootDir);
    const activeApprovedDeps: string[] = [];
    const depLogs: string[] = [];

    for (const dep of run.plan.dependencies) {
      if (dep.status === 'replaced' || dep.status === 'rejected') {
        depLogs.push(`${dep.name}: ${dep.status} (${dep.reason || 'skipped'})`);
        continue;
      }
      if (installedPkgDeps[dep.name] && fs.existsSync(path.join(rootDir, 'node_modules', ...dep.name.split('/')))) {
        dep.status = 'already_installed';
        activeApprovedDeps.push(dep.name);
        depLogs.push(`${dep.name}@${installedPkgDeps[dep.name]}: already installed in node_modules (reused)`);
        continue;
      }
      if (!approvedSet.has(dep.name)) {
        run.status = 'awaiting_dependency_approval';
        updateStage(
          run,
          6,
          'awaiting_approval',
          `Dependency "${dep.name}" requires explicit installation approval before download.`,
          `Pending approval for: ${dep.installCommand} (${dep.sourceUrl})`,
        );
        orbStateController.handleEvent({
          type: 'skill:completed',
          operationId: run.id,
          detail: `Paused for dependency approval (${dep.name})`,
        });
        return run;
      }
      if (!NPM_PKG_REGEX.test(dep.name)) {
        throw new Error(`Invalid package name rejected: ${dep.name}`);
      }
      const pkgSpec = `${dep.name}@${dep.version && /^[a-zA-Z0-9._-]+$/.test(dep.version) ? dep.version : 'latest'}`;
      await execFileAsync(
        'npm',
        ['install', '--no-audit', '--no-fund', '--save', pkgSpec],
        { cwd: rootDir, timeout: 60000 },
      );
      const installedDir = path.join(rootDir, 'node_modules', ...dep.name.split('/'));
      if (!fs.existsSync(installedDir)) {
        throw new Error(`Dependency ${dep.name} did not appear in node_modules after install.`);
      }
      dep.status = 'installed';
      activeApprovedDeps.push(dep.name);
      depLogs.push(`${pkgSpec}: installed via npm and verified in node_modules`);
    }

    updateStage(
      run,
      6,
      'completed',
      activeApprovedDeps.length > 0
        ? `Verified dependencies ready: ${activeApprovedDeps.join(', ')}`
        : 'Zero external dependencies required; pure ES2022 runtime verified.',
      depLogs.length > 0 ? depLogs.join('\n') : 'Pure Node ES2022 built-ins only; no npm downloads executed.',
    );

    // STAGE 7: Generate skill files and code in staging directory
    updateStage(run, 7, 'running', `Generating skill files in skills-staging/${run.plan.slug}/...`);
    orbStateController.handleEvent({
      type: 'skill:generating',
      operationId: run.id,
      label: `Forging: ${run.plan.skillName}`,
      detail: 'Stage 7: Generating skill files & code',
    });
    const stagingDir = resolveInside(stagingRoot, run.plan.slug);
    run.stagingDir = `skills-staging/${run.plan.slug}`;

    let artifacts = await generateSkillArtifacts(ai, run.goal, run.plan, activeApprovedDeps);
    writeStagingBundle(stagingDir, run.plan, artifacts);
    run.artifacts = artifacts;

    updateStage(
      run,
      7,
      'completed',
      `Generated SKILL.md, index.mjs, skill.config.json, README.md, and tests.json in ${run.stagingDir}.`,
      [
        `Staging Directory: ${run.stagingDir}/`,
        `SKILL.md: ${artifacts.skillMd.length} chars`,
        `index.mjs: ${artifacts.code.length} chars`,
        `skill.config.json: ${artifacts.configJson.length} chars`,
        `README.md: ${artifacts.readmeMd.length} chars`,
        `tests.json: ${artifacts.tests.length} test case(s) (${artifacts.testsJson.length} chars)`,
        `Sample sandbox files seeded: ${artifacts.sampleFiles.length}`,
      ].join('\n'),
    );

    // STAGES 8 -> 9 -> 10 with STAGE 11 Self-Repair Loop (Maximum 10 failed attempts)
    const grantedPerms = run.plan.permissions.filter((p) => p.granted).map((p) => p.key);
    let passedAll = false;

    for (let attempt = 0; attempt <= run.maxRepairAttempts; attempt++) {
      // STAGE 8: Code inspection & security review
      updateStage(
        run,
        8,
        'running',
        attempt === 0
          ? 'Running syntax, permission, import, and security inspection...'
          : `Re-inspecting repaired code (after ${attempt} repair attempt${attempt > 1 ? 's' : ''})...`,
      );
      const secReview = runStaticSecurityInspection(artifacts, run.plan);
      run.securityChecks = secReview.checks;

      const secSummaryLines = secReview.checks
        .map((c) => `${c.passed ? '[PASS]' : '[FAIL]'} ${c.check}: ${c.detail}`)
        .join('\n');

      if (!secReview.passed) {
        const failedChecks = secReview.checks
          .filter((c) => !c.passed)
          .map((c) => `${c.check}: ${c.detail}`)
          .join('; ');
        updateStage(run, 8, 'failed', failedChecks, secSummaryLines);

        if (attempt >= run.maxRepairAttempts) {
          run.status = 'failed';
          run.error = `Stopped after ${run.maxRepairAttempts} failed repair attempts. Last failure at Stage 8: ${failedChecks}`;
          updateStage(
            run,
            11,
            'failed',
            `Exhausted ${run.maxRepairAttempts}/10 repair attempts.`,
            run.repairAttempts
              .map((r) => `Attempt #${r.attempt} (Stage ${r.stageFailed}): ${r.errorMessage} -> ${r.fixApplied}`)
              .join('\n'),
          );
          updateStage(run, 12, 'skipped', 'Activation blocked because verification failed.');
          orbStateController.handleEvent({
            type: 'skill:failed',
            operationId: run.id,
            error: run.error,
          });
          return run;
        }

        const repaired = await runSelfRepairAttempt(ai, run, {
          attempt: attempt + 1,
          stageFailed: 8,
          errorMessage: failedChecks,
          artifacts,
          plan: run.plan,
          approvedDeps: activeApprovedDeps,
        });
        artifacts = repaired;
        writeStagingBundle(stagingDir, run.plan, artifacts);
        run.artifacts = artifacts;
        continue;
      }

      updateStage(
        run,
        8,
        'completed',
        `All ${secReview.checks.length} security & code checks passed.`,
        secSummaryLines,
      );

      // STAGE 9: Integrate into AI skill registry (in staging)
      updateStage(run, 9, 'running', 'Integrating staged skill into registry & discovery engine...');
      orbStateController.handleEvent({
        type: 'skill:installing',
        operationId: run.id,
        label: `Forging: ${run.plan.skillName}`,
        detail: 'Stage 9: Integrating into skill registry',
      });
      const regCheck = verifyRegistryBundle(stagingDir);
      if (!regCheck.ok) {
        const errMsg = regCheck.error || 'Registry integration failed.';
        updateStage(run, 9, 'failed', errMsg, `Failed registry validation in ${run.stagingDir}: ${errMsg}`);

        if (attempt >= run.maxRepairAttempts) {
          run.status = 'failed';
          run.error = `Stopped after ${run.maxRepairAttempts} failed repair attempts. Last failure at Stage 9: ${errMsg}`;
          updateStage(
            run,
            11,
            'failed',
            `Exhausted ${run.maxRepairAttempts}/10 repair attempts.`,
            run.repairAttempts
              .map((r) => `Attempt #${r.attempt} (Stage ${r.stageFailed}): ${r.errorMessage} -> ${r.fixApplied}`)
              .join('\n'),
          );
          updateStage(run, 12, 'skipped', 'Activation blocked because integration failed.');
          orbStateController.handleEvent({
            type: 'skill:failed',
            operationId: run.id,
            error: run.error,
          });
          return run;
        }

        const repaired = await runSelfRepairAttempt(ai, run, {
          attempt: attempt + 1,
          stageFailed: 9,
          errorMessage: errMsg,
          artifacts,
          plan: run.plan,
          approvedDeps: activeApprovedDeps,
        });
        artifacts = repaired;
        writeStagingBundle(stagingDir, run.plan, artifacts);
        run.artifacts = artifacts;
        continue;
      }
      updateStage(
        run,
        9,
        'completed',
        `Discovered SKILL.md, parameters schema, and module for "${regCheck.skillName}" in staging.`,
        [
          `Verified bundle directory: ${run.stagingDir}/`,
          `SKILL.md frontmatter: valid`,
          `skill.config.json schema: valid`,
          `tests.json suite: valid (${artifacts.tests.length} test(s))`,
          `Parameters schema: ${artifacts.parametersJson}`,
        ].join('\n'),
      );

      // STAGE 10: Run skill inside isolated sandbox
      updateStage(
        run,
        10,
        'running',
        `Executing ${artifacts.tests.length} test(s) inside isolated sandbox workspace...`,
      );
      orbStateController.handleEvent({
        type: 'skill:testing',
        operationId: run.id,
        label: `Forging: ${run.plan.skillName}`,
        detail: `Stage 10: Sandbox testing (${artifacts.tests.length} tests)`,
      });
      const testResults: SandboxTestCaseResult[] = [];
      const testFailures: string[] = [];

      const testsToRun =
        artifacts.tests.length > 0
          ? artifacts.tests
          : [{ label: 'Default smoke test', inputJson: '{}', expectedContains: '' }];

      for (let ti = 0; ti < testsToRun.length; ti++) {
        const t = testsToRun[ti];
        const runWorkspace = resolveInside(
          sandboxRoot,
          `${run.id}_a${attempt}_t${ti}`,
          'workspace',
        );
        fs.rmSync(path.dirname(runWorkspace), { recursive: true, force: true });
        fs.mkdirSync(runWorkspace, { recursive: true });

        // Seed temporary sample files if sampleFiles provided & sandbox_fs granted
        if (grantedPerms.includes('sandbox_fs')) {
          for (const sf of artifacts.sampleFiles || []) {
            const safeFile = resolveInside(runWorkspace, sf.relativePath);
            fs.mkdirSync(path.dirname(safeFile), { recursive: true });
            fs.writeFileSync(safeFile, sf.content, 'utf8');
          }
        }

        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(t.inputJson || '{}') as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }

        const execRes = await executeSkillCodeInSandbox(artifacts.code, parsedArgs, {
          approvedDependencies: activeApprovedDeps,
          grantedPermissions: grantedPerms,
          workspaceDir: runWorkspace,
          timeoutMs: 1500,
        });

        let passed = execRes.ok;
        let failureDetail = execRes.error;
        if (execRes.ok && t.expectedContains) {
          const serialized = JSON.stringify(execRes.result ?? '');
          if (!serialized.toLowerCase().includes(t.expectedContains.toLowerCase())) {
            passed = false;
            failureDetail = `Expected output to contain "${t.expectedContains}", got: ${serialized.slice(0, 180)}`;
          }
        }

        testResults.push({
          label: t.label,
          passed,
          output: execRes.result,
          error: failureDetail,
          durationMs: execRes.durationMs,
          sandboxFilesAfter: execRes.sandboxFilesAfter,
        });

        if (!passed) {
          testFailures.push(`${t.label}: ${failureDetail || 'Failed'}`);
        }
      }

      run.sandboxResults = testResults;

      const sandboxDetails = testResults
        .map(
          (r) =>
            `${r.passed ? '[PASS]' : '[FAIL]'} ${r.label} (${r.durationMs}ms)${
              r.error ? ` — ${r.error}` : ''
            }`,
        )
        .join('\n');

      if (testFailures.length > 0) {
        updateStage(
          run,
          10,
          'failed',
          `${testResults.filter((r) => r.passed).length}/${testResults.length} passed: ${testFailures[0]}`,
          sandboxDetails,
        );

        if (attempt >= run.maxRepairAttempts) {
          run.status = 'failed';
          run.error = `Stopped automatically after ${run.maxRepairAttempts} failed self-repair attempts. Skill remains unactivated in staging. Final errors: ${testFailures.join(' | ')}`;
          updateStage(
            run,
            11,
            'failed',
            `Stopped after ${run.maxRepairAttempts}/${run.maxRepairAttempts} failed attempts.`,
            run.repairAttempts
              .map((r) => `Attempt #${r.attempt} (Stage ${r.stageFailed}): ${r.errorMessage} -> ${r.fixApplied}`)
              .join('\n'),
          );
          updateStage(run, 12, 'skipped', 'Activation blocked because sandbox tests did not pass.');
          orbStateController.handleEvent({
            type: 'skill:failed',
            operationId: run.id,
            error: run.error,
          });
          return run;
        }

        const repaired = await runSelfRepairAttempt(ai, run, {
          attempt: attempt + 1,
          stageFailed: 10,
          errorMessage: testFailures.join('\n'),
          artifacts,
          plan: run.plan,
          approvedDeps: activeApprovedDeps,
        });
        artifacts = repaired;
        writeStagingBundle(stagingDir, run.plan, artifacts);
        run.artifacts = artifacts;
        continue;
      }

      // All tests passed!
      updateStage(
        run,
        10,
        'completed',
        `All ${testResults.length}/${testResults.length} sandbox tests passed cleanly.`,
        sandboxDetails,
      );
      if (run.repairAttempts.length > 0) {
        run.repairAttempts[run.repairAttempts.length - 1].passedAfterFix = true;
        updateStage(
          run,
          11,
          'completed',
          `Self-repair succeeded after ${run.repairAttempts.length} attempt(s).`,
          run.repairAttempts
            .map(
              (r) =>
                `Attempt #${r.attempt} (Stage ${r.stageFailed}): ${r.rootCauseAnalysis} | Fix: ${r.fixApplied} | Verified: ${r.passedAfterFix ? 'Yes' : 'Retrying'}`,
            )
            .join('\n'),
        );
      } else {
        updateStage(
          run,
          11,
          'completed',
          'Passed on first run (0 repair attempts needed).',
          'All Stage 8 security checks, Stage 9 registry checks, and Stage 10 sandbox tests passed on initial generation.',
        );
      }
      passedAll = true;
      break;
    }

    if (!passedAll) {
      run.status = 'failed';
      run.error = `Exceeded ${run.maxRepairAttempts} self-repair attempts.`;
      orbStateController.handleEvent({
        type: 'skill:failed',
        operationId: run.id,
        error: run.error,
      });
      return run;
    }

    // STAGE 12: Final validation, activation (staging -> active), and completion report
    updateStage(run, 12, 'running', 'Promoting validated skill from staging to skills-active/...');
    orbStateController.handleEvent({
      type: 'skill:testing',
      operationId: run.id,
      label: `Activating: ${run.plan.skillName}`,
      detail: 'Stage 12: Final validation & promotion',
    });
    const activeDir = resolveInside(activeRoot, run.plan.slug);
    fs.rmSync(activeDir, { recursive: true, force: true });
    fs.cpSync(stagingDir, activeDir, { recursive: true });
    fs.rmSync(stagingDir, { recursive: true, force: true });

    const finalVerify = verifyRegistryBundle(activeDir);
    if (!finalVerify.ok) {
      throw new Error(`Final active directory check failed: ${finalVerify.error}`);
    }

    // Smoke test promoted active copy
    const firstTestInput = (() => {
      try {
        return JSON.parse(artifacts.tests[0]?.inputJson || '{}') as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    const smokeWorkspace = resolveInside(sandboxRoot, `${run.id}_final_smoke`, 'workspace');
    if (grantedPerms.includes('sandbox_fs')) {
      fs.mkdirSync(smokeWorkspace, { recursive: true });
      for (const sf of artifacts.sampleFiles || []) {
        const safeFile = resolveInside(smokeWorkspace, sf.relativePath);
        fs.mkdirSync(path.dirname(safeFile), { recursive: true });
        fs.writeFileSync(safeFile, sf.content, 'utf8');
      }
    }
    const smokeExec = await executeSkillCodeInSandbox(artifacts.code, firstTestInput, {
      approvedDependencies: activeApprovedDeps,
      grantedPermissions: grantedPerms,
      workspaceDir: smokeWorkspace,
      timeoutMs: 1500,
    });
    if (!smokeExec.ok) {
      throw new Error(`Final promoted smoke test failed: ${smokeExec.error}`);
    }

    run.activeDir = `skills-active/${run.plan.slug}`;
    const passedCount = run.sandboxResults.filter((r) => r.passed).length;
    const totalTests = run.sandboxResults.length;
    const repairSuffix =
      run.repairAttempts.length > 0 ? ` · Repaired in ${run.repairAttempts.length}/10` : '';
    const testReport = `Verified · ${passedCount}/${totalTests} sandbox tests${repairSuffix} · Active`;

    run.finalSkill = {
      name: run.plan.skillName.slice(0, 80),
      slug: run.plan.slug,
      description: artifacts.description.slice(0, 300),
      instruction: artifacts.instruction.slice(0, 2000),
      kind: 'executable',
      code: artifacts.code.slice(0, 8000),
      parametersJson: artifacts.parametersJson.slice(0, 3000),
      testReport: testReport.slice(0, 1000),
      passedCount,
      totalTests,
      activeDir: run.activeDir,
      approvedDependencies: activeApprovedDeps,
      grantedPermissions: grantedPerms,
    };

    run.completionReport = [
      `Skill "${run.plan.skillName}" validated and promoted to ${run.activeDir}/`,
      `Files created: SKILL.md, index.mjs, skill.config.json, README.md, tests.json`,
      `Dependencies: ${activeApprovedDeps.length > 0 ? activeApprovedDeps.join(', ') : 'Zero external deps (pure ES2022)'}`,
      `Permissions granted: ${grantedPerms.join(', ')}`,
      `Verification: ${passedCount}/${totalTests} isolated sandbox tests passed (${run.repairAttempts.length} self-repair cycles)`,
      `Promoted active smoke test: passed in ${smokeExec.durationMs}ms`,
      `Registry status: Discovered, active, and immediately callable in Chat & Live Voice.`,
    ].join('\n');

    updateStage(
      run,
      12,
      'completed',
      `Skill activated at ${run.activeDir}/ (${passedCount}/${totalTests} verified).`,
      run.completionReport,
    );
    run.status = 'completed';
    orbStateController.handleEvent({
      type: 'skill:completed',
      operationId: run.id,
      detail: `Activated ${run.plan.skillName}`,
    });
    return run;
  } catch (err) {
    run.status = 'failed';
    run.error = err instanceof Error ? err.message : 'Pipeline execution failed.';
    updateStage(run, run.currentStage, 'failed', run.error);
    orbStateController.handleEvent({
      type: 'skill:failed',
      operationId: run.id,
      error: run.error,
    });
    return run;
  }
}

async function generateSkillArtifacts(
  ai: GoogleGenAI | null,
  goal: string,
  plan: SkillImplementationPlan,
  approvedDeps: string[],
): Promise<GeneratedArtifacts> {
  const hasFs = plan.permissions.some((p) => p.key === 'sandbox_fs' && p.granted);
  const schema = {
    type: Type.OBJECT,
    properties: {
      description: { type: Type.STRING },
      instruction: { type: Type.STRING },
      skillMdBody: { type: Type.STRING },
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
      code: { type: Type.STRING },
      sampleFiles: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            relativePath: { type: Type.STRING },
            content: { type: Type.STRING },
          },
          required: ['relativePath', 'content'],
        },
      },
      tests: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            label: { type: Type.STRING },
            inputJson: { type: Type.STRING },
            expectedContains: { type: Type.STRING },
          },
          required: ['label', 'inputJson', 'expectedContains'],
        },
      },
    },
    required: [
      'description',
      'instruction',
      'skillMdBody',
      'parameters',
      'code',
      'sampleFiles',
      'tests',
    ],
  };

  const prompt = [
    'Generate Stage 7 implementation files for the approved skill plan.',
    `GOAL: ${goal}`,
    `PLAN SUMMARY: ${plan.summary}\nARCHITECTURE: ${plan.architecture}\nEXPECTED INPUTS: ${plan.expectedInputs}\nEXPECTED OUTPUTS: ${plan.expectedOutputs}`,
    `APPROVED DEPENDENCIES: ${approvedDeps.length > 0 ? approvedDeps.join(', ') : 'NONE (pure JS only)'}`,
    `SANDBOX_FS GRANTED: ${hasFs}`,
    '',
    'CRITICAL CODE RULES:',
    '- Write a SYNCHRONOUS `function run(args, ctx) { ... return result; }` in clean, concise ES2022 (do NOT use `async`/`await`).',
    '- Keep `code` compact and modular (under 4000 characters, around 35-90 lines) with zero redundant comments.',
    '- Keep `skillMdBody` concise (3-6 lines explaining usage & behavior).',
    '- NEVER use `require`, `import`, `fetch`, `process`, `eval`, or `new Function`.',
    approvedDeps.length > 0
      ? `- To use approved npm packages, ONLY call \`ctx.requirePkg("<name>")\` for packages in [${approvedDeps.join(', ')}].`
      : '- Do NOT call `ctx.requirePkg`.',
    hasFs
      ? [
          '- All `ctx.fs` methods are SYNCHRONOUS:',
          '  `ctx.fs.readdir(".")` returns string[] filenames (or pass `{ withFileTypes: true }` for Dirent-like objects with `name`, `isDirectory()`, `isFile()`).',
          '  Also available: `ctx.fs.stat(p)` (with `isFile()`, `isDirectory()`, `size`), `ctx.fs.mkdir(dir)`, `ctx.fs.readFile(p)`, `ctx.fs.writeFile(p, txt)`, `ctx.fs.rename(from, to)`, `ctx.fs.copyFile(from, to)`, `ctx.fs.exists(p)`, `ctx.fs.listTree()`, `ctx.fs.extname(p)`, `ctx.fs.basename(p, ext)`, `ctx.fs.join(a, b)`.',
          '- Provide 4-6 short `sampleFiles` (including duplicate filenames if organizing files) with short content strings so sandbox tests run against real temporary files.',
          '- When `ctx.fs` is undefined, handle gracefully with a clear JSON message.',
        ].join('\n')
      : '- `sampleFiles` should be an empty array `[]`. Do NOT reference `ctx.fs`.',
    '- Write 3 deterministic `tests` where `inputJson` is a JSON object string and `expectedContains` is an exact substring that WILL appear in `JSON.stringify(run(args, ctx))`.',
  ].join('\n');

  const res = await generateWithRetry(ai, {
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: { responseMimeType: 'application/json', responseSchema: schema },
  });

  const raw = safeParseAiJson<{
    description: string;
    instruction: string;
    skillMdBody: string;
    parameters: SkillParameterDef[];
    code: string;
    sampleFiles: SampleSandboxFile[];
    tests: SkillTestCase[];
  }>(res.text, {} as never);
  if (!raw.code) {
    throw new Error('AI code generator returned malformed Stage 7 artifacts.');
  }

  const parametersJson = JSON.stringify(buildParametersSchema(raw.parameters || []));
  const skillMd = `---\nname: ${plan.slug}\ndescription: ${raw.description || plan.summary}\n---\n\n# ${plan.skillName}\n\n${raw.skillMdBody || raw.instruction}\n`;
  const readmeMd = [
    `# ${plan.skillName}`,
    '',
    raw.description || plan.summary,
    '',
    '## Architecture',
    plan.architecture,
    '',
    '## Dependencies',
    approvedDeps.length > 0 ? approvedDeps.join(', ') : 'None (Pure ES2022)',
    '',
    '## Usage Directive',
    raw.instruction || `Invoke ${plan.skillName} when appropriate.`,
    '',
  ].join('\n');
  const configJson = JSON.stringify(
    {
      name: plan.skillName,
      slug: plan.slug,
      version: '1.0.0',
      description: raw.description || plan.summary,
      instruction: raw.instruction,
      approvedDependencies: approvedDeps,
      grantedPermissions: plan.permissions.filter((p) => p.granted).map((p) => p.key),
      parametersJson,
    },
    null,
    2,
  );

  return {
    description: (raw.description || plan.summary).slice(0, 300),
    instruction: (raw.instruction || `Invoke ${plan.skillName} when appropriate.`).slice(0, 2000),
    skillMd,
    code: raw.code || 'function run(args) { return { ok: true, args }; }',
    configJson,
    readmeMd,
    testsJson: JSON.stringify(raw.tests || [], null, 2),
    parametersJson: parametersJson.slice(0, 3000),
    sampleFiles: raw.sampleFiles || [],
    tests: (raw.tests || []).slice(0, 5),
  };
}

async function runSelfRepairAttempt(
  ai: GoogleGenAI | null,
  run: PipelineRun,
  ctx: {
    attempt: number;
    stageFailed: number;
    errorMessage: string;
    artifacts: GeneratedArtifacts;
    plan: SkillImplementationPlan;
    approvedDeps: string[];
  },
): Promise<GeneratedArtifacts> {
  updateStage(
    run,
    11,
    'running',
    `Self-repair attempt ${ctx.attempt}/${run.maxRepairAttempts}: diagnosing Stage ${ctx.stageFailed} failure...`,
    `Stage ${ctx.stageFailed} Failure:\n${ctx.errorMessage}`,
  );

  const hasFs = ctx.plan.permissions.some((p) => p.key === 'sandbox_fs' && p.granted);
  const repairSchema = {
    type: Type.OBJECT,
    properties: {
      rootCauseAnalysis: { type: Type.STRING },
      fixApplied: { type: Type.STRING },
      code: { type: Type.STRING },
      sampleFiles: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            relativePath: { type: Type.STRING },
            content: { type: Type.STRING },
          },
          required: ['relativePath', 'content'],
        },
      },
      tests: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            label: { type: Type.STRING },
            inputJson: { type: Type.STRING },
            expectedContains: { type: Type.STRING },
          },
          required: ['label', 'inputJson', 'expectedContains'],
        },
      },
    },
    required: ['rootCauseAnalysis', 'fixApplied', 'code', 'sampleFiles', 'tests'],
  };

  const prompt = [
    `STAGE 11 SELF-REPAIR (Attempt ${ctx.attempt} of max ${run.maxRepairAttempts})`,
    `Failed at Stage ${ctx.stageFailed}:`,
    ctx.errorMessage,
    '',
    `Goal: ${run.goal}`,
    `Approved deps: ${ctx.approvedDeps.join(', ') || 'NONE'}`,
    `SANDBOX_FS GRANTED: ${hasFs}`,
    `Current code:\n${ctx.artifacts.code}`,
    `Current tests:\n${ctx.artifacts.testsJson}`,
    '',
    'Analyze the exact root cause, fix `code` (keep it concise, under 4500 chars, with every brace closed) and `tests`/`sampleFiles` if assertions mismatched. Obey all sandbox rules (`function run(args, ctx)`, no raw require/import/eval/process).',
  ].join('\n');

  const res = await generateWithRetry(ai, {
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: { responseMimeType: 'application/json', responseSchema: repairSchema },
  });

  const fixed = safeParseAiJson<{
    rootCauseAnalysis: string;
    fixApplied: string;
    code: string;
    sampleFiles: SampleSandboxFile[];
    tests: SkillTestCase[];
  }>(res.text, {} as never);
  if (!fixed.code && !fixed.fixApplied) {
    throw new Error('AI self-repair returned malformed response.');
  }

  run.repairAttempts.push({
    attempt: ctx.attempt,
    stageFailed: ctx.stageFailed,
    errorMessage: ctx.errorMessage.slice(0, 400),
    rootCauseAnalysis: fixed.rootCauseAnalysis || 'Analyzed execution failure.',
    fixApplied: fixed.fixApplied || 'Regenerated skill implementation.',
    passedAfterFix: false,
    timestamp: new Date().toISOString(),
  });

  return {
    ...ctx.artifacts,
    code: fixed.code || ctx.artifacts.code,
    sampleFiles: fixed.sampleFiles?.length ? fixed.sampleFiles : ctx.artifacts.sampleFiles,
    tests: fixed.tests?.length ? fixed.tests.slice(0, 5) : ctx.artifacts.tests,
    testsJson: JSON.stringify(
      fixed.tests?.length ? fixed.tests.slice(0, 5) : ctx.artifacts.tests,
      null,
      2,
    ),
  };
}
