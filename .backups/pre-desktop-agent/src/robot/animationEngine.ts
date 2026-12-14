import * as THREE from 'three';
import {
  PresenceState,
  RobotActionCommand,
  RobotAnimationState,
} from '../types/jarvis';
import { ArmRig, HumanoidRobotRig, LegRig } from './humanoidRig';
import { LegIKOutput, solveLegIK } from './ikSolver';
import { RobotMaterialLibrary } from './materials';

export interface ManualMotionInput {
  forward: number; // -1 .. 1
  strafe: number; // -1 .. 1
  turn: number; // -1 (left/+yaw) .. 1 (right/-yaw)
  run: boolean;
}

export interface EngineTelemetry {
  animationState: RobotAnimationState;
  posture: 'standing' | 'sitting' | 'kneeling';
  speedMps: number;
  position: { x: number; z: number };
}

interface ActiveTimedAction {
  type: 'WAVING' | 'POINTING' | 'LOOK_AROUND' | 'WALK_TIMED' | 'TURN_TARGET' | 'NAV_TO';
  remaining: number;
  duration: number;
  forward?: number;
  strafe?: number;
  turn?: number;
  run?: boolean;
  targetX?: number;
  targetZ?: number;
  targetYaw?: number;
  followUp?: 'sit' | 'wave' | 'look_user';
}

const ARENA_RADIUS = 4.1;
const WALK_SPEED = 1.25;
const BACK_SPEED = 0.85;
const STRAFE_SPEED = 0.85;
const RUN_SPEED = 2.85;
const TURN_SPEED = 1.95;

const STATE_ACCENT_HEX: Record<RobotAnimationState, number> = {
  IDLE: 0xf59e0b,
  LISTENING: 0x38bdf8,
  THINKING: 0xfbbf24,
  SPEAKING: 0xf97316,
  WALKING: 0x10b981,
  RUNNING: 0x34d399,
  TURNING: 0x38bdf8,
  WAVING: 0xf59e0b,
  SITTING: 0xf59e0b,
  STANDING: 0xf59e0b,
  POINTING: 0x38bdf8,
};

function normalizeAngle(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

export class HumanoidAnimationEngine {
  private rig: HumanoidRobotRig;
  private mats: RobotMaterialLibrary;

  private animationState: RobotAnimationState = 'IDLE';
  private posture: 'standing' | 'sitting' | 'kneeling' = 'standing';
  private presenceState: PresenceState = 'idle';

  private manual: ManualMotionInput = { forward: 0, strafe: 0, turn: 0, run: false };
  private activeAction: ActiveTimedAction | null = null;
  private commandQueue: Array<{ command: RobotActionCommand; durationSec?: number }> = [];
  private pendingStandCallback: (() => void) | null = null;
  private standTransitionTimer = 0;

  // World root locomotion state
  private posX = 0;
  private posZ = 0.35;
  private yaw = 0; // 0 = facing +Z (toward user camera)
  private velForward = 0;
  private velStrafe = 0;
  private velTurn = 0;
  private gaitPhase = 0;
  private speedMps = 0;

  // Gaze, idle & blink timers
  private pointerNdcX = 0;
  private pointerNdcY = 0;
  private smoothGazeX = 0;
  private smoothGazeY = 0;
  private nextBlinkAt = 2.6;
  private blinkProgress = 0;
  private elapsed = 0;

  // Smoothed pose parameters
  private sitBlend = 0;
  private kneelBlend = 0;
  private waveBlend = 0;
  private pointBlend = 0;
  private speakBlend = 0;
  private thinkBlend = 0;
  private listenBlend = 0;

  // Pre-allocated scratch objects (zero per-frame GC allocations)
  private readonly ikLeft: LegIKOutput = {
    hipPitch: 0,
    hipRoll: 0,
    kneePitch: 0,
    ankleCompPitch: 0,
  };
  private readonly ikRight: LegIKOutput = {
    hipPitch: 0,
    hipRoll: 0,
    kneePitch: 0,
    ankleCompPitch: 0,
  };
  private readonly scratchColor = new THREE.Color();

  constructor(rig: HumanoidRobotRig, mats: RobotMaterialLibrary) {
    this.rig = rig;
    this.mats = mats;
    this.rig.root.position.set(this.posX, 0, this.posZ);
    this.rig.root.rotation.y = this.yaw;
  }

  public setPresenceState(state: PresenceState) {
    this.presenceState = state;
  }

  public setPointerLook(nx: number, ny: number) {
    this.pointerNdcX = THREE.MathUtils.clamp(nx, -1, 1);
    this.pointerNdcY = THREE.MathUtils.clamp(ny, -1, 1);
  }

  public setManualControl(input: Partial<ManualMotionInput>) {
    if (input.forward !== undefined) this.manual.forward = THREE.MathUtils.clamp(input.forward, -1, 1);
    if (input.strafe !== undefined) this.manual.strafe = THREE.MathUtils.clamp(input.strafe, -1, 1);
    if (input.turn !== undefined) this.manual.turn = THREE.MathUtils.clamp(input.turn, -1, 1);
    if (input.run !== undefined) this.manual.run = input.run;

    const hasMotion =
      Math.abs(this.manual.forward) > 0.05 ||
      Math.abs(this.manual.strafe) > 0.05 ||
      Math.abs(this.manual.turn) > 0.05;
    if (hasMotion) {
      this.activeAction = null;
      this.commandQueue.length = 0;
      if (this.posture !== 'standing') {
        this.triggerStandUp();
      }
    }
  }

  private triggerStandUp(afterStand?: () => void) {
    if (this.posture === 'standing') {
      afterStand?.();
      return;
    }
    this.posture = 'standing';
    this.standTransitionTimer = 0.6;
    this.pendingStandCallback = afterStand || null;
  }

  public enqueueCommand(command: RobotActionCommand, durationSec?: number, immediate = false) {
    if (command === 'stop') {
      this.manual = { forward: 0, strafe: 0, turn: 0, run: false };
      this.activeAction = null;
      this.commandQueue.length = 0;
      this.pendingStandCallback = null;
      return;
    }

    if (immediate) {
      this.commandQueue.length = 0;
      this.activeAction = null;
    } else if (this.activeAction || this.standTransitionTimer > 0) {
      this.commandQueue.push({ command, durationSec });
      return;
    }

    this.startCommandNow(command, durationSec);
  }

  private startCommandNow(command: RobotActionCommand, durationSec?: number) {
    if (command === 'stand') {
      this.activeAction = null;
      this.triggerStandUp();
      return;
    }

    if (command === 'sit') {
      this.manual = { forward: 0, strafe: 0, turn: 0, run: false };
      const benchPos = this.rig.benchPosition;
      const sitSpotX = benchPos.x;
      const sitSpotZ = benchPos.z + 0.34;
      const dist = Math.hypot(sitSpotX - this.posX, sitSpotZ - this.posZ);
      const startSit = () => {
        if (dist > 0.25) {
          this.activeAction = {
            type: 'NAV_TO',
            remaining: 6.0,
            duration: 6.0,
            targetX: sitSpotX,
            targetZ: sitSpotZ,
            targetYaw: 0,
            followUp: 'sit',
          };
        } else {
          this.posture = 'sitting';
          this.activeAction = {
            type: 'TURN_TARGET',
            remaining: 0.9,
            duration: 0.9,
            targetYaw: 0,
          };
        }
      };
      if (this.posture === 'kneeling') {
        this.triggerStandUp(startSit);
      } else {
        startSit();
      }
      return;
    }

    if (command === 'kneel') {
      this.manual = { forward: 0, strafe: 0, turn: 0, run: false };
      this.activeAction = null;
      this.posture = 'kneeling';
      return;
    }

    if (command === 'wave') {
      this.activeAction = {
        type: 'WAVING',
        remaining: durationSec || 2.6,
        duration: durationSec || 2.6,
      };
      return;
    }

    if (command === 'point') {
      this.activeAction = {
        type: 'POINTING',
        remaining: durationSec || 2.4,
        duration: durationSec || 2.4,
      };
      return;
    }

    if (command === 'look_around') {
      this.activeAction = {
        type: 'LOOK_AROUND',
        remaining: durationSec || 3.4,
        duration: durationSec || 3.4,
      };
      return;
    }

    if (command === 'look_at_user') {
      this.activeAction = {
        type: 'TURN_TARGET',
        remaining: 1.4,
        duration: 1.4,
        targetYaw: 0,
      };
      return;
    }

    if (command === 'come_closer') {
      const goCloser = () => {
        this.activeAction = {
          type: 'NAV_TO',
          remaining: 5.0,
          duration: 5.0,
          targetX: 0,
          targetZ: 1.85,
          targetYaw: 0,
          followUp: 'look_user',
        };
      };
      if (this.posture !== 'standing') {
        this.triggerStandUp(goCloser);
      } else {
        goCloser();
      }
      return;
    }

    // Locomotion commands
    const startLocomotion = () => {
      const dur = durationSec || (command === 'turn_left' || command === 'turn_right' ? 1.1 : 1.8);
      if (command === 'walk_forward') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: 1, strafe: 0, turn: 0, run: false };
      } else if (command === 'walk_backward') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: -1, strafe: 0, turn: 0, run: false };
      } else if (command === 'strafe_left') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: 0, strafe: 1, turn: 0, run: false };
      } else if (command === 'strafe_right') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: 0, strafe: -1, turn: 0, run: false };
      } else if (command === 'run_forward') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: 1, strafe: 0, turn: 0, run: true };
      } else if (command === 'turn_left') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: 0, strafe: 0, turn: 1, run: false };
      } else if (command === 'turn_right') {
        this.activeAction = { type: 'WALK_TIMED', remaining: dur, duration: dur, forward: 0, strafe: 0, turn: -1, run: false };
      }
    };

    if (this.posture !== 'standing') {
      this.triggerStandUp(startLocomotion);
    } else {
      startLocomotion();
    }
  }

  public getPosition(): { x: number; z: number; yaw: number } {
    return { x: this.posX, z: this.posZ, yaw: this.yaw };
  }

  public getTelemetry(): EngineTelemetry {
    return {
      animationState: this.animationState,
      posture: this.posture,
      speedMps: this.speedMps,
      position: { x: this.posX, z: this.posZ },
    };
  }

  public update(dtRaw: number, audioLevel: number) {
    const dt = Math.min(dtRaw, 0.08);
    this.elapsed += dt;

    if (this.standTransitionTimer > 0) {
      this.standTransitionTimer = Math.max(0, this.standTransitionTimer - dt);
      if (this.standTransitionTimer === 0 && this.pendingStandCallback) {
        const cb = this.pendingStandCallback;
        this.pendingStandCallback = null;
        cb();
      }
    }

    // 1. Resolve target velocity from active timed command or manual input
    let cmdForward = this.manual.forward;
    let cmdStrafe = this.manual.strafe;
    let cmdTurn = this.manual.turn;
    let cmdRun = this.manual.run;

    if (this.activeAction) {
      this.activeAction.remaining -= dt;
      if (this.activeAction.type === 'WALK_TIMED') {
        cmdForward = this.activeAction.forward || 0;
        cmdStrafe = this.activeAction.strafe || 0;
        cmdTurn = this.activeAction.turn || 0;
        cmdRun = Boolean(this.activeAction.run);
      } else if (this.activeAction.type === 'TURN_TARGET') {
        const diff = normalizeAngle((this.activeAction.targetYaw || 0) - this.yaw);
        if (Math.abs(diff) < 0.04) {
          this.yaw = this.activeAction.targetYaw || 0;
          cmdTurn = 0;
          this.activeAction.remaining = 0;
        } else {
          cmdTurn = THREE.MathUtils.clamp(diff * 2.2, -1, 1);
        }
      } else if (this.activeAction.type === 'NAV_TO') {
        const tx = this.activeAction.targetX ?? 0;
        const tz = this.activeAction.targetZ ?? 0;
        const dx = tx - this.posX;
        const dz = tz - this.posZ;
        const dist = Math.hypot(dx, dz);
        if (dist < 0.14) {
          this.posX = tx;
          this.posZ = tz;
          const followUp = this.activeAction.followUp;
          if (followUp === 'sit') {
            this.posture = 'sitting';
            this.activeAction = {
              type: 'TURN_TARGET',
              remaining: 0.9,
              duration: 0.9,
              targetYaw: this.activeAction.targetYaw ?? 0,
            };
          } else if (followUp === 'look_user') {
            this.activeAction = {
              type: 'TURN_TARGET',
              remaining: 1.0,
              duration: 1.0,
              targetYaw: 0,
            };
          } else {
            this.activeAction = null;
          }
        } else {
          const desiredYaw = Math.atan2(dx, dz);
          const yawErr = normalizeAngle(desiredYaw - this.yaw);
          cmdTurn = THREE.MathUtils.clamp(yawErr * 2.1, -1, 1);
          if (Math.abs(yawErr) < 0.85) {
            cmdForward = THREE.MathUtils.clamp(dist * 1.4, 0.35, 1);
          }
        }
      }

      if (this.activeAction && this.activeAction.remaining <= 0) {
        this.activeAction = null;
        if (this.commandQueue.length > 0) {
          const next = this.commandQueue.shift()!;
          this.startCommandNow(next.command, next.durationSec);
        }
      }
    }

    if (!this.activeAction && this.standTransitionTimer === 0 && this.commandQueue.length > 0) {
      const next = this.commandQueue.shift()!;
      this.startCommandNow(next.command, next.durationSec);
    }

    // Auto-orient gently toward user camera when actively listening and stationary
    if (
      this.presenceState === 'listening' &&
      !this.activeAction &&
      this.posture === 'standing' &&
      Math.abs(cmdForward) < 0.01 &&
      Math.abs(cmdStrafe) < 0.01 &&
      Math.abs(cmdTurn) < 0.01
    ) {
      const faceUserYaw = Math.atan2(-this.posX, Math.max(1.2, 4.0 - this.posZ));
      const err = normalizeAngle(faceUserYaw - this.yaw);
      if (Math.abs(err) > 0.05) {
        cmdTurn = THREE.MathUtils.clamp(err * 1.4, -0.7, 0.7);
      }
    }

    // 2. Smooth velocity damping & world locomotion inside bounded arena
    const isSeatedOrKneeling = this.posture !== 'standing' || this.standTransitionTimer > 0.25;
    const maxFwd = isSeatedOrKneeling
      ? 0
      : cmdForward >= 0
        ? cmdRun
          ? RUN_SPEED
          : WALK_SPEED
        : BACK_SPEED;
    const targetVelFwd = isSeatedOrKneeling ? 0 : cmdForward * maxFwd;
    const targetVelStrafe = isSeatedOrKneeling ? 0 : cmdStrafe * STRAFE_SPEED;
    const targetVelTurn = this.posture === 'kneeling' ? 0 : cmdTurn * TURN_SPEED;

    this.velForward = THREE.MathUtils.damp(this.velForward, targetVelFwd, 9, dt);
    this.velStrafe = THREE.MathUtils.damp(this.velStrafe, targetVelStrafe, 9, dt);
    this.velTurn = THREE.MathUtils.damp(this.velTurn, targetVelTurn, 10, dt);

    this.yaw = normalizeAngle(this.yaw + this.velTurn * dt);

    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const worldVx = this.velForward * sinY + this.velStrafe * cosY;
    const worldVz = this.velForward * cosY - this.velStrafe * sinY;

    let nextX = this.posX + worldVx * dt;
    let nextZ = this.posZ + worldVz * dt;

    // Keep robot inside permitted virtual studio arena (and avoid clipping through bench)
    const radial = Math.hypot(nextX, nextZ);
    if (radial > ARENA_RADIUS) {
      const clampScale = ARENA_RADIUS / radial;
      nextX *= clampScale;
      nextZ *= clampScale;
      this.velForward *= 0.4;
      this.velStrafe *= 0.4;
    }

    this.posX = nextX;
    this.posZ = nextZ;
    this.rig.root.position.set(this.posX, 0, this.posZ);
    this.rig.root.rotation.y = this.yaw;

    const linearSpeed = Math.hypot(this.velForward, this.velStrafe);
    this.speedMps = linearSpeed;

    // Advance gait phase strictly proportional to ground velocity to prevent floor sliding
    if (linearSpeed > 0.04) {
      const sign = this.velForward < -0.15 ? -1 : 1;
      const strideLen = linearSpeed > 1.75 ? 1.52 : 0.88;
      this.gaitPhase += sign * (linearSpeed / strideLen) * Math.PI * 2 * dt;
    } else if (Math.abs(this.velTurn) > 0.12) {
      // Stepping turn cadence
      this.gaitPhase += Math.abs(this.velTurn) * 2.8 * dt;
    }

    // 3. Determine primary Animation State Machine state
    const isSpeakingActive = this.presenceState === 'speaking' || audioLevel > 0.06;
    if (linearSpeed > 1.75) {
      this.animationState = 'RUNNING';
    } else if (linearSpeed > 0.09) {
      this.animationState = 'WALKING';
    } else if (Math.abs(this.velTurn) > 0.14 && this.posture === 'standing') {
      this.animationState = 'TURNING';
    } else if (this.standTransitionTimer > 0) {
      this.animationState = 'STANDING';
    } else if (this.posture === 'sitting') {
      this.animationState = 'SITTING';
    } else if (this.activeAction?.type === 'WAVING') {
      this.animationState = 'WAVING';
    } else if (this.activeAction?.type === 'POINTING') {
      this.animationState = 'POINTING';
    } else if (isSpeakingActive) {
      this.animationState = 'SPEAKING';
    } else if (this.presenceState === 'thinking') {
      this.animationState = 'THINKING';
    } else if (this.presenceState === 'listening') {
      this.animationState = 'LISTENING';
    } else {
      this.animationState = 'IDLE';
    }

    // 4. Update state blends smoothly
    this.sitBlend = THREE.MathUtils.damp(this.sitBlend, this.posture === 'sitting' ? 1 : 0, 6.5, dt);
    this.kneelBlend = THREE.MathUtils.damp(this.kneelBlend, this.posture === 'kneeling' ? 1 : 0, 6.5, dt);
    this.waveBlend = THREE.MathUtils.damp(this.waveBlend, this.animationState === 'WAVING' ? 1 : 0, 9, dt);
    this.pointBlend = THREE.MathUtils.damp(this.pointBlend, this.animationState === 'POINTING' ? 1 : 0, 9, dt);
    this.speakBlend = THREE.MathUtils.damp(
      this.speakBlend,
      isSpeakingActive && linearSpeed < 0.5 ? 1 : 0,
      8,
      dt,
    );
    this.thinkBlend = THREE.MathUtils.damp(
      this.thinkBlend,
      this.animationState === 'THINKING' ? 1 : 0,
      6,
      dt,
    );
    this.listenBlend = THREE.MathUtils.damp(
      this.listenBlend,
      this.animationState === 'LISTENING' ? 1 : 0,
      6,
      dt,
    );

    // 5. Update core & visor accent color
    this.scratchColor.setHex(STATE_ACCENT_HEX[this.animationState]);
    this.mats.coreEmissive.color.lerp(this.scratchColor, Math.min(1, dt * 6));
    this.mats.coreEmissive.emissive.lerp(this.scratchColor, Math.min(1, dt * 6));
    this.mats.coreEmissive.emissiveIntensity =
      1.35 + (isSpeakingActive ? audioLevel * 1.4 : 0) + (this.animationState === 'THINKING' ? 0.45 : 0);

    // 6. Blinking & gaze updates
    if (this.elapsed >= this.nextBlinkAt) {
      this.blinkProgress += dt / 0.14;
      if (this.blinkProgress >= 1) {
        this.blinkProgress = 0;
        this.nextBlinkAt = this.elapsed + 2.6 + Math.random() * 3.0;
      }
    }
    const blinkAmount = this.blinkProgress > 0 ? Math.sin(this.blinkProgress * Math.PI) : 0;

    let targetGazeX = this.pointerNdcX * 0.45;
    let targetGazeY = this.pointerNdcY * 0.3;
    if (this.activeAction?.type === 'LOOK_AROUND') {
      targetGazeX = Math.sin(this.elapsed * 2.4) * 0.85;
      targetGazeY = Math.cos(this.elapsed * 1.7) * 0.25;
    } else if (this.animationState === 'THINKING') {
      targetGazeX = 0.48;
      targetGazeY = -0.35;
    } else if (this.animationState === 'IDLE') {
      targetGazeX += Math.sin(this.elapsed * 0.65) * 0.18;
    }
    this.smoothGazeX = THREE.MathUtils.damp(this.smoothGazeX, targetGazeX, 6, dt);
    this.smoothGazeY = THREE.MathUtils.damp(this.smoothGazeY, targetGazeY, 6, dt);

    this.mats.visorFace.update({
      state: this.animationState,
      isSpeaking: isSpeakingActive,
      audioLevel,
      blinkAmount,
      gazeX: this.smoothGazeX,
      gazeY: this.smoothGazeY,
      time: this.elapsed,
    });

    // 7. Compute Lower Body & Pelvis Pose + Analytical 2-Bone Leg IK
    this.applyLowerBodyAndIK(linearSpeed);

    // 8. Compute Upper Body, Neck, Head & Articulated Arm/Finger Pose
    this.applyUpperBodyAndArms(linearSpeed, audioLevel);
  }

  private applyLowerBodyAndIK(linearSpeed: number) {
    const { hipHeightStanding, hipLateralOffset, thighLength, shinLength, ankleHeight } =
      this.rig.dimensions;
    const t = this.elapsed;
    const locoFactor = THREE.MathUtils.clamp(linearSpeed / WALK_SPEED, 0, 1);
    const runFactor = THREE.MathUtils.clamp((linearSpeed - WALK_SPEED) / (RUN_SPEED - WALK_SPEED), 0, 1);
    const turnLoco = this.posture === 'standing' ? THREE.MathUtils.clamp(Math.abs(this.velTurn) * 0.5, 0, 0.55) : 0;
    const stepBlend = Math.max(locoFactor, turnLoco);

    // Standing idle weight shift
    const idleWeightSway = Math.sin(t * 0.75) * 0.016 * (1 - stepBlend) * (1 - this.sitBlend) * (1 - this.kneelBlend);
    const breathBob = Math.sin(t * 2.0) * 0.004 * (1 - stepBlend);

    // Walk / run pelvis bob & lateral sway
    const walkBob = -Math.abs(Math.cos(this.gaitPhase)) * (0.022 + runFactor * 0.036) * locoFactor;
    const walkSwayX = Math.sin(this.gaitPhase) * 0.024 * locoFactor;
    const walkPitch = (0.04 + runFactor * 0.13) * locoFactor;

    // Sitting pelvis target (bench seat at y=0.48, z=-0.95 -> robot root z=-0.61 -> sit offset)
    const sitPelvisY = 0.56;
    const sitPelvisZ = -0.17;
    const kneelPelvisY = 0.53;

    let pelvisY = hipHeightStanding - 0.02 + breathBob + walkBob;
    pelvisY = THREE.MathUtils.lerp(pelvisY, sitPelvisY, this.sitBlend);
    pelvisY = THREE.MathUtils.lerp(pelvisY, kneelPelvisY, this.kneelBlend);

    const pelvisX = idleWeightSway + walkSwayX;
    const pelvisZ = THREE.MathUtils.lerp(0, sitPelvisZ, this.sitBlend);

    this.rig.pelvis.position.set(pelvisX, pelvisY, pelvisZ);
    this.rig.pelvis.rotation.set(
      walkPitch * (1 - this.sitBlend),
      Math.sin(this.gaitPhase) * 0.07 * locoFactor * (1 - this.sitBlend),
      -idleWeightSway * 1.1 + Math.sin(this.gaitPhase) * 0.035 * locoFactor,
    );

    // Contact shadow tracks pelvis ground center
    this.rig.contactShadow.position.set(pelvisX * 0.5, 0.004, pelvisZ * 0.5);
    const shadowScale = 1 - runFactor * 0.14 + this.sitBlend * 0.15;
    this.rig.contactShadow.scale.set(shadowScale, shadowScale, 1);

    // Foot targets in WORLD-aligned height (y = ankleHeight when planted on floor)
    const strideReach = (0.24 + runFactor * 0.18) * locoFactor + turnLoco * 0.05;
    const footLiftMax = (0.085 + runFactor * 0.11) * locoFactor + turnLoco * 0.045;
    const strafeAmp = THREE.MathUtils.clamp(this.velStrafe / STRAFE_SPEED, -1, 1) * 0.15;

    const solveSideLeg = (
      leg: LegRig,
      side: 1 | -1,
      phaseOffset: number,
      ikOut: LegIKOutput,
    ) => {
      const p = this.gaitPhase + phaseOffset;
      const sinP = Math.sin(p);
      const cosP = Math.cos(p);

      // Swing phase when cosP > 0 (foot advancing forward), stance when cosP <= 0
      const swingLift = Math.max(0, cosP) * footLiftMax;

      // Stand / Walk world foot position relative to root
      let footWorldY = ankleHeight + swingLift;
      let footLocalZ = sinP * strideReach;
      let footLocalX = side * hipLateralOffset * 1.04 + sinP * strafeAmp;

      // Sitting foot placement firmly on y=0 floor in front of bench
      const sitFootZ = 0.28;
      const sitFootY = ankleHeight;
      const sitFootX = side * hipLateralOffset * 1.12;

      footWorldY = THREE.MathUtils.lerp(footWorldY, sitFootY, this.sitBlend);
      footLocalZ = THREE.MathUtils.lerp(footLocalZ, sitFootZ, this.sitBlend);
      footLocalX = THREE.MathUtils.lerp(footLocalX, sitFootX, this.sitBlend);

      // Kneeling: Left leg forward planted (side === 1), Right leg kneeling back (side === -1)
      if (this.kneelBlend > 0.01) {
        const kFootZ = side === 1 ? 0.29 : -0.34;
        const kFootY = side === 1 ? ankleHeight : 0.11;
        footWorldY = THREE.MathUtils.lerp(footWorldY, kFootY, this.kneelBlend);
        footLocalZ = THREE.MathUtils.lerp(footLocalZ, kFootZ, this.kneelBlend);
      }

      // Convert desired foot ankle position into hip-relative coordinates
      const targetRelX = footLocalX - (pelvisX + side * hipLateralOffset);
      const targetRelY = footWorldY - pelvisY;
      const targetRelZ = footLocalZ - pelvisZ;

      solveLegIK(
        {
          targetLocalX: targetRelX,
          targetLocalY: targetRelY,
          targetLocalZ: targetRelZ,
          thighLength,
          shinLength,
        },
        ikOut,
      );

      leg.hip.rotation.set(ikOut.hipPitch, 0, ikOut.hipRoll);
      leg.knee.rotation.x = ikOut.kneePitch;

      // Heel-strike & toe-off ankle roll during walking/running
      const heelStrike = Math.max(0, sinP) * (0.16 + runFactor * 0.1) * locoFactor;
      const toePush = Math.max(0, -sinP) * (0.22 + runFactor * 0.15) * locoFactor;
      const ankleTilt = (-heelStrike + toePush) * (1 - this.sitBlend) * (1 - this.kneelBlend);

      leg.ankle.rotation.x = ikOut.ankleCompPitch - this.rig.pelvis.rotation.x + ankleTilt;
      leg.toe.rotation.x = -toePush * 0.85 * (1 - this.sitBlend);
    };

    solveSideLeg(this.rig.leftLeg, 1, 0, this.ikLeft);
    solveSideLeg(this.rig.rightLeg, -1, Math.PI, this.ikRight);
  }

  private applyUpperBodyAndArms(linearSpeed: number, audioLevel: number) {
    const t = this.elapsed;
    const locoFactor = THREE.MathUtils.clamp(linearSpeed / WALK_SPEED, 0, 1);
    const runFactor = THREE.MathUtils.clamp((linearSpeed - WALK_SPEED) / (RUN_SPEED - WALK_SPEED), 0, 1);
    const breath = Math.sin(t * 2.0);

    // Waist & Chest counter-twist + breathing + standing-up lean
    const standLean = this.standTransitionTimer > 0 ? Math.sin((this.standTransitionTimer / 0.6) * Math.PI) * 0.25 : 0;
    const torsoCounterYaw = -Math.sin(this.gaitPhase) * (0.11 + runFactor * 0.08) * locoFactor;
    const speakPitch = Math.sin(t * 3.1) * (0.02 + audioLevel * 0.05) * this.speakBlend;
    const sitBackLean = -0.05 * this.sitBlend;

    this.rig.waist.rotation.set(
      standLean + sitBackLean + speakPitch * 0.5,
      torsoCounterYaw * 0.5,
      -Math.sin(this.gaitPhase) * 0.025 * locoFactor,
    );
    this.rig.chest.rotation.set(
      breath * 0.014 + speakPitch * 0.5 + runFactor * 0.08,
      torsoCounterYaw * 0.5,
      0,
    );

    // Articulated 2-DOF Neck & Head
    const targetNeckYaw =
      this.smoothGazeX * 0.42 +
      Math.sin(t * 1.9) * 0.08 * this.speakBlend +
      (this.activeAction?.type === 'LOOK_AROUND' ? Math.sin(t * 1.8) * 0.45 : 0);
    const targetNeckPitch =
      this.smoothGazeY * 0.22 +
      Math.sin(t * 3.4) * (0.03 + audioLevel * 0.09) * this.speakBlend -
      0.08 * this.thinkBlend +
      0.05 * this.listenBlend;
    const targetHeadRoll =
      0.09 * this.listenBlend - 0.06 * this.thinkBlend + Math.sin(t * 1.4) * 0.04 * this.speakBlend;

    this.rig.neckLower.rotation.set(targetNeckPitch * 0.4, targetNeckYaw * 0.45, targetHeadRoll * 0.35);
    this.rig.neckUpper.rotation.set(targetNeckPitch * 0.6, targetNeckYaw * 0.55, targetHeadRoll * 0.65);
    this.rig.head.rotation.set(0, 0, 0);

    // Arms & Fingers
    const setFingerCurl = (
      arm: ArmRig,
      side: 1 | -1,
      curl: number,
      thumbCurl = curl * 0.65,
      indexCurl = curl,
    ) => {
      arm.thumb.base.rotation.z = -side * thumbCurl * 0.45;
      arm.thumb.tip.rotation.z = -side * thumbCurl * 0.55;
      arm.index.base.rotation.z = -side * indexCurl;
      arm.index.tip.rotation.z = -side * indexCurl * 0.85;
      arm.middle.base.rotation.z = -side * curl;
      arm.middle.tip.rotation.z = -side * curl * 0.85;
      arm.ringPinky.base.rotation.z = -side * curl * 1.05;
      arm.ringPinky.tip.rotation.z = -side * curl * 0.9;
    };

    const poseArm = (arm: ArmRig, side: 1 | -1, gaitPhaseOffset: number) => {
      // Base relaxed natural stance
      let shX = 0.05 + breath * 0.012;
      let shY = 0;
      let shZ = side * (0.11 + breath * 0.01);
      let elX = -0.26 - breath * 0.02;
      let wrX = 0;
      let wrY = side * 0.14;
      let wrZ = 0;
      let curl = 0.38;

      // Walking / running opposite arm swing
      if (locoFactor > 0.01) {
        const swing = Math.sin(this.gaitPhase + gaitPhaseOffset);
        const swingAmp = 0.38 + runFactor * 0.45;
        shX = THREE.MathUtils.lerp(shX, swing * swingAmp, locoFactor);
        elX = THREE.MathUtils.lerp(
          elX,
          -0.25 - Math.max(0, -swing) * 0.32 - runFactor * 0.95,
          locoFactor,
        );
        curl = THREE.MathUtils.lerp(curl, 0.45 + runFactor * 0.45, locoFactor);
      }

      // Sitting resting forearms on lap
      if (this.sitBlend > 0.01) {
        shX = THREE.MathUtils.lerp(shX, -0.35, this.sitBlend);
        shZ = THREE.MathUtils.lerp(shZ, side * 0.16, this.sitBlend);
        elX = THREE.MathUtils.lerp(elX, -0.92, this.sitBlend);
        wrY = THREE.MathUtils.lerp(wrY, side * 0.45, this.sitBlend);
      }

      // Speaking conversational hand gestures (layered gracefully)
      if (this.speakBlend > 0.01) {
        const gWave = Math.sin(t * 3.8 + (side === 1 ? 0 : 1.4));
        const gLift = 0.45 + audioLevel * 0.45;
        shX = THREE.MathUtils.lerp(shX, -0.38 - gWave * 0.14 * gLift, this.speakBlend);
        shZ = THREE.MathUtils.lerp(shZ, side * (0.19 + gWave * 0.06), this.speakBlend);
        elX = THREE.MathUtils.lerp(elX, -1.05 - Math.cos(t * 4.4) * 0.18 * gLift, this.speakBlend);
        wrY = THREE.MathUtils.lerp(wrY, side * (0.55 + gWave * 0.2), this.speakBlend);
        curl = THREE.MathUtils.lerp(curl, 0.2, this.speakBlend);
      }

      // Thinking pose (right arm raises toward chin)
      if (this.thinkBlend > 0.01 && side === -1) {
        shX = THREE.MathUtils.lerp(shX, -0.82, this.thinkBlend);
        shZ = THREE.MathUtils.lerp(shZ, 0.12, this.thinkBlend);
        elX = THREE.MathUtils.lerp(elX, -1.85, this.thinkBlend);
        wrY = THREE.MathUtils.lerp(wrY, -0.4, this.thinkBlend);
        curl = THREE.MathUtils.lerp(curl, 0.65, this.thinkBlend);
      }

      // Waving pose (right arm overhead friendly wave)
      if (this.waveBlend > 0.01 && side === -1) {
        const waveOsc = Math.sin(t * 7.2) * 0.35;
        shX = THREE.MathUtils.lerp(shX, -0.45, this.waveBlend);
        shZ = THREE.MathUtils.lerp(shZ, -1.95 + waveOsc * 0.25, this.waveBlend);
        elX = THREE.MathUtils.lerp(elX, -0.95 + waveOsc * 0.65, this.waveBlend);
        wrZ = THREE.MathUtils.lerp(wrZ, waveOsc * 0.35, this.waveBlend);
        curl = THREE.MathUtils.lerp(curl, 0.08, this.waveBlend);
      }

      // Pointing pose (right arm extended forward with index finger extended)
      if (this.pointBlend > 0.01 && side === -1) {
        shX = THREE.MathUtils.lerp(shX, -1.42, this.pointBlend);
        shZ = THREE.MathUtils.lerp(shZ, -0.06, this.pointBlend);
        elX = THREE.MathUtils.lerp(elX, -0.14, this.pointBlend);
        wrY = THREE.MathUtils.lerp(wrY, -0.25, this.pointBlend);
        setFingerCurl(arm, side, 0.85, 0.5, 0.04);
      } else {
        setFingerCurl(arm, side, curl);
      }

      arm.clavicle.rotation.z = side * (0.04 + Math.max(0, -shZ) * 0.12);
      arm.shoulder.rotation.set(shX, shY, shZ);
      arm.elbow.rotation.x = elX;
      arm.wrist.rotation.set(wrX, wrY, wrZ);
    };

    poseArm(this.rig.leftArm, 1, Math.PI);
    poseArm(this.rig.rightArm, -1, 0);
  }
}
