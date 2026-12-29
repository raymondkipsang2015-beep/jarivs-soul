import { GoogleGenAI } from '@google/genai';

export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'nvidia'
  | 'openrouter'
  | 'huggingface'
  | 'opper'
  | 'openai';

export const ALL_PROVIDER_IDS: readonly ProviderId[] = [
  'gemini',
  'groq',
  'nvidia',
  'openrouter',
  'huggingface',
  'opper',
  'openai',
] as const;

export interface ProviderConfigMeta {
  id: ProviderId;
  label: string;
  endpointUrl: string;
  defaultModel: string;
  visionModel?: string;
  supportsTools: boolean;
  supportsVision: boolean;
}

const PROVIDER_META: Record<ProviderId, ProviderConfigMeta> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    endpointUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-4-hydrogen',
    visionModel: 'gemini-4-hydrogen',
    supportsTools: true,
    supportsVision: true,
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'llama-3.3-70b-versatile',
    visionModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
    supportsTools: true,
    supportsVision: true,
  },
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    endpointUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    visionModel: 'meta/llama-3.2-11b-vision-instruct',
    supportsTools: true,
    supportsVision: true,
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    visionModel: 'google/gemini-2.0-flash-exp:free',
    supportsTools: true,
    supportsVision: true,
  },
  huggingface: {
    id: 'huggingface',
    label: 'Hugging Face',
    endpointUrl: 'https://router.huggingface.co/v1/chat/completions',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    visionModel: 'Qwen/Qwen2.5-VL-7B-Instruct',
    supportsTools: true,
    supportsVision: true,
  },
  opper: {
    id: 'opper',
    label: 'Opper AI',
    endpointUrl: 'https://api.opper.ai/v3/compat/chat/completions',
    defaultModel: 'openai/gpt-4o-mini',
    visionModel: 'openai/gpt-4o-mini',
    supportsTools: true,
    supportsVision: true,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    endpointUrl: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    visionModel: 'gpt-4o-mini',
    supportsTools: true,
    supportsVision: true,
  },
};

export interface ProviderRuntimeState {
  id: ProviderId;
  label: string;
  configured: boolean;
  status: 'ready' | 'cooldown' | 'unconfigured';
  model: string;
  cooldownUntil: number | null;
  cooldownSecondsRemaining: number;
  lastError?: string;
  lastSuccessAt?: string;
  totalCalls: number;
  totalFailures: number;
  lastLatencyMs?: number;
}

export interface ProviderFallbackAttempt {
  provider: ProviderId;
  model: string;
  reason: string;
  kind: 'quota' | 'rate_limit' | 'auth' | 'unavailable' | 'model_error' | 'fatal';
}

export interface UnifiedFunctionCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export type TaskComplexity = 'light' | 'standard' | 'reasoning' | 'coding';

export interface UnifiedGenerateRequest {
  model?: string;
  taskComplexity?: TaskComplexity;
  contents: unknown;
  config?: {
    systemInstruction?: string;
    responseMimeType?: string;
    responseSchema?: unknown;
    tools?: unknown[];
    toolConfig?: unknown;
  };
  preferredOrder?: ProviderId[];
  allowFallback?: boolean;
  timeoutMs?: number;
}

export interface UnifiedGenerateResponse {
  text: string;
  functionCalls: UnifiedFunctionCall[];
  candidates?: Array<{
    content?: unknown;
    groundingMetadata?: {
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
    };
  }>;
  providerMeta: {
    provider: ProviderId;
    label: string;
    model: string;
    latencyMs: number;
    fallbackFrom: ProviderFallbackAttempt[];
  };
}

let activeProviderOrder: ProviderId[] = parseInitialOrder();
let lastUsedProvider: { provider: ProviderId; label: string; model: string; at: string; fallbackCount: number } | null = null;

const runtimeMetrics = new Map<
  ProviderId,
  {
    cooldownUntil: number | null;
    lastError?: string;
    lastSuccessAt?: string;
    totalCalls: number;
    totalFailures: number;
    lastLatencyMs?: number;
  }
>();

for (const id of ALL_PROVIDER_IDS) {
  runtimeMetrics.set(id, {
    cooldownUntil: null,
    totalCalls: 0,
    totalFailures: 0,
  });
}

function parseInitialOrder(): ProviderId[] {
  const raw = process.env.AI_PROVIDER_ORDER;
  if (raw && raw.trim()) {
    const parsed = raw
      .split(',')
      .map((s) => s.trim().toLowerCase() as ProviderId)
      .filter((s) => ALL_PROVIDER_IDS.includes(s));
    if (parsed.length > 0) {
      const rest = ALL_PROVIDER_IDS.filter((p) => !parsed.includes(p));
      return [...parsed, ...rest];
    }
  }
  return [...ALL_PROVIDER_IDS];
}

export function getProviderApiKey(id: ProviderId): string {
  switch (id) {
    case 'gemini':
      return (process.env.GEMINI_API_KEY || '').trim();
    case 'groq':
      return (process.env.GROQ_API_KEY || '').trim();
    case 'nvidia':
      return (process.env.NVIDIA_API_KEY || '').trim();
    case 'openrouter':
      return (process.env.OPENROUTER_API_KEY || '').trim();
    case 'huggingface':
      return (process.env.HUGGINGFACE_API_KEY || process.env.HF_TOKEN || '').trim();
    case 'opper':
      return (process.env.OPPER_API_KEY || '').trim();
    case 'openai':
      return (process.env.OPENAI_API_KEY || '').trim();
  }
}

export function classifyTaskComplexity(text: string): TaskComplexity {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return 'light';
  if (
    /\b(refactor|debug|architect|compile|typescript|stack trace|unit test|vitest|bug|codebase|patch|implement|function|class|module|sql|regex|api route|algorithm|fix the error)\b/.test(
      s,
    )
  ) {
    return 'coding';
  }
  if (
    s.length > 320 ||
    /\b(compare|analyze|plan|strategy|multi-step|research|evaluate|diagnose|explain why|step by step|pros and cons|tradeoff)\b/.test(
      s,
    )
  ) {
    return 'reasoning';
  }
  const isMultiStep = /\b(and|then|after|before|while|also)\b/.test(s);
  if (
    !isMultiStep &&
    s.length <= 65 &&
    /^(hi|hello|hey|status|time|date|open |launch |close |pause|resume|stop|briefing|ping|thanks|ok|yes|no)\b/.test(
      s,
    )
  ) {
    return 'light';
  }
  return 'standard';
}

export function selectGeminiModelForComplexity(
  complexity: TaskComplexity | undefined,
  requestedModel?: string,
): string {
  const defaultModel = 'gemini-4-hydrogen';
  if (requestedModel && requestedModel !== defaultModel) {
    return requestedModel;
  }
  switch (complexity) {
    case 'light':
      return 'gemini-3.1-flash-lite';
    case 'reasoning':
    case 'coding':
    case 'standard':
    default:
      return requestedModel || defaultModel;
  }
}

export function getProviderModel(id: ProviderId, hasImages = false, requestedGeminiModel?: string): string {
  const meta = PROVIDER_META[id];
  switch (id) {
    case 'gemini':
      return requestedGeminiModel || meta.defaultModel;
    case 'groq':
      return hasImages
        ? (process.env.GROQ_VISION_MODEL || meta.visionModel || meta.defaultModel).trim()
        : (process.env.GROQ_MODEL || meta.defaultModel).trim();
    case 'nvidia':
      return hasImages
        ? (process.env.NVIDIA_VISION_MODEL || meta.visionModel || meta.defaultModel).trim()
        : (process.env.NVIDIA_MODEL || meta.defaultModel).trim();
    case 'openrouter':
      return hasImages
        ? (process.env.OPENROUTER_VISION_MODEL || meta.visionModel || meta.defaultModel).trim()
        : (process.env.OPENROUTER_MODEL || meta.defaultModel).trim();
    case 'huggingface':
      return hasImages
        ? (process.env.HUGGINGFACE_VISION_MODEL || meta.visionModel || meta.defaultModel).trim()
        : (process.env.HUGGINGFACE_MODEL || meta.defaultModel).trim();
    case 'opper':
      return (process.env.OPPER_MODEL || meta.defaultModel).trim();
    case 'openai':
      return (process.env.OPENAI_MODEL || meta.defaultModel).trim();
  }
}

export function hasAnyAiProviderConfigured(): boolean {
  return ALL_PROVIDER_IDS.some((id) => Boolean(getProviderApiKey(id)));
}

export function getProviderOrder(): ProviderId[] {
  return [...activeProviderOrder];
}

export function setProviderOrder(order: ProviderId[]): ProviderId[] {
  const unique: ProviderId[] = [];
  for (const item of order) {
    if (ALL_PROVIDER_IDS.includes(item) && !unique.includes(item)) {
      unique.push(item);
    }
  }
  for (const id of ALL_PROVIDER_IDS) {
    if (!unique.includes(id)) unique.push(id);
  }
  activeProviderOrder = unique;
  return [...activeProviderOrder];
}

export function resetProviderCooldowns(): void {
  for (const id of ALL_PROVIDER_IDS) {
    const m = runtimeMetrics.get(id);
    if (m) {
      m.cooldownUntil = null;
      m.lastError = undefined;
    }
  }
}

export function sanitizeErrorMessage(msg: string): string {
  return (msg || 'Provider call failed')
    .replace(/(AIza[0-9A-Za-z_-]{16,}|gsk_[0-9A-Za-z_-]{16,}|nvapi-[0-9A-Za-z_-]{16,}|sk-or-[0-9A-Za-z_-]{16,}|hf_[0-9A-Za-z]{16,}|op-[0-9A-Za-z_-]{12,}|sk-[0-9A-Za-z_-]{16,}|Bearer\s+[0-9A-Za-z._-]{12,})/gi, '[REDACTED_KEY]')
    .slice(0, 260);
}

export function classifyProviderError(
  statusCode: number | undefined,
  message: string,
  retryAfterHeader?: string | null,
): {
  retryableFallback: boolean;
  cooldownMs: number;
  kind: ProviderFallbackAttempt['kind'];
} {
  const lower = (message || '').toLowerCase();
  const parsedRetryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  const headerMs =
    Number.isFinite(parsedRetryAfterSec) && parsedRetryAfterSec > 0
      ? Math.min(300_000, Math.round(parsedRetryAfterSec * 1000))
      : 0;

  const isQuota =
    lower.includes('resource_exhausted') ||
    lower.includes('insufficient_quota') ||
    lower.includes('quota') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('credits') ||
    lower.includes('billing') ||
    lower.includes('balance') ||
    statusCode === 402;

  if (isQuota) {
    return {
      retryableFallback: true,
      cooldownMs: Math.max(headerMs, 120_000),
      kind: 'quota',
    };
  }

  if (
    statusCode === 429 ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('rate_limit') ||
    lower.includes('too many requests')
  ) {
    return {
      retryableFallback: true,
      cooldownMs: Math.max(headerMs, 60_000),
      kind: 'rate_limit',
    };
  }

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden')
  ) {
    return {
      retryableFallback: true,
      cooldownMs: 300_000,
      kind: 'auth',
    };
  }

  if (
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    statusCode === 504 ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('high demand') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset')
  ) {
    return {
      retryableFallback: true,
      cooldownMs: 30_000,
      kind: 'unavailable',
    };
  }

  if (
    statusCode === 404 ||
    (statusCode === 400 && (lower.includes('model') || lower.includes('unsupported') || lower.includes('not found')))
  ) {
    return {
      retryableFallback: true,
      cooldownMs: 20_000,
      kind: 'model_error',
    };
  }

  return {
    retryableFallback: true,
    cooldownMs: 15_000,
    kind: 'fatal',
  };
}

export function getProviderRouterSnapshot(): {
  order: ProviderId[];
  anyConfigured: boolean;
  lastUsed: typeof lastUsedProvider;
  providers: ProviderRuntimeState[];
} {
  const now = Date.now();
  const providers: ProviderRuntimeState[] = activeProviderOrder.map((id) => {
    const m = runtimeMetrics.get(id)!;
    const configured = Boolean(getProviderApiKey(id));
    const cooldownActive = Boolean(m.cooldownUntil && m.cooldownUntil > now);
    if (!cooldownActive && m.cooldownUntil && m.cooldownUntil <= now) {
      m.cooldownUntil = null;
    }
    return {
      id,
      label: PROVIDER_META[id].label,
      configured,
      status: !configured ? 'unconfigured' : cooldownActive ? 'cooldown' : 'ready',
      model: getProviderModel(id, false),
      cooldownUntil: cooldownActive ? m.cooldownUntil : null,
      cooldownSecondsRemaining: cooldownActive
        ? Math.max(1, Math.ceil(((m.cooldownUntil || now) - now) / 1000))
        : 0,
      lastError: m.lastError,
      lastSuccessAt: m.lastSuccessAt,
      totalCalls: m.totalCalls,
      totalFailures: m.totalFailures,
      lastLatencyMs: m.lastLatencyMs,
    };
  });

  return {
    order: [...activeProviderOrder],
    anyConfigured: providers.some((p) => p.configured),
    lastUsed: lastUsedProvider,
    providers,
  };
}

export function normalizeSchemaForOpenAI(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(normalizeSchemaForOpenAI);
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      const props: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] = normalizeSchemaForOpenAI(pv);
      }
      out[k] = props;
    } else if (k === 'items') {
      out[k] = normalizeSchemaForOpenAI(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

interface ExtractedOpenAIContent {
  messages: Array<Record<string, unknown>>;
  hasImages: boolean;
}

function extractMessagesForOpenAI(
  contents: unknown,
  systemInstruction?: string,
  responseMimeType?: string,
  responseSchema?: unknown,
): ExtractedOpenAIContent {
  const messages: Array<Record<string, unknown>> = [];
  let hasImages = false;

  const schemaAppendix =
    responseMimeType === 'application/json'
      ? [
          'IMPORTANT OUTPUT FORMAT:',
          'Respond with ONLY valid JSON (no markdown code fences, no extra prose).',
          responseSchema
            ? `Match this JSON schema strictly:\n${JSON.stringify(normalizeSchemaForOpenAI(responseSchema))}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

  const fullSystem = [systemInstruction?.trim() || '', schemaAppendix]
    .filter(Boolean)
    .join('\n\n');
  if (fullSystem) {
    messages.push({ role: 'system', content: fullSystem });
  }

  const pushTurnParts = (role: 'user' | 'model', parts: Array<Record<string, unknown>>) => {
    const textChunks: string[] = [];
    const multimodalParts: Array<Record<string, unknown>> = [];
    const toolCalls: Array<Record<string, unknown>> = [];
    const toolResponses: Array<Record<string, unknown>> = [];

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || typeof part !== 'object') continue;

      if (typeof part.text === 'string' && part.text.trim()) {
        textChunks.push(part.text);
        multimodalParts.push({ type: 'text', text: part.text });
      } else if (part.inlineData && typeof part.inlineData === 'object') {
        const inl = part.inlineData as { mimeType?: string; data?: string };
        if (inl.data && inl.mimeType?.startsWith('image/')) {
          hasImages = true;
          multimodalParts.push({
            type: 'image_url',
            image_url: { url: `data:${inl.mimeType};base64,${inl.data}` },
          });
        }
      } else if (part.functionCall && typeof part.functionCall === 'object') {
        const fc = part.functionCall as { id?: string; name?: string; args?: Record<string, unknown> };
        const tcIndex = toolCalls.length;
        toolCalls.push({
          id: fc.id || `call_${messages.length}_${tcIndex}`,
          type: 'function',
          function: {
            name: fc.name || 'tool',
            arguments: JSON.stringify(fc.args || {}),
          },
        });
      } else if (part.functionResponse && typeof part.functionResponse === 'object') {
        const fr = part.functionResponse as { id?: string; name?: string; response?: unknown };
        const prevMsg = messages[messages.length - 1] as
          | { tool_calls?: Array<{ id?: string; function?: { name?: string } }> }
          | undefined;
        const trIndex = toolResponses.length;
        const matchedCall =
          prevMsg?.tool_calls?.[trIndex] ||
          prevMsg?.tool_calls?.find((tc) => tc.function?.name === fr.name);
        toolResponses.push({
          role: 'tool',
          tool_call_id: fr.id || matchedCall?.id || `call_${Math.max(0, messages.length - 1)}_${trIndex}`,
          name: fr.name || 'tool',
          content: JSON.stringify(fr.response ?? {}),
        });
      }
    }

    if (toolResponses.length > 0) {
      for (const tr of toolResponses) messages.push(tr);
      if (textChunks.length > 0) {
        messages.push({ role: 'user', content: textChunks.join('\n') });
      }
      return;
    }

    if (role === 'model') {
      const assistantMsg: Record<string, unknown> = {
        role: 'assistant',
        content: textChunks.length > 0 ? textChunks.join('\n') : null,
      };
      if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls;
      messages.push(assistantMsg);
      return;
    }

    if (multimodalParts.some((p) => p.type === 'image_url')) {
      messages.push({ role: 'user', content: multimodalParts });
    } else if (textChunks.length > 0) {
      messages.push({ role: 'user', content: textChunks.join('\n') });
    }
  };

  if (typeof contents === 'string') {
    messages.push({ role: 'user', content: contents });
  } else if (Array.isArray(contents)) {
    for (const item of contents) {
      if (typeof item === 'string') {
        messages.push({ role: 'user', content: item });
      } else if (item && typeof item === 'object') {
        const c = item as { role?: string; parts?: Array<Record<string, unknown>> };
        const role = c.role === 'model' ? 'model' : 'user';
        if (Array.isArray(c.parts)) {
          pushTurnParts(role, c.parts);
        }
      }
    }
  } else if (contents && typeof contents === 'object') {
    const obj = contents as { role?: string; parts?: Array<Record<string, unknown>> };
    if (Array.isArray(obj.parts)) {
      pushTurnParts(obj.role === 'model' ? 'model' : 'user', obj.parts);
    }
  }

  return { messages, hasImages };
}

function extractOpenAITools(geminiTools?: unknown[]): Array<Record<string, unknown>> {
  if (!Array.isArray(geminiTools)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const t of geminiTools) {
    if (!t || typeof t !== 'object') continue;
    const decls = (t as { functionDeclarations?: Array<Record<string, unknown>> }).functionDeclarations;
    if (!Array.isArray(decls)) continue;
    for (const d of decls) {
      if (!d?.name) continue;
      out.push({
        type: 'function',
        function: {
          name: String(d.name),
          description: String(d.description || ''),
          parameters: normalizeSchemaForOpenAI(d.parameters) || { type: 'object', properties: {} },
        },
      });
    }
  }
  return out;
}

export function stripMarkdownJsonFence(raw: string): string {
  const trimmed = (raw || '').trim();
  const exact = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (exact) return exact[1].trim();
  const inner = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (inner) return inner[1].trim();
  return trimmed;
}

export function safeParseAiJson<T>(rawText: string | null | undefined, fallback: T): T {
  const cleaned = stripMarkdownJsonFence(rawText || '');
  if (!cleaned) return fallback;
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt balanced JSON object/array extraction if model wrapped JSON in prose
    const firstObj = cleaned.indexOf('{');
    const firstArr = cleaned.indexOf('[');
    const startIdx =
      firstObj === -1
        ? firstArr
        : firstArr === -1
          ? firstObj
          : Math.min(firstObj, firstArr);
    if (startIdx >= 0) {
      const openChar = cleaned[startIdx];
      const closeChar = openChar === '{' ? '}' : ']';
      let depth = 0;
      let inStr = false;
      let escaped = false;
      for (let i = startIdx; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (inStr) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inStr = false;
          }
          continue;
        }
        if (ch === '"') {
          inStr = true;
        } else if (ch === openChar) {
          depth += 1;
        } else if (ch === closeChar) {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(cleaned.slice(startIdx, i + 1)) as T;
            } catch {
              break;
            }
          }
        }
      }
    }
    return fallback;
  }
}

async function callGeminiProvider(
  ai: GoogleGenAI | null,
  req: UnifiedGenerateRequest,
  timeoutMs: number,
): Promise<{
  text: string;
  functionCalls: UnifiedFunctionCall[];
  candidates?: UnifiedGenerateResponse['candidates'];
  modelUsed: string;
}> {
  const key = getProviderApiKey('gemini');
  if (!key) {
    throw Object.assign(new Error('401 GEMINI_API_KEY is not configured'), { statusCode: 401 });
  }
  const client = ai || new GoogleGenAI({ apiKey: key });
  const preferredModel = selectGeminiModelForComplexity(req.taskComplexity, req.model);
  const candidateModels =
    preferredModel === 'gemini-3.1-flash-lite'
      ? ['gemini-3.1-flash-lite', 'gemini-4-hydrogen']
      : [preferredModel, 'gemini-3.1-flash-lite'];

  let lastErr: unknown;
  for (let i = 0; i < candidateModels.length; i++) {
    const modelToUse = candidateModels[i];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const apiPromise = client.models.generateContent({
        model: modelToUse,
        contents: req.contents as Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'],
        config: req.config as Parameters<GoogleGenAI['models']['generateContent']>[0]['config'],
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error(`503 Gemini timeout after ${timeoutMs}ms`), { statusCode: 503 })),
          timeoutMs,
        );
      });
      const resp = await Promise.race([apiPromise, timeoutPromise]);
      if (timer) clearTimeout(timer);

      const fcs: UnifiedFunctionCall[] = (resp.functionCalls || []).map((fc) => ({
        id: fc.id,
        name: fc.name || '',
        args: (fc.args || {}) as Record<string, unknown>,
      }));

      return {
        text: resp.text || '',
        functionCalls: fcs,
        candidates: resp.candidates as UnifiedGenerateResponse['candidates'],
        modelUsed: modelToUse,
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      const errObj = err as { status?: number; statusCode?: number };
      const msg = err instanceof Error ? err.message : String(err);
      const cls = classifyProviderError(errObj.statusCode ?? errObj.status, msg);
      // If Gemini is out of quota or unauthorized, immediately yield to next provider rather than retrying same account quota
      if (cls.kind === 'quota' || cls.kind === 'auth') {
        throw err;
      }
      if (i === candidateModels.length - 1) throw err;
    }
  }
  throw lastErr;
}

async function callOpenAICompatProvider(
  providerId: Exclude<ProviderId, 'gemini'>,
  req: UnifiedGenerateRequest,
  timeoutMs: number,
): Promise<{
  text: string;
  functionCalls: UnifiedFunctionCall[];
  candidates: UnifiedGenerateResponse['candidates'];
  modelUsed: string;
}> {
  const apiKey = getProviderApiKey(providerId);
  if (!apiKey) {
    throw Object.assign(new Error(`401 ${providerId.toUpperCase()} API key is not configured`), {
      statusCode: 401,
    });
  }

  const meta = PROVIDER_META[providerId];
  const { messages, hasImages } = extractMessagesForOpenAI(
    req.contents,
    req.config?.systemInstruction,
    req.config?.responseMimeType,
    req.config?.responseSchema,
  );
  const model = getProviderModel(providerId, hasImages);
  const tools = extractOpenAITools(req.config?.tools);

  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: req.config?.responseMimeType === 'application/json' ? 0.2 : 0.6,
  };

  if (tools.length > 0 && meta.supportsTools) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }

  if (req.config?.responseMimeType === 'application/json' && tools.length === 0) {
    payload.response_format = { type: 'json_object' };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
    headers['X-Title'] = 'Jarvis-Soul';
  }

  const response = await fetch(meta.endpointUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const retryAfter = response.headers.get('retry-after');
  const rawBody = await response.text();
  if (!response.ok) {
    let errText = rawBody;
    try {
      const parsedErr = JSON.parse(rawBody) as { error?: { message?: string } | string; message?: string };
      if (typeof parsedErr.error === 'string') errText = parsedErr.error;
      else if (parsedErr.error?.message) errText = parsedErr.error.message;
      else if (parsedErr.message) errText = parsedErr.message;
    } catch {
      // keep rawBody snippet
    }
    const err = new Error(`${response.status} ${meta.label}: ${errText.slice(0, 300)}`) as Error & {
      statusCode?: number;
      retryAfter?: string | null;
    };
    err.statusCode = response.status;
    err.retryAfter = retryAfter;
    throw err;
  }

  let data: {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
  };
  try {
    data = JSON.parse(rawBody) as typeof data;
  } catch {
    throw Object.assign(
      new Error(`502 ${meta.label}: Upstream returned invalid JSON payload.`),
      { statusCode: 502 },
    );
  }

  const msg = data.choices?.[0]?.message;
  let text = '';
  if (typeof msg?.content === 'string') {
    text = msg.content;
  } else if (Array.isArray(msg?.content)) {
    text = msg.content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (req.config?.responseMimeType === 'application/json' && text) {
    text = stripMarkdownJsonFence(text);
  }

  const functionCalls: UnifiedFunctionCall[] = [];
  const geminiParts: Array<Record<string, unknown>> = [];
  if (text) geminiParts.push({ text });

  for (const tc of msg?.tool_calls || []) {
    const fnName = tc.function?.name;
    if (!fnName) continue;
    let parsedArgs: Record<string, unknown> = {};
    if (tc.function?.arguments) {
      try {
        parsedArgs = JSON.parse(tc.function.arguments) as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
    }
    functionCalls.push({
      id: tc.id,
      name: fnName,
      args: parsedArgs,
    });
    geminiParts.push({
      functionCall: {
        id: tc.id,
        name: fnName,
        args: parsedArgs,
      },
    });
  }

  return {
    text,
    functionCalls,
    candidates: [
      {
        content: {
          role: 'model',
          parts: geminiParts,
        },
      },
    ],
    modelUsed: model,
  };
}

export async function generateUnifiedContent(
  ai: GoogleGenAI | null,
  req: UnifiedGenerateRequest,
): Promise<UnifiedGenerateResponse> {
  const order = req.preferredOrder?.length ? req.preferredOrder : activeProviderOrder;
  const configuredOrder = order.filter((id) => Boolean(getProviderApiKey(id)));

  if (configuredOrder.length === 0) {
    throw new Error(
      'No AI provider keys configured. Add GEMINI_API_KEY, GROQ_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY, HUGGINGFACE_API_KEY, OPPER_API_KEY, or OPENAI_API_KEY in Secrets.',
    );
  }

  const now = Date.now();
  const readyProviders = configuredOrder.filter((id) => {
    const m = runtimeMetrics.get(id);
    return !m?.cooldownUntil || m.cooldownUntil <= now;
  });
  const coolingProviders = configuredOrder
    .filter((id) => !readyProviders.includes(id))
    .sort((a, b) => (runtimeMetrics.get(a)?.cooldownUntil || 0) - (runtimeMetrics.get(b)?.cooldownUntil || 0));

  const trySequence =
    req.allowFallback === false
      ? [configuredOrder[0]]
      : readyProviders.length > 0
        ? [...readyProviders, ...coolingProviders]
        : coolingProviders;

  const fallbackFrom: ProviderFallbackAttempt[] = [];
  const timeoutMs = Math.max(4000, Math.min(60_000, req.timeoutMs || 25_000));

  for (let idx = 0; idx < trySequence.length; idx++) {
    const providerId = trySequence[idx];
    const stats = runtimeMetrics.get(providerId)!;
    const t0 = Date.now();
    stats.totalCalls += 1;

    try {
      const res =
        providerId === 'gemini'
          ? await callGeminiProvider(ai, req, timeoutMs)
          : await callOpenAICompatProvider(providerId, req, timeoutMs);

      const latencyMs = Date.now() - t0;
      stats.cooldownUntil = null;
      stats.lastError = undefined;
      stats.lastSuccessAt = new Date().toISOString();
      stats.lastLatencyMs = latencyMs;

      lastUsedProvider = {
        provider: providerId,
        label: PROVIDER_META[providerId].label,
        model: res.modelUsed,
        at: stats.lastSuccessAt,
        fallbackCount: fallbackFrom.length,
      };

      return {
        text: res.text,
        functionCalls: res.functionCalls,
        candidates: res.candidates,
        providerMeta: {
          provider: providerId,
          label: PROVIDER_META[providerId].label,
          model: res.modelUsed,
          latencyMs,
          fallbackFrom,
        },
      };
    } catch (err) {
      stats.totalFailures += 1;
      const errObj = err as Error & { status?: number; statusCode?: number; retryAfter?: string | null };
      const rawMessage = err instanceof Error ? err.message : String(err);
      const cleanMessage = sanitizeErrorMessage(rawMessage);
      const cls = classifyProviderError(errObj.statusCode ?? errObj.status, rawMessage, errObj.retryAfter);

      stats.lastError = cleanMessage;
      stats.cooldownUntil = Date.now() + cls.cooldownMs;

      fallbackFrom.push({
        provider: providerId,
        model: getProviderModel(providerId, false, req.model),
        reason: cleanMessage,
        kind: cls.kind,
      });

      if (!cls.retryableFallback || idx === trySequence.length - 1) {
        break;
      }
    }
  }

  const summary = fallbackFrom
    .map((f) => `${PROVIDER_META[f.provider].label} (${f.kind}): ${f.reason}`)
    .join(' | ');
  const allQuota = fallbackFrom.every((f) => f.kind === 'quota' || f.kind === 'rate_limit');
  const err = new Error(
    allQuota
      ? `All configured AI providers reached quota or rate limits: ${summary}`
      : `All configured AI providers failed: ${summary}`,
  ) as Error & { statusCode?: number };
  err.statusCode = allQuota ? 429 : 502;
  throw err;
}
