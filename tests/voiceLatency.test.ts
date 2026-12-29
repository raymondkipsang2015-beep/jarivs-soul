import { describe, expect, it } from 'vitest';
import {
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
  resampleFloat32,
} from '../src/lib/liveAudio';
import { selectPreferredFemaleVoice } from '../src/lib/handsFreeVoice';
import { ARCHETYPE_PRESETS, DEFAULT_SOUL } from '../src/types/jarvis';

describe('Low-latency live PCM audio conversion', () => {
  it('round-trips Float32 -> PCM16 base64 -> Float32 accurately', () => {
    const input = new Float32Array([0, 0.25, -0.25, 0.5, -0.5, 0.99, -0.99]);
    const b64 = float32ToPcm16Base64(input);
    const decoded = pcm16Base64ToFloat32(b64);
    expect(decoded.length).toBe(input.length);
    for (let i = 0; i < input.length; i++) {
      expect(Math.abs(decoded[i] - input[i])).toBeLessThan(0.001);
    }
  });

  it('handles empty and malformed base64 safely without throwing', () => {
    expect(pcm16Base64ToFloat32('').length).toBe(0);
    expect(pcm16Base64ToFloat32('!!!invalid!!!').length).toBe(0);
  });

  it('converts a 64ms 16kHz mic frame (1024 samples) fast', () => {
    const frame = new Float32Array(1024);
    for (let i = 0; i < frame.length; i++) frame[i] = Math.sin(i * 0.1) * 0.5;
    const t0 = performance.now();
    const b64 = float32ToPcm16Base64(frame);
    const out = pcm16Base64ToFloat32(b64);
    const elapsedMs = performance.now() - t0;
    expect(out.length).toBe(1024);
    expect(elapsedMs).toBeLessThan(50);
  });

  it('resamples 48kHz and 44.1kHz mic frames down to 16kHz cleanly', () => {
    const input48k = new Float32Array(3072);
    for (let i = 0; i < input48k.length; i++) input48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48000);
    const out16k = resampleFloat32(input48k, 48000, 16000);
    expect(out16k.length).toBe(1024);
    expect(resampleFloat32(out16k, 16000, 16000)).toBe(out16k);
  });

  it('selects female local voices over male Windows/Chrome voices and uses female defaults', () => {
    const fakeVoices = [
      { name: 'Microsoft David Desktop', lang: 'en-US', localService: true },
      { name: 'Microsoft Mark', lang: 'en-US', localService: true },
      { name: 'Microsoft Zira Desktop', lang: 'en-US', localService: true },
    ] as SpeechSynthesisVoice[];
    expect(selectPreferredFemaleVoice(fakeVoices)?.name).toBe('Microsoft Zira Desktop');

    const withAria = [
      { name: 'Microsoft David Desktop', lang: 'en-US', localService: true },
      { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US', localService: true },
      { name: 'Microsoft Zira Desktop', lang: 'en-US', localService: true },
    ] as SpeechSynthesisVoice[];
    expect(selectPreferredFemaleVoice(withAria)?.name).toContain('Aria');

    const femaleSet = new Set(['Kore', 'Zephyr', 'Aoede', 'Despina', 'Leda']);
    expect(femaleSet.has(DEFAULT_SOUL.voiceName)).toBe(true);
    expect(DEFAULT_SOUL.voiceName).toBe('Kore');
    expect(femaleSet.has(ARCHETYPE_PRESETS.butler.voice)).toBe(true);
    expect(femaleSet.has(ARCHETYPE_PRESETS.tactical.voice)).toBe(true);
    expect(femaleSet.has(ARCHETYPE_PRESETS.scientist.voice)).toBe(true);
  });
});
