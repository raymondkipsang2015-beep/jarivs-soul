import React, { useEffect, useRef, useState } from 'react';
import {
  ORB_QUALITY_PRESETS,
  OrbQualityTier,
  OrbVisualState,
} from '../types/jarvis';

interface NeuralOrbCanvasProps {
  visualState: OrbVisualState;
  audioLevel: number;
  secondarySpeaking?: boolean;
  sizePx?: number;
  quality?: OrbQualityTier;
  intensity?: number;
  reducedMotion?: boolean;
  label?: string;
  micActive?: boolean;
  cameraActive?: boolean;
  onHoverOrbChange?: (insideOrb: boolean) => void;
  onPrimaryClick: () => void;
  onOpenMenu: () => void;
  onDragDelta: (dx: number, dy: number) => void;
  onDragEnd: () => void;
}

interface PaletteSpec {
  core: [number, number, number];
  accent: [number, number, number];
  glow: [number, number, number];
  secondaryArc: [number, number, number];
  speed: number;
  pulseFreq: number;
  jitter: number;
  waveIntensity: number;
}

const STATE_PALETTES: Record<OrbVisualState, PaletteSpec> = {
  idle: {
    core: [56, 189, 248],
    accent: [220, 38, 38],
    glow: [37, 99, 235],
    secondaryArc: [239, 68, 68],
    speed: 0.55,
    pulseFreq: 1.5,
    jitter: 0,
    waveIntensity: 0.16,
  },
  listening: {
    core: [34, 211, 238],
    accent: [244, 63, 94],
    glow: [59, 130, 246],
    secondaryArc: [251, 113, 133],
    speed: 0.95,
    pulseFreq: 2.8,
    jitter: 0,
    waveIntensity: 0.92,
  },
  thinking: {
    core: [96, 165, 250],
    accent: [225, 29, 72],
    glow: [99, 102, 241],
    secondaryArc: [244, 63, 94],
    speed: 1.35,
    pulseFreq: 2.5,
    jitter: 0,
    waveIntensity: 0.42,
  },
  desktop_action: {
    core: [59, 130, 246],
    accent: [239, 68, 68],
    glow: [220, 38, 38],
    secondaryArc: [252, 165, 165],
    speed: 2.25,
    pulseFreq: 4.3,
    jitter: 0.016,
    waveIntensity: 0.78,
  },
  speaking: {
    core: [103, 232, 249],
    accent: [239, 68, 68],
    glow: [14, 165, 233],
    secondaryArc: [248, 113, 113],
    speed: 1.45,
    pulseFreq: 3.3,
    jitter: 0,
    waveIntensity: 1.0,
  },
  skill_forging: {
    core: [253, 224, 71],
    accent: [37, 99, 235],
    glow: [239, 68, 68],
    secondaryArc: [96, 165, 250],
    speed: 1.7,
    pulseFreq: 3.1,
    jitter: 0.008,
    waveIntensity: 0.68,
  },
  error: {
    core: [254, 165, 165],
    accent: [220, 38, 38],
    glow: [239, 68, 68],
    secondaryArc: [254, 202, 202],
    speed: 2.0,
    pulseFreq: 5.8,
    jitter: 0.045,
    waveIntensity: 0.9,
  },
};

interface Vec3Node {
  x: number;
  y: number;
  z: number;
  phase: number;
  neighbors: number[];
}

interface OrbitParticle {
  theta: number;
  phi: number;
  speedTheta: number;
  speedPhi: number;
  radiusMult: number;
  size: number;
}

function buildFibonacciNeuralGraph(count: number, maxConnections: number): Vec3Node[] {
  const nodes: Vec3Node[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / Math.max(1, count - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    nodes.push({
      x: Math.cos(theta) * r,
      y,
      z: Math.sin(theta) * r,
      phase: i * 0.73,
      neighbors: [],
    });
  }

  for (let i = 0; i < nodes.length; i++) {
    const dists: Array<{ idx: number; d2: number }> = [];
    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const dx = nodes[i].x - nodes[j].x;
      const dy = nodes[i].y - nodes[j].y;
      const dz = nodes[i].z - nodes[j].z;
      dists.push({ idx: j, d2: dx * dx + dy * dy + dz * dz });
    }
    dists.sort((a, b) => a.d2 - b.d2);
    nodes[i].neighbors = dists.slice(0, maxConnections).map((item) => item.idx);
  }
  return nodes;
}

function buildOrbitParticles(count: number): OrbitParticle[] {
  const out: OrbitParticle[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      theta: (i / Math.max(1, count)) * Math.PI * 2,
      phi: ((i * 1.618) % 1) * Math.PI - Math.PI / 2,
      speedTheta: 0.55 + ((i * 37) % 10) * 0.08,
      speedPhi: (((i % 2 === 0 ? 1 : -1) * (0.25 + ((i * 19) % 7) * 0.05))),
      radiusMult: 0.62 + ((i * 13) % 11) * 0.042,
      size: 0.8 + (i % 3) * 0.4,
    });
  }
  return out;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const NeuralOrbCanvas: React.FC<NeuralOrbCanvasProps> = ({
  visualState,
  audioLevel,
  secondarySpeaking = false,
  sizePx = 75,
  quality = 'BALANCED',
  intensity = 1,
  reducedMotion = false,
  label = 'Ready',
  micActive = false,
  cameraActive = false,
  onHoverOrbChange,
  onPrimaryClick,
  onOpenMenu,
  onDragDelta,
  onDragEnd,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const lastInsideRef = useRef(false);

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  const livePropsRef = useRef({
    visualState,
    audioLevel,
    secondarySpeaking,
    sizePx,
    quality,
    intensity,
    reducedMotion,
  });
  livePropsRef.current = {
    visualState,
    audioLevel,
    secondarySpeaking,
    sizePx,
    quality,
    intensity,
    reducedMotion,
  };

  const preset = ORB_QUALITY_PRESETS[quality] || ORB_QUALITY_PRESETS.BALANCED;
  const windowSize = sizePx + 36;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const nodes = buildFibonacciNeuralGraph(preset.nodeCount, preset.maxConnections);
    const particles = buildOrbitParticles(preset.particleCount);
    const projected = nodes.map(() => ({ sx: 0, sy: 0, z: 0, idx: 0 }));
    const sortedOrder = nodes.map((_, i) => i);

    const initialPalette = STATE_PALETTES[livePropsRef.current.visualState];
    const animState = {
      coreR: initialPalette.core[0],
      coreG: initialPalette.core[1],
      coreB: initialPalette.core[2],
      accR: initialPalette.accent[0],
      accG: initialPalette.accent[1],
      accB: initialPalette.accent[2],
      glowR: initialPalette.glow[0],
      glowG: initialPalette.glow[1],
      glowB: initialPalette.glow[2],
      secR: initialPalette.secondaryArc[0],
      secG: initialPalette.secondaryArc[1],
      secB: initialPalette.secondaryArc[2],
      speed: initialPalette.speed,
      pulseFreq: initialPalette.pulseFreq,
      jitter: initialPalette.jitter,
      waveIntensity: initialPalette.waveIntensity,
      rotY: 0,
      rotX: 0.35,
      smoothAudio: 0,
      time: 0,
    };

    let rafId = 0;
    let lastTick = performance.now();
    const minFrameMs = 1000 / preset.targetFps;

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      if (document.hidden) {
        lastTick = now;
        return;
      }
      const elapsedMs = now - lastTick;
      if (elapsedMs < minFrameMs) return;
      lastTick = now - (elapsedMs % minFrameMs);

      const {
        visualState: currState,
        audioLevel: targetAudio,
        secondarySpeaking: isSecSpeaking,
        sizePx: currSize,
        intensity: currIntensity,
        reducedMotion: isReduced,
      } = livePropsRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, preset.maxDpr);
      const totalCssSize = currSize + 36;
      const targetW = Math.round(totalCssSize * dpr);
      const targetH = Math.round(totalCssSize * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const dt = Math.min(0.08, elapsedMs / 1000);
      const pal = STATE_PALETTES[currState] || STATE_PALETTES.idle;
      const colorBlend = Math.min(1, dt * 6.5);

      animState.coreR = lerp(animState.coreR, pal.core[0], colorBlend);
      animState.coreG = lerp(animState.coreG, pal.core[1], colorBlend);
      animState.coreB = lerp(animState.coreB, pal.core[2], colorBlend);
      animState.accR = lerp(animState.accR, pal.accent[0], colorBlend);
      animState.accG = lerp(animState.accG, pal.accent[1], colorBlend);
      animState.accB = lerp(animState.accB, pal.accent[2], colorBlend);
      animState.glowR = lerp(animState.glowR, pal.glow[0], colorBlend);
      animState.glowG = lerp(animState.glowG, pal.glow[1], colorBlend);
      animState.glowB = lerp(animState.glowB, pal.glow[2], colorBlend);
      animState.secR = lerp(animState.secR, pal.secondaryArc[0], colorBlend);
      animState.secG = lerp(animState.secG, pal.secondaryArc[1], colorBlend);
      animState.secB = lerp(animState.secB, pal.secondaryArc[2], colorBlend);
      animState.speed = lerp(animState.speed, pal.speed, colorBlend);
      animState.pulseFreq = lerp(animState.pulseFreq, pal.pulseFreq, colorBlend);
      animState.jitter = lerp(animState.jitter, pal.jitter, colorBlend);
      animState.waveIntensity = lerp(animState.waveIntensity, pal.waveIntensity, colorBlend);
      animState.smoothAudio = lerp(animState.smoothAudio, targetAudio, Math.min(1, dt * 16));

      const motionScale = (isReduced ? 0.22 : 1) * currIntensity;
      animState.time += dt * motionScale;
      animState.rotY += dt * animState.speed * 0.72 * motionScale;
      animState.rotX += dt * animState.speed * 0.24 * motionScale;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, totalCssSize, totalCssSize);

      const cx = totalCssSize / 2;
      const cy = totalCssSize / 2;
      const jitterOffset =
        animState.jitter > 0.002 && !isReduced
          ? Math.sin(animState.time * 43) * animState.jitter * currSize
          : 0;
      const jitterY =
        animState.jitter > 0.002 && !isReduced
          ? Math.cos(animState.time * 37) * animState.jitter * currSize
          : 0;

      const audioBoost =
        currState === 'listening' || currState === 'speaking' || isSecSpeaking
          ? animState.smoothAudio * 0.14
          : 0;
      const pulseWave = Math.sin(animState.time * animState.pulseFreq) * 0.045;
      const radius = (currSize * 0.45) * (1 + pulseWave * motionScale + audioBoost);

      const coreRgb = `${Math.round(animState.coreR)}, ${Math.round(animState.coreG)}, ${Math.round(animState.coreB)}`;
      const accRgb = `${Math.round(animState.accR)}, ${Math.round(animState.accG)}, ${Math.round(animState.accB)}`;
      const glowRgb = `${Math.round(animState.glowR)}, ${Math.round(animState.glowG)}, ${Math.round(animState.glowB)}`;
      const secRgb = `${Math.round(animState.secR)}, ${Math.round(animState.secG)}, ${Math.round(animState.secB)}`;

      // 1. Outer dual-hue blue/red volumetric aura
      const auraGrad = ctx.createRadialGradient(
        cx + jitterOffset,
        cy + jitterY,
        radius * 0.35,
        cx + jitterOffset,
        cy + jitterY,
        radius * 1.48,
      );
      auraGrad.addColorStop(0, `rgba(${glowRgb}, ${0.42 * currIntensity})`);
      auraGrad.addColorStop(0.55, `rgba(${accRgb}, ${0.24 * currIntensity})`);
      auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx + jitterOffset, cy + jitterY, radius * 1.48, 0, Math.PI * 2);
      ctx.fill();

      // 1b. Counter-rotating futuristic blue & red outer 3D gyroscopic arcs
      ctx.save();
      ctx.translate(cx + jitterOffset, cy + jitterY);
      ctx.rotate(animState.time * (0.9 * animState.speed));
      ctx.strokeStyle = `rgba(${coreRgb}, 0.72)`;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.ellipse(0, 0, radius * 1.18, radius * 0.88, 0.35, 0, Math.PI * 0.92);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, radius * 1.18, radius * 0.88, 0.35, Math.PI, Math.PI * 1.72);
      ctx.stroke();
      ctx.rotate(-animState.time * (1.85 * animState.speed));
      ctx.strokeStyle = `rgba(${secRgb}, 0.8)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(0, 0, radius * 1.08, radius * 1.22, -0.55, 0.2, Math.PI * 1.05);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, radius * 1.08, radius * 1.22, -0.55, Math.PI + 0.35, Math.PI * 1.92);
      ctx.stroke();
      ctx.restore();

      // 2. State-specific energy waves / rings
      if (currState === 'listening' || currState === 'speaking') {
        const waveCount = 2;
        for (let w = 0; w < waveCount; w++) {
          const p = ((animState.time * 0.85 + w * 0.5) % 1);
          const waveR = radius * (1.02 + p * (0.28 + animState.smoothAudio * 0.28));
          const alpha = (1 - p) * (0.34 + animState.smoothAudio * 0.48);
          ctx.strokeStyle = `rgba(${coreRgb}, ${Math.min(0.85, alpha)})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(cx, cy, waveR, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (currState === 'desktop_action') {
        // Electric violet orbital arcs for Desktop Action Mode
        ctx.save();
        ctx.translate(cx + jitterOffset, cy + jitterY);
        ctx.rotate(animState.time * 2.2);
        ctx.strokeStyle = `rgba(${coreRgb}, 0.72)`;
        ctx.lineWidth = 1.6;
        for (let a = 0; a < 3; a++) {
          const start = (a * Math.PI * 2) / 3;
          ctx.beginPath();
          ctx.arc(0, 0, radius * 1.13, start, start + 0.72);
          ctx.stroke();
        }
        ctx.restore();
      } else if (currState === 'skill_forging') {
        // Constructive golden orbital assembly ring
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-animState.time * 1.4);
        ctx.strokeStyle = `rgba(${coreRgb}, 0.78)`;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, radius * 1.14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      } else if (currState === 'error') {
        const warnPulse = 0.5 + 0.5 * Math.sin(animState.time * 7);
        ctx.strokeStyle = `rgba(${coreRgb}, ${0.35 + warnPulse * 0.55})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(cx + jitterOffset, cy + jitterY, radius * (1.08 + warnPulse * 0.14), 0, Math.PI * 2);
        ctx.stroke();
      }

      if (isSecSpeaking) {
        const speakWave = 0.45 + Math.min(0.55, animState.smoothAudio * 0.9);
        ctx.strokeStyle = `rgba(52, 211, 153, ${speakWave})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 1.24, -Math.PI * 0.7, Math.PI * 0.25);
        ctx.stroke();
      }

      // 3. Glassy translucent dark core sphere
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx + jitterOffset, cy + jitterY, radius, 0, Math.PI * 2);
      ctx.clip();

      const sphereGrad = ctx.createRadialGradient(
        cx - radius * 0.3 + jitterOffset,
        cy - radius * 0.3 + jitterY,
        radius * 0.08,
        cx + jitterOffset,
        cy + jitterY,
        radius,
      );
      sphereGrad.addColorStop(0, `rgba(${coreRgb}, 0.34)`);
      sphereGrad.addColorStop(0.52, `rgba(11, 18, 32, 0.76)`);
      sphereGrad.addColorStop(1, `rgba(${accRgb}, 0.45)`);
      ctx.fillStyle = sphereGrad;
      ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

      // 4. Central luminous nucleus
      const coreScale =
        currState === 'desktop_action' || currState === 'error'
          ? 0.48
          : 0.36 + animState.smoothAudio * 0.14;
      const nucleus = ctx.createRadialGradient(
        cx + jitterOffset,
        cy + jitterY,
        0.5,
        cx + jitterOffset,
        cy + jitterY,
        radius * coreScale * 1.45,
      );
      nucleus.addColorStop(0, `rgba(255, 255, 255, ${0.86 * Math.min(1.15, currIntensity)})`);
      nucleus.addColorStop(0.32, `rgba(${coreRgb}, 0.78)`);
      nucleus.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = nucleus;
      ctx.beginPath();
      ctx.arc(cx + jitterOffset, cy + jitterY, radius * coreScale * 1.45, 0, Math.PI * 2);
      ctx.fill();

      // 5. Project 3D neural nodes
      const cosY = Math.cos(animState.rotY);
      const sinY = Math.sin(animState.rotY);
      const cosX = Math.cos(animState.rotX);
      const sinX = Math.sin(animState.rotX);
      const nodeRadiusScale = radius * 0.78;

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const x1 = n.x * cosY - n.z * sinY;
        const z1 = n.x * sinY + n.z * cosY;
        const y2 = n.y * cosX - z1 * sinX;
        const z2 = n.y * sinX + z1 * cosX;

        const persp = 2.4 / (2.4 - z2 * 0.65);
        projected[i].sx = cx + jitterOffset + x1 * nodeRadiusScale * persp;
        projected[i].sy = cy + jitterY + y2 * nodeRadiusScale * persp;
        projected[i].z = z2;
        projected[i].idx = i;
      }

      // Draw synaptic connections
      ctx.lineWidth = 0.85;
      for (let i = 0; i < nodes.length; i++) {
        const p1 = projected[i];
        const neighbors = nodes[i].neighbors;
        for (let k = 0; k < neighbors.length; k++) {
          const j = neighbors[k];
          if (j <= i) continue;
          const p2 = projected[j];
          const depthAvg = (p1.z + p2.z) * 0.5;
          if (depthAvg < -0.55) continue;

          const flowPulse = 0.45 + 0.55 * Math.sin(animState.time * 3.4 + nodes[i].phase + j);
          const alpha = Math.max(0.1, (depthAvg + 1) * 0.25) * (0.5 + flowPulse * 0.55);
          ctx.strokeStyle = `rgba(${coreRgb}, ${Math.min(0.85, alpha)})`;
          ctx.beginPath();
          ctx.moveTo(p1.sx, p1.sy);
          const midX = (p1.sx + p2.sx) * 0.5 + (cx - (p1.sx + p2.sx) * 0.5) * 0.14;
          const midY = (p1.sy + p2.sy) * 0.5 + (cy - (p1.sy + p2.sy) * 0.5) * 0.14;
          ctx.quadraticCurveTo(midX, midY, p2.sx, p2.sy);
          ctx.stroke();
        }
      }

      // Sort & draw neural nodes
      sortedOrder.sort((a, b) => projected[a].z - projected[b].z);
      for (let s = 0; s < sortedOrder.length; s++) {
        const i = sortedOrder[s];
        const p = projected[i];
        const depthNorm = (p.z + 1) * 0.5;
        const r = 0.95 + depthNorm * 1.45;
        const alpha = 0.28 + depthNorm * 0.72;
        ctx.fillStyle =
          depthNorm > 0.72
            ? `rgba(255, 255, 255, ${alpha})`
            : `rgba(${coreRgb}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 6. Flowing interior micro-particles
      for (let i = 0; i < particles.length; i++) {
        const pt = particles[i];
        const th = pt.theta + animState.time * pt.speedTheta * animState.speed;
        const ph = pt.phi + animState.time * pt.speedPhi * animState.speed;
        const px3 = Math.cos(th) * Math.cos(ph) * pt.radiusMult * radius;
        const py3 = Math.sin(ph) * pt.radiusMult * radius;
        const pz3 = Math.sin(th) * Math.cos(ph);
        const alpha = 0.25 + ((pz3 + 1) * 0.5) * 0.65;
        ctx.fillStyle = `rgba(${coreRgb}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(cx + jitterOffset + px3, cy + jitterY + py3, pt.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // 7. Holographic Fresnel specular highlight
      const specGrad = ctx.createRadialGradient(
        cx - radius * 0.36 + jitterOffset,
        cy - radius * 0.38 + jitterY,
        radius * 0.02,
        cx - radius * 0.25 + jitterOffset,
        cy - radius * 0.28 + jitterY,
        radius * 0.52,
      );
      specGrad.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
      specGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.14)');
      specGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = specGrad;
      ctx.beginPath();
      ctx.arc(cx - radius * 0.25 + jitterOffset, cy - radius * 0.28 + jitterY, radius * 0.52, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // 8. Glass rim outline
      ctx.strokeStyle = `rgba(${coreRgb}, 0.62)`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(cx + jitterOffset, cy + jitterY, radius, 0, Math.PI * 2);
      ctx.stroke();
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [preset.maxConnections, preset.maxDpr, preset.nodeCount, preset.particleCount, preset.targetFps]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      moved: false,
      pointerId: e.pointerId,
      startX: e.screenX,
      startY: e.screenY,
      lastX: e.screenX,
      lastY: e.screenY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !drag.active) return;
    const totalDist = Math.hypot(e.screenX - drag.startX, e.screenY - drag.startY);
    if (!drag.moved && totalDist > 5) {
      drag.moved = true;
      setDragging(true);
    }
    if (drag.moved) {
      const dx = e.screenX - drag.lastX;
      const dy = e.screenY - drag.lastY;
      drag.lastX = e.screenX;
      drag.lastY = e.screenY;
      if (dx !== 0 || dy !== 0) {
        onDragDelta(dx, dy);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !drag.active) return;
    try {
      e.currentTarget.releasePointerCapture(drag.pointerId);
    } catch {
      // ignore if not captured
    }
    const wasDrag = drag.moved;
    dragRef.current = null;
    setDragging(false);

    if (wasDrag) {
      onDragEnd();
    } else if (e.button === 0) {
      onPrimaryClick();
    }
  };

  const handlePointerCancel = () => {
    if (dragRef.current?.moved) {
      onDragEnd();
    }
    dragRef.current = null;
    setDragging(false);
  };

  const updateCircularHover = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const hitRadius = sizePx * 0.56 + 4;
    const inside = Math.hypot(dx, dy) <= hitRadius || Boolean(dragRef.current?.active);
    if (inside !== lastInsideRef.current) {
      lastInsideRef.current = inside;
      setHovered(inside);
      onHoverOrbChange?.(inside);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Jarvis-Soul Neural Orb — ${label}`}
      title={`${label} · Click to toggle microphone or acknowledge alert · Right-click for menu · Drag to move`}
      onMouseMove={updateCircularHover}
      onMouseLeave={() => {
        if (!dragRef.current?.active) {
          lastInsideRef.current = false;
          setHovered(false);
          onHoverOrbChange?.(false);
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenu();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPrimaryClick();
        } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          onOpenMenu();
        }
      }}
      className={`relative select-none outline-none ${dragging ? 'cursor-grabbing' : hovered ? 'cursor-pointer' : 'cursor-default'}`}
      style={{ width: windowSize, height: windowSize }}
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full pointer-events-none"
        style={{ width: windowSize, height: windowSize }}
      />

      {/* Explicit privacy status indicator pips */}
      {(micActive || cameraActive) && (
        <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex items-center gap-1.5 pointer-events-none">
          {micActive && (
            <span
              title="Microphone Active"
              className="w-2.5 h-2.5 rounded-full bg-cyan-400 border border-slate-950 animate-pulse"
            />
          )}
          {cameraActive && (
            <span
              title="Camera Active"
              className="w-2.5 h-2.5 rounded-full bg-rose-500 border border-slate-950 animate-pulse"
            />
          )}
        </div>
      )}

      {hovered && !dragging && (
        <button
          type="button"
          aria-label="Open Orb Quick Menu"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenMenu();
          }}
          className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-slate-950/85 border border-white/30 text-slate-200 hover:text-white hover:border-white/70 flex items-center justify-center text-[10px] leading-none cursor-pointer"
        >
          •••
        </button>
      )}
    </div>
  );
};
