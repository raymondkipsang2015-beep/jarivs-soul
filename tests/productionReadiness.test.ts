import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_PROVIDER_IDS,
  generateUnifiedContent,
  resetProviderCooldowns,
  safeParseAiJson,
  sanitizeErrorMessage,
  setProviderOrder,
} from '../server/aiProviderRouter';
import {
  apiNotFoundHandler,
  jsonSyntaxErrorHandler,
  securityHeadersMiddleware,
} from '../server/httpHardening';
import {
  executeSkillCodeInSandbox,
  runStaticSecurityInspection,
  type GeneratedArtifacts,
  type SkillImplementationPlan,
} from '../server/skillPipeline';
import {
  findBundledServerEntry,
  isLocalServerUrl,
  probeServerHealth,
} from '../electron/serverLauncher.mjs';

describe('Production Readiness Hardening Suite', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    resetProviderCooldowns();
    setProviderOrder([...ALL_PROVIDER_IDS]);
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('safely parses fenced, prose-wrapped, and malformed AI JSON without throwing', () => {
    expect(safeParseAiJson('```json\n{"status":"ok","count":2}\n```', { status: 'bad' })).toEqual({
      status: 'ok',
      count: 2,
    });

    expect(
      safeParseAiJson('Sure! Here is the plan:\n{"goal":"test","nested":{"a":true}}\nHope that helps!', {
        goal: 'fallback',
      }),
    ).toEqual({
      goal: 'test',
      nested: { a: true },
    });

    expect(safeParseAiJson('Model output: [1, 2, 3]', [])).toEqual([1, 2, 3]);
    expect(safeParseAiJson('Completely corrupt non-json prose', { fallback: true })).toEqual({
      fallback: true,
    });
  });

  it('redacts all 7 provider API keys and bearer tokens in sanitized error messages', () => {
    const raw =
      'Failed with AIzaSyTestKey1234567890123456, gsk_test123456789012345678, nvapi-abc12345678901234567, sk-or-v1-abc1234567890, hf_abc12345678901234, op-abc12345678901234, sk-proj-abc123456789012345678 and Bearer secretTokenValue999';
    const clean = sanitizeErrorMessage(raw);
    expect(clean).not.toContain('AIzaSyTestKey');
    expect(clean).not.toContain('gsk_test123456');
    expect(clean).not.toContain('nvapi-abc123');
    expect(clean).not.toContain('sk-or-v1-abc');
    expect(clean).not.toContain('hf_abc123');
    expect(clean).not.toContain('op-abc123');
    expect(clean).not.toContain('sk-proj-abc');
    expect(clean).not.toContain('secretTokenValue999');
    expect(clean).toContain('[REDACTED_KEY]');
  });

  it('fails over cleanly when an upstream OpenAI-compatible provider returns non-JSON 200 HTML', async () => {
    const prevGroq = process.env.GROQ_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    try {
      delete process.env.GEMINI_API_KEY;
      process.env.GROQ_API_KEY = 'gsk_testInvalidHtmlProxy1234567890';
      process.env.OPENAI_API_KEY = 'sk-testHealthyFallback1234567890123';

      const fetchMock = vi.spyOn(globalThis, 'fetch');
      fetchMock.mockResolvedValueOnce(
        new Response('<html><body>Bad Gateway Proxy</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      );
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Recovered after malformed HTML body.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const res = await generateUnifiedContent(null, { contents: 'Ping' });
      expect(res.text).toBe('Recovered after malformed HTML body.');
      expect(res.providerMeta.provider).toBe('openai');
      expect(res.providerMeta.fallbackFrom[0]?.provider).toBe('groq');
    } finally {
      if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prevGroq;
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  });

  it('blocks VM sandbox prototype-chain / host Function escape and enforces confined fs size caps', async () => {
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sbx-'));
    tempDirs.push(workspaceDir);

    const escapeViaArgs = await executeSkillCodeInSandbox(
      `function run(args, ctx) { return args.constructor.constructor('return process.env')(); }`,
      { sample: 1 },
      { workspaceDir, grantedPermissions: ['pure_compute'] },
    );
    expect(escapeViaArgs.ok).toBe(false);

    const escapeViaHostFn = await executeSkillCodeInSandbox(
      `function run(args, ctx) { return ctx.requirePkg.constructor('return process.env')(); }`,
      {},
      { workspaceDir, grantedPermissions: ['sandbox_fs'] },
    );
    expect(escapeViaHostFn.ok).toBe(false);

    const oversizeWrite = await executeSkillCodeInSandbox(
      `function run(args, ctx) { ctx.fs.writeFile('big.txt', 'a'.repeat(600 * 1024)); return 'ok'; }`,
      {},
      { workspaceDir, grantedPermissions: ['sandbox_fs'] },
    );
    expect(oversizeWrite.ok).toBe(false);
    expect(oversizeWrite.error).toContain('max 512 KB');

    const validRun = await executeSkillCodeInSandbox(
      `function run(args, ctx) { ctx.fs.writeFile('note.txt', args.msg); return ctx.fs.readFile('note.txt'); }`,
      { msg: 'hello sandbox' },
      { workspaceDir, grantedPermissions: ['sandbox_fs'] },
    );
    expect(validRun.ok).toBe(true);
    expect(validRun.result).toBe('hello sandbox');
  });

  it('static security inspection rejects prototype reflection, dynamic import, and globalThis access', () => {
    const plan = {
      skillName: 'UnsafeTest',
      slug: 'unsafe-test',
      summary: 'Test',
      architecture: 'Test',
      reuseOrExtend: 'None',
      filesToCreate: ['index.mjs'],
      codeOutline: 'run',
      dependencies: [],
      permissions: [{ key: 'pure_compute', label: 'Compute', reason: 'Math', granted: true, required: true }],
      testingStrategy: 'unit',
      securityConsiderations: [],
      expectedInputs: '{}',
      expectedOutputs: '{}',
    } as SkillImplementationPlan;

    const artifacts = {
      skillMd: '---\nname: UnsafeTest\n---\n',
      code: `function run(args) { return globalThis.constructor; }`,
      configJson: '{}',
      readmeMd: '# Test',
      testsJson: '[]',
      parametersJson: '{}',
      instruction: 'test',
      description: 'test',
      sampleFiles: [],
      tests: [],
    } as GeneratedArtifacts;

    const inspection = runStaticSecurityInspection(artifacts, plan);
    expect(inspection.passed).toBe(false);
    const unsafeCheck = inspection.checks.find((c) => c.check.includes('Unsafe Operation'));
    expect(unsafeCheck?.passed).toBe(false);
  });

  it('sets HTTP hardening headers without X-Frame-Options and handles malformed JSON / 413 / 404 API responses', () => {
    const headers: Record<string, string> = {};
    const mockRes = {
      setHeader: (k: string, v: string) => {
        headers[k.toLowerCase()] = v;
      },
      statusCode: 200,
      body: null as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        return this;
      },
    };

    let nextCalled = false;
    securityHeadersMiddleware({} as Request, mockRes as unknown as Response, () => {
      nextCalled = true;
    });
    expect(nextCalled).toBe(true);
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['x-frame-options']).toBeUndefined();

    const syntaxErr = Object.assign(new SyntaxError('Unexpected token'), { status: 400 });
    jsonSyntaxErrorHandler(syntaxErr, {} as Request, mockRes as unknown as Response, () => {});
    expect(mockRes.statusCode).toBe(400);
    expect(mockRes.body).toEqual({ error: 'Malformed JSON request body.' });

    jsonSyntaxErrorHandler({ type: 'entity.too.large', status: 413 }, {} as Request, mockRes as unknown as Response, () => {});
    expect(mockRes.statusCode).toBe(413);
    expect(mockRes.body).toEqual({ error: 'Request payload exceeds maximum allowed size.' });

    apiNotFoundHandler({} as Request, mockRes as unknown as Response);
    expect(mockRes.statusCode).toBe(404);
    expect(mockRes.body).toEqual({ error: 'API endpoint not found.' });
  });

  it('validates Electron serverLauncher helpers for local server detection and bundled entry discovery', async () => {
    expect(isLocalServerUrl('http://127.0.0.1:3000')).toBe(true);
    expect(isLocalServerUrl('http://localhost:3000')).toBe(true);
    expect(isLocalServerUrl('https://example.com')).toBe(false);
    expect(isLocalServerUrl('not-a-url')).toBe(false);

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-electron-root-'));
    tempDirs.push(tempRoot);
    expect(findBundledServerEntry(tempRoot)).toBeNull();

    fs.mkdirSync(path.join(tempRoot, 'dist-server'), { recursive: true });
    const entryPath = path.join(tempRoot, 'dist-server', 'server.mjs');
    fs.writeFileSync(entryPath, '// bundled', 'utf8');
    expect(findBundledServerEntry(tempRoot)).toBe(entryPath);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));
    expect(await probeServerHealth('http://127.0.0.1:3000', 500)).toBe(true);

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect(await probeServerHealth('http://127.0.0.1:3000', 500)).toBe(false);
  });
});
