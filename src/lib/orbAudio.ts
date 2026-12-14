let warningCtx: AudioContext | null = null;
let lastPlayedAt = 0;

export function playErrorWarningBeep(volume = 0.35): void {
  const clampedVol = Math.max(0.02, Math.min(1, Number(volume) || 0.35));
  const nowMs = Date.now();
  if (nowMs - lastPlayedAt < 500) return;
  lastPlayedAt = nowMs;

  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!warningCtx || warningCtx.state === 'closed') {
      warningCtx = new AudioCtx();
    }
    if (warningCtx.state === 'suspended') {
      void warningCtx.resume();
    }

    const t0 = warningCtx.currentTime + 0.01;
    const masterGain = warningCtx.createGain();
    masterGain.gain.setValueAtTime(clampedVol * 0.28, t0);
    masterGain.connect(warningCtx.destination);

    // Crisp two-step electronic alert pulse (880Hz -> 620Hz, 210ms total)
    const osc1 = warningCtx.createOscillator();
    const g1 = warningCtx.createGain();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(880, t0);
    g1.gain.setValueAtTime(0.001, t0);
    g1.gain.exponentialRampToValueAtTime(1.0, t0 + 0.012);
    g1.gain.exponentialRampToValueAtTime(0.001, t0 + 0.095);
    osc1.connect(g1);
    g1.connect(masterGain);
    osc1.start(t0);
    osc1.stop(t0 + 0.1);

    const osc2 = warningCtx.createOscillator();
    const g2 = warningCtx.createGain();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(620, t0 + 0.105);
    g2.gain.setValueAtTime(0.001, t0 + 0.105);
    g2.gain.exponentialRampToValueAtTime(0.95, t0 + 0.118);
    g2.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
    osc2.connect(g2);
    g2.connect(masterGain);
    osc2.start(t0 + 0.105);
    osc2.stop(t0 + 0.23);
  } catch {
    // Ignore autoplay or missing Web Audio restrictions
  }
}
