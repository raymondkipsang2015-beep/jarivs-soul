import { describe, expect, it } from 'vitest';
import {
  float32ToPcm16Base64,
  pcm16Base64ToFloat32,
} from '../src/lib/liveAudio';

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
});
