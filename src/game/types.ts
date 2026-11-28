export type LightingMode = 'morning' | 'dusk';

export interface ObstacleCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'tree' | 'rock' | 'waystone';
}

export interface LogCollider {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  radius: number;
}

export interface WaystoneInfo {
  id: number;
  name: string;
  x: number;
  z: number;
  attuned: boolean;
}

export interface HudSnapshot {
  playerX: number;
  playerZ: number;
  playerHeading: number;
  speed: number;
  stamina: number;
  lanternOn: boolean;
  lightingMode: LightingMode;
  attunedCount: number;
  totalWaystones: number;
  nearestUnattunedDist: number | null;
  nearestUnattunedAngle: number | null;
  nearestWaystoneName: string | null;
  elapsedSeconds: number;
  viewportHalfW: number;
  viewportHalfH: number;
  mapHalfSize: number;
  waystones: WaystoneInfo[];
  allAttuned: boolean;
  texturesReady: boolean;
}

export interface CameraSettings {
  dofStrength: number; // 0.0 to 1.6 (default 1.0 - shallow miniature DOF)
  cameraPitchDeg: number; // 56 to 76 degrees from horizontal (default 63)
  lanternOn: boolean;
  soundEnabled: boolean;
  lightingMode: LightingMode;
}
