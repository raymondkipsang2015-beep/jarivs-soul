import * as THREE from 'three';

export interface LegIKInput {
  /** Target ankle offset relative to hip pivot in robot-local space (x: side, y: down-negative, z: forward-positive) */
  targetLocalX: number;
  targetLocalY: number;
  targetLocalZ: number;
  thighLength: number;
  shinLength: number;
}

export interface LegIKOutput {
  hipPitch: number;
  hipRoll: number;
  kneePitch: number;
  ankleCompPitch: number;
}

/**
 * Analytical 2-bone leg IK solver using law of cosines.
 * Right-handed convention (+Y up, +Z forward, +X robot-left):
 * - Forward leg swing is NEGATIVE rotation.x
 * - Natural knee flexion (shin swings back) is POSITIVE rotation.x
 */
export function solveLegIK(input: LegIKInput, out: LegIKOutput): LegIKOutput {
  const { targetLocalX, targetLocalY, targetLocalZ, thighLength: L1, shinLength: L2 } = input;

  // Lateral roll so hip tracks horizontal offset gently
  const horizDown = Math.max(0.15, Math.hypot(targetLocalY, targetLocalZ));
  out.hipRoll = Math.atan2(targetLocalX, horizDown);

  // Effective distance in sagittal plane (projected along leg axis)
  const sagittalDist = Math.hypot(targetLocalY, targetLocalZ);
  const rawDist = Math.hypot(targetLocalX, sagittalDist);
  const maxReach = (L1 + L2) * 0.996;
  const minReach = Math.abs(L1 - L2) + 0.08;
  const d = THREE.MathUtils.clamp(rawDist, minReach, maxReach);

  // Law of cosines for knee interior angle -> kneePitch = PI - interior
  const cosKnee = THREE.MathUtils.clamp(
    (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2),
    -0.995,
    0.995,
  );
  const kneeInterior = Math.acos(cosKnee);
  const kneePitch = THREE.MathUtils.clamp(Math.PI - kneeInterior, 0.04, 2.38);

  // Angle from straight-down (-Y) toward forward (+Z)
  // atan2(z, -y): >0 when target is in front (+Z), <0 when behind (-Z)
  const dirAngle = Math.atan2(targetLocalZ, Math.max(0.05, -targetLocalY));

  // Hip offset angle above direct hip->ankle line
  const cosHipOffset = THREE.MathUtils.clamp(
    (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d),
    -0.995,
    0.995,
  );
  const hipOffset = Math.acos(cosHipOffset);

  // Forward thigh swing is negative rotation.x
  const hipPitch = -(dirAngle + hipOffset);

  // Keep foot level relative to ground before adding heel-strike / toe-off offset
  const ankleCompPitch = -(hipPitch + kneePitch);

  out.hipPitch = hipPitch;
  out.kneePitch = kneePitch;
  out.ankleCompPitch = ankleCompPitch;
  return out;
}
