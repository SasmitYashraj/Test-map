import * as THREE from 'three';
import type { ForestTextures } from './textures';
import {
  groundHeightAt,
  PLAYER_RADIUS,
  PLAYABLE_HALF_SIZE,
  puddleMaskAt,
  trailFactorAt,
} from './terrainMath';
import type { LightingMode, LogCollider, ObstacleCollider, WaystoneInfo } from './types';

export interface PlayerController {
  group: THREE.Group;
  position: THREE.Vector3;
  get heading(): number;
  get speed(): number;
  get stamina(): number;
  get lanternOn(): boolean;
  setLantern: (on: boolean) => void;
  setLiveEnvMap: (envMap: THREE.Texture | null) => void;
  setMeshesVisible: (visible: boolean) => void;
  reset: () => void;
  update: (
    dt: number,
    elapsed: number,
    inputX: number,
    inputZ: number,
    sprintRequested: boolean,
    obstacles: ObstacleCollider[],
    logs: LogCollider[],
    waystones: Array<{ info: WaystoneInfo }>,
    sunExposure: number,
    lightingMode: LightingMode,
    onStep?: (sprinting: boolean) => void,
  ) => void;
  dispose: () => void;
}

const WHEEL_RADIUS = 0.235;
const WHEEL_TRACK_HALF = 0.50;
const SPHERE_RADIUS = 0.49;
const SPHERE_CENTER_Y = 0.56;

const COBALT_SPEC = {
  shellHex: 0x1f6be0,
  trimHex: 0x428ef5,
  eyeHex: 0x7deaff,
  auraHex: 0x4bc2ff,
};

// Pre-allocated scratch helpers (zero GC inside tick)
const _tempColorA = new THREE.Color();
const _tempColorB = new THREE.Color();
const _mossBounceColor = new THREE.Color(0x284d2c);
const _morningSunBounceColor = new THREE.Color(0xe6d698);
const _skyPuddleColor = new THREE.Color(0x88b49e);
const _attunedGoldColor = new THREE.Color(0xe8cf86);
const _unattunedJadeColor = new THREE.Color(0x52e09b);

function createContactShadowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    10,
    size / 2,
    size / 2,
    size / 2,
  );
  grad.addColorStop(0, 'rgba(2, 5, 3, 0.9)');
  grad.addColorStop(0.55, 'rgba(2, 5, 3, 0.42)');
  grad.addColorStop(1, 'rgba(2, 5, 3, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createPlayer(
  scene: THREE.Scene,
  textures: ForestTextures,
): PlayerController {
  const root = new THREE.Group();
  root.name = 'CobaltRobotPlayer';
  scene.add(root);

  const disposables: Array<{ dispose: () => void }> = [];

  // ---------------------------------------------------------------------------
  // Precision 3D Geometries for the Cobalt Spherical Wheeled Robot
  // ---------------------------------------------------------------------------
  const sphereGeo = new THREE.SphereGeometry(SPHERE_RADIUS, 56, 40);
  const seamRingGeo = new THREE.TorusGeometry(SPHERE_RADIUS + 0.004, 0.013, 12, 48);
  const crownCapGeo = new THREE.CylinderGeometry(0.145, 0.175, 0.036, 28);
  const crownRingGeo = new THREE.TorusGeometry(0.175, 0.011, 10, 28);

  const visorDomeGeo = new THREE.SphereGeometry(0.32, 32, 22);
  const visorBezelGeo = new THREE.TorusGeometry(0.315, 0.034, 14, 36);
  const visorInnerLipGeo = new THREE.TorusGeometry(0.288, 0.014, 10, 36);
  const eyeGeo = new THREE.CapsuleGeometry(0.038, 0.042, 8, 16);

  const barrelPoints = [
    new THREE.Vector2(0.001, 0.0),
    new THREE.Vector2(0.148, 0.0),
    new THREE.Vector2(0.148, 0.055),
    new THREE.Vector2(0.132, 0.072),
    new THREE.Vector2(0.132, 0.125),
    new THREE.Vector2(0.142, 0.14),
    new THREE.Vector2(0.142, 0.175),
    new THREE.Vector2(0.118, 0.195),
    new THREE.Vector2(0.118, 0.255),
    new THREE.Vector2(0.128, 0.275),
    new THREE.Vector2(0.128, 0.305),
    new THREE.Vector2(0.095, 0.31),
    new THREE.Vector2(0.075, 0.24),
    new THREE.Vector2(0.001, 0.24),
  ];
  const barrelGeo = new THREE.LatheGeometry(barrelPoints, 28);
  barrelGeo.rotateX(Math.PI / 2);
  const boreCoreGeo = new THREE.CylinderGeometry(0.068, 0.048, 0.07, 20);
  boreCoreGeo.rotateX(Math.PI / 2);

  const axleGeo = new THREE.CylinderGeometry(0.055, 0.065, 0.22, 16);
  axleGeo.rotateZ(Math.PI / 2);
  const tireGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.125, 32);
  tireGeo.rotateZ(Math.PI / 2);
  const hubRingGeo = new THREE.TorusGeometry(0.14, 0.022, 10, 24);
  hubRingGeo.rotateY(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(0.135, 0.036, 0.32);
  const hubCapGeo = new THREE.CylinderGeometry(0.058, 0.068, 0.14, 16);
  hubCapGeo.rotateZ(Math.PI / 2);
  const sidePodShieldGeo = new THREE.SphereGeometry(0.155, 24, 18);
  const fenderArchGeo = new THREE.TorusGeometry(WHEEL_RADIUS + 0.035, 0.022, 10, 24, Math.PI * 1.12);
  fenderArchGeo.rotateY(Math.PI / 2);

  const rearPodGeo = new THREE.CapsuleGeometry(0.065, 0.12, 8, 16);
  const casterYokeGeo = new THREE.BoxGeometry(0.08, 0.11, 0.08);
  const casterWheelGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.07, 20);
  casterWheelGeo.rotateZ(Math.PI / 2);

  const shadowTex = createContactShadowTexture();
  const shadowGeo = new THREE.PlaneGeometry(1.56, 1.56);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  // PBR Metallic & Obsidian Materials
  const shellMat = new THREE.MeshPhysicalMaterial({
    color: COBALT_SPEC.shellHex,
    metalness: 0.80,
    roughness: 0.19,
    normalMap: textures.metal.normalMap,
    normalScale: new THREE.Vector2(0.16, 0.16),
    roughnessMap: textures.metal.roughnessMap,
    clearcoat: 0.95,
    clearcoatRoughness: 0.06,
    reflectivity: 1.0,
    envMapIntensity: 1.85,
  });

  const trimMat = new THREE.MeshPhysicalMaterial({
    color: COBALT_SPEC.trimHex,
    metalness: 0.84,
    roughness: 0.17,
    clearcoat: 0.92,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.8,
  });

  const visorMat = new THREE.MeshPhysicalMaterial({
    color: 0x04070a,
    metalness: 0.18,
    roughness: 0.03,
    clearcoat: 1.0,
    clearcoatRoughness: 0.015,
    reflectivity: 1.0,
    envMapIntensity: 2.35,
  });

  const gunmetalMat = new THREE.MeshPhysicalMaterial({
    color: 0x2a3138,
    metalness: 0.88,
    roughness: 0.25,
    normalMap: textures.metal.normalMap,
    normalScale: new THREE.Vector2(0.14, 0.14),
    roughnessMap: textures.metal.roughnessMap,
    clearcoat: 0.55,
    clearcoatRoughness: 0.16,
    envMapIntensity: 1.55,
  });

  const chromeMat = new THREE.MeshPhysicalMaterial({
    color: 0xd4dce2,
    metalness: 0.95,
    roughness: 0.14,
    clearcoat: 0.85,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.95,
  });

  const tireMat = new THREE.MeshStandardMaterial({
    map: textures.tire.map,
    normalMap: textures.tire.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 0.86,
    metalness: 0.08,
    color: 0xa4ada6,
  });

  const eyeMat = new THREE.MeshStandardMaterial({
    color: COBALT_SPEC.eyeHex,
    emissive: new THREE.Color(COBALT_SPEC.eyeHex),
    emissiveIntensity: 3.1,
    roughness: 0.15,
    metalness: 0.05,
  });

  const boreMat = new THREE.MeshStandardMaterial({
    color: COBALT_SPEC.eyeHex,
    emissive: new THREE.Color(COBALT_SPEC.eyeHex),
    emissiveIntensity: 2.4,
    roughness: 0.2,
    metalness: 0.1,
  });

  const envMaterials: THREE.MeshPhysicalMaterial[] = [
    shellMat,
    trimMat,
    visorMat,
    gunmetalMat,
    chromeMat,
  ];

  disposables.push(
    sphereGeo,
    seamRingGeo,
    crownCapGeo,
    crownRingGeo,
    visorDomeGeo,
    visorBezelGeo,
    visorInnerLipGeo,
    eyeGeo,
    barrelGeo,
    boreCoreGeo,
    axleGeo,
    tireGeo,
    hubRingGeo,
    spokeGeo,
    hubCapGeo,
    sidePodShieldGeo,
    fenderArchGeo,
    rearPodGeo,
    casterYokeGeo,
    casterWheelGeo,
    shadowTex,
    shadowGeo,
    shadowMat,
    shellMat,
    trimMat,
    visorMat,
    gunmetalMat,
    chromeMat,
    tireMat,
    eyeMat,
    boreMat,
  );

  // ---------------------------------------------------------------------------
  // Assemble Composite Robot Hierarchy
  // ---------------------------------------------------------------------------
  const chassisPivot = new THREE.Group();
  chassisPivot.position.set(0, SPHERE_CENTER_Y, 0);
  root.add(chassisPivot);

  const bodySphere = new THREE.Mesh(sphereGeo, shellMat);
  bodySphere.castShadow = true;
  bodySphere.receiveShadow = true;
  chassisPivot.add(bodySphere);

  const eqSeam = new THREE.Mesh(seamRingGeo, gunmetalMat);
  eqSeam.rotation.x = Math.PI / 2;
  chassisPivot.add(eqSeam);

  const crownCap = new THREE.Mesh(crownCapGeo, trimMat);
  crownCap.position.y = SPHERE_RADIUS - 0.01;
  crownCap.castShadow = true;
  crownCap.receiveShadow = true;
  chassisPivot.add(crownCap);

  const crownRing = new THREE.Mesh(crownRingGeo, chromeMat);
  crownRing.rotation.x = Math.PI / 2;
  crownRing.position.y = SPHERE_RADIUS - 0.025;
  chassisPivot.add(crownRing);

  // Glossy Curved Obsidian Visor & Glowing Eyes
  const visorGroup = new THREE.Group();
  visorGroup.position.set(0, 0.24, 0.34);
  visorGroup.rotation.x = -0.52;
  chassisPivot.add(visorGroup);

  const visorDome = new THREE.Mesh(visorDomeGeo, visorMat);
  visorDome.scale.set(1.04, 0.62, 0.42);
  visorDome.position.z = 0.02;
  visorDome.receiveShadow = true;
  visorGroup.add(visorDome);

  const visorBezel = new THREE.Mesh(visorBezelGeo, trimMat);
  visorBezel.scale.set(1.0, 0.62, 0.95);
  visorBezel.position.z = 0.065;
  visorBezel.castShadow = true;
  visorBezel.receiveShadow = true;
  visorGroup.add(visorBezel);

  const visorInnerLip = new THREE.Mesh(visorInnerLipGeo, chromeMat);
  visorInnerLip.scale.set(1.0, 0.61, 0.9);
  visorInnerLip.position.z = 0.075;
  visorGroup.add(visorInnerLip);

  const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
  leftEye.position.set(-0.105, 0.005, 0.148);
  leftEye.rotation.z = 0.08;
  visorGroup.add(leftEye);

  const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
  rightEye.position.set(0.105, 0.005, 0.148);
  rightEye.rotation.z = -0.08;
  visorGroup.add(rightEye);

  // Front Stepped Gunmetal Energy Cannon
  const cannonGroup = new THREE.Group();
  cannonGroup.position.set(0, -0.08, 0.38);
  cannonGroup.rotation.x = -0.06;
  chassisPivot.add(cannonGroup);

  const barrelMesh = new THREE.Mesh(barrelGeo, gunmetalMat);
  barrelMesh.castShadow = true;
  barrelMesh.receiveShadow = true;
  cannonGroup.add(barrelMesh);

  const boreCore = new THREE.Mesh(boreCoreGeo, boreMat);
  boreCore.position.z = 0.265;
  cannonGroup.add(boreCore);

  const headlampLight = new THREE.SpotLight(0xe0f0e2, 0, 15, Math.PI / 4.6, 0.52, 1.4);
  headlampLight.position.set(0, 0.06, 0.34);
  const lampTarget = new THREE.Object3D();
  lampTarget.position.set(0, -0.45, 5.0);
  cannonGroup.add(headlampLight);
  cannonGroup.add(lampTarget);
  headlampLight.target = lampTarget;

  // Rear Stabilizer Pods & Swivel Trailing Caster
  for (const side of [-1, 1] as const) {
    const stab = new THREE.Mesh(rearPodGeo, trimMat);
    stab.position.set(side * 0.22, -0.15, -0.42);
    stab.rotation.set(-0.68, 0, side * -0.18);
    stab.castShadow = true;
    stab.receiveShadow = true;
    chassisPivot.add(stab);
  }

  const rearCasterYaw = new THREE.Group();
  rearCasterYaw.position.set(0, 0.12, -0.44);
  root.add(rearCasterYaw);

  const casterYoke = new THREE.Mesh(casterYokeGeo, gunmetalMat);
  casterYoke.position.set(0, 0.04, 0);
  rearCasterYaw.add(casterYoke);

  const rearCasterSpin = new THREE.Group();
  rearCasterSpin.position.set(0, -0.025, -0.03);
  rearCasterYaw.add(rearCasterSpin);

  const casterWheel = new THREE.Mesh(casterWheelGeo, tireMat);
  casterWheel.castShadow = true;
  rearCasterSpin.add(casterWheel);

  // Left & Right Differential Drive Wheel Assemblies
  const buildSideWheel = (side: -1 | 1): THREE.Group => {
    const mount = new THREE.Group();
    mount.position.set(side * WHEEL_TRACK_HALF, WHEEL_RADIUS, 0);
    root.add(mount);

    const axle = new THREE.Mesh(axleGeo, gunmetalMat);
    axle.position.x = -side * 0.09;
    mount.add(axle);

    const fender = new THREE.Mesh(fenderArchGeo, trimMat);
    fender.rotation.x = -Math.PI * 0.06;
    fender.castShadow = true;
    fender.receiveShadow = true;
    mount.add(fender);

    const wheelSpin = new THREE.Group();
    mount.add(wheelSpin);

    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    tire.receiveShadow = true;
    wheelSpin.add(tire);

    const rimRing = new THREE.Mesh(hubRingGeo, chromeMat);
    rimRing.position.x = side * 0.056;
    wheelSpin.add(rimRing);

    const spokeA = new THREE.Mesh(spokeGeo, trimMat);
    spokeA.position.x = side * 0.005;
    wheelSpin.add(spokeA);

    const spokeB = new THREE.Mesh(spokeGeo, gunmetalMat);
    spokeB.position.x = side * 0.005;
    spokeB.rotation.x = Math.PI / 2;
    wheelSpin.add(spokeB);

    const hubCap = new THREE.Mesh(hubCapGeo, chromeMat);
    wheelSpin.add(hubCap);

    const sidePod = new THREE.Mesh(sidePodShieldGeo, shellMat);
    sidePod.scale.set(0.46, 0.78, 1.32);
    sidePod.position.set(side * 0.09, 0.06, 0);
    sidePod.castShadow = true;
    sidePod.receiveShadow = true;
    mount.add(sidePod);

    return wheelSpin;
  };

  const leftWheelSpin = buildSideWheel(-1);
  const rightWheelSpin = buildSideWheel(1);

  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.025;
  root.add(shadowPlane);

  const bounceLight = new THREE.PointLight(COBALT_SPEC.auraHex, 0.65, 3.4, 2.0);
  bounceLight.position.set(0, 0.85, 0.35);
  root.add(bounceLight);

  // State
  const position = new THREE.Vector3(0, groundHeightAt(0, 0), 0);
  let heading = 0.22;
  let speed = 0;
  let angularVel = 0;
  let stamina = 1.0;
  let lanternOn = false;
  let leftWheelAngle = 0;
  let rightWheelAngle = 0;
  let rearWheelAngle = 0;
  let pitchTilt = 0;
  let rollTilt = 0;
  let blinkTimer = 0;
  let nextBlinkAt = 2.6;
  let lookOffset = 0;
  let wheelRollAccum = 0;

  root.position.copy(position);
  root.rotation.y = heading;

  const setLantern = (on: boolean) => {
    lanternOn = on;
    headlampLight.intensity = on ? 6.2 : 0;
  };

  const setLiveEnvMap = (envMap: THREE.Texture | null) => {
    for (let i = 0; i < envMaterials.length; i++) {
      const mat = envMaterials[i];
      if (mat.envMap !== envMap) {
        mat.envMap = envMap;
        mat.needsUpdate = true;
      }
    }
  };

  const setMeshesVisible = (visible: boolean) => {
    root.visible = visible;
  };

  const reset = () => {
    position.set(0, groundHeightAt(0, 0), 0);
    heading = 0.22;
    speed = 0;
    angularVel = 0;
    stamina = 1.0;
    pitchTilt = 0;
    rollTilt = 0;
    wheelRollAccum = 0;
    root.position.copy(position);
    root.rotation.y = heading;
    chassisPivot.rotation.set(0, 0, 0);
  };

  const resolveCollisions = (obstacles: ObstacleCollider[], logs: LogCollider[]) => {
    const bound = PLAYABLE_HALF_SIZE - PLAYER_RADIUS;
    position.x = THREE.MathUtils.clamp(position.x, -bound, bound);
    position.z = THREE.MathUtils.clamp(position.z, -bound, bound);

    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < obstacles.length; i++) {
        const obs = obstacles[i];
        const dx = position.x - obs.x;
        const dz = position.z - obs.z;
        const minDist = PLAYER_RADIUS + obs.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq) || 0.001;
          const push = minDist - dist;
          position.x += (dx / dist) * push;
          position.z += (dz / dist) * push;
        }
      }

      for (let i = 0; i < logs.length; i++) {
        const log = logs[i];
        const abx = log.bx - log.ax;
        const abz = log.bz - log.az;
        const abLenSq = abx * abx + abz * abz || 1;
        const t = THREE.MathUtils.clamp(
          ((position.x - log.ax) * abx + (position.z - log.az) * abz) / abLenSq,
          0,
          1,
        );
        const cx = log.ax + abx * t;
        const cz = log.az + abz * t;
        const dx = position.x - cx;
        const dz = position.z - cz;
        const minDist = PLAYER_RADIUS + log.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq) || 0.001;
          const push = minDist - dist;
          position.x += (dx / dist) * push;
          position.z += (dz / dist) * push;
        }
      }
    }

    position.x = THREE.MathUtils.clamp(position.x, -bound, bound);
    position.z = THREE.MathUtils.clamp(position.z, -bound, bound);
  };

  const update = (
    dt: number,
    elapsed: number,
    inputX: number,
    inputZ: number,
    sprintRequested: boolean,
    obstacles: ObstacleCollider[],
    logs: LogCollider[],
    waystones: Array<{ info: WaystoneInfo }>,
    sunExposure: number,
    lightingMode: LightingMode,
    onStep?: (sprinting: boolean) => void,
  ) => {
    const rawMag = Math.hypot(inputX, inputZ);
    const analogMag = Math.min(1, rawMag);
    const moving = analogMag > 0.05;

    const canSprint = (sprintRequested || analogMag > 0.86) && moving && stamina > 0.08;
    if (canSprint) {
      stamina = Math.max(0, stamina - dt * 0.24);
    } else {
      stamina = Math.min(1, stamina + dt * (moving ? 0.14 : 0.28));
    }

    const walkScale = 0.35 + 0.65 * analogMag;
    const targetSpeed = moving ? (canSprint ? 4.55 : 2.75 * walkScale) : 0;

    const prevSpeed = speed;
    const prevHeading = heading;
    speed = THREE.MathUtils.damp(speed, targetSpeed, 10.0, dt);

    if (moving) {
      const nx = inputX / rawMag;
      const nz = inputZ / rawMag;
      position.x += nx * speed * dt;
      position.z += nz * speed * dt;

      const desiredHeading = Math.atan2(nx, nz);
      let diff = desiredHeading - heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      heading = Math.atan2(
        Math.sin(heading + diff * (1 - Math.exp(-9.5 * dt))),
        Math.cos(heading + diff * (1 - Math.exp(-9.5 * dt))),
      );
    }

    resolveCollisions(obstacles, logs);
    position.y = groundHeightAt(position.x, position.z);
    root.position.copy(position);
    root.rotation.y = heading;

    let deltaYaw = heading - prevHeading;
    while (deltaYaw > Math.PI) deltaYaw -= Math.PI * 2;
    while (deltaYaw < -Math.PI) deltaYaw += Math.PI * 2;
    angularVel = deltaYaw / Math.max(dt, 0.001);

    // Differential wheel rotation & swivel caster kinematics
    const vLeft = speed - angularVel * WHEEL_TRACK_HALF;
    const vRight = speed + angularVel * WHEEL_TRACK_HALF;
    leftWheelAngle += (vLeft / WHEEL_RADIUS) * dt;
    rightWheelAngle += (vRight / WHEEL_RADIUS) * dt;
    rearWheelAngle += (speed / 0.095) * dt;

    leftWheelSpin.rotation.x = leftWheelAngle;
    rightWheelSpin.rotation.x = rightWheelAngle;
    rearCasterSpin.rotation.x = rearWheelAngle;
    rearCasterYaw.rotation.y = THREE.MathUtils.damp(
      rearCasterYaw.rotation.y,
      THREE.MathUtils.clamp(-angularVel * 0.28, -0.75, 0.75),
      12,
      dt,
    );

    const accel = (speed - prevSpeed) / Math.max(dt, 0.001);
    const speedRatio = Math.min(1, speed / 4.55);
    const targetPitch =
      THREE.MathUtils.clamp(-accel * 0.016, -0.14, 0.14) +
      speedRatio * 0.045 +
      Math.sin(elapsed * 22) * 0.008 * speedRatio;
    const targetRoll = THREE.MathUtils.clamp(angularVel * 0.055, -0.16, 0.16);
    pitchTilt = THREE.MathUtils.damp(pitchTilt, targetPitch, 11, dt);
    rollTilt = THREE.MathUtils.damp(rollTilt, targetRoll, 11, dt);
    chassisPivot.rotation.set(pitchTilt, 0, rollTilt);

    // Expressive eyes (turn-look + blink)
    lookOffset = THREE.MathUtils.damp(
      lookOffset,
      THREE.MathUtils.clamp(angularVel * 0.012, -0.028, 0.028),
      12,
      dt,
    );
    leftEye.position.x = -0.105 + lookOffset;
    rightEye.position.x = 0.105 + lookOffset;

    if (elapsed >= nextBlinkAt) {
      blinkTimer = 0.14;
      nextBlinkAt = elapsed + 2.8 + (elapsed * 0.37) % 2.4;
    }
    if (blinkTimer > 0) {
      blinkTimer = Math.max(0, blinkTimer - dt);
      const blinkPhase = Math.sin((blinkTimer / 0.14) * Math.PI);
      const sy = Math.max(0.14, 1.0 - blinkPhase * 0.86);
      leftEye.scale.y = sy;
      rightEye.scale.y = sy;
    } else {
      leftEye.scale.y = 1;
      rightEye.scale.y = 1;
    }

    if (speed > 0.22) {
      wheelRollAccum += speed * dt;
      if (wheelRollAccum >= 0.42) {
        wheelRollAccum = 0;
        onStep?.(canSprint);
      }
    }

    // Map-bent & Sunlight-reactive lighting + reflections on the blue shell and obsidian visor
    const puddle = puddleMaskAt(position.x, position.z);
    const trail = trailFactorAt(position.x, position.z);
    const isMorning = lightingMode === 'morning';

    _tempColorA.setHex(COBALT_SPEC.auraHex);
    _tempColorB.copy(_mossBounceColor).lerp(_skyPuddleColor, puddle * 0.85 + trail * 0.35);
    if (isMorning) {
      _tempColorB.lerp(_morningSunBounceColor, 0.28 + sunExposure * 0.58);
    }

    let nearestWsDist = 999;
    let nearestWsAttuned = false;
    for (let i = 0; i < waystones.length; i++) {
      const ws = waystones[i].info;
      const d = Math.hypot(position.x - ws.x, position.z - ws.z);
      if (d < nearestWsDist) {
        nearestWsDist = d;
        nearestWsAttuned = ws.attuned;
      }
    }
    const wsInfluence = Math.max(0, 1 - nearestWsDist / 5.0);
    if (wsInfluence > 0) {
      _tempColorB.lerp(
        nearestWsAttuned ? _attunedGoldColor : _unattunedJadeColor,
        wsInfluence * 0.65,
      );
    }

    bounceLight.color.copy(_tempColorA).lerp(_tempColorB, 0.45 + sunExposure * 0.35);
    bounceLight.intensity =
      (isMorning ? 0.72 : 0.52) + puddle * 0.35 + sunExposure * 0.55 + wsInfluence * 0.5;

    const modeReflectBoost = isMorning ? 1.85 + sunExposure * 0.55 : 1.45;
    shellMat.envMapIntensity = modeReflectBoost + puddle * 0.48 + trail * 0.25 + wsInfluence * 0.35;
    visorMat.envMapIntensity =
      (isMorning ? 2.35 + sunExposure * 0.55 : 1.85) + puddle * 0.52 + trail * 0.25;
    shadowMat.opacity = isMorning ? 0.92 : 0.82;

    const pulse = 1.0 + Math.sin(elapsed * 3.4) * 0.12;
    eyeMat.emissiveIntensity = (isMorning ? 2.85 : 3.25) * pulse;
    boreMat.emissiveIntensity = (isMorning ? 2.2 : 2.6) * pulse;
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return {
    group: root,
    position,
    get heading() {
      return heading;
    },
    get speed() {
      return speed;
    },
    get stamina() {
      return stamina;
    },
    get lanternOn() {
      return lanternOn;
    },
    setLantern,
    setLiveEnvMap,
    setMeshesVisible,
    reset,
    update,
    dispose,
  };
}
