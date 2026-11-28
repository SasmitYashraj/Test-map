import * as THREE from 'three';
import { ForestAudio } from './audio';
import { createForestWorld, type ForestWorld } from './forestWorld';
import { createPlayer, type PlayerController } from './player';
import { createPostProcessingPipeline, type PostProcessingPipeline } from './postprocessing';
import { PLAYABLE_HALF_SIZE } from './terrainMath';
import { createForestTextures, type ForestTextures } from './textures';
import type { CameraSettings, HudSnapshot, LightingMode, WaystoneInfo } from './types';

function createForestEnvironmentMap(
  renderer: THREE.WebGLRenderer,
  mode: LightingMode,
): THREE.Texture {
  const isMorning = mode === 'morning';
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const baseGrad = ctx.createLinearGradient(0, 0, 0, h);
  if (isMorning) {
    baseGrad.addColorStop(0.0, '#eff8e8');
    baseGrad.addColorStop(0.18, '#95bfa0');
    baseGrad.addColorStop(0.36, '#365b38');
    baseGrad.addColorStop(0.52, '#1c331e');
    baseGrad.addColorStop(0.74, '#253f24');
    baseGrad.addColorStop(1.0, '#132214');
  } else {
    baseGrad.addColorStop(0.0, '#b9d6be');
    baseGrad.addColorStop(0.18, '#5b7d64');
    baseGrad.addColorStop(0.36, '#1a2f1d');
    baseGrad.addColorStop(0.52, '#0e1a10');
    baseGrad.addColorStop(0.72, '#132214');
    baseGrad.addColorStop(1.0, '#09120a');
  }
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  // Overhead canopy sky breaks & warm sun disc in Morning Mode
  if (isMorning) {
    const sunGrad = ctx.createRadialGradient(w * 0.72, h * 0.19, 4, w * 0.72, h * 0.19, 64);
    sunGrad.addColorStop(0, 'rgba(255, 250, 224, 1.0)');
    sunGrad.addColorStop(0.32, 'rgba(255, 238, 178, 0.72)');
    sunGrad.addColorStop(1, 'rgba(180, 215, 165, 0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(w * 0.72, h * 0.19, 64, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = 0; i < 42; i++) {
    const cx = (i * 97) % w;
    const cy = 12 + ((i * 53) % 72);
    const rx = 14 + (i % 5) * 9;
    const ry = 8 + (i % 4) * 5;
    const g = ctx.createRadialGradient(cx, cy, 1, cx, cy, rx);
    if (isMorning) {
      g.addColorStop(0, i % 3 === 0 ? 'rgba(255, 250, 225, 0.92)' : 'rgba(204, 236, 198, 0.72)');
      g.addColorStop(0.55, 'rgba(102, 152, 102, 0.28)');
      g.addColorStop(1, 'rgba(38, 68, 40, 0)');
    } else {
      g.addColorStop(0, i % 3 === 0 ? 'rgba(224, 240, 226, 0.78)' : 'rgba(154, 192, 162, 0.55)');
      g.addColorStop(0.55, 'rgba(72, 108, 78, 0.22)');
      g.addColorStop(1, 'rgba(18, 34, 20, 0)');
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, (i % 7) * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Dark-bark trunk silhouettes framing the horizon
  for (let i = 0; i < 28; i++) {
    const tx = (i / 28) * w + ((i * 19) % 13);
    const tw = 6 + (i % 4) * 4;
    ctx.fillStyle = isMorning
      ? i % 2 === 0
        ? 'rgba(20, 32, 18, 0.78)'
        : 'rgba(34, 48, 26, 0.65)'
      : i % 2 === 0
        ? 'rgba(12, 18, 11, 0.85)'
        : 'rgba(20, 28, 17, 0.72)';
    ctx.fillRect(tx, h * 0.24, tw, h * 0.56);
  }

  // Sun-dappled / wet mossy floor highlights on lower hemisphere
  for (let i = 0; i < 24; i++) {
    const px = (i * 113) % w;
    const py = h * 0.68 + ((i * 37) % (h * 0.28));
    const pr = 16 + (i % 4) * 10;
    const g = ctx.createRadialGradient(px, py, 1, px, py, pr);
    g.addColorStop(0, isMorning ? 'rgba(104, 148, 86, 0.54)' : 'rgba(56, 88, 52, 0.42)');
    g.addColorStop(1, 'rgba(10, 18, 11, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  const equirectTex = new THREE.CanvasTexture(canvas);
  equirectTex.mapping = THREE.EquirectangularReflectionMapping;
  equirectTex.colorSpace = THREE.SRGBColorSpace;
  equirectTex.needsUpdate = true;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envTex = pmrem.fromEquirectangular(equirectTex).texture;
  equirectTex.dispose();
  pmrem.dispose();
  return envTex;
}

function detectSoftwareWebGL(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

// Pre-allocated math helpers for zero GC inside render loop
const _camTargetDesired = new THREE.Vector3();
const _camPosDesired = new THREE.Vector3();
const _focusWorld = new THREE.Vector3();

const CAMERA_DISTANCE = 6.9; // Crisp top-down framing of the Cobalt metallic wheeled robot

export class ForestEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private hemiLight: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private fogExp: THREE.FogExp2;
  private textures: ForestTextures;
  private world: ForestWorld;
  private player: PlayerController;
  private audio: ForestAudio;
  private pipeline: PostProcessingPipeline | null = null;
  private morningEnvTexture: THREE.Texture;
  private duskEnvTexture: THREE.Texture;
  private cubeRenderTarget: THREE.WebGLCubeRenderTarget | null = null;
  private cubeCamera: THREE.CubeCamera | null = null;
  private probePmrem: THREE.PMREMGenerator | null = null;
  private liveEnvMap: THREE.Texture | null = null;
  private probeFrameCounter = 0;

  private isSoftwareGl: boolean;
  private clock = new THREE.Clock();
  private frameId = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;

  private settings: CameraSettings = {
    dofStrength: 1.05,
    cameraPitchDeg: 63,
    lanternOn: false,
    soundEnabled: false,
    lightingMode: 'morning',
  };

  private keysDown = new Set<string>();
  private joystickInput = { x: 0, z: 0 };
  private camCurrentTarget = new THREE.Vector3(0, 0.56, 0);

  private gameElapsed = 0;
  private allAttuned = false;
  private texturesReady = false;
  private hudTimer = 0;

  private onHudUpdate: (snapshot: HudSnapshot) => void;
  private onAttuneToast: (ws: WaystoneInfo) => void;
  private onContextLostCb: (lost: boolean) => void;

  constructor(
    container: HTMLElement,
    onHudUpdate: (snapshot: HudSnapshot) => void,
    onAttuneToast: (ws: WaystoneInfo) => void,
    onContextLost: (lost: boolean) => void,
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.onAttuneToast = onAttuneToast;
    this.onContextLostCb = onContextLost;

    this.isSoftwareGl = detectSoftwareWebGL();
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const pixelRatio = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.24;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    // Sun-lit misty morning atmosphere (with toggleable Dusk mode)
    this.scene = new THREE.Scene();
    const fogHex = 0x1b3022;
    this.scene.background = new THREE.Color(fogHex);
    this.fogExp = new THREE.FogExp2(fogHex, 0.036);
    this.scene.fog = this.fogExp;

    // Pre-bake Morning and Dusk forest canopy IBL maps
    this.morningEnvTexture = createForestEnvironmentMap(this.renderer, 'morning');
    this.duskEnvTexture = createForestEnvironmentMap(this.renderer, 'dusk');
    this.scene.environment = this.morningEnvTexture;
    this.scene.environmentIntensity = 1.05;

    // Close-up 2.5D perspective camera covering ~10% of map
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.4, 80);
    const pitchRad = THREE.MathUtils.degToRad(this.settings.cameraPitchDeg);
    this.camera.position.set(
      0,
      0.56 + CAMERA_DISTANCE * Math.sin(pitchRad),
      CAMERA_DISTANCE * Math.cos(pitchRad),
    );
    this.camera.lookAt(0, 0.56, 0);

    // Warm sunlit canopy + deep emerald shade lighting rig
    this.hemiLight = new THREE.HemisphereLight(0xdff2d2, 0x162818, 1.35);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff0c8, 3.85);
    this.keyLight.position.set(14, 15, -9);
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.width = 2048;
    this.keyLight.shadow.mapSize.height = 2048;
    const sd = 12.5;
    this.keyLight.shadow.camera.left = -sd;
    this.keyLight.shadow.camera.right = sd;
    this.keyLight.shadow.camera.top = sd;
    this.keyLight.shadow.camera.bottom = -sd;
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 48;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.024;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0x70a27e, 1.15);
    this.rimLight.position.set(-10, 11, 8);
    this.scene.add(this.rimLight);

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createForestTextures(maxAniso, () => {
      this.texturesReady = true;
      this.emitHud();
    });
    this.world = createForestWorld(this.scene, this.textures, this.isSoftwareGl);
    this.player = createPlayer(this.scene, this.textures);
    this.audio = new ForestAudio();

    this.applyLightingMode(this.settings.lightingMode);

    if (!this.isSoftwareGl) {
      this.cubeRenderTarget = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        type: THREE.HalfFloatType,
      });
      this.cubeCamera = new THREE.CubeCamera(0.35, 36, this.cubeRenderTarget);
      this.probePmrem = new THREE.PMREMGenerator(this.renderer);
      this.probePmrem.compileCubemapShader();

      this.pipeline = createPostProcessingPipeline(
        this.renderer,
        this.scene,
        this.camera,
        width,
        height,
        pixelRatio,
      );
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    this.emitHud();
    this.tick();
  }

  private bindEvents(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('resize', this.handleResize);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handleAudioUnlock);
    dom.addEventListener('webglcontextlost', this.handleContextLost);
    dom.addEventListener('webglcontextrestored', this.handleContextRestored);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    }
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    this.audio.unlockFromGesture();
    const code = e.code;
    this.keysDown.add(code);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }
    if (code === 'KeyF') {
      this.toggleLantern();
    } else if (code === 'KeyM') {
      this.toggleLightingMode();
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keysDown.delete(e.code);
  };

  private handleAudioUnlock = () => {
    this.audio.unlockFromGesture();
  };

  public setJoystickInput(x: number, z: number): void {
    this.audio.unlockFromGesture();
    this.joystickInput.x = THREE.MathUtils.clamp(x, -1, 1);
    this.joystickInput.z = THREE.MathUtils.clamp(z, -1, 1);
  }

  private handleResize = () => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const pixelRatio = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);
    this.pipeline?.resize(width, height, pixelRatio);
  };

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.onContextLostCb(true);
  };

  private handleContextRestored = () => {
    this.onContextLostCb(false);
  };

  private applyLightingMode(mode: LightingMode): void {
    const isMorning = mode === 'morning';
    this.renderer.toneMappingExposure = isMorning ? 1.24 : 1.08;

    const fogHex = isMorning ? 0x1b3022 : 0x0a130d;
    (this.scene.background as THREE.Color).setHex(fogHex);
    this.fogExp.color.setHex(fogHex);
    this.fogExp.density = isMorning ? 0.036 : 0.044;

    this.scene.environment = isMorning ? this.morningEnvTexture : this.duskEnvTexture;
    this.scene.environmentIntensity = isMorning ? 1.05 : 0.85;

    this.hemiLight.color.setHex(isMorning ? 0xdff2d2 : 0xa3bfa8);
    this.hemiLight.groundColor.setHex(isMorning ? 0x162818 : 0x0b120c);
    this.hemiLight.intensity = isMorning ? 1.35 : 0.95;

    this.keyLight.color.setHex(isMorning ? 0xfff0c8 : 0xe5f0e4);
    this.keyLight.intensity = isMorning ? 3.85 : 2.55;

    this.rimLight.color.setHex(isMorning ? 0x70a27e : 0x6d8e78);
    this.rimLight.intensity = isMorning ? 1.15 : 0.95;

    this.world.setLightingMode(mode);
    this.probeFrameCounter = 0;
  }

  public updateSettings(partial: Partial<CameraSettings>): void {
    this.settings = { ...this.settings, ...partial };
    if (partial.lanternOn !== undefined) {
      this.player.setLantern(partial.lanternOn);
      this.audio.playLanternClick(partial.lanternOn);
    }
    if (partial.soundEnabled !== undefined) {
      this.audio.setEnabled(partial.soundEnabled);
    }
    if (partial.lightingMode !== undefined) {
      this.applyLightingMode(partial.lightingMode);
    }
  }

  public toggleLantern(): boolean {
    const next = !this.settings.lanternOn;
    this.updateSettings({ lanternOn: next });
    this.emitHud();
    return next;
  }

  public toggleLightingMode(): LightingMode {
    const next: LightingMode = this.settings.lightingMode === 'morning' ? 'dusk' : 'morning';
    this.updateSettings({ lightingMode: next });
    this.emitHud();
    return next;
  }

  public resetGame(): void {
    this.player.reset();
    this.world.resetWaystones();
    this.joystickInput.x = 0;
    this.joystickInput.z = 0;
    this.camCurrentTarget.set(0, this.player.position.y + 0.56, 0);
    this.gameElapsed = 0;
    this.allAttuned = false;
    this.probeFrameCounter = 0;
    this.emitHud();
  }

  private getMovementInput(): { ix: number; iz: number; sprint: boolean } {
    let ix = 0;
    let iz = 0;
    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) iz -= 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) iz += 1;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) ix -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) ix += 1;

    if (ix !== 0 || iz !== 0) {
      const len = Math.hypot(ix, iz);
      ix /= len;
      iz /= len;
    } else if (Math.hypot(this.joystickInput.x, this.joystickInput.z) > 0.05) {
      ix = this.joystickInput.x;
      iz = this.joystickInput.z;
    }

    const sprint = this.keysDown.has('ShiftLeft') || this.keysDown.has('ShiftRight');
    return { ix, iz, sprint };
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private emitHud(): void {
    const attunedCount = this.world.waystones.filter((w) => w.info.attuned).length;
    let nearestDist: number | null = null;
    let nearestAngle: number | null = null;
    let nearestName: string | null = null;

    for (const ws of this.world.waystones) {
      if (ws.info.attuned) continue;
      const dx = ws.info.x - this.player.position.x;
      const dz = ws.info.z - this.player.position.z;
      const d = Math.hypot(dx, dz);
      if (nearestDist === null || d < nearestDist) {
        nearestDist = d;
        nearestAngle = Math.atan2(dx, -dz);
        nearestName = ws.info.name;
      }
    }

    const pitchRad = THREE.MathUtils.degToRad(this.settings.cameraPitchDeg);
    const halfV = (CAMERA_DISTANCE * Math.tan(THREE.MathUtils.degToRad(20))) / Math.sin(pitchRad);
    const halfW = halfV * this.camera.aspect;

    this.onHudUpdate({
      playerX: this.player.position.x,
      playerZ: this.player.position.z,
      playerHeading: this.player.heading,
      speed: this.player.speed,
      stamina: this.player.stamina,
      lanternOn: this.settings.lanternOn,
      lightingMode: this.settings.lightingMode,
      attunedCount,
      totalWaystones: this.world.waystones.length,
      nearestUnattunedDist: nearestDist,
      nearestUnattunedAngle: nearestAngle,
      nearestWaystoneName: nearestName,
      elapsedSeconds: this.gameElapsed,
      viewportHalfW: halfW,
      viewportHalfH: halfV,
      mapHalfSize: PLAYABLE_HALF_SIZE,
      waystones: this.world.waystones.map((w) => ({ ...w.info })),
      allAttuned: this.allAttuned,
      texturesReady: this.texturesReady,
    });
  }

  private tick = (): void => {
    if (this.disposed) return;

    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt, 0.08);
    const elapsed = this.clock.elapsedTime;
    if (!this.allAttuned) {
      this.gameElapsed += dt;
    }

    const { ix, iz, sprint } = this.getMovementInput();
    const sunExposure = this.world.sampleSunExposure(
      this.player.position.x,
      this.player.position.z,
    );
    this.player.update(
      dt,
      elapsed,
      ix,
      iz,
      sprint,
      this.world.obstacles,
      this.world.logs,
      this.world.waystones,
      sunExposure,
      this.settings.lightingMode,
      (sprinting) => this.audio.playFootstep(sprinting, dt),
    );

    const pitchRad = THREE.MathUtils.degToRad(this.settings.cameraPitchDeg);
    _camTargetDesired.set(
      this.player.position.x,
      this.player.position.y + 0.56,
      this.player.position.z,
    );
    this.camCurrentTarget.x = THREE.MathUtils.damp(
      this.camCurrentTarget.x,
      _camTargetDesired.x,
      8.0,
      dt,
    );
    this.camCurrentTarget.y = THREE.MathUtils.damp(
      this.camCurrentTarget.y,
      _camTargetDesired.y,
      8.0,
      dt,
    );
    this.camCurrentTarget.z = THREE.MathUtils.damp(
      this.camCurrentTarget.z,
      _camTargetDesired.z,
      8.0,
      dt,
    );

    _camPosDesired.set(
      this.camCurrentTarget.x,
      this.camCurrentTarget.y + CAMERA_DISTANCE * Math.sin(pitchRad),
      this.camCurrentTarget.z + CAMERA_DISTANCE * Math.cos(pitchRad),
    );
    this.camera.position.copy(_camPosDesired);
    this.camera.lookAt(this.camCurrentTarget);

    const isMorning = this.settings.lightingMode === 'morning';
    this.keyLight.position.set(
      this.camCurrentTarget.x + (isMorning ? 14 : 9),
      this.camCurrentTarget.y + (isMorning ? 15 : 18),
      this.camCurrentTarget.z - (isMorning ? 9 : 6),
    );
    this.keyLight.target.position.copy(this.camCurrentTarget);
    this.keyLight.target.updateMatrixWorld();

    this.world.update(elapsed, dt, this.player.position, this.camera.position, (ws) => {
      this.audio.playAttuneChime();
      const done = this.world.waystones.every((w) => w.info.attuned);
      if (done) this.allAttuned = true;
      this.onAttuneToast(ws);
      this.emitHud();
    });

    // Live 360-degree map reflection probe so the Cobalt shell & visor mirror sunlit trees, puddles, and shadows
    if (!this.isSoftwareGl && this.cubeCamera && this.cubeRenderTarget && this.probePmrem) {
      if (this.probeFrameCounter % 3 === 0) {
        this.player.setMeshesVisible(false);
        this.cubeCamera.position.set(
          this.player.position.x,
          this.player.position.y + 0.56,
          this.player.position.z,
        );
        this.cubeCamera.update(this.renderer, this.scene);
        this.player.setMeshesVisible(true);

        const nextEnv = this.probePmrem.fromCubemap(this.cubeRenderTarget.texture).texture;
        this.player.setLiveEnvMap(nextEnv);
        if (this.liveEnvMap) {
          this.liveEnvMap.dispose();
        }
        this.liveEnvMap = nextEnv;
      }
      this.probeFrameCounter++;
    }

    _focusWorld.set(
      this.player.position.x,
      this.player.position.y + 0.56,
      this.player.position.z,
    );
    const focusDistance = this.camera.position.distanceTo(_focusWorld);

    if (this.isSoftwareGl || !this.pipeline) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.pipeline.render(focusDistance, this.settings.dofStrength, isMorning);
    }

    this.hudTimer += dt;
    if (this.hudTimer >= 0.08) {
      this.hudTimer = 0;
      this.emitHud();
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('resize', this.handleResize);

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.handleAudioUnlock);
    dom.removeEventListener('webglcontextlost', this.handleContextLost);
    dom.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.pipeline?.dispose();
    this.world.dispose();
    this.player.dispose();
    this.textures.dispose();
    this.audio.dispose();
    this.liveEnvMap?.dispose();
    this.cubeRenderTarget?.dispose();
    this.probePmrem?.dispose();
    this.morningEnvTexture.dispose();
    this.duskEnvTexture.dispose();
    this.renderer.dispose();

    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
