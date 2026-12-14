import * as THREE from 'three';
import { RobotMaterialLibrary } from './materials';

export interface FingerRig {
  base: THREE.Group;
  tip: THREE.Group;
}

export interface ArmRig {
  clavicle: THREE.Group;
  shoulder: THREE.Group;
  elbow: THREE.Group;
  wrist: THREE.Group;
  thumb: FingerRig;
  index: FingerRig;
  middle: FingerRig;
  ringPinky: FingerRig;
}

export interface LegRig {
  hip: THREE.Group;
  knee: THREE.Group;
  ankle: THREE.Group;
  toe: THREE.Group;
}

export interface HumanoidRobotRig {
  root: THREE.Group;
  pelvis: THREE.Group;
  waist: THREE.Group;
  chest: THREE.Group;
  neckLower: THREE.Group;
  neckUpper: THREE.Group;
  head: THREE.Group;
  leftArm: ArmRig;
  rightArm: ArmRig;
  leftLeg: LegRig;
  rightLeg: LegRig;
  coreReactorMesh: THREE.Mesh;
  contactShadow: THREE.Mesh;
  benchPosition: THREE.Vector3;
  benchYaw: number;
  dimensions: {
    hipHeightStanding: number;
    hipLateralOffset: number;
    thighLength: number;
    shinLength: number;
    ankleHeight: number;
  };
  setShadowsEnabled: (enabled: boolean) => void;
  dispose: () => void;
}

export interface StudioBayEnvironment {
  group: THREE.Group;
  benchGroup: THREE.Group;
  benchPosition: THREE.Vector3;
  benchSeatHeight: number;
  setShadowsEnabled: (enabled: boolean) => void;
  dispose: () => void;
}

function createRoundedPlateShape(w: number, h: number, r: number): THREE.Shape {
  const hw = w / 2;
  const hh = h / 2;
  const radius = Math.min(r, hw * 0.45, hh * 0.45);
  const s = new THREE.Shape();
  s.moveTo(-hw + radius, -hh);
  s.lineTo(hw - radius, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + radius);
  s.lineTo(hw, hh - radius);
  s.quadraticCurveTo(hw, hh, hw - radius, hh);
  s.lineTo(-hw + radius, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - radius);
  s.lineTo(-hw, -hh + radius);
  s.quadraticCurveTo(-hw, -hh, -hw + radius, -hh);
  return s;
}

function makeBeveledPlate(
  w: number,
  h: number,
  depth: number,
  bevel: number,
): THREE.ExtrudeGeometry {
  const shape = createRoundedPlateShape(w, h, Math.min(w, h) * 0.22);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 8,
  });
  geo.center();
  return geo;
}

export function buildHumanoidRobotRig(mats: RobotMaterialLibrary): HumanoidRobotRig {
  const geometries: THREE.BufferGeometry[] = [];
  const shadowCasters: THREE.Mesh[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const makeMesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    castShadow = true,
  ): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    if (castShadow) {
      m.castShadow = true;
      shadowCasters.push(m);
    }
    m.receiveShadow = true;
    return m;
  };

  const dimensions = {
    hipHeightStanding: 0.935,
    hipLateralOffset: 0.105,
    thighLength: 0.43,
    shinLength: 0.42,
    ankleHeight: 0.085,
  };

  const root = new THREE.Group();

  // Ground contact shadow beneath robot
  const shadowGeo = trackGeo(new THREE.PlaneGeometry(1.15, 1.15));
  const contactShadow = new THREE.Mesh(shadowGeo, mats.contactShadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.004;
  root.add(contactShadow);

  // ================= PELVIS & HIP CHASSIS =================
  const pelvis = new THREE.Group();
  pelvis.position.set(0, dimensions.hipHeightStanding, 0);
  root.add(pelvis);

  const pelvisCore = makeMesh(
    trackGeo(makeBeveledPlate(0.24, 0.12, 0.14, 0.015)),
    mats.ceramicDark,
  );
  pelvisCore.position.y = 0.02;
  pelvis.add(pelvisCore);

  const pelvisFrontPlate = makeMesh(
    trackGeo(makeBeveledPlate(0.16, 0.13, 0.05, 0.014)),
    mats.ceramicShell,
  );
  pelvisFrontPlate.position.set(0, 0.015, 0.068);
  pelvisFrontPlate.rotation.x = 0.12;
  pelvis.add(pelvisFrontPlate);

  const pelvisRearPlate = makeMesh(
    trackGeo(makeBeveledPlate(0.2, 0.12, 0.05, 0.012)),
    mats.ceramicShell,
  );
  pelvisRearPlate.position.set(0, 0.025, -0.072);
  pelvis.add(pelvisRearPlate);

  // Hip axle & gimbal rings
  const hipAxle = makeMesh(
    trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.25, 16)),
    mats.brushedTitanium,
  );
  hipAxle.rotation.z = Math.PI / 2;
  pelvis.add(hipAxle);

  // ================= WAIST & ABDOMEN =================
  const waist = new THREE.Group();
  waist.position.set(0, 0.095, 0);
  pelvis.add(waist);

  const spineColumn = makeMesh(
    trackGeo(new THREE.CylinderGeometry(0.062, 0.068, 0.16, 16)),
    mats.carbonActuator,
  );
  spineColumn.position.set(0, 0.075, -0.01);
  waist.add(spineColumn);

  // Twin lateral waist hydraulic pistons
  for (const side of [-1, 1]) {
    const pistonOuter = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.1, 12)),
      mats.brushedTitanium,
    );
    pistonOuter.position.set(side * 0.088, 0.055, 0.015);
    pistonOuter.rotation.z = side * 0.12;
    waist.add(pistonOuter);

    const pistonRod = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.01, 0.01, 0.14, 10)),
      mats.chromePiston,
    );
    pistonRod.position.set(side * 0.084, 0.08, 0.015);
    pistonRod.rotation.z = side * 0.12;
    waist.add(pistonRod);
  }

  // Ribbed abdominal flex armor
  for (let r = 0; r < 2; r++) {
    const abPlate = makeMesh(
      trackGeo(makeBeveledPlate(0.21 - r * 0.015, 0.048, 0.13, 0.008)),
      mats.ceramicDark,
    );
    abPlate.position.set(0, 0.05 + r * 0.058, 0.015);
    waist.add(abPlate);
  }

  // ================= UPPER TORSO / CHEST =================
  const chest = new THREE.Group();
  chest.position.set(0, 0.15, 0);
  waist.add(chest);

  const chestInnerFrame = makeMesh(
    trackGeo(makeBeveledPlate(0.32, 0.25, 0.17, 0.02)),
    mats.ceramicDark,
  );
  chestInnerFrame.position.set(0, 0.145, 0);
  chest.add(chestInnerFrame);

  // Layered pectoral ceramic armor plates (left & right)
  for (const side of [-1, 1]) {
    const pecPlate = makeMesh(
      trackGeo(makeBeveledPlate(0.15, 0.165, 0.05, 0.014)),
      mats.ceramicShell,
    );
    pecPlate.position.set(side * 0.088, 0.175, 0.085);
    pecPlate.rotation.y = -side * 0.16;
    pecPlate.rotation.x = -0.08;
    chest.add(pecPlate);

    const collarbone = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.022, 0.026, 0.18, 12)),
      mats.brushedTitanium,
    );
    collarbone.rotation.z = Math.PI / 2 - side * 0.18;
    collarbone.position.set(side * 0.115, 0.275, 0.03);
    chest.add(collarbone);
  }

  // Sternum & luminous arc-core reactor
  const reactorRing = makeMesh(
    trackGeo(new THREE.TorusGeometry(0.048, 0.01, 12, 28)),
    mats.brushedTitanium,
  );
  reactorRing.position.set(0, 0.165, 0.106);
  chest.add(reactorRing);

  const coreReactorMesh = makeMesh(
    trackGeo(new THREE.CylinderGeometry(0.038, 0.038, 0.018, 24)),
    mats.coreEmissive,
    false,
  );
  coreReactorMesh.rotation.x = Math.PI / 2;
  coreReactorMesh.position.set(0, 0.165, 0.102);
  chest.add(coreReactorMesh);

  // Dorsal spine & power pack
  const dorsalPack = makeMesh(
    trackGeo(makeBeveledPlate(0.2, 0.22, 0.075, 0.015)),
    mats.ceramicShell,
  );
  dorsalPack.position.set(0, 0.16, -0.105);
  chest.add(dorsalPack);

  const spineFin = makeMesh(
    trackGeo(makeBeveledPlate(0.045, 0.2, 0.04, 0.008)),
    mats.brushedTitanium,
  );
  spineFin.position.set(0, 0.165, -0.145);
  chest.add(spineFin);

  // ================= ARTICULATED NECK & HEAD =================
  const neckLower = new THREE.Group();
  neckLower.position.set(0, 0.285, 0);
  chest.add(neckLower);

  const neckCollar = makeMesh(
    trackGeo(new THREE.CylinderGeometry(0.072, 0.088, 0.045, 20)),
    mats.brushedTitanium,
  );
  neckCollar.position.y = 0.012;
  neckLower.add(neckCollar);

  const neckColumn = makeMesh(
    trackGeo(new THREE.CylinderGeometry(0.044, 0.052, 0.095, 16)),
    mats.carbonActuator,
  );
  neckColumn.position.y = 0.055;
  neckLower.add(neckColumn);

  for (const side of [-1, 1]) {
    const neckStrut = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.01, 0.01, 0.09, 10)),
      mats.chromePiston,
    );
    neckStrut.position.set(side * 0.038, 0.055, -0.015);
    neckStrut.rotation.z = side * 0.15;
    neckLower.add(neckStrut);
  }

  const neckUpper = new THREE.Group();
  neckUpper.position.set(0, 0.095, 0);
  neckLower.add(neckUpper);

  const head = new THREE.Group();
  head.position.set(0, 0.045, 0);
  neckUpper.add(head);

  // Cranial core & sculptural ceramic helmet shell
  const skullInner = makeMesh(
    trackGeo(new THREE.SphereGeometry(0.104, 24, 20)),
    mats.ceramicDark,
  );
  skullInner.scale.set(0.92, 1.08, 1.06);
  skullInner.position.set(0, 0.055, -0.005);
  head.add(skullInner);

  const craniumDome = makeMesh(
    trackGeo(new THREE.SphereGeometry(0.108, 24, 18, 0, Math.PI * 2, 0, Math.PI * 0.58)),
    mats.ceramicShell,
  );
  craniumDome.scale.set(0.94, 1.08, 1.1);
  craniumDome.position.set(0, 0.062, -0.008);
  craniumDome.rotation.x = -0.14;
  head.add(craniumDome);

  // Jaw & cheek plates
  const jawPlate = makeMesh(
    trackGeo(makeBeveledPlate(0.115, 0.052, 0.095, 0.012)),
    mats.ceramicShell,
  );
  jawPlate.position.set(0, -0.015, 0.034);
  jawPlate.rotation.x = 0.22;
  head.add(jawPlate);

  // Ear sensor pods & temple brackets
  for (const side of [-1, 1]) {
    const earPod = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.026, 18)),
      mats.brushedTitanium,
    );
    earPod.rotation.z = Math.PI / 2;
    earPod.position.set(side * 0.102, 0.052, -0.005);
    head.add(earPod);

    const earLed = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.014, 0.014, 0.03, 14)),
      mats.coreEmissive,
      false,
    );
    earLed.rotation.z = Math.PI / 2;
    earLed.position.set(side * 0.104, 0.052, -0.005);
    head.add(earLed);
  }

  // Curved dark optical visor housing + dynamic OLED face display
  const visorBezel = makeMesh(
    trackGeo(new THREE.CylinderGeometry(0.103, 0.098, 0.098, 24, 1, false, -Math.PI * 0.36, Math.PI * 0.72)),
    mats.visorGlass,
  );
  visorBezel.position.set(0, 0.05, 0.016);
  head.add(visorBezel);

  const faceDisplay = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.1045, 0.0995, 0.088, 24, 1, true, -Math.PI * 0.32, Math.PI * 0.64)),
    mats.visorScreenMat,
  );
  faceDisplay.position.set(0, 0.05, 0.017);
  head.add(faceDisplay);

  // ================= SHOULDERS, ARMS & ARTICULATED HANDS =================
  const buildArm = (side: -1 | 1): ArmRig => {
    const clavicle = new THREE.Group();
    clavicle.position.set(side * 0.14, 0.245, 0);
    chest.add(clavicle);

    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.082, -0.01, 0);
    clavicle.add(shoulder);

    // Ball actuator & sculpted pauldron armor
    const shoulderJoint = makeMesh(
      trackGeo(new THREE.SphereGeometry(0.05, 16, 14)),
      mats.brushedTitanium,
    );
    shoulder.add(shoulderJoint);

    const pauldron = makeMesh(
      trackGeo(new THREE.SphereGeometry(0.068, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55)),
      mats.ceramicShell,
    );
    pauldron.position.set(side * 0.014, 0.015, 0);
    pauldron.rotation.z = -side * 0.45;
    shoulder.add(pauldron);

    // Upper arm
    const bicepCore = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.036, 0.032, 0.24, 14)),
      mats.carbonActuator,
    );
    bicepCore.position.y = -0.138;
    shoulder.add(bicepCore);

    const bicepShell = makeMesh(
      trackGeo(makeBeveledPlate(0.072, 0.17, 0.072, 0.01)),
      mats.ceramicShell,
    );
    bicepShell.position.set(side * 0.008, -0.14, 0.004);
    shoulder.add(bicepShell);

    // Elbow hinge
    const elbow = new THREE.Group();
    elbow.position.set(0, -0.285, 0);
    shoulder.add(elbow);

    const elbowDrum = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.068, 16)),
      mats.brushedTitanium,
    );
    elbowDrum.rotation.z = Math.PI / 2;
    elbow.add(elbowDrum);

    // Forearm
    const forearmInner = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.032, 0.025, 0.22, 14)),
      mats.carbonActuator,
    );
    forearmInner.position.y = -0.125;
    elbow.add(forearmInner);

    const forearmGuard = makeMesh(
      trackGeo(makeBeveledPlate(0.064, 0.175, 0.064, 0.01)),
      mats.ceramicShell,
    );
    forearmGuard.position.set(side * 0.008, -0.125, 0.008);
    elbow.add(forearmGuard);

    // Wrist & Articulated Hand
    const wrist = new THREE.Group();
    wrist.position.set(0, -0.255, 0);
    elbow.add(wrist);

    const wristCuff = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.024, 0.024, 0.026, 12)),
      mats.brushedTitanium,
    );
    wrist.add(wristCuff);

    const palm = makeMesh(
      trackGeo(makeBeveledPlate(0.034, 0.075, 0.066, 0.007)),
      mats.ceramicDark,
    );
    palm.position.set(0, -0.048, 0.002);
    wrist.add(palm);

    const palmBackPlate = makeMesh(
      trackGeo(makeBeveledPlate(0.014, 0.06, 0.056, 0.005)),
      mats.ceramicShell,
    );
    palmBackPlate.position.set(side * 0.016, -0.046, 0.002);
    wrist.add(palmBackPlate);

    const makeFinger = (
      xOff: number,
      yOff: number,
      zOff: number,
      width: number,
      len1: number,
      len2: number,
    ): FingerRig => {
      const base = new THREE.Group();
      base.position.set(xOff, yOff, zOff);
      wrist.add(base);

      const seg1 = makeMesh(
        trackGeo(new THREE.BoxGeometry(0.013, len1, width)),
        mats.brushedTitanium,
        false,
      );
      seg1.position.y = -len1 / 2;
      base.add(seg1);

      const tip = new THREE.Group();
      tip.position.set(0, -len1, 0);
      base.add(tip);

      const seg2 = makeMesh(
        trackGeo(new THREE.BoxGeometry(0.011, len2, width * 0.9)),
        mats.carbonActuator,
        false,
      );
      seg2.position.y = -len2 / 2;
      tip.add(seg2);

      return { base, tip };
    };

    const thumb = makeFinger(-side * 0.006, -0.034, 0.036, 0.014, 0.03, 0.026);
    thumb.base.rotation.x = 0.45;
    const index = makeFinger(0, -0.086, 0.02, 0.013, 0.034, 0.028);
    const middle = makeFinger(0, -0.088, 0.0, 0.014, 0.037, 0.03);
    const ringPinky = makeFinger(0, -0.084, -0.022, 0.024, 0.032, 0.026);

    return { clavicle, shoulder, elbow, wrist, thumb, index, middle, ringPinky };
  };

  const leftArm = buildArm(1);
  const rightArm = buildArm(-1);

  // ================= HIPS, LEGS, KNEES & TWO-SEGMENT FEET =================
  const buildLeg = (side: -1 | 1): LegRig => {
    const hip = new THREE.Group();
    hip.position.set(side * dimensions.hipLateralOffset, 0, 0);
    pelvis.add(hip);

    const hipSocket = makeMesh(
      trackGeo(new THREE.SphereGeometry(0.056, 16, 14)),
      mats.brushedTitanium,
    );
    hip.add(hipSocket);

    // Thigh (upper leg)
    const thighCore = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.048, 0.038, 0.37, 16)),
      mats.carbonActuator,
    );
    thighCore.position.y = -0.215;
    hip.add(thighCore);

    const thighArmorFront = makeMesh(
      trackGeo(makeBeveledPlate(0.11, 0.29, 0.085, 0.014)),
      mats.ceramicShell,
    );
    thighArmorFront.position.set(side * 0.006, -0.21, 0.022);
    hip.add(thighArmorFront);

    const thighPiston = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.013, 0.013, 0.28, 10)),
      mats.chromePiston,
    );
    thighPiston.position.set(0, -0.21, -0.052);
    hip.add(thighPiston);

    // Knee hinge + floating patella knee guard
    const knee = new THREE.Group();
    knee.position.set(0, -dimensions.thighLength, 0);
    hip.add(knee);

    const kneeAxle = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.042, 0.042, 0.092, 18)),
      mats.brushedTitanium,
    );
    kneeAxle.rotation.z = Math.PI / 2;
    knee.add(kneeAxle);

    const patellaShield = makeMesh(
      trackGeo(makeBeveledPlate(0.088, 0.095, 0.036, 0.012)),
      mats.ceramicDark,
    );
    patellaShield.position.set(0, 0.01, 0.054);
    knee.add(patellaShield);

    // Shin (lower leg)
    const shinCore = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.04, 0.03, 0.36, 16)),
      mats.carbonActuator,
    );
    shinCore.position.y = -0.21;
    knee.add(shinCore);

    const shinArmor = makeMesh(
      trackGeo(makeBeveledPlate(0.092, 0.3, 0.078, 0.012)),
      mats.ceramicShell,
    );
    shinArmor.position.set(0, -0.205, 0.02);
    knee.add(shinArmor);

    const calfDamper = makeMesh(
      trackGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.25, 10)),
      mats.chromePiston,
    );
    calfDamper.position.set(0, -0.2, -0.046);
    knee.add(calfDamper);

    // Ankle & Multi-Segment Articulated Foot (sole bottom exactly at -ankleHeight = -0.085)
    const ankle = new THREE.Group();
    ankle.position.set(0, -dimensions.shinLength, 0);
    knee.add(ankle);

    const ankleSphere = makeMesh(
      trackGeo(new THREE.SphereGeometry(0.036, 14, 12)),
      mats.brushedTitanium,
    );
    ankle.add(ankleSphere);

    const heelChassis = makeMesh(
      trackGeo(makeBeveledPlate(0.09, 0.044, 0.145, 0.008)),
      mats.ceramicDark,
    );
    heelChassis.position.set(0, -0.055, 0.018);
    ankle.add(heelChassis);

    const ankleUpperGuard = makeMesh(
      trackGeo(makeBeveledPlate(0.084, 0.04, 0.075, 0.008)),
      mats.ceramicShell,
    );
    ankleUpperGuard.position.set(0, -0.022, 0.034);
    ankleUpperGuard.rotation.x = 0.35;
    ankle.add(ankleUpperGuard);

    // Articulated forefoot / toe-bend pivot
    const toe = new THREE.Group();
    toe.position.set(0, -0.062, 0.095);
    ankle.add(toe);

    const toeCap = makeMesh(
      trackGeo(makeBeveledPlate(0.086, 0.03, 0.075, 0.007)),
      mats.ceramicShell,
    );
    toeCap.position.set(0, 0.004, 0.032);
    toe.add(toeCap);

    return { hip, knee, ankle, toe };
  };

  const leftLeg = buildLeg(1);
  const rightLeg = buildLeg(-1);

  return {
    root,
    pelvis,
    waist,
    chest,
    neckLower,
    neckUpper,
    head,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    coreReactorMesh,
    contactShadow,
    benchPosition: new THREE.Vector3(0, 0, -0.95),
    benchYaw: 0,
    dimensions,
    setShadowsEnabled: (enabled: boolean) => {
      for (const m of shadowCasters) {
        m.castShadow = enabled;
      }
    },
    dispose: () => {
      for (const g of geometries) {
        g.dispose();
      }
    },
  };
}

export function buildStudioBayEnvironment(mats: RobotMaterialLibrary): StudioBayEnvironment {
  const geometries: THREE.BufferGeometry[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };

  const group = new THREE.Group();

  // Main calibrated floor disc (radius 8m, flat y=0)
  const floorGeo = trackGeo(new THREE.CircleGeometry(8.5, 64));
  const floorMesh = new THREE.Mesh(floorGeo, mats.floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.y = 0;
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  // Anodized perimeter boundary ring (4.35m radius visual fence for 4.2m walkable zone)
  const boundaryRingGeo = trackGeo(new THREE.TorusGeometry(4.35, 0.025, 10, 84));
  const boundaryRing = new THREE.Mesh(boundaryRingGeo, mats.brushedTitanium);
  boundaryRing.rotation.x = Math.PI / 2;
  boundaryRing.position.y = 0.015;
  group.add(boundaryRing);

  // Subtle perimeter beacon pylons (InstancedMesh)
  const pylonGeo = trackGeo(new THREE.CylinderGeometry(0.035, 0.045, 0.36, 12));
  const pylons = new THREE.InstancedMesh(pylonGeo, mats.ceramicDark, 8);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    dummy.position.set(Math.cos(a) * 4.42, 0.18, Math.sin(a) * 4.42);
    dummy.updateMatrix();
    pylons.setMatrixAt(i, dummy.matrix);
  }
  pylons.instanceMatrix.needsUpdate = true;
  pylons.computeBoundingSphere();
  group.add(pylons);

  // Sleek Robotics Studio Bench for grounded sitting action
  const benchPosition = new THREE.Vector3(0, 0, -0.95);
  const benchSeatHeight = 0.48;
  const benchGroup = new THREE.Group();
  benchGroup.position.copy(benchPosition);
  group.add(benchGroup);

  const seatGeo = trackGeo(makeBeveledPlate(0.95, 0.065, 0.42, 0.012));
  const seatMesh = new THREE.Mesh(seatGeo, mats.benchPadMat);
  seatMesh.position.set(0, benchSeatHeight - 0.032, 0);
  seatMesh.castShadow = true;
  seatMesh.receiveShadow = true;
  benchGroup.add(seatMesh);

  const legGeo = trackGeo(new THREE.CylinderGeometry(0.028, 0.022, benchSeatHeight - 0.04, 12));
  const benchLegs: THREE.Mesh[] = [];
  for (const sx of [-0.38, 0.38]) {
    for (const sz of [-0.14, 0.14]) {
      const leg = new THREE.Mesh(legGeo, mats.brushedTitanium);
      leg.position.set(sx, (benchSeatHeight - 0.04) / 2, sz);
      leg.castShadow = true;
      leg.receiveShadow = true;
      benchGroup.add(leg);
      benchLegs.push(leg);
    }
  }

  return {
    group,
    benchGroup,
    benchPosition,
    benchSeatHeight,
    setShadowsEnabled: (enabled: boolean) => {
      seatMesh.castShadow = enabled;
      for (const l of benchLegs) l.castShadow = enabled;
    },
    dispose: () => {
      for (const g of geometries) g.dispose();
    },
  };
}
