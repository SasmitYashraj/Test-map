export const PLAYABLE_HALF_SIZE = 16; // 32m x 32m dense playable forest (camera covers ~10%)
export const TERRAIN_HALF_SIZE = 32; // 64m x 64m continuous border forest
export const PLAYER_HEIGHT = 1.66; // Crouched tactical scout height (~30% of viewport height)
export const PLAYER_RADIUS = 0.44;

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * (smoothNoise2D(x * freq, z * freq) * 2 - 1);
    freq *= 2.03;
    amp *= 0.5;
  }
  return value;
}

/**
 * Returns 0..1 indicating proximity to subtle natural forest tracks & spawn clearing.
 */
export function trailFactorAt(x: number, z: number): number {
  const dCenter = Math.hypot(x, z);
  const spawnClear = Math.max(0, 1 - dCenter / 3.2);

  const angle = Math.atan2(z, x);
  const ringRadius = 8.2 + Math.sin(angle * 3.0 + 0.4) * 2.1;
  const distRing = Math.abs(dCenter - ringRadius);
  const ringTrail = Math.max(0, 1 - distRing / 1.8);

  const pathZ = Math.sin(x * 0.22) * 3.8;
  const distCross = Math.abs(z - pathZ);
  const crossTrail = Math.max(0, 1 - distCross / 1.5);

  return Math.min(1, Math.max(spawnClear, ringTrail * 0.8, crossTrail * 0.7));
}

/**
 * Wet puddle mask (0 = dry/mossy, 1 = standing muddy rain puddle).
 * Puddles form naturally in slight terrain depressions away from high mounds.
 */
export function puddleMaskAt(x: number, z: number): number {
  const n = fbm2D(x * 0.34 + 2.3, z * 0.34 - 5.1, 3);
  const micro = fbm2D(x * 1.1, z * 1.1, 2) * 0.14;
  const v = n + micro;
  // Pockets below -0.22 become glossy mud puddles
  return Math.max(0, Math.min(1, (-v - 0.16) / 0.22));
}

/**
 * Deterministic terrain elevation in meters at world (x, z).
 */
export function groundHeightAt(x: number, z: number): number {
  const broad = fbm2D(x * 0.09 + 4.1, z * 0.09 - 2.7, 3) * 0.52;
  const detail = fbm2D(x * 0.32 - 1.3, z * 0.32 + 7.2, 2) * 0.11;
  const puddle = puddleMaskAt(x, z) * 0.08;

  const edgeDist = Math.max(Math.abs(x), Math.abs(z)) - (PLAYABLE_HALF_SIZE + 1.0);
  const ridge =
    edgeDist > 0
      ? Math.min(2.6, edgeDist * 0.24) * (0.75 + 0.25 * fbm2D(x * 0.18, z * 0.18, 2))
      : 0;

  return broad + detail - puddle + ridge;
}
