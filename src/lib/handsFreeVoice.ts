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

function selectBestLocalVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const localEn = voices.filter((v) => v.localService && /^en/i.test(v.lang));
  if (localEn.length > 0) {
    const preferred = localEn.find((v) =>
      /mark|david|aria|guy|zira|samantha|natural|google us/i.test(v.name),
    );
    return preferred || localEn[0];
  }
  return voices.find((v) => /^en/i.test(v.lang)) || voices[0];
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

export function speakSystemCue(text: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const clean = text.trim();
  if (!clean) return;
  try {
    if (!cachedLocalVoice) {
      cachedLocalVoice = selectBestLocalVoice();
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    if (cachedLocalVoice) {
      utter.voice = cachedLocalVoice;
    }
    utter.rate = 1.08;
    utter.pitch = 1.0;
    utter.volume = 0.94;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore speech synthesis errors
  }
}

export function stopSystemSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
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
    if (!cachedLocalVoice) {
      cachedLocalVoice = selectBestLocalVoice();
    }
    window.speechSynthesis.cancel();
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
      const utter = new SpeechSynthesisUtterance(chunk);
      if (cachedLocalVoice) {
        utter.voice = cachedLocalVoice;
      }
      utter.rate = 1.08;
      utter.pitch = 1.0;
      utter.volume = 0.94;
      window.speechSynthesis.speak(utter);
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
