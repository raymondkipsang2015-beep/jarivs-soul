export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isWakeWordSupported(): boolean {
  return Boolean(getSpeechRecognitionCtor());
}

export function playWakeChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.09);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.18);
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 300);
  } catch {
    // ignore audio chime errors
  }
}

let cachedLocalVoice: SpeechSynthesisVoice | null = null;
let voicesHookAttached = false;
const activeUtterances = new Set<SpeechSynthesisUtterance>();

const FEMALE_VOICE_PATTERN =
  /\b(aria|jenny|zira|samantha|victoria|karen|moira|sonia|libby|emma|ava|maya|olivia|cora|michelle|natasha|susan|hazel|catherine|martha|serena|tessa|fiona|veena|allison|salli|joanna|kendra|kimberly|ivy|female|woman|google uk english female|google us english)\b/i;

const MALE_VOICE_PATTERN =
  /\b(david|mark|george|daniel|guy|james|richard|ryan|male|man|tom|alex|fred|oliver|eric|steffan|brian|christopher|andrew|roger|matthew|joey|justin|google uk english male)\b/i;

export function selectPreferredFemaleVoice(
  voices: SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  const enVoices = voices.filter((v) => /^en/i.test(v.lang));
  const pool = enVoices.length > 0 ? enVoices : voices;

  // 1. Prefer high-quality female English voice (local or natural).
  const femaleNaturalLocal = pool.find(
    (v) =>
      v.localService &&
      FEMALE_VOICE_PATTERN.test(v.name) &&
      !MALE_VOICE_PATTERN.test(v.name) &&
      /natural|aria|jenny|sonia|ava|emma|samantha|zira/i.test(v.name),
  );
  if (femaleNaturalLocal) return femaleNaturalLocal;

  // 2. Any female English voice matching known female names (prefer non-male).
  const femaleAny = pool.find(
    (v) => FEMALE_VOICE_PATTERN.test(v.name) && !MALE_VOICE_PATTERN.test(v.name),
  );
  if (femaleAny) return femaleAny;

  // 3. Any local English voice that is not explicitly male.
  const neutralLocal = pool.find((v) => v.localService && !MALE_VOICE_PATTERN.test(v.name));
  if (neutralLocal) return neutralLocal;

  // 4. Any non-male English voice.
  const neutralAny = pool.find((v) => !MALE_VOICE_PATTERN.test(v.name));
  if (neutralAny) return neutralAny;

  return pool[0];
}

function selectBestLocalVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  return selectPreferredFemaleVoice(window.speechSynthesis.getVoices());
}

export function warmUpSpeechVoices(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    cachedLocalVoice = selectBestLocalVoice();
    if (!voicesHookAttached) {
      voicesHookAttached = true;
      window.speechSynthesis.onvoiceschanged = () => {
        cachedLocalVoice = selectBestLocalVoice();
      };
    }
  } catch {
    // ignore speech warm-up errors
  }
}

function queueUtterance(cleanText: string): void {
  const utter = new SpeechSynthesisUtterance(cleanText);
  if (cachedLocalVoice) {
    utter.voice = cachedLocalVoice;
    utter.lang = cachedLocalVoice.lang || 'en-US';
  } else {
    utter.lang = 'en-US';
  }
  utter.rate = 1.03;
  utter.pitch = 1.04;
  utter.volume = 0.96;
  activeUtterances.add(utter);
  utter.onend = () => {
    activeUtterances.delete(utter);
  };
  utter.onerror = () => {
    activeUtterances.delete(utter);
  };
  window.speechSynthesis.speak(utter);
}

export function speakSystemCue(text: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const clean = text.trim();
  if (!clean) return;
  try {
    cachedLocalVoice = selectBestLocalVoice() || cachedLocalVoice;
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
    window.speechSynthesis.cancel();
    activeUtterances.clear();
    queueUtterance(clean);
  } catch {
    // ignore speech synthesis errors
  }
}

export function stopSystemSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    activeUtterances.clear();
    window.speechSynthesis.cancel();
  } catch {
    // ignore cancellation errors
  }
}

export function speakDocumentChunks(text: string, maxChunkChars = 220): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return;
  try {
    cachedLocalVoice = selectBestLocalVoice() || cachedLocalVoice;
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
    window.speechSynthesis.cancel();
    activeUtterances.clear();
    const sentences = normalized.match(/[^.!?]+[.!?]*/g) || [normalized];
    let buffer = '';
    const chunks: string[] = [];
    for (const s of sentences) {
      const piece = s.trim();
      if (!piece) continue;
      if ((buffer + ' ' + piece).trim().length <= maxChunkChars) {
        buffer = (buffer + ' ' + piece).trim();
      } else {
        if (buffer) chunks.push(buffer);
        buffer = piece.slice(0, maxChunkChars);
      }
    }
    if (buffer) chunks.push(buffer);
    for (const chunk of chunks.slice(0, 20)) {
      queueUtterance(chunk);
    }
  } catch {
    // ignore speech errors
  }
}

export interface StandbyListenerHandle {
  stop: () => void;
}

const BACKOFF_STEPS_MS = [350, 800, 1800, 3500];

export function startStandbySpeechListener(options: {
  onTranscript: (text: string, isFinal: boolean) => void;
  onError?: (errorCode: string) => void;
  onStatus?: (status: 'armed' | 'paused' | 'error' | 'stopped', detail?: string) => void;
}): StandbyListenerHandle | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return null;

  let active = true;
  let restartTimer: number | null = null;
  let recognition: SpeechRecognitionLike | null = null;
  let failureCount = 0;

  const scheduleRestart = (immediate = false) => {
    if (!active || restartTimer !== null) return;
    const delayMs = immediate
      ? 350
      : BACKOFF_STEPS_MS[Math.min(failureCount, BACKOFF_STEPS_MS.length - 1)];
    restartTimer = window.setTimeout(() => {
      restartTimer = null;
      if (active) startOnce();
    }, delayMs);
  };

  const startOnce = () => {
    if (!active) return;
    try {
      const rec = new Ctor() as SpeechRecognitionLike & { onstart?: (() => void) | null };
      recognition = rec;
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';

      rec.onstart = () => {
        failureCount = 0;
        if (active) options.onStatus?.('armed');
      };

      rec.onresult = (event) => {
        if (!active) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result?.[0]?.transcript?.trim();
          if (text) {
            options.onTranscript(text, Boolean(result.isFinal));
          }
        }
      };

      rec.onerror = (event) => {
        const code = event?.error || 'unknown';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          active = false;
          options.onStatus?.('error', code);
          options.onError?.(code);
          return;
        }
        if (code !== 'no-speech' && code !== 'aborted') {
          failureCount += 1;
          options.onStatus?.('paused', code);
          options.onError?.(code);
        }
      };

      rec.onend = () => {
        recognition = null;
        if (active) scheduleRestart(failureCount === 0);
      };

      rec.start();
    } catch (err) {
      failureCount += 1;
      options.onStatus?.('paused', err instanceof Error ? err.message : 'audio_restart');
      scheduleRestart(false);
    }
  };

  startOnce();

  return {
    stop: () => {
      active = false;
      options.onStatus?.('stopped');
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        try {
          recognition.abort();
        } catch {
          // ignore abort errors
        }
        recognition = null;
      }
    },
  };
}
