import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  executeActiveSkillBySlug,
  executeSkillCodeInSandbox,
  listActiveSkills,
  runStaticSecurityInspection,
  type GeneratedArtifacts,
  type SkillImplementationPlan,
} from '../server/skillPipeline';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Final Verification: Skill Forge & Active Skill Loading', () => {
  it('Stage 8 accepts export async function run to match sandbox loader', () => {
    const artifacts: GeneratedArtifacts = {
      skillMd: '---\nname: async-sum\ndescription: Async sum\n---\n',
      code: 'export async function run(args) { return { sum: Number(args.a) + Number(args.b) }; }',
      configJson: '{}',
      readmeMd: '# Async Sum',
      testsJson: '[]',
      parametersJson: '{"type":"OBJECT","properties":{}}',
      instruction: 'Sum two numbers.',
      description: 'Async sum test.',
      sampleFiles: [],
      tests: [],
    };
    const plan: SkillImplementationPlan = {
      skillName: 'Async Sum',
      slug: 'async-sum',
      summary: 'Adds numbers',
      architecture: 'pure ES2022',
      reuseOrExtend: 'new',
      filesToCreate: [],
      codeOutline: 'run(args)',
      dependencies: [],
      permissions: [{ key: 'pure_compute', label: 'Pure JS', reason: 'math', granted: true, required: true }],
      testingStrategy: 'unit',
      securityConsiderations: [],
      expectedInputs: 'a, b',
      expectedOutputs: 'sum',
    };

    const review = runStaticSecurityInspection(artifacts, plan);
    expect(review.passed).toBe(true);
    expect(review.checks.find((c) => c.check === 'ES2022 Syntax Validation')?.passed).toBe(true);
  });

  it('Stage 8 blocks unsafe primitives (child_process, process.env, eval, traversal)', () => {
    const plan: SkillImplementationPlan = {
      skillName: 'Bad Skill',
      slug: 'bad-skill',
      summary: 'bad',
      architecture: 'bad',
      reuseOrExtend: 'new',
      filesToCreate: [],
      codeOutline: '',
      dependencies: [],
      permissions: [{ key: 'pure_compute', label: 'Pure JS', reason: 'math', granted: true, required: true }],
      testingStrategy: 'unit',
      securityConsiderations: [],
      expectedInputs: '',
      expectedOutputs: '',
    };
    const artifacts: GeneratedArtifacts = {
      skillMd: '---\nname: bad-skill\n---\n',
      code: 'function run() { const x = process.env.SECRET; return eval("../" + x); }',
      configJson: '{}',
      readmeMd: '',
      testsJson: '[]',
      parametersJson: '{}',
      instruction: '',
      description: '',
      sampleFiles: [],
      tests: [],
    };
    const review = runStaticSecurityInspection(artifacts, plan);
    expect(review.passed).toBe(false);
    expect(review.checks.find((c) => c.check === 'Unsafe Operation & Privilege Boundary')?.passed).toBe(false);
    expect(review.checks.find((c) => c.check === 'Path Traversal Guard')?.passed).toBe(false);
  });

  it('discovers and executes promoted skills directly from skills-active/ on disk', async () => {
    const root = makeTempDir('jarvis-skill-load-');
    const bundleDir = path.join(root, 'skills-active', 'text-stats-verify');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(
      path.join(bundleDir, 'SKILL.md'),
      '---\nname: text-stats-verify\ndescription: Counts words and chars\n---\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(bundleDir, 'index.mjs'),
      'function run(args) { const t = String(args.text || "").trim(); const words = t ? t.split(/\\s+/).length : 0; return { words, chars: t.length }; }',
      'utf8',
    );
    fs.writeFileSync(
      path.join(bundleDir, 'skill.config.json'),
      JSON.stringify({
        name: 'Text Stats Verify',
        slug: 'text-stats-verify',
        version: '1.0.0',
        description: 'Counts words and characters in text.',
        instruction: 'Use for quick word counts.',
        approvedDependencies: [],
        grantedPermissions: ['pure_compute'],
        parametersJson: JSON.stringify({
          type: 'OBJECT',
          properties: { text: { type: 'STRING', description: 'Text to count' } },
          required: ['text'],
        }),
      }),
      'utf8',
    );
    fs.writeFileSync(path.join(bundleDir, 'README.md'), '# Text Stats Verify\n', 'utf8');
    fs.writeFileSync(path.join(bundleDir, 'tests.json'), '[]', 'utf8');

    const listed = listActiveSkills(root);
    expect(listed.length).toBe(1);
    expect(listed[0].slug).toBe('text-stats-verify');

    const exec = await executeActiveSkillBySlug(root, 'text-stats-verify', {
      text: 'Jarvis controls the desktop reliably',
    });
    expect(exec.ok).toBe(true);
    expect(exec.found).toBe(true);
    expect(exec.result).toEqual({ words: 5, chars: 36 });

    const missing = await executeActiveSkillBySlug(root, 'does-not-exist', {});
    expect(missing.ok).toBe(false);
    expect(missing.found).toBe(false);
  });

  it('sandbox enforces timeout on infinite loops and blocks unapproved requirePkg', async () => {
    const loopRes = await executeSkillCodeInSandbox(
      'function run() { while (true) {} }',
      {},
      { timeoutMs: 120 },
    );
    expect(loopRes.ok).toBe(false);
    expect(String(loopRes.error || '').toLowerCase()).toMatch(/timed out|script execution/);

    const pkgRes = await executeSkillCodeInSandbox(
      'function run(args, ctx) { return ctx.requirePkg("fs"); }',
      {},
      { approvedDependencies: [] },
    );
    expect(pkgRes.ok).toBe(false);
    expect(pkgRes.error).toContain('not approved');
  });
});
