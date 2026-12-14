import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import {
  ALL_PROVIDER_IDS,
  classifyProviderError,
  generateUnifiedContent,
  getProviderOrder,
  getProviderRouterSnapshot,
  normalizeSchemaForOpenAI,
  resetProviderCooldowns,
  setProviderOrder,
  stripMarkdownJsonFence,
} from '../server/aiProviderRouter';

const ENV_KEYS = [
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'NVIDIA_API_KEY',
  'OPENROUTER_API_KEY',
  'HUGGINGFACE_API_KEY',
  'HF_TOKEN',
  'OPPER_API_KEY',
  'OPENAI_API_KEY',
  'AI_PROVIDER_ORDER',
] as const;

describe('Multi-Provider AI Router & Quota Fallback Chain', () => {
  const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      originalEnv[k] = process.env[k];
    }
    resetProviderCooldowns();
    setProviderOrder([...ALL_PROVIDER_IDS]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (originalEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = originalEnv[k];
      }
    }
    resetProviderCooldowns();
    setProviderOrder([...ALL_PROVIDER_IDS]);
  });

  it('maintains default sequential fallback order and validates custom priority orders', () => {
    expect(getProviderOrder()).toEqual([
      'gemini',
      'groq',
      'nvidia',
      'openrouter',
      'huggingface',
      'opper',
      'openai',
    ]);

    const reordered = setProviderOrder(['groq', 'nvidia']);
    expect(reordered).toEqual([
      'groq',
      'nvidia',
      'gemini',
      'openrouter',
      'huggingface',
      'opper',
      'openai',
    ]);
  });

  it('normalizes Gemini uppercase Type schemas and strips markdown JSON fences cleanly', () => {
    const normalized = normalizeSchemaForOpenAI({
      type: 'OBJECT',
      properties: {
        items: {
          type: 'ARRAY',
          items: { type: 'STRING' },
        },
        count: { type: 'NUMBER' },
      },
      required: ['items'],
    }) as Record<string, unknown>;

    expect(normalized).toEqual({
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: { type: 'string' },
        },
        count: { type: 'number' },
      },
      required: ['items'],
    });

    expect(stripMarkdownJsonFence('```json\n{"ok":true}\n```')).toBe('{"ok":true}');
    expect(stripMarkdownJsonFence('Here is your JSON:\n```\n{"step":1}\n```')).toBe('{"step":1}');
  });

  it('classifies quota, rate-limit, auth, and outage errors accurately', () => {
    expect(classifyProviderError(429, 'RESOURCE_EXHAUSTED: You exceeded your current quota').kind).toBe('quota');
    expect(classifyProviderError(429, 'Rate limit reached on tokens per min').kind).toBe('rate_limit');
    expect(classifyProviderError(401, 'Invalid API key').kind).toBe('auth');
    expect(classifyProviderError(503, 'Service unavailable').kind).toBe('unavailable');
  });

  it('falls back immediately from Gemini quota exhaustion to Groq', async () => {
    process.env.GEMINI_API_KEY = 'AIzaTestFakeGeminiKey1234567890123456';
    process.env.GROQ_API_KEY = 'gsk_testFakeGroqKey1234567890123456';

    const mockAi = {
      models: {
        generateContent: vi.fn().mockRejectedValue(
          Object.assign(new Error('429 RESOURCE_EXHAUSTED: Gemini quota exceeded for today'), {
            status: 429,
          }),
        ),
      },
    } as unknown as GoogleGenAI;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Answered cleanly from Groq.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await generateUnifiedContent(mockAi, {
      contents: 'Hello Jarvis',
      config: { systemInstruction: 'Be concise.' },
    });

    expect(res.text).toBe('Answered cleanly from Groq.');
    expect(res.providerMeta.provider).toBe('groq');
    expect(res.providerMeta.label).toBe('Groq');
    expect(res.providerMeta.fallbackFrom).toHaveLength(1);
    expect(res.providerMeta.fallbackFrom[0]).toMatchObject({
      provider: 'gemini',
      kind: 'quota',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/chat/completions');
  });

  it('cascades through all 7 providers (Gemini -> Groq -> NVIDIA -> OpenRouter -> Hugging Face -> Opper -> OpenAI) when prior providers are out of quota', async () => {
    process.env.GEMINI_API_KEY = 'AIzaTestFakeGeminiKey1234567890123456';
    process.env.GROQ_API_KEY = 'gsk_testFakeGroqKey1234567890123456';
    process.env.NVIDIA_API_KEY = 'nvapi-testFakeNvidiaKey1234567890123456';
    process.env.OPENROUTER_API_KEY = 'sk-or-testFakeOpenRouterKey1234567890';
    process.env.HUGGINGFACE_API_KEY = 'hf_testFakeHuggingFaceToken1234567890';
    process.env.OPPER_API_KEY = 'op-testFakeOpperKey1234567890';
    process.env.OPENAI_API_KEY = 'sk-testFakeOpenAiKey1234567890123456';

    const mockAi = {
      models: {
        generateContent: vi.fn().mockRejectedValue(
          Object.assign(new Error('429 RESOURCE_EXHAUSTED quota'), { status: 429 }),
        ),
      },
    } as unknown as GoogleGenAI;

    const visitedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      visitedUrls.push(url);
      if (url.includes('api.openai.com')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Recovered on final OpenAI fallback.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ error: { message: 'insufficient_quota / rate limit reached' } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await generateUnifiedContent(mockAi, {
      contents: 'Run multi-provider cascade check',
    });

    expect(res.text).toBe('Recovered on final OpenAI fallback.');
    expect(res.providerMeta.provider).toBe('openai');
    expect(res.providerMeta.fallbackFrom.map((f) => f.provider)).toEqual([
      'gemini',
      'groq',
      'nvidia',
      'openrouter',
      'huggingface',
      'opper',
    ]);
    expect(visitedUrls).toEqual([
      'https://api.groq.com/openai/v1/chat/completions',
      'https://integrate.api.nvidia.com/v1/chat/completions',
      'https://openrouter.ai/api/v1/chat/completions',
      'https://router.huggingface.co/v1/chat/completions',
      'https://api.opper.ai/v3/compat/chat/completions',
      'https://api.openai.com/v1/chat/completions',
    ]);

    // Subsequent call skips cooling-down providers and goes straight to ready provider (OpenAI)
    const nextRes = await generateUnifiedContent(mockAi, {
      contents: 'Follow-up turn during cooldown',
    });
    expect(nextRes.providerMeta.provider).toBe('openai');
    expect(nextRes.providerMeta.fallbackFrom).toEqual([]);
  });

  it('translates OpenAI tool_calls and subsequent functionResponse turns cleanly and redacts leaked secrets in errors', async () => {
    delete process.env.GEMINI_API_KEY;
    process.env.GROQ_API_KEY = 'gsk_secretLeakExample123456789012345678';
    process.env.NVIDIA_API_KEY = 'nvapi-validBackupKey1234567890123456';

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    // 1. Groq leaks a key-like token in an error -> redacted + routed to NVIDIA with tool_call
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: 'Invalid Bearer gsk_secretLeakExample123456789012345678' } }),
        { status: 401 },
      ),
    );
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_nav_1',
                    type: 'function',
                    function: {
                      name: 'gui_launch_app',
                      arguments: JSON.stringify({ appName: 'Notepad' }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const step1 = await generateUnifiedContent(null, {
      contents: [{ role: 'user', parts: [{ text: 'Open Notepad' }] }],
      config: {
        tools: [
          {
            functionDeclarations: [
              {
                name: 'gui_launch_app',
                description: 'Launch app via GUI',
                parameters: {
                  type: 'OBJECT',
                  properties: { appName: { type: 'STRING' } },
                  required: ['appName'],
                },
              },
            ],
          },
        ],
      },
    });

    expect(step1.providerMeta.provider).toBe('nvidia');
    expect(step1.functionCalls).toEqual([
      { id: 'call_nav_1', name: 'gui_launch_app', args: { appName: 'Notepad' } },
    ]);

    const snap = getProviderRouterSnapshot();
    const groqState = snap.providers.find((p) => p.id === 'groq');
    expect(groqState?.status).toBe('cooldown');
    expect(groqState?.lastError).toContain('[REDACTED_KEY]');
    expect(groqState?.lastError).not.toContain('gsk_secretLeakExample');

    // 2. Second turn sends tool response back -> translated to role: "tool"
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'Notepad is now open.' } }] }),
        { status: 200 },
      ),
    );

    const step2 = await generateUnifiedContent(null, {
      contents: [
        { role: 'user', parts: [{ text: 'Open Notepad' }] },
        step1.candidates?.[0]?.content,
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'call_nav_1',
                name: 'gui_launch_app',
                response: { status: 'succeeded' },
              },
            },
          ],
        },
      ],
    });

    expect(step2.text).toBe('Notepad is now open.');
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[2][1]?.body));
    expect(sentBody.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'assistant',
          tool_calls: [
            expect.objectContaining({
              id: 'call_nav_1',
              function: { name: 'gui_launch_app', arguments: '{"appName":"Notepad"}' },
            }),
          ],
        }),
        expect.objectContaining({
          role: 'tool',
          tool_call_id: 'call_nav_1',
          name: 'gui_launch_app',
        }),
      ]),
    );
  });
});
