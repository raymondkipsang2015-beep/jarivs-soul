import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Ear,
  EarOff,
  Eye,
  Footprints,
  Hand,
  Mic,
  MicOff,
  Monitor,
  Navigation,
  RotateCcw,
  RotateCw,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  GraphicsQuality,
  PresenceState,
  RobotActionCommand,
  RobotAnimationState,
  RobotCommandRequest,
} from '../types/jarvis';
import { createRobotMaterials } from '../robot/materials';
import { buildHumanoidRobotRig, buildStudioBayEnvironment } from '../robot/humanoidRig';
import { HumanoidAnimationEngine } from '../robot/animationEngine';

interface SoulCoreViewportProps {
  presenceState: PresenceState;
  audioLevelRef: React.MutableRefObject<number>;
  liveConnected: boolean;
  liveConnecting: boolean;
  handsFreeEnabled?: boolean;
  handsFreeSupported?: boolean;
  visionMode: 'off' | 'screen' | 'camera';
  autoSpeak: boolean;
  onToggleLive: () => void;
  onToggleHandsFree?: () => void;
  onToggleVision: (mode: 'screen' | 'camera') => void;
  onToggleAutoSpeak: () => void;
  soulName: string;
  voiceName: string;
  robotCommands?: RobotCommandRequest[];
}

const QUALITY_STORAGE_KEY = 'jarvis_soul_graphics_quality_v1';

const STATE_LABEL: Record<RobotAnimationState, string> = {
  IDLE: 'Standby',
  LISTENING: 'Listening',
  THINKING: 'Reasoning',
  SPEAKING: 'Speaking',
  WALKING: 'Walking',
  RUNNING: 'Running',
  TURNING: 'Turning',
  WAVING: 'Waving',
  SITTING: 'Seated',
  STANDING: 'Standing Up',
  POINTING: 'Pointing',
};

const STATE_COLOR_CLASS: Record<RobotAnimationState, string> = {
  IDLE: 'text-amber-400',
  LISTENING: 'text-sky-400',
  THINKING: 'text-amber-300',
  SPEAKING: 'text-orange-400',
  WALKING: 'text-emerald-400',
  RUNNING: 'text-emerald-300',
  TURNING: 'text-sky-300',
  WAVING: 'text-amber-300',
  SITTING: 'text-slate-300',
  STANDING: 'text-amber-300',
  POINTING: 'text-sky-300',
};

function readInitialQuality(): GraphicsQuality {
  try {
    const saved = localStorage.getItem(QUALITY_STORAGE_KEY);
    if (saved === 'eco' || saved === 'balanced' || saved === 'high') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'balanced';
}

export const SoulCoreViewport: React.FC<SoulCoreViewportProps> = ({
  presenceState,
  audioLevelRef,
  liveConnected,
  liveConnecting,
  handsFreeEnabled = false,
  handsFreeSupported = true,
  visionMode,
  autoSpeak,
  onToggleLive,
  onToggleHandsFree,
  onToggleVision,
  onToggleAutoSpeak,
  soulName,
  voiceName,
  robotCommands,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<HumanoidAnimationEngine | null>(null);
  const applyQualityFnRef = useRef<((q: GraphicsQuality) => void) | null>(null);
  const resetCamFnRef = useRef<(() => void) | null>(null);
  const followCamRef = useRef<boolean>(true);
  const presenceRef = useRef<PresenceState>(presenceState);
  const processedCmdIdsRef = useRef<Set<string>>(new Set());

  const [webglError, setWebglError] = useState<string | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [motionDrawerOpen, setMotionDrawerOpen] = useState(true);
  const [runMode, setRunMode] = useState(false);
  const [followCam, setFollowCam] = useState(true);
  const [quality, setQuality] = useState<GraphicsQuality>(readInitialQuality);
  const [animStateLabel, setAnimStateLabel] = useState<RobotAnimationState>('IDLE');
  const [speedLabel, setSpeedLabel] = useState(0);
  const [postureLabel, setPostureLabel] = useState<'standing' | 'sitting' | 'kneeling'>('standing');

  const keyStateRef = useRef({
    w: false,
    s: false,
    a: false,
    d: false,
    q: false,
    e: false,
    shift: false,
  });

  useEffect(() => {
    presenceRef.current = presenceState;
    engineRef.current?.setPresenceState(presenceState);
  }, [presenceState]);

  useEffect(() => {
    followCamRef.current = followCam;
  }, [followCam]);

  useEffect(() => {
    try {
      localStorage.setItem(QUALITY_STORAGE_KEY, quality);
    } catch {
      // ignore
    }
    applyQualityFnRef.current?.(quality);
  }, [quality]);

  // Execute external commands sent from AI Chat or Live Voice in sequence
  useEffect(() => {
    if (!robotCommands || robotCommands.length === 0 || !engineRef.current) return;
    for (const req of robotCommands) {
      if (processedCmdIdsRef.current.has(req.id)) continue;
      processedCmdIdsRef.current.add(req.id);
      engineRef.current.enqueueCommand(req.command, req.durationSec, false);
    }
    if (processedCmdIdsRef.current.size > 100) {
      const keep = new Set(robotCommands.map((r) => r.id));
      processedCmdIdsRef.current = keep;
    }
  }, [robotCommands]);

  const syncKeyboardMotion = useCallback(() => {
    const k = keyStateRef.current;
    const forward = (k.w ? 1 : 0) - (k.s ? 1 : 0);
    const strafe = (k.a ? 1 : 0) - (k.d ? 1 : 0);
    const turn = (k.q ? 1 : 0) - (k.e ? 1 : 0);
    engineRef.current?.setManualControl({
      forward,
      strafe,
      turn,
      run: k.shift || runMode,
    });
  }, [runMode]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      setWebglError('WebGL rendering is unavailable on this device.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x090c12, 1);

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 320);
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('3D graphics context interrupted. Click to restore.');
    };
    const onContextRestored = () => setWebglError(null);
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x090c12);
    scene.fog = new THREE.FogExp2(0x090c12, 0.048);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTexture = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTexture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 80);
    camera.position.set(0.35, 1.52, 3.65);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = true;
    controls.minDistance = 1.5;
    controls.maxDistance = 8.5;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.target.set(0, 0.96, 0.35);

    let camResetActive = false;
    const camResetOffset = new THREE.Vector3(0.35, 1.52, 3.3);
    const defaultTarget = new THREE.Vector3(0, 0.96, 0.35);
    controls.addEventListener('start', () => {
      camResetActive = false;
    });

    // Studio Lighting Rig
    const hemiLight = new THREE.HemisphereLight(0xa5d8ff, 0x0f172a, 0.72);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 2.15);
    keyLight.position.set(3.8, 6.2, 4.2);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 22;
    keyLight.shadow.camera.left = -5.2;
    keyLight.shadow.camera.right = 5.2;
    keyLight.shadow.camera.top = 5.2;
    keyLight.shadow.camera.bottom = -5.2;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.018;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.25);
    rimLight.position.set(-4.0, 3.2, -3.8);
    scene.add(rimLight);

    const warmFillLight = new THREE.PointLight(0xf59e0b, 1.6, 8, 2);
    warmFillLight.position.set(2.2, 1.4, 2.4);
    scene.add(warmFillLight);

    // Build Material Library, Studio Bay & Humanoid Rig
    const initialQuality = readInitialQuality();
    const mats = createRobotMaterials(initialQuality !== 'eco');
    const studioEnv = buildStudioBayEnvironment(mats);
    scene.add(studioEnv.group);

    const rig = buildHumanoidRobotRig(mats);
    scene.add(rig.root);

    const engine = new HumanoidAnimationEngine(rig, mats);
    engine.setPresenceState(presenceRef.current);
    engineRef.current = engine;

    const applyQuality = (q: GraphicsQuality) => {
      const dpr = isSoftwareGl
        ? 1
        : q === 'eco'
          ? 1
          : q === 'balanced'
            ? Math.min(window.devicePixelRatio, 1.5)
            : Math.min(window.devicePixelRatio, 2);
      renderer.setPixelRatio(dpr);

      const useShadows = !isSoftwareGl && q !== 'eco';
      renderer.shadowMap.enabled = useShadows;
      keyLight.castShadow = useShadows;
      rig.setShadowsEnabled(useShadows);
      studioEnv.setShadowsEnabled(useShadows);

      const mapSize = q === 'high' ? 2048 : 1024;
      if (keyLight.shadow.mapSize.width !== mapSize) {
        keyLight.shadow.mapSize.set(mapSize, mapSize);
        if (keyLight.shadow.map) {
          keyLight.shadow.map.dispose();
          keyLight.shadow.map = null;
        }
      }

      mats.setDetailTexturesEnabled(q !== 'eco');
      warmFillLight.intensity = q === 'eco' ? 0.9 : q === 'balanced' ? 1.55 : 2.1;
      rimLight.intensity = q === 'eco' ? 0.8 : 1.25;
      renderer.shadowMap.needsUpdate = true;
    };

    applyQualityFnRef.current = applyQuality;
    applyQuality(initialQuality);

    resetCamFnRef.current = () => {
      camResetActive = true;
    };

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(entry.contentRect.width, 200);
        const h = Math.max(entry.contentRect.height, 200);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;
    let prevPos = engine.getPosition();
    let lastUiSync = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const targetResetPos = new THREE.Vector3();
    const targetResetLook = new THREE.Vector3();

    function tick() {
      if (disposed) return;
      const dt = Math.min(clock.getDelta(), 0.08);
      const elapsed = clock.getElapsedTime();

      engine.update(dt, audioLevelRef.current);
      const nextPos = engine.getPosition();

      // Smoothly follow robot displacement when Follow Cam is active
      if (followCamRef.current && !camResetActive) {
        const dx = nextPos.x - prevPos.x;
        const dz = nextPos.z - prevPos.z;
        camera.position.x += dx;
        camera.position.z += dz;
        controls.target.x += dx;
        controls.target.z += dz;
      }
      prevPos = nextPos;

      if (camResetActive) {
        targetResetPos.set(
          nextPos.x + camResetOffset.x,
          camResetOffset.y,
          nextPos.z + camResetOffset.z,
        );
        targetResetLook.set(nextPos.x, defaultTarget.y, nextPos.z);
        camera.position.lerp(targetResetPos, Math.min(1, dt * 6));
        controls.target.lerp(targetResetLook, Math.min(1, dt * 6));
        if (camera.position.distanceTo(targetResetPos) < 0.03) {
          camera.position.copy(targetResetPos);
          controls.target.copy(targetResetLook);
          camResetActive = false;
        }
      }

      // Sync light HUD status at ~6Hz without churning React renders every frame
      if (elapsed - lastUiSync > 0.16) {
        lastUiSync = elapsed;
        const tel = engine.getTelemetry();
        setAnimStateLabel((prev) => (prev === tel.animationState ? prev : tel.animationState));
        setPostureLabel((prev) => (prev === tel.posture ? prev : tel.posture));
        const roundedSpeed = Math.round(tel.speedMps * 10) / 10;
        setSpeedLabel((prev) => (prev === roundedSpeed ? prev : roundedSpeed));
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      disposed = true;
      engineRef.current = null;
      applyQualityFnRef.current = null;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      rig.dispose();
      studioEnv.dispose();
      mats.dispose();
      envTexture.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [audioLevelRef]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    engineRef.current?.setPointerLook(nx, ny);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const key = e.key.toLowerCase();
    if (key === ' ') {
      e.preventDefault();
      keyStateRef.current = {
        w: false,
        s: false,
        a: false,
        d: false,
        q: false,
        e: false,
        shift: false,
      };
      engineRef.current?.enqueueCommand('stop');
      return;
    }
    let matched = true;
    if (key === 'w' || e.key === 'ArrowUp') keyStateRef.current.w = true;
    else if (key === 's' || e.key === 'ArrowDown') keyStateRef.current.s = true;
    else if (key === 'a' || e.key === 'ArrowLeft') keyStateRef.current.a = true;
    else if (key === 'd' || e.key === 'ArrowRight') keyStateRef.current.d = true;
    else if (key === 'q') keyStateRef.current.q = true;
    else if (key === 'e') keyStateRef.current.e = true;
    else if (e.key === 'Shift') keyStateRef.current.shift = true;
    else matched = false;

    if (matched) {
      e.preventDefault();
      syncKeyboardMotion();
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const key = e.key.toLowerCase();
    let matched = true;
    if (key === 'w' || e.key === 'ArrowUp') keyStateRef.current.w = false;
    else if (key === 's' || e.key === 'ArrowDown') keyStateRef.current.s = false;
    else if (key === 'a' || e.key === 'ArrowLeft') keyStateRef.current.a = false;
    else if (key === 'd' || e.key === 'ArrowRight') keyStateRef.current.d = false;
    else if (key === 'q') keyStateRef.current.q = false;
    else if (key === 'e') keyStateRef.current.e = false;
    else if (e.key === 'Shift') keyStateRef.current.shift = false;
    else matched = false;

    if (matched) {
      syncKeyboardMotion();
    }
  };

  const startHoldMove = (dir: { forward?: number; strafe?: number; turn?: number }) => {
    engineRef.current?.setManualControl({
      forward: dir.forward ?? 0,
      strafe: dir.strafe ?? 0,
      turn: dir.turn ?? 0,
      run: runMode,
    });
  };

  const endHoldMove = () => {
    engineRef.current?.setManualControl({ forward: 0, strafe: 0, turn: 0, run: runMode });
  };

  const triggerAction = (cmd: RobotActionCommand) => {
    engineRef.current?.enqueueCommand(cmd, undefined, true);
  };

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={() => {
        keyStateRef.current = {
          w: false,
          s: false,
          a: false,
          d: false,
          q: false,
          e: false,
          shift: false,
        };
        endHoldMove();
      }}
      className="relative w-full h-full min-h-[460px] bg-[#090C12] rounded-xl border border-white/10 overflow-hidden select-none focus:outline-none focus-visible:ring-1 focus-visible:ring-amber-500/50"
    >
      {/* Top-Left Minimal Identity & Animation State Readout */}
      <div className="absolute top-4 left-4 z-10 pointer-events-none flex flex-col gap-1">
        <div className="flex items-center gap-2.5 text-sm font-medium text-slate-100">
          <span className="font-display tracking-tight">{soulName}</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className={`text-xs font-mono ${STATE_COLOR_CLASS[animStateLabel]}`}>
            {STATE_LABEL[animStateLabel]}
          </span>
          {speedLabel > 0.05 && (
            <>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="text-xs font-mono tabular-nums text-slate-300">
                {speedLabel.toFixed(1)} m/s
              </span>
            </>
          )}
        </div>
        <div className="text-xs text-slate-400 flex items-center gap-2">
          <span>Voice: {voiceName}</span>
          <span aria-hidden="true">·</span>
          <span className="capitalize">Posture: {postureLabel}</span>
          {visionMode !== 'off' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">
                Vision: {visionMode === 'screen' ? 'Screen' : 'Camera'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Top-Right Compact Quality & Camera Controls */}
      {visionMode === 'off' && (
        <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
          <div
            className="flex items-center gap-0.5 p-0.5 bg-[#10151F]/95 border border-white/10 rounded-lg"
            title="Adjust rendering quality for GPU performance"
          >
            {(['eco', 'balanced', 'high'] as const).map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => setQuality(tier)}
                className={`px-2 py-1 text-[11px] font-medium capitalize rounded-md transition-colors cursor-pointer ${
                  quality === tier
                    ? 'bg-[#222B3D] text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tier}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setFollowCam((v) => !v)}
            title="Toggle camera tracking while walking"
            className={`px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors cursor-pointer ${
              followCam
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                : 'bg-[#10151F]/95 text-slate-400 border-white/10 hover:text-slate-200'
            }`}
          >
            Follow
          </button>
        </div>
      )}

      {/* 3D Canvas Container */}
      <div ref={mountRef} onPointerMove={handlePointerMove} className="w-full h-full" />

      {webglError && (
        <div className="absolute inset-0 bg-[#090C12]/95 flex flex-col items-center justify-center p-6 text-center z-20">
          <p className="text-sm text-slate-300 mb-3">{webglError}</p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 text-xs font-medium bg-amber-500 text-slate-950 rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
          >
            Restore Viewport
          </button>
        </div>
      )}

      {/* Collapsible Bottom Control Dock & Humanoid Motion Console */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-1.5 max-w-[96%]">
        {!dockCollapsed && motionDrawerOpen && (
          <div className="flex flex-wrap items-center justify-center gap-2 px-2.5 py-2 bg-[#10151F]/95 border border-white/12 rounded-xl shadow-lg">
            {/* Hold-to-Move Directional Cluster */}
            <div className="flex items-center gap-1 pr-2 border-r border-white/10">
              <button
                type="button"
                onPointerDown={() => startHoldMove({ turn: 1 })}
                onPointerUp={endHoldMove}
                onPointerLeave={endHoldMove}
                title="Turn Left (Q)"
                className="p-1.5 bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onPointerDown={() => startHoldMove({ strafe: 1 })}
                onPointerUp={endHoldMove}
                onPointerLeave={endHoldMove}
                title="Strafe Left (A)"
                className="p-1.5 bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onPointerDown={() => startHoldMove({ forward: 1 })}
                onPointerUp={endHoldMove}
                onPointerLeave={endHoldMove}
                title="Walk Forward (W)"
                className="p-1.5 bg-[#171E2C] hover:bg-[#222C40] text-emerald-300 rounded-md border border-white/10 cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onPointerDown={() => startHoldMove({ forward: -1 })}
                onPointerUp={endHoldMove}
                onPointerLeave={endHoldMove}
                title="Walk Backward (S)"
                className="p-1.5 bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onPointerDown={() => startHoldMove({ strafe: -1 })}
                onPointerUp={endHoldMove}
                onPointerLeave={endHoldMove}
                title="Strafe Right (D)"
                className="p-1.5 bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onPointerDown={() => startHoldMove({ turn: -1 })}
                onPointerUp={endHoldMove}
                onPointerLeave={endHoldMove}
                title="Turn Right (E)"
                className="p-1.5 bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setRunMode((v) => !v)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer ${
                  runMode
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : 'bg-[#171E2C] text-slate-400 border-white/10 hover:text-white'
                }`}
              >
                Run
              </button>
              <button
                type="button"
                onClick={() => triggerAction('stop')}
                title="Stop (Space)"
                className="p-1.5 bg-[#171E2C] hover:bg-rose-500/20 text-rose-300 rounded-md border border-white/10 cursor-pointer"
              >
                <Square className="w-3 h-3" />
              </button>
            </div>

            {/* Expressive Posture & Gesture Triggers */}
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => triggerAction('wave')}
                className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <Hand className="w-3 h-3 text-amber-400" />
                <span>Wave</span>
              </button>
              <button
                type="button"
                onClick={() => triggerAction('point')}
                className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <Navigation className="w-3 h-3 text-sky-400" />
                <span>Point</span>
              </button>
              <button
                type="button"
                onClick={() => triggerAction(postureLabel === 'sitting' ? 'stand' : 'sit')}
                className="px-2 py-1 text-[11px] font-medium bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                {postureLabel === 'sitting' ? 'Stand' : 'Sit'}
              </button>
              <button
                type="button"
                onClick={() => triggerAction(postureLabel === 'kneeling' ? 'stand' : 'kneel')}
                className="px-2 py-1 text-[11px] font-medium bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                {postureLabel === 'kneeling' ? 'Rise' : 'Kneel'}
              </button>
              <button
                type="button"
                onClick={() => triggerAction('come_closer')}
                className="px-2 py-1 text-[11px] font-medium bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                Come Closer
              </button>
              <button
                type="button"
                onClick={() => triggerAction('look_at_user')}
                className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#171E2C] hover:bg-[#222C40] text-slate-200 rounded-md border border-white/10 cursor-pointer"
              >
                <Eye className="w-3 h-3 text-sky-400" />
                <span>Look</span>
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDockCollapsed((v) => !v)}
            className="px-3 py-1 text-[11px] font-medium text-slate-400 hover:text-slate-200 bg-[#111620]/95 border border-white/10 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {dockCollapsed ? 'Show Controls' : 'Hide Controls'}
          </button>
          {!dockCollapsed && (
            <button
              type="button"
              onClick={() => setMotionDrawerOpen((v) => !v)}
              className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white bg-[#111620]/95 border border-white/10 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Footprints className="w-3 h-3 text-amber-400" />
              <span>{motionDrawerOpen ? 'Hide Motion' : 'Motion Pad'}</span>
            </button>
          )}
        </div>

        {!dockCollapsed && (
          <div className="flex flex-wrap items-center justify-center gap-2 p-1.5 bg-[#10151F]/95 border border-white/12 rounded-xl shadow-lg">
            <button
              onClick={onToggleLive}
              disabled={liveConnecting}
              className={`flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                liveConnected
                  ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40 hover:bg-rose-500/30'
                  : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
              }`}
            >
              {liveConnected ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              <span>
                {liveConnecting
                  ? 'Connecting...'
                  : liveConnected
                    ? 'End Live Voice'
                    : 'Start Live Voice'}
              </span>
            </button>

            {onToggleHandsFree && (
              <button
                onClick={onToggleHandsFree}
                disabled={!handsFreeSupported}
                title={
                  handsFreeSupported
                    ? `Hands-Free wake word ("Hey ${soulName || 'Jarvis'}"), spoken approvals, and emergency stop`
                    : 'Wake-word speech recognition is unavailable in this browser'
                }
                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${
                  handsFreeEnabled
                    ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/45 hover:bg-cyan-500/30'
                    : 'bg-[#171E2C] text-slate-300 border-white/10 hover:text-white hover:border-white/20'
                }`}
              >
                {handsFreeEnabled ? <Ear className="w-3.5 h-3.5" /> : <EarOff className="w-3.5 h-3.5" />}
                <span>{handsFreeEnabled ? (liveConnected ? 'Hands-Free Live' : 'Wake Armed') : 'Hands-Free'}</span>
              </button>
            )}

            <button
              onClick={() => onToggleVision('screen')}
              title="Share screen feed with Jarvis-Soul"
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visionMode === 'screen'
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                  : 'bg-[#171E2C] text-slate-300 border-white/10 hover:text-white hover:border-white/20'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>{visionMode === 'screen' ? 'Stop Screen' : 'Share Screen'}</span>
            </button>

            <button
              onClick={() => onToggleVision('camera')}
              title="Stream camera feed to Jarvis-Soul"
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                visionMode === 'camera'
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                  : 'bg-[#171E2C] text-slate-300 border-white/10 hover:text-white hover:border-white/20'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{visionMode === 'camera' ? 'Stop Cam' : 'Camera'}</span>
            </button>

            <button
              onClick={onToggleAutoSpeak}
              title="Toggle voice replies for text chat"
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                autoSpeak
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                  : 'bg-[#171E2C] text-slate-400 border-white/10 hover:text-slate-200'
              }`}
            >
              {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              <span>{autoSpeak ? 'Voice On' : 'Voice Off'}</span>
            </button>

            <button
              onClick={() => resetCamFnRef.current?.()}
              title="Reset 3D camera"
              className="p-2 text-slate-400 hover:text-white bg-[#171E2C] border border-white/10 rounded-lg transition-colors shrink-0 cursor-pointer"
              aria-label="Reset camera"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
