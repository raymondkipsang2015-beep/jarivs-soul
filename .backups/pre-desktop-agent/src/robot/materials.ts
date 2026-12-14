import * as THREE from 'three';
import { RobotAnimationState } from '../types/jarvis';

export interface RobotMaterialLibrary {
  ceramicShell: THREE.MeshPhysicalMaterial;
  ceramicDark: THREE.MeshStandardMaterial;
  brushedTitanium: THREE.MeshPhysicalMaterial;
  carbonActuator: THREE.MeshStandardMaterial;
  chromePiston: THREE.MeshStandardMaterial;
  visorGlass: THREE.MeshPhysicalMaterial;
  coreEmissive: THREE.MeshStandardMaterial;
  visorScreenMat: THREE.MeshBasicMaterial;
  floorMat: THREE.MeshStandardMaterial;
  benchPadMat: THREE.MeshStandardMaterial;
  contactShadowMat: THREE.MeshBasicMaterial;
  visorFace: VisorFaceController;
  setDetailTexturesEnabled: (enabled: boolean) => void;
  dispose: () => void;
}

export interface VisorFaceController {
  texture: THREE.CanvasTexture;
  update: (params: {
    state: RobotAnimationState;
    isSpeaking: boolean;
    audioLevel: number;
    blinkAmount: number;
    gazeX: number;
    gazeY: number;
    time: number;
  }) => void;
}

function createBrushedMetalTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y++) {
      const lum = 112 + Math.floor(Math.sin(y * 1.7) * 14 + ((y * 37) % 19) - 9);
      ctx.fillStyle = `rgb(${lum},${lum},${lum})`;
      ctx.fillRect(0, y, 256, 1);
    }
    // Subtle machined edge wear speckles
    for (let i = 0; i < 420; i++) {
      const x = (i * 73) % 256;
      const y = (i * 139) % 256;
      const w = 4 + (i % 14);
      const lum = i % 2 === 0 ? 155 : 96;
      ctx.fillStyle = `rgba(${lum},${lum},${lum},0.16)`;
      ctx.fillRect(x, y, w, 1);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  return tex;
}

function createCarbonWeaveTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#181d26';
    ctx.fillRect(0, 0, 64, 64);
    for (let y = 0; y < 64; y += 8) {
      for (let x = 0; x < 64; x += 8) {
        const alt = ((x + y) / 8) % 2 === 0;
        ctx.fillStyle = alt ? '#232b38' : '#12161e';
        ctx.fillRect(x, y, 7, 4);
        ctx.fillStyle = alt ? '#141923' : '#263040';
        ctx.fillRect(x, y + 4, 4, 4);
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCeramicWearRoughnessMap(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#5c5c5c';
    ctx.fillRect(0, 0, 256, 256);
    // Subtle panel seam & chamfer scuff variation
    ctx.strokeStyle = '#929292';
    ctx.lineWidth = 2;
    ctx.strokeRect(8, 8, 240, 240);
    for (let i = 0; i < 160; i++) {
      const x = (i * 59) % 240 + 8;
      const y = (i * 97) % 240 + 8;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(170,170,170,0.12)' : 'rgba(65,65,65,0.12)';
      ctx.fillRect(x, y, 6 + (i % 10), 2);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function createStudioFloorTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(512, 512, 30, 512, 512, 512);
    grad.addColorStop(0, '#18202d');
    grad.addColorStop(0.55, '#111620');
    grad.addColorStop(1, '#090c12');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 1024);

    // Calibrated metric grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    const step = 64;
    for (let i = 0; i <= 1024; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 1024);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(1024, i);
      ctx.stroke();
    }

    // Concentric robotics bay calibration rings
    const rings = [110, 220, 340, 460];
    rings.forEach((r, idx) => {
      ctx.beginPath();
      ctx.arc(512, 512, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        idx === rings.length - 1
          ? 'rgba(245, 158, 11, 0.28)'
          : 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = idx === rings.length - 1 ? 3 : 1.5;
      ctx.stroke();
    });

    // Subtle brushed concrete micro-grain
    for (let i = 0; i < 2400; i++) {
      const x = (i * 193) % 1024;
      const y = (i * 317) % 1024;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.015)' : 'rgba(0,0,0,0.04)';
      ctx.fillRect(x, y, 2, 2);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 14, 128, 128, 124);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.78)');
    grad.addColorStop(0.5, 'rgba(0, 0, 0, 0.34)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createVisorFaceController(): VisorFaceController {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;

  let lastDrawTime = -1;

  const update: VisorFaceController['update'] = ({
    state,
    isSpeaking,
    audioLevel,
    blinkAmount,
    gazeX,
    gazeY,
    time,
  }) => {
    if (!ctx) return;
    // Throttle slightly (~30fps) unless speaking or blinking actively
    if (lastDrawTime >= 0 && time - lastDrawTime < 0.03 && !isSpeaking && blinkAmount < 0.05) {
      return;
    }
    lastDrawTime = time;

    ctx.clearRect(0, 0, 512, 256);

    // Subtle OLED matrix background
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, 512, 256);

    // State accent color
    let primary = '#f59e0b';
    let glow = 'rgba(245, 158, 11, 0.45)';
    if (state === 'LISTENING') {
      primary = '#38bdf8';
      glow = 'rgba(56, 189, 248, 0.5)';
    } else if (state === 'THINKING') {
      primary = '#fbbf24';
      glow = 'rgba(251, 191, 36, 0.5)';
    } else if (isSpeaking || state === 'SPEAKING') {
      primary = '#fb923c';
      glow = 'rgba(251, 146, 60, 0.6)';
    } else if (state === 'RUNNING' || state === 'WALKING') {
      primary = '#34d399';
      glow = 'rgba(52, 211, 153, 0.45)';
    }

    // Subtle horizontal scanlines
    ctx.fillStyle = 'rgba(255, 255, 255, 0.02)';
    for (let y = 0; y < 256; y += 6) {
      ctx.fillRect(0, y, 512, 1);
    }

    const eyeOffsetX = THREE.MathUtils.clamp(gazeX, -1, 1) * 18;
    const eyeOffsetY = THREE.MathUtils.clamp(gazeY, -1, 1) * 10;
    const openScale = Math.max(0.08, 1 - blinkAmount);

    const drawOpticalEye = (cx: number, cy: number, isLeft: boolean) => {
      ctx.save();
      ctx.translate(cx + eyeOffsetX, cy + eyeOffsetY);
      ctx.scale(1, openScale);

      // Outer aperture halo
      const rad = ctx.createRadialGradient(0, 0, 8, 0, 0, 46);
      rad.addColorStop(0, glow);
      rad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rad;
      ctx.beginPath();
      ctx.arc(0, 0, 46, 0, Math.PI * 2);
      ctx.fill();

      // Precision housing ring
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, 31, 0, Math.PI * 2);
      ctx.stroke();

      // Active segmented iris ring
      const segPhase = state === 'THINKING' ? time * 3.5 : time * 0.6;
      ctx.strokeStyle = primary;
      ctx.lineWidth = state === 'LISTENING' ? 4.5 : 3.2;
      for (let i = 0; i < 4; i++) {
        const a0 = segPhase + (i * Math.PI) / 2 + 0.14;
        const a1 = a0 + Math.PI / 2 - 0.28;
        ctx.beginPath();
        ctx.arc(0, 0, 24, a0, a1);
        ctx.stroke();
      }

      // Inner optical lens pupil
      const pupilR = state === 'LISTENING' ? 12 + Math.sin(time * 5) * 1.5 : 10 + audioLevel * 4;
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.arc(0, 0, pupilR, 0, Math.PI * 2);
      ctx.fill();

      // Specular glint
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(-4, -4, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Expressive upper eyelid slant for emotion
      if (state === 'THINKING') {
        ctx.fillStyle = '#05080f';
        ctx.beginPath();
        ctx.moveTo(-36, -34);
        ctx.lineTo(36, isLeft ? -14 : -26);
        ctx.lineTo(36, -40);
        ctx.closePath();
        ctx.fill();
      } else if (state === 'WAVING') {
        // Friendly slight upward lower-cheek squint
        ctx.fillStyle = '#05080f';
        ctx.beginPath();
        ctx.arc(0, 42, 28, Math.PI, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    };

    drawOpticalEye(168, 102, true);
    drawOpticalEye(344, 102, false);

    // Lower vocal / telemetry display bar (reactive mouth waveform)
    ctx.save();
    ctx.translate(256, 192);
    const barCount = 15;
    const spacing = 12;
    const totalW = (barCount - 1) * spacing;

    for (let i = 0; i < barCount; i++) {
      const distNorm = Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
      const envelope = 1 - distNorm * 0.72;
      let h = 4;

      if (isSpeaking || state === 'SPEAKING') {
        const wave = Math.abs(Math.sin(time * 18 + i * 0.85));
        h = 4 + (audioLevel * 30 + wave * 12) * envelope;
      } else if (state === 'LISTENING') {
        h = 4 + (3 + Math.sin(time * 6 + i * 0.5) * 2.5) * envelope;
      } else if (state === 'THINKING') {
        const pulsePos = ((time * 8) % barCount);
        const proximity = Math.max(0, 1 - Math.abs(i - pulsePos) / 2.5);
        h = 4 + proximity * 14;
      } else if (state === 'WAVING') {
        // Subtle warm smile curve
        const smileDrop = (1 - distNorm * distNorm) * 5;
        ctx.fillStyle = primary;
        ctx.fillRect(-totalW / 2 + i * spacing - 3, smileDrop - 2, 6, 4);
        continue;
      } else {
        h = 3 + Math.sin(time * 2 + i * 0.4) * 1.2;
      }

      ctx.fillStyle = primary;
      const x = -totalW / 2 + i * spacing - 3;
      ctx.fillRect(x, -h / 2, 6, h);
    }
    ctx.restore();

    texture.needsUpdate = true;
  };

  return { texture, update };
}

export function createRobotMaterials(initialDetailEnabled: boolean): RobotMaterialLibrary {
  const brushedMap = createBrushedMetalTexture();
  const carbonMap = createCarbonWeaveTexture();
  const ceramicRoughMap = createCeramicWearRoughnessMap();
  const floorMap = createStudioFloorTexture();
  const contactShadowTex = createContactShadowTexture();
  const visorFace = createVisorFaceController();

  const ceramicShell = new THREE.MeshPhysicalMaterial({
    color: 0xdce2ec,
    roughness: 0.36,
    metalness: 0.16,
    clearcoat: 0.35,
    clearcoatRoughness: 0.25,
    roughnessMap: initialDetailEnabled ? ceramicRoughMap : null,
  });

  const ceramicDark = new THREE.MeshStandardMaterial({
    color: 0x262f3d,
    roughness: 0.44,
    metalness: 0.42,
    roughnessMap: initialDetailEnabled ? ceramicRoughMap : null,
  });

  const brushedTitanium = new THREE.MeshPhysicalMaterial({
    color: 0x8e9bae,
    roughness: 0.23,
    metalness: 0.9,
    anisotropy: 0.55,
    bumpMap: initialDetailEnabled ? brushedMap : null,
    bumpScale: 0.008,
    roughnessMap: initialDetailEnabled ? brushedMap : null,
  });

  const carbonActuator = new THREE.MeshStandardMaterial({
    color: 0x181e28,
    roughness: 0.74,
    metalness: 0.14,
    map: initialDetailEnabled ? carbonMap : null,
  });

  const chromePiston = new THREE.MeshStandardMaterial({
    color: 0xd8e1ec,
    roughness: 0.12,
    metalness: 0.96,
  });

  const visorGlass = new THREE.MeshPhysicalMaterial({
    color: 0x060a11,
    roughness: 0.09,
    metalness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
  });

  const coreEmissive = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.6,
    roughness: 0.22,
    metalness: 0.35,
  });

  const visorScreenMat = new THREE.MeshBasicMaterial({
    map: visorFace.texture,
    transparent: false,
  });

  const floorMat = new THREE.MeshStandardMaterial({
    map: floorMap,
    roughness: 0.68,
    metalness: 0.25,
  });

  const benchPadMat = new THREE.MeshStandardMaterial({
    color: 0x1f2734,
    roughness: 0.62,
    metalness: 0.28,
  });

  const contactShadowMat = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.65,
  });

  const setDetailTexturesEnabled = (enabled: boolean) => {
    ceramicShell.roughnessMap = enabled ? ceramicRoughMap : null;
    ceramicShell.needsUpdate = true;

    ceramicDark.roughnessMap = enabled ? ceramicRoughMap : null;
    ceramicDark.needsUpdate = true;

    brushedTitanium.bumpMap = enabled ? brushedMap : null;
    brushedTitanium.roughnessMap = enabled ? brushedMap : null;
    brushedTitanium.needsUpdate = true;

    carbonActuator.map = enabled ? carbonMap : null;
    carbonActuator.needsUpdate = true;
  };

  const dispose = () => {
    brushedMap.dispose();
    carbonMap.dispose();
    ceramicRoughMap.dispose();
    floorMap.dispose();
    contactShadowTex.dispose();
    visorFace.texture.dispose();

    ceramicShell.dispose();
    ceramicDark.dispose();
    brushedTitanium.dispose();
    carbonActuator.dispose();
    chromePiston.dispose();
    visorGlass.dispose();
    coreEmissive.dispose();
    visorScreenMat.dispose();
    floorMat.dispose();
    benchPadMat.dispose();
    contactShadowMat.dispose();
  };

  return {
    ceramicShell,
    ceramicDark,
    brushedTitanium,
    carbonActuator,
    chromePiston,
    visorGlass,
    coreEmissive,
    visorScreenMat,
    floorMat,
    benchPadMat,
    contactShadowMat,
    visorFace,
    setDetailTexturesEnabled,
    dispose,
  };
}
