import * as THREE from 'three';
import type { ForestTextures } from './textures';
import {
  createRng,
  fbm2D,
  groundHeightAt,
  PLAYABLE_HALF_SIZE,
  puddleMaskAt,
  TERRAIN_HALF_SIZE,
  trailFactorAt,
} from './terrainMath';
import type { LightingMode, LogCollider, ObstacleCollider, WaystoneInfo } from './types';

export interface WaystoneObject {
  info: WaystoneInfo;
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  coreMat: THREE.MeshStandardMaterial;
  light: THREE.PointLight;
  pulseTimer: number;
}

export interface ForestWorld {
  obstacles: ObstacleCollider[];
  logs: LogCollider[];
  waystones: WaystoneObject[];
  setLightingMode: (mode: LightingMode) => void;
  sampleSunExposure: (x: number, z: number) => number;
  update: (
    elapsed: number,
    dt: number,
    playerPos: THREE.Vector3,
    cameraPos: THREE.Vector3,
    onAttune: (ws: WaystoneInfo) => void,
  ) => void;
  resetWaystones: () => void;
  dispose: () => void;
}

const WAYSTONE_COORDS: Array<{ name: string; x: number; z: number }> = [
  { name: 'Mossbound Relay', x: -8.5, z: -6.5 },
  { name: 'Cedar Hollow Beacon', x: 9.0, z: -8.0 },
  { name: 'Wetland Root Cairn', x: 11.0, z: 6.5 },
  { name: 'Deep Fern Overlook', x: -9.5, z: 8.5 },
  { name: 'North Canopy Spire', x: 0.5, z: -12.5 },
];

function createMossyOutcropGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, 4);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = fbm2D(x * 2.4 + 3.2, z * 2.4 - 1.4, 4);
    const strata = Math.sin(y * 8.0 + n * 4.0) * 0.06;
    const scale = 0.78 + n * 0.28 + strata;
    const ySquash = y < 0 ? y * 0.42 : y * 0.62;
    pos.setXYZ(i, x * scale, ySquash * scale, z * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Curved 2.5D card geometry with gentle organic arch so cutout roots, ferns,
 * and broadleaf foliage catch 3D directional lighting and shadows naturally.
 */
function createArchedCardGeometry(
  w: number,
  h: number,
  archY: number,
  tiltFromGround = 0.24,
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(w, h, 5, 5);
  geo.rotateX(-Math.PI / 2 + tiltFromGround);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const rNorm = Math.min(1, Math.hypot(x / (w * 0.5), z / (h * 0.5)));
    pos.setY(i, pos.getY(i) + (1 - rNorm * rNorm) * archY);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * 2.5D rising mossy trunk & gnarly limb card anchored at y = 0 at its base,
 * tilted cleanly toward the 63° camera pitch with convex 3D bark curvature.
 */
function createTrunk25DGeometry(w: number, h: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(w, h, 8, 10);
  // Shift base to y = 0 before tilting so trunk root rests right on ground
  geo.translate(0, h * 0.46, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const xNorm = Math.min(1, Math.abs(x) / (w * 0.5));
    const yNorm = Math.max(0, Math.min(1, y / h));
    // Convex cylinder-like relief toward the camera + subtle forward lean at top limbs
    const reliefZ = (1 - xNorm * xNorm) * 0.52 + Math.pow(yNorm, 1.5) * 0.35;
    pos.setZ(i, pos.getZ(i) + reliefZ);
  }
  geo.rotateX(-Math.PI / 2 + 0.62);
  geo.computeVertexNormals();
  return geo;
}

const SIGHTLINE_DITHER_COMMON = /* glsl */ `
uniform vec3 uPlayerPos;
uniform vec3 uCamPos;
varying vec3 vWorldPos;
float bayer4x4(vec2 p) {
  int x = int(mod(p.x, 4.0));
  int y = int(mod(p.y, 4.0));
  int idx = x + y * 4;
  if (idx == 0) return 0.0625;
  if (idx == 1) return 0.5625;
  if (idx == 2) return 0.1875;
  if (idx == 3) return 0.6875;
  if (idx == 4) return 0.8125;
  if (idx == 5) return 0.3125;
  if (idx == 6) return 0.9375;
  if (idx == 7) return 0.4375;
  if (idx == 8) return 0.25;
  if (idx == 9) return 0.75;
  if (idx == 10) return 0.125;
  if (idx == 11) return 0.625;
  if (idx == 12) return 1.0;
  if (idx == 13) return 0.5;
  if (idx == 14) return 0.875;
  return 0.375;
}`;

const SIGHTLINE_DITHER_FRAG = /* glsl */ `
vec3 focusPt = uPlayerPos + vec3(0.0, 0.8, 0.0);
vec3 seg = focusPt - uCamPos;
float lenSq = dot(seg, seg);
float tRay = clamp(dot(vWorldPos - uCamPos, seg) / max(lenSq, 0.001), 0.0, 1.0);
if (tRay < 0.97 && vWorldPos.y > uPlayerPos.y + 1.35) {
  vec3 closest = uCamPos + seg * tRay;
  float dRay = length(vWorldPos - closest);
  float cone = mix(1.9, 1.25, tRay);
  if (dRay < cone) {
    float vis = smoothstep(cone * 0.35, cone, dRay);
    if (vis < bayer4x4(gl_FragCoord.xy)) {
      discard;
    }
  }
}`;

export function createForestWorld(
  scene: THREE.Scene,
  textures: ForestTextures,
  isSoftwareGl: boolean,
): ForestWorld {
  const rng = createRng(20261128);
  const disposables: Array<{ dispose: () => void }> = [];
  const obstacles: ObstacleCollider[] = [];
  const logs: LogCollider[] = [];

  const canopyUniforms = {
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3(0, 0, 0) },
    uCamPos: { value: new THREE.Vector3(0, 6.6, 3.3) },
    uMorningMix: { value: 1.0 },
    uSunDir: { value: new THREE.Vector3(14, 15, -9).normalize() },
  };

  // -------------------------------------------------------------------------
  // 1. Photorealistic Wet Mossy Forest Floor with Specular Mud Puddles
  // -------------------------------------------------------------------------
  const floorSize = TERRAIN_HALF_SIZE * 2;
  const floorSegs = isSoftwareGl ? 96 : 144;
  const floorGeo = new THREE.PlaneGeometry(floorSize, floorSize, floorSegs, floorSegs);
  floorGeo.rotateX(-Math.PI / 2);

  const fPos = floorGeo.attributes.position;
  const fColors = new Float32Array(fPos.count * 3);
  const fPuddles = new Float32Array(fPos.count);

  for (let i = 0; i < fPos.count; i++) {
    const x = fPos.getX(i);
    const z = fPos.getZ(i);
    const y = groundHeightAt(x, z);
    fPos.setY(i, y);

    const puddle = puddleMaskAt(x, z);
    fPuddles[i] = puddle;

    const trail = trailFactorAt(x, z);
    const n = fbm2D(x * 0.16, z * 0.16, 3);
    const r = THREE.MathUtils.clamp(0.84 + trail * 0.12 + n * 0.1 - puddle * 0.3, 0.35, 1.08);
    const g = THREE.MathUtils.clamp(0.92 - trail * 0.04 + n * 0.1 - puddle * 0.28, 0.38, 1.12);
    const b = THREE.MathUtils.clamp(0.76 + n * 0.08 - puddle * 0.2, 0.32, 0.96);
    fColors[i * 3] = r;
    fColors[i * 3 + 1] = g;
    fColors[i * 3 + 2] = b;
  }
  floorGeo.setAttribute('color', new THREE.BufferAttribute(fColors, 3));
  floorGeo.setAttribute('aPuddle', new THREE.BufferAttribute(fPuddles, 1));
  floorGeo.computeVertexNormals();
  disposables.push(floorGeo);

  const floorMat = new THREE.MeshStandardMaterial({
    map: textures.floor.brightMap,
    normalMap: textures.floor.normalMap,
    normalScale: new THREE.Vector2(1.5, 1.5),
    roughnessMap: textures.floor.roughnessMap,
    roughness: 0.86,
    metalness: 0.04,
    vertexColors: true,
    color: 0xffffff,
  });

  floorMat.onBeforeCompile = (shader) => {
    shader.uniforms.uMorningMix = canopyUniforms.uMorningMix;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPuddle;
        varying float vPuddle;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vPuddle = aPuddle;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uMorningMix;
        varying float vPuddle;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float wetMask = smoothstep(0.2, 0.65, vPuddle);
        roughnessFactor = mix(roughnessFactor, mix(0.06, 0.035, uMorningMix), wetMask);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize(mix(normal, vec3(0.0, 0.0, 1.0), smoothstep(0.3, 0.72, vPuddle) * 0.78));`,
      );
  };
  disposables.push(floorMat);

  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.receiveShadow = true;
  scene.add(floorMesh);

  // -------------------------------------------------------------------------
  // 2. Sculpted Weathered Stone Material (Moss-Topped Rock Cairns & Outcrops)
  // -------------------------------------------------------------------------
  const stoneMat = new THREE.MeshStandardMaterial({
    map: textures.rock.brightMap,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughnessMap: textures.rock.roughnessMap,
    roughness: 0.78,
    metalness: 0.05,
    color: 0xd0ded2,
  });
  stoneMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldNormS;
        varying vec3 vWorldPosS;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec3 swn = objectNormal;
        #ifdef USE_INSTANCING
          swn = mat3(instanceMatrix) * swn;
        #endif
        vWorldNormS = normalize(mat3(modelMatrix) * swn);
        vec4 swp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          swp = instanceMatrix * swp;
        #endif
        vWorldPosS = (modelMatrix * swp).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldNormS;
        varying vec3 vWorldPosS;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float mNoise = 0.5 + 0.5 * sin(vWorldPosS.x * 3.8 + vWorldPosS.z * 3.1);
        float topMoss = smoothstep(0.24, 0.78, vWorldNormS.y + (mNoise - 0.5) * 0.35);
        vec3 dampMoss = vec3(0.18, 0.31, 0.11) * (0.8 + 0.35 * mNoise);
        diffuseColor.rgb = mix(diffuseColor.rgb, dampMoss, topMoss * 0.78);`,
      );
  };
  disposables.push(stoneMat);

  // -------------------------------------------------------------------------
  // 3. Tactical Recon Relay Waystones (Natural Mossy Cairns & Beacon Cores)
  // -------------------------------------------------------------------------
  const waystones: WaystoneObject[] = [];
  const outcropGeo = createMossyOutcropGeometry();
  const runeRingGeo = new THREE.TorusGeometry(0.46, 0.024, 8, 28);
  runeRingGeo.rotateX(Math.PI / 2);
  const coreOrbGeo = new THREE.OctahedronGeometry(0.15, 1);
  disposables.push(outcropGeo, runeRingGeo, coreOrbGeo);

  WAYSTONE_COORDS.forEach((spec, idx) => {
    const gy = groundHeightAt(spec.x, spec.z);
    const group = new THREE.Group();
    group.position.set(spec.x, gy, spec.z);

    // Clustered weathered stones forming an organic mossy cairn (no bare cylinder)
    const baseStone = new THREE.Mesh(outcropGeo, stoneMat);
    baseStone.scale.set(0.56, 0.72, 0.52);
    baseStone.position.y = 0.24;
    baseStone.rotation.y = idx * 1.1;
    baseStone.castShadow = true;
    baseStone.receiveShadow = true;
    group.add(baseStone);

    const spireStone = new THREE.Mesh(outcropGeo, stoneMat);
    spireStone.scale.set(0.32, 0.96, 0.3);
    spireStone.position.set(0.05, 0.72, -0.04);
    spireStone.rotation.set(0.08, idx * 1.9, -0.06);
    spireStone.castShadow = true;
    spireStone.receiveShadow = true;
    group.add(spireStone);

    const coreMat = new THREE.MeshStandardMaterial({
      color: 0x6ee7a8,
      emissive: new THREE.Color(0x34d399),
      emissiveIntensity: 1.4,
      roughness: 0.25,
      metalness: 0.4,
    });
    disposables.push(coreMat);

    const orb = new THREE.Mesh(coreOrbGeo, coreMat);
    orb.position.y = 1.48;
    group.add(orb);

    const ringMesh = new THREE.Mesh(runeRingGeo, coreMat);
    ringMesh.position.y = 0.08;
    group.add(ringMesh);

    const light = new THREE.PointLight(0x6ee7a8, 1.6, 7.0, 1.8);
    light.position.set(0, 1.4, 0);
    group.add(light);

    scene.add(group);
    obstacles.push({ x: spec.x, z: spec.z, radius: 0.56, kind: 'waystone' });
    waystones.push({
      info: { id: idx, name: spec.name, x: spec.x, z: spec.z, attuned: false },
      group,
      ringMesh,
      coreMat,
      light,
      pulseTimer: 0,
    });
  });

  // -------------------------------------------------------------------------
  // 4. Photorealistic 2.5D Gnarled Mossy Roots (Ground & Fallen Timber)
  // -------------------------------------------------------------------------
  const rootCardGeo = createArchedCardGeometry(2.8, 2.2, 0.3);
  const rootCardMat = new THREE.MeshStandardMaterial({
    map: textures.rootCutout.brightMap,
    normalMap: textures.rootCutout.normalMap,
    normalScale: new THREE.Vector2(1.45, 1.45),
    alphaTest: 0.26,
    transparent: false,
    side: THREE.DoubleSide,
    roughness: 0.78,
    metalness: 0.02,
    color: 0xf0f6ec,
  });
  disposables.push(rootCardGeo, rootCardMat);

  const rootPlacements: Array<{ x: number; z: number; sx: number; sy: number; sz: number; rotY: number }> = [
    // Prominent mossy roots framing the starting clearing just like the reference image
    { x: 0.58, z: 0.92, sx: 1.18, sy: 1.18, sz: 1.18, rotY: 0.35 },
    { x: -1.85, z: 0.22, sx: 1.28, sy: 1.28, sz: 1.28, rotY: 2.15 },
    { x: 2.1, z: -1.2, sx: 1.08, sy: 1.08, sz: 1.08, rotY: -0.95 },
  ];

  // -------------------------------------------------------------------------
  // 5. Photorealistic 2.5D Mossy Tree Trunks & Limbs (ZERO CylinderGeometry!)
  // -------------------------------------------------------------------------
  interface TreeSpec {
    x: number;
    z: number;
    height: number;
    trunkRadius: number;
    boughScale: number;
    rotY: number;
    inPlayable: boolean;
  }

  const trees: TreeSpec[] = [];
  const isClearForTree = (x: number, z: number): boolean => {
    if (Math.hypot(x, z) < 2.8) return false;
    if (trailFactorAt(x, z) > 0.65) return false;
    for (const ws of WAYSTONE_COORDS) {
      if (Math.hypot(x - ws.x, z - ws.z) < 2.5) return false;
    }
    for (const t of trees) {
      if (Math.hypot(x - t.x, z - t.z) < (t.inPlayable ? 2.85 : 2.35)) return false;
    }
    return true;
  };

  for (let attempt = 0; attempt < 950 && trees.length < 44; attempt++) {
    const x = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 1.2);
    const z = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 1.2);
    if (!isClearForTree(x, z)) continue;

    const height = 4.6 + rng() * 2.2;
    const trunkRadius = 0.32 + rng() * 0.22;
    trees.push({
      x,
      z,
      height,
      trunkRadius,
      boughScale: 1.0 + rng() * 0.55,
      rotY: rng() * Math.PI * 2,
      inPlayable: true,
    });
    obstacles.push({ x, z, radius: trunkRadius * 0.92, kind: 'tree' });
  }

  for (let attempt = 0; attempt < 1100 && trees.length < 110; attempt++) {
    const x = (rng() * 2 - 1) * (TERRAIN_HALF_SIZE - 2.5);
    const z = (rng() * 2 - 1) * (TERRAIN_HALF_SIZE - 2.5);
    if (Math.abs(x) < PLAYABLE_HALF_SIZE + 0.8 && Math.abs(z) < PLAYABLE_HALF_SIZE + 0.8) {
      continue;
    }
    if (!isClearForTree(x, z)) continue;

    trees.push({
      x,
      z,
      height: 5.0 + rng() * 2.5,
      trunkRadius: 0.38 + rng() * 0.25,
      boughScale: 1.1 + rng() * 0.5,
      rotY: rng() * Math.PI * 2,
      inPlayable: false,
    });
  }

  // Add splayed mossy roots around playable trees & random ground undergrowth
  for (const t of trees) {
    if (t.inPlayable) {
      rootPlacements.push({
        x: t.x + (rng() - 0.5) * 0.6,
        z: t.z + (rng() - 0.5) * 0.6,
        sx: 0.85 + rng() * 0.45,
        sy: 0.95 + rng() * 0.4,
        sz: 0.85 + rng() * 0.45,
        rotY: t.rotY + rng() * 1.2,
      });
    }
  }
  for (let i = 0; i < 36; i++) {
    const x = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE + 2);
    const z = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE + 2);
    if (Math.hypot(x, z) < 2.3) continue;
    const s = 0.78 + rng() * 0.72;
    rootPlacements.push({ x, z, sx: s, sy: s, sz: s, rotY: rng() * Math.PI * 2 });
  }

  // Sculpted fallen mossy logs built from stretched gnarled root & bark cards (collidable)
  for (let attempt = 0; attempt < 180 && logs.length < 10; attempt++) {
    const x = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 2.5);
    const z = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 2.5);
    if (Math.hypot(x, z) < 3.4) continue;
    const len = 2.5 + rng() * 1.7;
    const rad = 0.24 + rng() * 0.08;
    const rotY = rng() * Math.PI * 2;
    let blocked = false;
    for (const obs of obstacles) {
      if (Math.hypot(x - obs.x, z - obs.z) < len * 0.52 + obs.radius + 0.5) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    const half = len * 0.46;
    logs.push({
      ax: x - Math.cos(rotY) * half,
      az: z + Math.sin(rotY) * half,
      bx: x + Math.cos(rotY) * half,
      bz: z - Math.sin(rotY) * half,
      radius: rad,
    });
    rootPlacements.push({
      x,
      z,
      sx: len * 0.58,
      sy: 1.45,
      sz: 0.92,
      rotY,
    });
  }

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  const rootInst = new THREE.InstancedMesh(rootCardGeo, rootCardMat, rootPlacements.length);
  rootInst.castShadow = true;
  rootInst.receiveShadow = true;
  rootPlacements.forEach((rp, i) => {
    dummy.position.set(rp.x, groundHeightAt(rp.x, rp.z) + 0.07, rp.z);
    dummy.rotation.set(0, rp.rotY, 0);
    dummy.scale.set(rp.sx, rp.sy, rp.sz);
    dummy.updateMatrix();
    rootInst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.28, 0.14, 0.84 + rng() * 0.24);
    rootInst.setColorAt(i, color);
  });
  rootInst.instanceMatrix.needsUpdate = true;
  if (rootInst.instanceColor) rootInst.instanceColor.needsUpdate = true;
  rootInst.computeBoundingSphere();
  scene.add(rootInst);

  // Photorealistic Mossy Bark Trunk & Spreading Limbs (2.5D layered cutout InstancedMesh)
  const trunkCardGeo = createTrunk25DGeometry(3.8, 4.9);
  const trunkCardMat = new THREE.MeshStandardMaterial({
    map: textures.trunkCutout.brightMap,
    normalMap: textures.trunkCutout.normalMap,
    normalScale: new THREE.Vector2(1.55, 1.55),
    alphaTest: 0.24,
    side: THREE.DoubleSide,
    roughness: 0.82,
    metalness: 0.02,
    color: 0xf2f6ee,
  });

  trunkCardMat.onBeforeCompile = (shader) => {
    shader.uniforms.uPlayerPos = canopyUniforms.uPlayerPos;
    shader.uniforms.uCamPos = canopyUniforms.uCamPos;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldPos;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 twp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          twp = instanceMatrix * twp;
        #endif
        vWorldPos = (modelMatrix * twp).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${SIGHTLINE_DITHER_COMMON}`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        ${SIGHTLINE_DITHER_FRAG}`,
      );
  };
  disposables.push(trunkCardGeo, trunkCardMat);

  // Build 2 layered trunk planes per tree for volumetric 3D bark & branch parallax
  const trunkCardSpecs: Array<{
    x: number;
    y: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    rotX: number;
    rotY: number;
    rotZ: number;
    lightness: number;
  }> = [
    // Prominent gnarled mossy trunk framing the left edge of the starting clearing (reference match!)
    { x: -3.55, y: groundHeightAt(-3.55, -0.3), z: -0.3, sx: 1.08, sy: 1.0, sz: 1.05, rotX: 0.05, rotY: 0.42, rotZ: -0.08, lightness: 0.9 },
  ];

  for (const tree of trees) {
    const gy = groundHeightAt(tree.x, tree.z) - 0.14;
    const wScale = 0.72 + tree.trunkRadius * 0.95;
    const hScale = tree.height / 4.8;

    // Primary trunk facing camera-south with natural forest lean
    trunkCardSpecs.push({
      x: tree.x,
      y: gy,
      z: tree.z,
      sx: wScale,
      sy: hScale,
      sz: wScale,
      rotX: (rng() - 0.5) * 0.12,
      rotY: (rng() - 0.5) * 0.48,
      rotZ: (rng() - 0.5) * 0.14,
      lightness: 0.8 + rng() * 0.25,
    });

    // Crossed secondary limb plane for multi-angle 3D parallax thickness
    trunkCardSpecs.push({
      x: tree.x + (rng() - 0.5) * 0.18,
      y: gy + 0.35,
      z: tree.z + (rng() - 0.5) * 0.18,
      sx: wScale * 0.9,
      sy: hScale * 0.92,
      sz: wScale * 0.9,
      rotX: (rng() - 0.5) * 0.14,
      rotY: (rng() > 0.5 ? 1 : -1) * (0.55 + rng() * 0.35),
      rotZ: (rng() - 0.5) * 0.16,
      lightness: 0.72 + rng() * 0.24,
    });
  }

  const trunkInst = new THREE.InstancedMesh(trunkCardGeo, trunkCardMat, trunkCardSpecs.length);
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;
  trunkCardSpecs.forEach((tc, i) => {
    dummy.position.set(tc.x, tc.y, tc.z);
    dummy.rotation.set(tc.rotX, tc.rotY, tc.rotZ);
    dummy.scale.set(tc.sx, tc.sy, tc.sz);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.28, 0.12, tc.lightness);
    trunkInst.setColorAt(i, color);
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  if (trunkInst.instanceColor) trunkInst.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  scene.add(trunkInst);

  // -------------------------------------------------------------------------
  // 6. Photorealistic Botanical Fern Clusters & Damp Broadleaf Branches
  // -------------------------------------------------------------------------
  const fernCardGeo = createArchedCardGeometry(1.75, 1.75, 0.36);
  const fernCardMat = new THREE.MeshStandardMaterial({
    map: textures.fernCutout.brightMap,
    normalMap: textures.fernCutout.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    alphaTest: 0.28,
    side: THREE.DoubleSide,
    roughness: 0.62,
    metalness: 0.02,
    color: 0xf4faf0,
  });

  fernCardMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = canopyUniforms.uTime;
    shader.uniforms.uMorningMix = canopyUniforms.uMorningMix;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 fiw = instanceMatrix * vec4(transformed, 1.0);
        #else
          vec4 fiw = vec4(transformed, 1.0);
        #endif
        float edgeW = clamp(length(position.xz) * 0.9, 0.0, 1.0);
        transformed.y += sin(fiw.x * 0.9 + fiw.z * 0.7 + uTime * 1.6) * 0.035 * edgeW;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uMorningMix;`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        gl_FragColor.rgb += gl_FragColor.rgb * vec3(0.14, 0.22, 0.04) * uMorningMix;`,
      );
  };
  disposables.push(fernCardGeo, fernCardMat);

  const fernPlacements: Array<{ x: number; z: number; s: number; rot: number }> = [
    { x: -1.9, z: 0.85, s: 0.98, rot: 0.4 },
    { x: 1.85, z: -0.25, s: 1.08, rot: 1.8 },
    { x: -1.35, z: -1.45, s: 0.88, rot: 2.6 },
  ];
  for (let attempt = 0; attempt < 950 && fernPlacements.length < 195; attempt++) {
    const x = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE + 5);
    const z = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE + 5);
    if (Math.hypot(x, z) < 1.6 || trailFactorAt(x, z) > 0.76) continue;
    fernPlacements.push({ x, z, s: 0.72 + rng() * 0.72, rot: rng() * Math.PI * 2 });
  }

  const fernInst = new THREE.InstancedMesh(fernCardGeo, fernCardMat, fernPlacements.length);
  fernInst.castShadow = true;
  fernInst.receiveShadow = true;
  fernPlacements.forEach((fp, i) => {
    dummy.position.set(fp.x, groundHeightAt(fp.x, fp.z) + 0.08, fp.z);
    dummy.rotation.set((rng() - 0.5) * 0.14, fp.rot, (rng() - 0.5) * 0.14);
    dummy.scale.setScalar(fp.s);
    dummy.updateMatrix();
    fernInst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.28 + rng() * 0.06, 0.25, 0.75 + rng() * 0.3);
    fernInst.setColorAt(i, color);
  });
  fernInst.instanceMatrix.needsUpdate = true;
  if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
  fernInst.computeBoundingSphere();
  scene.add(fernInst);

  // Damp Photorealistic Broadleaf Sapling & Canopy Leaf Clusters
  const broadleafCardGeo = createArchedCardGeometry(2.2, 2.2, 0.42, 0.3);
  const broadleafCardMat = new THREE.MeshStandardMaterial({
    map: textures.broadleafCutout.brightMap,
    normalMap: textures.broadleafCutout.normalMap,
    normalScale: new THREE.Vector2(1.3, 1.3),
    alphaTest: 0.25,
    side: THREE.DoubleSide,
    roughness: 0.46, // Sun-kissed dewy leaf sheen
    metalness: 0.04,
    color: 0xf2faf0,
  });

  broadleafCardMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = canopyUniforms.uTime;
    shader.uniforms.uPlayerPos = canopyUniforms.uPlayerPos;
    shader.uniforms.uCamPos = canopyUniforms.uCamPos;
    shader.uniforms.uMorningMix = canopyUniforms.uMorningMix;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        varying vec3 vWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 biw = instanceMatrix * vec4(transformed, 1.0);
        #else
          vec4 biw = vec4(transformed, 1.0);
        #endif
        float tip = clamp(length(position.xz) * 0.8, 0.0, 1.0);
        float p = biw.x * 0.65 + biw.z * 0.55 + uTime * 1.45;
        transformed.y += sin(p) * 0.055 * tip;
        transformed.x += cos(p * 0.9) * 0.035 * tip;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 blwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          blwp = instanceMatrix * blwp;
        #endif
        vWorldPos = (modelMatrix * blwp).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uMorningMix;
        ${SIGHTLINE_DITHER_COMMON}`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        gl_FragColor.rgb += gl_FragColor.rgb * vec3(0.16, 0.24, 0.05) * uMorningMix;
        ${SIGHTLINE_DITHER_FRAG}`,
      );
  };
  disposables.push(broadleafCardGeo, broadleafCardMat);

  const broadleafPlacements: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [
    // Reference-matched leafy branches flanking the clearing & overhanging edges
    { x: 1.62, y: groundHeightAt(1.62, -0.85) + 0.72, z: -0.85, s: 0.92, rot: 0.9 },
    { x: -1.45, y: groundHeightAt(-1.45, -1.9) + 1.85, z: -1.9, s: 1.05, rot: -0.6 },
    { x: -2.25, y: groundHeightAt(-2.25, 0.45) + 0.58, z: 0.45, s: 0.85, rot: 2.1 },
  ];

  // Foliage attached around tree mid-trunks for leafy woodland depth
  for (const tree of trees) {
    const gy = groundHeightAt(tree.x, tree.z);
    if (rng() < 0.82) {
      broadleafPlacements.push({
        x: tree.x + (rng() - 0.5) * 1.5,
        y: gy + 1.65 + rng() * 1.55,
        z: tree.z + (rng() - 0.5) * 1.5,
        s: 0.85 + rng() * 0.55,
        rot: rng() * Math.PI * 2,
      });
    }
  }
  // Undergrowth broadleaf saplings & shrubs
  for (let attempt = 0; attempt < 550 && broadleafPlacements.length < 220; attempt++) {
    const x = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE + 4);
    const z = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE + 4);
    if (Math.hypot(x, z) < 1.9 || trailFactorAt(x, z) > 0.72) continue;
    broadleafPlacements.push({
      x,
      y: groundHeightAt(x, z) + 0.35 + rng() * 0.55,
      z,
      s: 0.65 + rng() * 0.62,
      rot: rng() * Math.PI * 2,
    });
  }

  const broadleafInst = new THREE.InstancedMesh(
    broadleafCardGeo,
    broadleafCardMat,
    broadleafPlacements.length,
  );
  broadleafInst.castShadow = true;
  broadleafInst.receiveShadow = true;
  broadleafPlacements.forEach((bp, i) => {
    dummy.position.set(bp.x, bp.y, bp.z);
    dummy.rotation.set((rng() - 0.5) * 0.22, bp.rot, (rng() - 0.5) * 0.22);
    dummy.scale.setScalar(bp.s);
    dummy.updateMatrix();
    broadleafInst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.28 + rng() * 0.05, 0.24, 0.72 + rng() * 0.28);
    broadleafInst.setColorAt(i, color);
  });
  broadleafInst.instanceMatrix.needsUpdate = true;
  if (broadleafInst.instanceColor) broadleafInst.instanceColor.needsUpdate = true;
  broadleafInst.computeBoundingSphere();
  scene.add(broadleafInst);

  // -------------------------------------------------------------------------
  // 7. High Overhanging 2.5D Parallax Pine Canopy Boughs (DOF Bokeh Edge!)
  // -------------------------------------------------------------------------
  const boughGeo = new THREE.PlaneGeometry(4.2, 4.2, 5, 5);
  boughGeo.rotateX(-Math.PI / 2 + 0.25);
  const boughPos = boughGeo.attributes.position;
  for (let i = 0; i < boughPos.count; i++) {
    const bx = boughPos.getX(i);
    const bz = boughPos.getZ(i);
    const r = Math.hypot(bx, bz) / 2.9;
    boughPos.setY(i, boughPos.getY(i) - r * r * 0.35);
  }
  boughGeo.computeVertexNormals();
  disposables.push(boughGeo);

  const boughMat = new THREE.MeshStandardMaterial({
    map: textures.boughCutout.brightMap,
    normalMap: textures.boughCutout.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    alphaTest: 0.24,
    side: THREE.DoubleSide,
    roughness: 0.68,
    metalness: 0.02,
    color: 0xf0f8ed,
  });

  boughMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = canopyUniforms.uTime;
    shader.uniforms.uPlayerPos = canopyUniforms.uPlayerPos;
    shader.uniforms.uCamPos = canopyUniforms.uCamPos;
    shader.uniforms.uMorningMix = canopyUniforms.uMorningMix;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        varying vec3 vWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 iw = instanceMatrix * vec4(transformed, 1.0);
        #else
          vec4 iw = vec4(transformed, 1.0);
        #endif
        float tipWeight = clamp(length(position.xz) / 2.2, 0.0, 1.0);
        float phase = iw.x * 0.5 + iw.z * 0.4 + uTime * 1.3;
        transformed.y += sin(phase) * 0.08 * tipWeight;
        transformed.x += cos(phase * 0.8) * 0.06 * tipWeight;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 bwp2 = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          bwp2 = instanceMatrix * bwp2;
        #endif
        vWorldPos = (modelMatrix * bwp2).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uMorningMix;
        ${SIGHTLINE_DITHER_COMMON}`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        gl_FragColor.rgb += gl_FragColor.rgb * vec3(0.15, 0.22, 0.05) * uMorningMix;
        ${SIGHTLINE_DITHER_FRAG}`,
      );
  };
  disposables.push(boughMat);

  const boughCards: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [
    { x: -3.2, y: 3.1, z: -0.4, s: 1.05, rot: 0.4 },
    { x: 3.4, y: 3.3, z: -0.3, s: 1.15, rot: -1.8 },
    { x: 2.8, y: 3.7, z: -2.4, s: 1.2, rot: 2.3 },
    { x: -2.7, y: 3.5, z: -2.5, s: 1.1, rot: -0.5 },
  ];

  trees.forEach((tree) => {
    const gy = groundHeightAt(tree.x, tree.z);
    for (let tier = 0; tier < 2; tier++) {
      boughCards.push({
        x: tree.x + (rng() - 0.5) * 1.4,
        y: gy + (tier === 0 ? 3.1 : 4.2),
        z: tree.z + (rng() - 0.5) * 1.4,
        s: tree.boughScale * (tier === 0 ? 1.05 : 0.92),
        rot: tree.rotY + tier * 1.7,
      });
    }
  });

  const boughInst = new THREE.InstancedMesh(boughGeo, boughMat, boughCards.length);
  boughInst.castShadow = true;
  boughInst.receiveShadow = true;
  boughCards.forEach((bc, i) => {
    dummy.position.set(bc.x, bc.y, bc.z);
    dummy.rotation.set(0, bc.rot, 0);
    dummy.scale.setScalar(bc.s);
    dummy.updateMatrix();
    boughInst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.32 + rng() * 0.04, 0.22, 0.72 + rng() * 0.3);
    boughInst.setColorAt(i, color);
  });
  boughInst.instanceMatrix.needsUpdate = true;
  if (boughInst.instanceColor) boughInst.instanceColor.needsUpdate = true;
  boughInst.computeBoundingSphere();
  scene.add(boughInst);

  // -------------------------------------------------------------------------
  // 8. Low-Profile Mossy Stone Outcrops (Collidable, High-Subdivision Displaced)
  // -------------------------------------------------------------------------
  const boulders: Array<{ x: number; z: number; sx: number; sy: number; sz: number }> = [];
  for (let attempt = 0; attempt < 260 && boulders.length < 18; attempt++) {
    const x = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 1.5);
    const z = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 1.5);
    if (Math.hypot(x, z) < 2.8 || trailFactorAt(x, z) > 0.62) continue;
    const r = 0.48 + rng() * 0.48;
    let blocked = false;
    for (const obs of obstacles) {
      if (Math.hypot(x - obs.x, z - obs.z) < obs.radius + r + 0.6) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    boulders.push({ x, z, sx: r * 1.15, sy: r * 0.56, sz: r });
    obstacles.push({ x, z, radius: r * 0.88, kind: 'rock' });
  }

  const boulderInst = new THREE.InstancedMesh(outcropGeo, stoneMat, boulders.length);
  boulderInst.castShadow = true;
  boulderInst.receiveShadow = true;
  boulders.forEach((b, i) => {
    dummy.position.set(b.x, groundHeightAt(b.x, b.z) + b.sy * 0.12, b.z);
    dummy.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);
    color.setHSL(0.32, 0.14, 0.72 + rng() * 0.25);
    boulderInst.setColorAt(i, color);
  });
  boulderInst.instanceMatrix.needsUpdate = true;
  if (boulderInst.instanceColor) boulderInst.instanceColor.needsUpdate = true;
  boulderInst.computeBoundingSphere();
  scene.add(boulderInst);

  // -------------------------------------------------------------------------
  // 9. Volumetric Canopy Sunbeams & Fog-Light Scattering Mist + Dew Motes
  // -------------------------------------------------------------------------
  interface SunShaftSpec {
    x: number;
    z: number;
    radius: number;
    phase: number;
  }

  const sunShaftSpecs: SunShaftSpec[] = [
    // Prominent morning shafts bleeding diagonally across the starting clearing
    { x: -1.1, z: 0.4, radius: 1.55, phase: 0.2 },
    { x: 1.45, z: -0.35, radius: 1.85, phase: 1.6 },
    { x: -0.25, z: 2.35, radius: 1.4, phase: 2.9 },
    { x: 2.55, z: 1.9, radius: 1.6, phase: 4.1 },
  ];

  for (const ws of WAYSTONE_COORDS) {
    sunShaftSpecs.push({
      x: ws.x + 0.35,
      z: ws.z - 0.25,
      radius: 1.9,
      phase: rng() * Math.PI * 2,
    });
  }

  for (let i = 0; i < 20; i++) {
    const sx = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 1.5);
    const sz = (rng() * 2 - 1) * (PLAYABLE_HALF_SIZE - 1.5);
    sunShaftSpecs.push({
      x: sx,
      z: sz,
      radius: 1.25 + rng() * 1.15,
      phase: rng() * Math.PI * 2,
    });
  }

  // Tapered volumetric sun-shaft cones angled along morning sun direction (+14, +15, -9)
  const shaftHeight = 11.2;
  const shaftGeo = new THREE.CylinderGeometry(0.46, 1.52, shaftHeight, 24, 1, true);
  const sunDir = canopyUniforms.uSunDir.value;
  const upVec = new THREE.Vector3(0, 1, 0);
  const shaftQuat = new THREE.Quaternion().setFromUnitVectors(upVec, sunDir);

  const shaftMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: canopyUniforms.uTime,
      uMorningMix: canopyUniforms.uMorningMix,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying float vInstancePhase;
      void main() {
        vUv = uv;
        vec4 mvPos = vec4(position, 1.0);
        vec3 n = normal;
        vInstancePhase = 0.0;
        #ifdef USE_INSTANCING
          mvPos = instanceMatrix * mvPos;
          n = mat3(instanceMatrix) * n;
          vInstancePhase = instanceMatrix[3][0] * 0.45 + instanceMatrix[3][2] * 0.35;
        #endif
        vNormalView = normalize(normalMatrix * n);
        gl_Position = projectionMatrix * modelViewMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uMorningMix;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying float vInstancePhase;
      void main() {
        if (uMorningMix <= 0.01) discard;
        // Soft silhouette falloff so cone borders dissolve cleanly into air
        float edgeFade = pow(abs(dot(normalize(vNormalView), vec3(0.0, 0.0, 1.0))), 1.75);
        // Smooth entry through canopy leaves and ground bounce fade
        float vertFade = smoothstep(0.02, 0.28, vUv.y) * smoothstep(1.0, 0.56, vUv.y);
        // Animated canopy leaf-streak modulation
        float angle = vUv.x * 6.2831853;
        float leafFilter = 0.62
          + 0.24 * sin(angle * 3.0 + uTime * 0.75 + vInstancePhase)
          + 0.14 * cos(angle * 5.0 - uTime * 0.55 + vInstancePhase * 1.4);
        float alpha = edgeFade * vertFade * leafFilter * 0.19 * uMorningMix;
        vec3 rayColor = mix(vec3(0.68, 0.84, 0.62), vec3(1.0, 0.93, 0.74), vUv.y * 0.75 + 0.15);
        gl_FragColor = vec4(rayColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  disposables.push(shaftGeo, shaftMat);

  const shaftInst = new THREE.InstancedMesh(shaftGeo, shaftMat, sunShaftSpecs.length);
  shaftInst.renderOrder = 4;
  const shaftCenterOffset = sunDir.clone().multiplyScalar(shaftHeight * 0.44);
  sunShaftSpecs.forEach((ss, i) => {
    const gy = groundHeightAt(ss.x, ss.z);
    dummy.position.set(
      ss.x + shaftCenterOffset.x,
      gy + shaftCenterOffset.y,
      ss.z + shaftCenterOffset.z,
    );
    dummy.quaternion.copy(shaftQuat);
    dummy.scale.set(ss.radius, 1.0, ss.radius);
    dummy.updateMatrix();
    shaftInst.setMatrixAt(i, dummy.matrix);
  });
  shaftInst.instanceMatrix.needsUpdate = true;
  shaftInst.computeBoundingSphere();
  scene.add(shaftInst);

  // Sun-Lit Fog-Scattering Mist Cards (Mie forward-scatter + spatial sunbeam glow)
  const mistGeo = new THREE.PlaneGeometry(7.8, 7.8);
  mistGeo.rotateX(-Math.PI / 2);
  const mistMat = new THREE.ShaderMaterial({
    uniforms: {
      uMistTex: { value: textures.mist },
      uTime: canopyUniforms.uTime,
      uCamPos: canopyUniforms.uCamPos,
      uSunDir: canopyUniforms.uSunDir,
      uMorningMix: canopyUniforms.uMorningMix,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMistTex;
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform vec3 uSunDir;
      uniform float uMorningMix;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vec4 tex = texture2D(uMistTex, vUv);
        vec3 viewDir = normalize(vWorldPos - uCamPos);
        float cosTheta = clamp(dot(viewDir, uSunDir), -1.0, 1.0);
        float mie = pow(max(0.0, 0.5 + 0.5 * cosTheta), 2.4);
        // Canopy dapple fog-light interaction waves
        float canopyGap = 0.5 + 0.5 * sin(vWorldPos.x * 0.42 + uTime * 0.16) * cos(vWorldPos.z * 0.38 - uTime * 0.12);
        vec3 duskCol = vec3(0.42, 0.54, 0.46);
        vec3 morningShadowCol = vec3(0.48, 0.65, 0.54);
        vec3 morningSunLitCol = vec3(0.95, 0.94, 0.78);
        vec3 morningCol = mix(morningShadowCol, morningSunLitCol, clamp(0.32 + mie * 0.45 + canopyGap * 0.35, 0.0, 1.0));
        vec3 finalCol = mix(duskCol, morningCol, uMorningMix);
        float alpha = tex.a * mix(0.46, 0.58 + mie * 0.25, uMorningMix);
        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
  disposables.push(mistGeo, mistMat);

  const mistCards: Array<{ mesh: THREE.Mesh; baseX: number; baseZ: number; phase: number }> = [];
  for (let i = 0; i < 30; i++) {
    const mx = (rng() * 2 - 1) * PLAYABLE_HALF_SIZE;
    const mz = (rng() * 2 - 1) * PLAYABLE_HALF_SIZE;
    const m = new THREE.Mesh(mistGeo, mistMat);
    m.position.set(mx, groundHeightAt(mx, mz) + 0.95 + rng() * 2.0, mz);
    m.rotation.y = rng() * Math.PI * 2;
    scene.add(m);
    mistCards.push({ mesh: m, baseX: mx, baseZ: mz, phase: rng() * Math.PI * 2 });
  }

  const moteCount = 190;
  const motePos = new Float32Array(moteCount * 3);
  const moteSeeds = new Float32Array(moteCount);
  for (let i = 0; i < moteCount; i++) {
    const mx = (rng() * 2 - 1) * PLAYABLE_HALF_SIZE;
    const mz = (rng() * 2 - 1) * PLAYABLE_HALF_SIZE;
    motePos[i * 3] = mx;
    motePos[i * 3 + 1] = groundHeightAt(mx, mz) + 0.35 + rng() * 2.7;
    motePos[i * 3 + 2] = mz;
    moteSeeds[i] = rng() * Math.PI * 2;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    color: 0xf6eed0,
    map: textures.softGlow,
    size: 0.14,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  disposables.push(moteGeo, moteMat);
  scene.add(new THREE.Points(moteGeo, moteMat));

  // -------------------------------------------------------------------------
  // Lighting Mode Switching & Sunbeam Exposure Query
  // -------------------------------------------------------------------------
  const setLightingMode = (mode: LightingMode) => {
    const isMorning = mode === 'morning';
    canopyUniforms.uMorningMix.value = isMorning ? 1.0 : 0.0;
    shaftInst.visible = isMorning;

    floorMat.map = isMorning ? textures.floor.brightMap : textures.floor.map;
    floorMat.needsUpdate = true;

    stoneMat.map = isMorning ? textures.rock.brightMap : textures.rock.map;
    stoneMat.color.setHex(isMorning ? 0xd0ded2 : 0x869688);
    stoneMat.needsUpdate = true;

    rootCardMat.map = isMorning ? textures.rootCutout.brightMap : textures.rootCutout.map;
    rootCardMat.color.setHex(isMorning ? 0xf0f6ec : 0xbac4b4);
    rootCardMat.needsUpdate = true;

    trunkCardMat.map = isMorning ? textures.trunkCutout.brightMap : textures.trunkCutout.map;
    trunkCardMat.color.setHex(isMorning ? 0xf2f6ee : 0xc2ccb8);
    trunkCardMat.needsUpdate = true;

    fernCardMat.map = isMorning ? textures.fernCutout.brightMap : textures.fernCutout.map;
    fernCardMat.color.setHex(isMorning ? 0xf4faf0 : 0xcad6c5);
    fernCardMat.needsUpdate = true;

    broadleafCardMat.map = isMorning ? textures.broadleafCutout.brightMap : textures.broadleafCutout.map;
    broadleafCardMat.color.setHex(isMorning ? 0xf2faf0 : 0xc2d4ba);
    broadleafCardMat.needsUpdate = true;

    boughMat.map = isMorning ? textures.boughCutout.brightMap : textures.boughCutout.map;
    boughMat.color.setHex(isMorning ? 0xf0f8ed : 0xc2d1be);
    boughMat.needsUpdate = true;

    moteMat.color.setHex(isMorning ? 0xf6eed0 : 0xd0e6cf);
    moteMat.opacity = isMorning ? 0.68 : 0.45;
  };

  const sampleSunExposure = (x: number, z: number): number => {
    if (canopyUniforms.uMorningMix.value <= 0.01) return 0;
    let best = 0;
    for (let i = 0; i < sunShaftSpecs.length; i++) {
      const ss = sunShaftSpecs[i];
      const d = Math.hypot(x - ss.x, z - ss.z);
      const r = ss.radius * 1.45;
      if (d < r) {
        const t = 1 - d / r;
        const smooth = t * t * (3 - 2 * t);
        if (smooth > best) best = smooth;
      }
    }
    return best;
  };

  // -------------------------------------------------------------------------
  // Update & Reset
  // -------------------------------------------------------------------------
  const update = (
    elapsed: number,
    dt: number,
    playerPos: THREE.Vector3,
    cameraPos: THREE.Vector3,
    onAttune: (ws: WaystoneInfo) => void,
  ) => {
    canopyUniforms.uTime.value = elapsed;
    canopyUniforms.uPlayerPos.value.copy(playerPos);
    canopyUniforms.uCamPos.value.copy(cameraPos);

    for (const mc of mistCards) {
      mc.mesh.position.x = mc.baseX + Math.sin(elapsed * 0.18 + mc.phase) * 1.4;
      mc.mesh.position.z = mc.baseZ + Math.cos(elapsed * 0.14 + mc.phase) * 1.1;
    }

    const posAttr = moteGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < moteCount; i++) {
      const seed = moteSeeds[i];
      posAttr.setY(i, posAttr.getY(i) + Math.sin(elapsed * 1.1 + seed) * 0.002);
    }
    posAttr.needsUpdate = true;

    for (const ws of waystones) {
      const dist = Math.hypot(playerPos.x - ws.info.x, playerPos.z - ws.info.z);
      if (!ws.info.attuned && dist < 1.8) {
        ws.info.attuned = true;
        ws.pulseTimer = 1.0;
        ws.coreMat.color.setHex(0xe8d089);
        ws.coreMat.emissive.setHex(0xd4a946);
        ws.light.color.setHex(0xe8d089);
        onAttune(ws.info);
      }

      const orb = ws.group.children[2];
      orb.rotation.y = elapsed * (ws.info.attuned ? 1.9 : 0.8);
      orb.position.y = 1.48 + Math.sin(elapsed * 2.1 + ws.info.id) * 0.08;

      if (ws.pulseTimer > 0) {
        ws.pulseTimer = Math.max(0, ws.pulseTimer - dt * 1.3);
        const s = 1 + (1 - ws.pulseTimer) * 2.5;
        ws.ringMesh.scale.setScalar(s);
        ws.coreMat.emissiveIntensity = 2.0 + ws.pulseTimer * 3.5;
      } else {
        ws.ringMesh.scale.setScalar(1 + Math.sin(elapsed * 2.4 + ws.info.id) * 0.06);
        ws.coreMat.emissiveIntensity = ws.info.attuned ? 2.1 : 1.4;
      }
      ws.light.intensity = ws.info.attuned ? 3.0 : 1.6;
    }
  };

  const resetWaystones = () => {
    for (const ws of waystones) {
      ws.info.attuned = false;
      ws.pulseTimer = 0;
      ws.coreMat.color.setHex(0x6ee7a8);
      ws.coreMat.emissive.setHex(0x34d399);
      ws.light.color.setHex(0x6ee7a8);
      ws.ringMesh.scale.setScalar(1);
    }
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return {
    obstacles,
    logs,
    waystones,
    setLightingMode,
    sampleSunExposure,
    update,
    resetWaystones,
    dispose,
  };
}
