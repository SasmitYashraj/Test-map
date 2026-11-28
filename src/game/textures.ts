import * as THREE from 'three';

import groundWetMossUrl from '../assets/images/forest_ground_wet_moss_1795854522042.jpg';
import treeBarkUrl from '../assets/images/tex_tree_bark_1795850895608.jpg';
import mossyRockUrl from '../assets/images/tex_mossy_rock_1795850896431.jpg';
import mossyRootPropUrl from '../assets/images/forest_mossy_root_prop_1795854521238.jpg';
import fernClusterPropUrl from '../assets/images/forest_fern_cluster_prop_1795854521884.jpg';
import canopyBoughPropUrl from '../assets/images/forest_canopy_bough_prop_1795854522866.jpg';
import broadleafBranchUrl from '../assets/images/forest_broadleaf_branch_prop_1795855596164.jpg';
import mossyTrunkUrl from '../assets/images/forest_mossy_trunk_prop_1795855595676.jpg';

export interface PbrTextureSet {
  map: THREE.Texture;
  brightMap: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

export interface CutoutTextureSet {
  map: THREE.Texture;
  brightMap: THREE.Texture;
  normalMap: THREE.Texture;
}

export interface MetalTextureSet {
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

export interface TireTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
}

export interface ForestTextures {
  floor: PbrTextureSet;
  bark: PbrTextureSet;
  rock: PbrTextureSet;
  metal: MetalTextureSet;
  tire: TireTextureSet;
  rootCutout: CutoutTextureSet;
  fernCutout: CutoutTextureSet;
  boughCutout: CutoutTextureSet;
  broadleafCutout: CutoutTextureSet;
  trunkCutout: CutoutTextureSet;
  mist: THREE.Texture;
  softGlow: THREE.Texture;
  readyPromise: Promise<void>;
  dispose: () => void;
}

function makeCanvas(width: number, height = width): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureTexture(
  tex: THREE.Texture,
  repeatX: number,
  repeatY: number,
  isColor: boolean,
  maxAnisotropy: number,
  clamp = false,
): void {
  tex.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function bleedCutoutEdges(canvas: HTMLCanvasElement, passes = 3): void {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const total = w * h;

  let alphaKnown = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (data[i * 4 + 3] > 24) alphaKnown[i] = 1;
  }

  for (let pass = 0; pass < passes; pass++) {
    const nextKnown = new Uint8Array(alphaKnown);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (alphaKnown[idx]) continue;

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;

        for (let oy = -1; oy <= 1; oy++) {
          const ny = y + oy;
          if (ny < 0 || ny >= h) continue;
          for (let ox = -1; ox <= 1; ox++) {
            if (ox === 0 && oy === 0) continue;
            const nx = x + ox;
            if (nx < 0 || nx >= w) continue;
            const nIdx = ny * w + nx;
            if (alphaKnown[nIdx]) {
              const np = nIdx * 4;
              rSum += data[np];
              gSum += data[np + 1];
              bSum += data[np + 2];
              count++;
            }
          }
        }

        if (count > 0) {
          const p = idx * 4;
          data[p] = Math.round(rSum / count);
          data[p + 1] = Math.round(gSum / count);
          data[p + 2] = Math.round(bSum / count);
          nextKnown[idx] = 1;
        }
      }
    }
    alphaKnown = nextKnown;
  }

  ctx.putImageData(imgData, 0, 0);
}

function buildNormalAndRoughnessFromCanvas(
  srcCanvas: HTMLCanvasElement,
  normalStrength: number,
  roughBase: number,
  roughRange: number,
): { normalCanvas: HTMLCanvasElement; roughCanvas: HTMLCanvasElement } {
  const width = srcCanvas.width;
  const heightPx = srcCanvas.height;
  const srcCtx = srcCanvas.getContext('2d')!;
  const srcData = srcCtx.getImageData(0, 0, width, heightPx).data;

  const height = new Float32Array(width * heightPx);
  for (let i = 0; i < width * heightPx; i++) {
    const r = srcData[i * 4];
    const g = srcData[i * 4 + 1];
    const b = srcData[i * 4 + 2];
    const a = srcData[i * 4 + 3] / 255;
    height[i] = ((0.299 * r + 0.587 * g + 0.114 * b) / 255) * a;
  }

  const [normalCanvas, normalCtx] = makeCanvas(width, heightPx);
  const normalImg = normalCtx.createImageData(width, heightPx);
  const nPixels = normalImg.data;

  const [roughCanvas, roughCtx] = makeCanvas(width, heightPx);
  const roughImg = roughCtx.createImageData(width, heightPx);
  const rPixels = roughImg.data;

  const sampleH = (x: number, y: number): number => {
    const wx = ((x % width) + width) % width;
    const wy = ((y % heightPx) + heightPx) % heightPx;
    return height[wy * width + wx];
  };

  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const tl = sampleH(x - 1, y - 1);
      const t = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l = sampleH(x - 1, y);
      const r = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * normalStrength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * normalStrength;
      const nz = 1.0;
      const invLen = 1 / Math.hypot(-dx, -dy, nz);

      const p = idx * 4;
      nPixels[p] = Math.round(((-dx * invLen) * 0.5 + 0.5) * 255);
      nPixels[p + 1] = Math.round(((-dy * invLen) * 0.5 + 0.5) * 255);
      nPixels[p + 2] = Math.round(((nz * invLen) * 0.5 + 0.5) * 255);
      nPixels[p + 3] = 255;

      const hVal = height[idx];
      const roughVal = Math.max(
        0.14,
        Math.min(0.98, roughBase + (hVal - 0.5) * roughRange),
      );
      const rv = Math.round(roughVal * 255);
      rPixels[p] = rv;
      rPixels[p + 1] = rv;
      rPixels[p + 2] = rv;
      rPixels[p + 3] = 255;
    }
  }

  normalCtx.putImageData(normalImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  return { normalCanvas, roughCanvas };
}

function extractCutoutCanvas(
  img: HTMLImageElement,
  size: number,
  includeInteriorWhiteHoles: boolean,
  whiteLumThreshold = 224,
  chromaThreshold = 26,
): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size);
  ctx.drawImage(img, 0, 0, size, size);
  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;
  const total = size * size;

  const isBgLike = (i: number): boolean => {
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return lum >= whiteLumThreshold && maxC - minC <= chromaThreshold;
  };

  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  for (let x = 0; x < size; x++) {
    const top = x;
    const bot = (size - 1) * size + x;
    if (isBgLike(top) && !bgMask[top]) {
      bgMask[top] = 1;
      queue[tail++] = top;
    }
    if (isBgLike(bot) && !bgMask[bot]) {
      bgMask[bot] = 1;
      queue[tail++] = bot;
    }
  }
  for (let y = 0; y < size; y++) {
    const left = y * size;
    const right = y * size + (size - 1);
    if (isBgLike(left) && !bgMask[left]) {
      bgMask[left] = 1;
      queue[tail++] = left;
    }
    if (isBgLike(right) && !bgMask[right]) {
      bgMask[right] = 1;
      queue[tail++] = right;
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % size;
    const y = (idx - x) / size;

    if (x > 0) {
      const n = idx - 1;
      if (!bgMask[n] && isBgLike(n)) {
        bgMask[n] = 1;
        queue[tail++] = n;
      }
    }
    if (x < size - 1) {
      const n = idx + 1;
      if (!bgMask[n] && isBgLike(n)) {
        bgMask[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - size;
      if (!bgMask[n] && isBgLike(n)) {
        bgMask[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y < size - 1) {
      const n = idx + size;
      if (!bgMask[n] && isBgLike(n)) {
        bgMask[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  if (includeInteriorWhiteHoles) {
    for (let i = 0; i < total; i++) {
      if (bgMask[i]) continue;
      const p = i * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 228 && maxC - minC < 20) {
        bgMask[i] = 1;
      }
    }
  }

  const alphaBuf = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (bgMask[i]) {
      alphaBuf[i] = 0;
      continue;
    }
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    const x = i % size;
    const y = (i - x) / size;
    let nearBg = false;
    if (x > 0 && bgMask[i - 1]) nearBg = true;
    else if (x < size - 1 && bgMask[i + 1]) nearBg = true;
    else if (y > 0 && bgMask[i - size]) nearBg = true;
    else if (y < size - 1 && bgMask[i + size]) nearBg = true;

    if (nearBg && lum > 170 && maxC - minC < 38) {
      const t = Math.max(0, Math.min(1, (240 - lum) / 72));
      alphaBuf[i] = t * t;
    } else {
      alphaBuf[i] = 1;
    }
  }

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const a = alphaBuf[i];
    if (a <= 0.01) {
      data[p] = 18;
      data[p + 1] = 28;
      data[p + 2] = 18;
      data[p + 3] = 0;
    } else if (a < 0.96) {
      const denom = Math.max(a, 0.25);
      data[p] = Math.max(0, Math.min(255, Math.round((data[p] - (1 - a) * 244) / denom)));
      data[p + 1] = Math.max(0, Math.min(255, Math.round((data[p + 1] - (1 - a) * 244) / denom)));
      data[p + 2] = Math.max(0, Math.min(255, Math.round((data[p + 2] - (1 - a) * 244) / denom)));
      data[p + 3] = Math.round(a * 255);
    } else {
      data[p + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
  bleedCutoutEdges(canvas, 4);
  return canvas;
}

/**
 * Generates fine CNC-brushed anodized metal micro-grain normal & roughness maps
 * for the metallic spherical chassis shells and side wheel pods.
 */
function createBrushedMetalTextures(maxAnisotropy: number): MetalTextureSet {
  const size = 256;
  const [srcCanvas, srcCtx] = makeCanvas(size);
  const img = srcCtx.createImageData(size, size);
  const px = img.data;

  // Deterministic brushed horizontal grain + subtle panel polish modulation
  for (let y = 0; y < size; y++) {
    const rowSeed = Math.sin(y * 19.37 + 1.1) * 43758.5453;
    const rowTone = rowSeed - Math.floor(rowSeed);
    const fineBand = Math.sin(y * 1.85) * 0.5 + 0.5;
    for (let x = 0; x < size; x++) {
      const h = Math.sin(x * 0.098 + rowTone * 6.283) * 0.35 + rowTone * 0.4 + fineBand * 0.25;
      const v = Math.max(0, Math.min(255, Math.round((0.35 + h * 0.45) * 255)));
      const p = (y * size + x) * 4;
      px[p] = v;
      px[p + 1] = v;
      px[p + 2] = v;
      px[p + 3] = 255;
    }
  }
  srcCtx.putImageData(img, 0, 0);

  const { normalCanvas, roughCanvas } = buildNormalAndRoughnessFromCanvas(
    srcCanvas,
    0.55,
    0.22,
    0.14,
  );

  const normalMap = new THREE.CanvasTexture(normalCanvas);
  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  configureTexture(normalMap, 2, 2, false, maxAnisotropy);
  configureTexture(roughnessMap, 2, 2, false, maxAnisotropy);
  return { normalMap, roughnessMap };
}

/**
 * Generates high-contrast grooved all-terrain rubber tire tread color & normal maps
 * so wheel spin is unmistakably visible from top-down.
 */
function createTireTreadTextures(maxAnisotropy: number): TireTextureSet {
  const w = 256;
  const h = 128;
  const [cCanvas, cCtx] = makeCanvas(w, h);
  cCtx.fillStyle = '#141917';
  cCtx.fillRect(0, 0, w, h);

  // Diagonal chevron lugs repeated seamlessly along circumference (X)
  const lugs = 16;
  const step = w / lugs;
  for (let i = -1; i <= lugs; i++) {
    const x0 = i * step;
    cCtx.fillStyle = '#262f2b';
    cCtx.beginPath();
    cCtx.moveTo(x0, 8);
    cCtx.lineTo(x0 + step * 0.58, 8);
    cCtx.lineTo(x0 + step * 0.85, h * 0.47);
    cCtx.lineTo(x0 + step * 0.25, h * 0.47);
    cCtx.closePath();
    cCtx.fill();

    cCtx.beginPath();
    cCtx.moveTo(x0 + step * 0.25, h * 0.53);
    cCtx.lineTo(x0 + step * 0.85, h * 0.53);
    cCtx.lineTo(x0 + step * 0.58, h - 8);
    cCtx.lineTo(x0, h - 8);
    cCtx.closePath();
    cCtx.fill();

    // Subtle forest mud/moss dust trace in tread grooves
    cCtx.fillStyle = 'rgba(42, 56, 36, 0.35)';
    cCtx.fillRect(x0 + step * 0.62, 12, step * 0.14, h - 24);
  }

  const { normalCanvas } = buildNormalAndRoughnessFromCanvas(cCanvas, 2.2, 0.82, 0.18);

  const map = new THREE.CanvasTexture(cCanvas);
  const normalMap = new THREE.CanvasTexture(normalCanvas);
  configureTexture(map, 2, 1, true, maxAnisotropy);
  configureTexture(normalMap, 2, 1, false, maxAnisotropy);
  return { map, normalMap };
}

function createBrightDaylightCanvas(
  srcCanvas: HTMLCanvasElement,
  gamma = 0.72,
  rGain = 1.12,
  gGain = 1.16,
  bGain = 0.96,
  shadowLift = 0.04,
): HTMLCanvasElement {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const [outCanvas, outCtx] = makeCanvas(w, h);
  const srcData = srcCanvas.getContext('2d')!.getImageData(0, 0, w, h);
  const outImg = outCtx.createImageData(w, h);
  const src = srcData.data;
  const dst = outImg.data;

  const lutR = new Uint8ClampedArray(256);
  const lutG = new Uint8ClampedArray(256);
  const lutB = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const base = Math.min(1, shadowLift + Math.pow(i / 255, gamma) * (1 - shadowLift));
    lutR[i] = Math.round(Math.min(255, base * rGain * 255));
    lutG[i] = Math.round(Math.min(255, base * gGain * 255));
    lutB[i] = Math.round(Math.min(255, base * bGain * 255));
  }

  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    dst[p] = lutR[src[p]];
    dst[p + 1] = lutG[src[p + 1]];
    dst[p + 2] = lutB[src[p + 2]];
    dst[p + 3] = src[p + 3];
  }
  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

function createPlaceholderPbr(
  hex: string,
  repeatX: number,
  repeatY: number,
  maxAnisotropy: number,
): PbrTextureSet {
  const [cCanvas, cCtx] = makeCanvas(64);
  cCtx.fillStyle = hex;
  cCtx.fillRect(0, 0, 64, 64);

  const [bCanvas, bCtx] = makeCanvas(64);
  bCtx.fillStyle = '#33442e';
  bCtx.fillRect(0, 0, 64, 64);

  const [nCanvas, nCtx] = makeCanvas(64);
  nCtx.fillStyle = 'rgb(128,128,255)';
  nCtx.fillRect(0, 0, 64, 64);

  const [rCanvas, rCtx] = makeCanvas(64);
  rCtx.fillStyle = 'rgb(200,200,200)';
  rCtx.fillRect(0, 0, 64, 64);

  const map = new THREE.CanvasTexture(cCanvas);
  const brightMap = new THREE.CanvasTexture(bCanvas);
  const normalMap = new THREE.CanvasTexture(nCanvas);
  const roughnessMap = new THREE.CanvasTexture(rCanvas);

  configureTexture(map, repeatX, repeatY, true, maxAnisotropy);
  configureTexture(brightMap, repeatX, repeatY, true, maxAnisotropy);
  configureTexture(normalMap, repeatX, repeatY, false, maxAnisotropy);
  configureTexture(roughnessMap, repeatX, repeatY, false, maxAnisotropy);

  return { map, brightMap, normalMap, roughnessMap };
}

function createPlaceholderCutout(maxAnisotropy: number): CutoutTextureSet {
  const [cCanvas, cCtx] = makeCanvas(64);
  cCtx.clearRect(0, 0, 64, 64);
  const [bCanvas, bCtx] = makeCanvas(64);
  bCtx.clearRect(0, 0, 64, 64);
  const [nCanvas, nCtx] = makeCanvas(64);
  nCtx.fillStyle = 'rgb(128,128,255)';
  nCtx.fillRect(0, 0, 64, 64);

  const map = new THREE.CanvasTexture(cCanvas);
  const brightMap = new THREE.CanvasTexture(bCanvas);
  const normalMap = new THREE.CanvasTexture(nCanvas);
  configureTexture(map, 1, 1, true, maxAnisotropy, true);
  configureTexture(brightMap, 1, 1, true, maxAnisotropy, true);
  configureTexture(normalMap, 1, 1, false, maxAnisotropy, true);
  return { map, brightMap, normalMap };
}

function hydratePbrFromUrl(
  url: string,
  target: PbrTextureSet,
  repeatX: number,
  repeatY: number,
  normalStrength: number,
  roughBase: number,
  roughRange: number,
  maxAnisotropy: number,
  brightParams: [number, number, number, number, number] = [0.68, 1.15, 1.18, 0.96, 0.04],
): Promise<void> {
  return loadImage(url).then((img) => {
    if (!img) return;
    const size = 768;
    const [colorCanvas, colorCtx] = makeCanvas(size);
    colorCtx.drawImage(img, 0, 0, size, size);

    const brightCanvas = createBrightDaylightCanvas(colorCanvas, ...brightParams);
    const { normalCanvas, roughCanvas } = buildNormalAndRoughnessFromCanvas(
      colorCanvas,
      normalStrength,
      roughBase,
      roughRange,
    );

    target.map.dispose();
    target.map.image = colorCanvas;
    configureTexture(target.map, repeatX, repeatY, true, maxAnisotropy);

    target.brightMap.dispose();
    target.brightMap.image = brightCanvas;
    configureTexture(target.brightMap, repeatX, repeatY, true, maxAnisotropy);

    target.normalMap.dispose();
    target.normalMap.image = normalCanvas;
    configureTexture(target.normalMap, repeatX, repeatY, false, maxAnisotropy);

    target.roughnessMap.dispose();
    target.roughnessMap.image = roughCanvas;
    configureTexture(target.roughnessMap, repeatX, repeatY, false, maxAnisotropy);
  });
}

function hydrateCutoutFromUrl(
  url: string,
  target: CutoutTextureSet,
  includeInteriorWhiteHoles: boolean,
  normalStrength: number,
  maxAnisotropy: number,
  size = 768,
  brightParams: [number, number, number, number, number] = [0.7, 1.14, 1.2, 0.94, 0.03],
): Promise<void> {
  return loadImage(url).then((img) => {
    if (!img) return;
    const cutoutCanvas = extractCutoutCanvas(img, size, includeInteriorWhiteHoles);
    const brightCanvas = createBrightDaylightCanvas(cutoutCanvas, ...brightParams);
    const { normalCanvas } = buildNormalAndRoughnessFromCanvas(
      cutoutCanvas,
      normalStrength,
      0.7,
      0.2,
    );

    target.map.dispose();
    target.map.image = cutoutCanvas;
    configureTexture(target.map, 1, 1, true, maxAnisotropy, true);

    target.brightMap.dispose();
    target.brightMap.image = brightCanvas;
    configureTexture(target.brightMap, 1, 1, true, maxAnisotropy, true);

    target.normalMap.dispose();
    target.normalMap.image = normalCanvas;
    configureTexture(target.normalMap, 1, 1, false, maxAnisotropy, true);
  });
}

function createMistTexture(): THREE.Texture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  for (let i = 0; i < 24; i++) {
    const x = size * (0.25 + Math.random() * 0.5);
    const y = size * (0.25 + Math.random() * 0.5);
    const r = size * (0.18 + Math.random() * 0.25);
    const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
    grad.addColorStop(0, 'rgba(182, 206, 188, 0.14)');
    grad.addColorStop(0.55, 'rgba(145, 176, 154, 0.05)');
    grad.addColorStop(1, 'rgba(145, 176, 154, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSoftGlowTexture(): THREE.Texture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.3, 'rgba(195, 232, 185, 0.65)');
  grad.addColorStop(0.7, 'rgba(120, 175, 130, 0.14)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createForestTextures(
  maxAnisotropy: number,
  onReady?: () => void,
): ForestTextures {
  const floor = createPlaceholderPbr('#151a13', 15, 15, maxAnisotropy);
  const bark = createPlaceholderPbr('#221a13', 1, 4, maxAnisotropy);
  const rock = createPlaceholderPbr('#272e29', 2, 2, maxAnisotropy);
  const metal = createBrushedMetalTextures(maxAnisotropy);
  const tire = createTireTreadTextures(maxAnisotropy);

  const rootCutout = createPlaceholderCutout(maxAnisotropy);
  const fernCutout = createPlaceholderCutout(maxAnisotropy);
  const boughCutout = createPlaceholderCutout(maxAnisotropy);
  const broadleafCutout = createPlaceholderCutout(maxAnisotropy);
  const trunkCutout = createPlaceholderCutout(maxAnisotropy);

  const mist = createMistTexture();
  const softGlow = createSoftGlowTexture();

  const readyPromise = Promise.all([
    hydratePbrFromUrl(groundWetMossUrl, floor, 15, 15, 3.0, 0.78, 0.36, maxAnisotropy, [0.66, 1.16, 1.2, 0.96, 0.05]),
    hydratePbrFromUrl(treeBarkUrl, bark, 1, 4, 3.6, 0.88, 0.22, maxAnisotropy, [0.7, 1.18, 1.12, 0.92, 0.04]),
    hydratePbrFromUrl(mossyRockUrl, rock, 2, 2, 3.2, 0.74, 0.32, maxAnisotropy, [0.7, 1.14, 1.16, 1.0, 0.05]),
    hydrateCutoutFromUrl(mossyRootPropUrl, rootCutout, true, 2.8, maxAnisotropy, 768, [0.68, 1.16, 1.2, 0.95, 0.04]),
    hydrateCutoutFromUrl(fernClusterPropUrl, fernCutout, true, 2.0, maxAnisotropy, 768, [0.68, 1.14, 1.24, 0.92, 0.03]),
    hydrateCutoutFromUrl(canopyBoughPropUrl, boughCutout, true, 2.2, maxAnisotropy, 768, [0.7, 1.12, 1.22, 0.94, 0.03]),
    hydrateCutoutFromUrl(broadleafBranchUrl, broadleafCutout, true, 2.4, maxAnisotropy, 768, [0.68, 1.15, 1.24, 0.92, 0.03]),
    hydrateCutoutFromUrl(mossyTrunkUrl, trunkCutout, true, 3.4, maxAnisotropy, 768, [0.68, 1.18, 1.16, 0.94, 0.04]),
  ]).then(() => {
    onReady?.();
  });

  return {
    floor,
    bark,
    rock,
    metal,
    tire,
    rootCutout,
    fernCutout,
    boughCutout,
    broadleafCutout,
    trunkCutout,
    mist,
    softGlow,
    readyPromise,
    dispose: () => {
      for (const set of [floor, bark, rock]) {
        set.map.dispose();
        set.brightMap.dispose();
        set.normalMap.dispose();
        set.roughnessMap.dispose();
      }
      metal.normalMap.dispose();
      metal.roughnessMap.dispose();
      tire.map.dispose();
      tire.normalMap.dispose();
      for (const cut of [
        rootCutout,
        fernCutout,
        boughCutout,
        broadleafCutout,
        trunkCutout,
      ]) {
        cut.map.dispose();
        cut.brightMap.dispose();
        cut.normalMap.dispose();
      }
      mist.dispose();
      softGlow.dispose();
    },
  };
}
