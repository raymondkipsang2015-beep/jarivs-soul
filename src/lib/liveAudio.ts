export function resampleFloat32(
  input: Float32Array,
  fromSampleRate: number,
  toSampleRate: number,
): Float32Array {
  if (!input.length || !fromSampleRate || !toSampleRate || fromSampleRate === toSampleRate) {
    return input;
  }
  const ratio = fromSampleRate / toSampleRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcIdx - idx0;
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return out;
}

export function float32ToPcm16Base64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function pcm16Base64ToFloat32(base64: string): Float32Array {
  let binary = '';
  try {
    binary = atob(base64);
  } catch {
    return new Float32Array(0);
  }
  const len = binary.length;
  const count = len >> 1;
  if (count === 0) return new Float32Array(0);
  const bytes = new Uint8Array(count * 2);
  for (let i = 0; i < count * 2; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, count);
  const out = new Float32Array(count);
  const inv = 1 / 0x8000;
  for (let i = 0; i < count; i++) {
    out[i] = int16[i] * inv;
  }
  return out;
}

function base64ToUint8Array(base64: string): Uint8Array {
  let binary = '';
  try {
    binary = atob(base64);
  } catch {
    return new Uint8Array(0);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export class PcmAudioPlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private dataArray: Uint8Array<ArrayBuffer> | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private currentAudioEl: HTMLAudioElement | null = null;

  public ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext({ sampleRate: 24000, latencyHint: 'interactive' });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.dataArray = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.analyser.connect(this.ctx.destination);
      this.nextStartTime = this.ctx.currentTime;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public async ensureContextReady(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // caller handles autoplay fallback
      }
    }
    return ctx;
  }

  public prewarm(): void {
    try {
      this.ensureContext();
    } catch {
      // ignore if autoplay policy blocks before gesture
    }
  }

  public enqueuePcmChunk(base64: string): void {
    const ctx = this.ensureContext();
    const samples = pcm16Base64ToFloat32(base64);
    if (samples.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, samples.length, 24000);
    audioBuffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    if (this.analyser) {
      source.connect(this.analyser);
    } else {
      source.connect(ctx.destination);
    }

    const now = ctx.currentTime;
    // Schedule chunks strictly back-to-back; only reset on underrun or extreme (>20s) clock drift.
    if (this.nextStartTime < now || this.nextStartTime - now > 20) {
      this.nextStartTime = now + 0.015;
    }
    source.start(this.nextStartTime);
    this.nextStartTime += audioBuffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
    };
  }

  public interrupt(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    this.activeSources.clear();
    if (this.ctx) {
      this.nextStartTime = this.ctx.currentTime;
    }
    if (this.currentAudioEl) {
      this.currentAudioEl.pause();
      this.currentAudioEl = null;
    }
  }

  public async playWavBase64(base64: string, onEnd?: () => void): Promise<void> {
    this.interrupt();
    if (!base64 || !base64.trim()) {
      onEnd?.();
      return;
    }
    try {
      const ctx = await this.ensureContextReady();
      const bytes = base64ToUint8Array(base64);
      if (bytes.length === 0) {
        onEnd?.();
        return;
      }
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const decoded = await ctx.decodeAudioData(copy);
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      if (this.analyser) {
        source.connect(this.analyser);
      } else {
        source.connect(ctx.destination);
      }
      this.activeSources.add(source);
      source.onended = () => {
        this.activeSources.delete(source);
        onEnd?.();
      };
      this.nextStartTime = ctx.currentTime;
      source.start(0);
      return;
    } catch {
      // Fallback to HTMLAudioElement if WebAudio decoding is unsupported for a codec
      const audio = new Audio(`data:audio/wav;base64,${base64}`);
      this.currentAudioEl = audio;
      audio.onended = () => {
        this.currentAudioEl = null;
        onEnd?.();
      };
      audio.onerror = () => {
        this.currentAudioEl = null;
        onEnd?.();
      };
      await audio.play();
    }
  }

  public hasActiveAudio(): boolean {
    return (
      this.activeSources.size > 0 ||
      Boolean(this.currentAudioEl && !this.currentAudioEl.paused)
    );
  }

  public getOutputLevel(): number {
    if (!this.analyser || !this.dataArray || this.activeSources.size === 0) {
      return this.currentAudioEl && !this.currentAudioEl.paused ? 0.38 : 0;
    }
    this.analyser.getByteFrequencyData(this.dataArray);
    let sum = 0;
    for (let i = 0; i < this.dataArray.length; i++) {
      sum += this.dataArray[i];
    }
    return sum / (this.dataArray.length * 255);
  }

  public dispose(): void {
    this.interrupt();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
    }
    this.ctx = null;
  }
}
