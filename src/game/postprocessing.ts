import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const MiniatureBokehShader = {
  uniforms: {
    tDiffuse: { value: null },
    tColor: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uCameraNear: { value: 0.4 },
    uCameraFar: { value: 80.0 },
    uFocusDist: { value: 6.9 },
    uDofStrength: { value: 1.0 },
    uMorningMix: { value: 1.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    #include <packing>

    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uFocusDist;
    uniform float uDofStrength;
    uniform float uMorningMix;
    varying vec2 vUv;

    float getViewDist(vec2 uv) {
      float fragCoordZ = texture2D(tDepth, uv).x;
      float viewZ = perspectiveDepthToViewZ(fragCoordZ, uCameraNear, uCameraFar);
      return -viewZ;
    }

    void main() {
      vec2 texel = 1.0 / uResolution;
      vec4 centerColor = texture2D(tColor, vUv);
      float centerDist = getViewDist(vUv);

      // Tight focal band around the tactical scout (~7.4m from lens):
      // Foreground overhanging pine boughs (3m-5m) & upper background woods (>9m) blur richly
      float depthDelta = centerDist - uFocusDist;
      float fgCoc = smoothstep(0.95, 3.6, -depthDelta);
      float bgCoc = smoothstep(1.15, 5.8, depthDelta);
      float depthCoc = max(fgCoc, bgCoc);

      // Subtle tilt-shift peripheral falloff matching macro diorama optics
      float tiltOffset = abs(vUv.y - 0.48);
      float tiltCoc = smoothstep(0.18, 0.5, tiltOffset) * 0.65;

      float coc = clamp(max(depthCoc, tiltCoc * 0.72) * uDofStrength, 0.0, 1.0);
      float maxRadiusPx = 13.0 * coc;

      vec3 accum = centerColor.rgb;
      float weightSum = 1.0;

      if (maxRadiusPx > 0.35) {
        const float GOLDEN_ANGLE = 2.39996323;
        for (int i = 0; i < 16; i++) {
          float fi = float(i);
          float rNorm = sqrt((fi + 0.5) / 16.0);
          float theta = fi * GOLDEN_ANGLE;
          vec2 offset = vec2(cos(theta), sin(theta)) * rNorm * maxRadiusPx * texel;
          vec2 sampleUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

          vec3 sCol = texture2D(tColor, sampleUv).rgb;
          float sDist = getViewDist(sampleUv);
          float sDelta = sDist - uFocusDist;
          float sCoc = max(smoothstep(0.95, 3.6, -sDelta), smoothstep(1.15, 5.8, sDelta));
          float w = mix(0.22, 1.0, max(sCoc, coc));

          float lum = dot(sCol, vec3(0.2126, 0.7152, 0.0722));
          w *= (1.0 + smoothstep(0.55, 1.8, lum) * 1.15);

          accum += sCol * w;
          weightSum += w;
        }
      }

      vec3 blurred = accum / weightSum;

      // Dusk moody olive grade vs Morning sun-warmed cinematic emerald grade
      float lum = dot(blurred, vec3(0.2126, 0.7152, 0.0722));
      vec3 duskGraded = mix(vec3(lum), blurred, 0.88);
      duskGraded.r *= 0.92;
      duskGraded.g *= 1.02;
      duskGraded.b *= 0.94;

      vec3 morningGraded = mix(vec3(lum), blurred, 1.04);
      float highlightMask = smoothstep(0.22, 0.85, lum);
      morningGraded *= mix(vec3(0.94, 1.01, 0.96), vec3(1.06, 1.02, 0.92), highlightMask);

      // Subtle atmospheric sun-bleed haze scattering through upper-right sunlit trees
      float sunCorner = pow(max(0.0, 1.0 - length(vUv - vec2(0.88, 0.92)) * 0.95), 2.0);
      float depthFogBleed = smoothstep(3.2, 16.0, centerDist);
      morningGraded += vec3(0.98, 0.92, 0.72) * sunCorner * (0.045 + 0.085 * depthFogBleed);

      vec3 graded = mix(duskGraded, morningGraded, uMorningMix);

      // Gentle framing vignette (deep in dusk, airy sunlit canopy edge in morning)
      float distFromCenter = length((vUv - 0.5) * vec2(1.05, 1.15));
      float vignette = smoothstep(0.78, 0.24, distFromCenter);
      graded *= mix(mix(0.32, 0.64, uMorningMix), 1.0, vignette);

      gl_FragColor = vec4(graded, centerColor.a);
    }
  `,
};

export interface PostProcessingPipeline {
  render: (focusDistance: number, dofStrength: number, isMorning: boolean) => void;
  resize: (width: number, height: number, pixelRatio: number) => void;
  dispose: () => void;
}

export function createPostProcessingPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
  pixelRatio: number,
): PostProcessingPipeline {
  const rw = Math.max(1, Math.floor(width * pixelRatio));
  const rh = Math.max(1, Math.floor(height * pixelRatio));

  const depthTexture = new THREE.DepthTexture(rw, rh, THREE.UnsignedIntType);
  const sceneTarget = new THREE.WebGLRenderTarget(rw, rh, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    depthTexture,
  });

  const composer = new EffectComposer(renderer);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(width, height);

  const dofPass = new ShaderPass(MiniatureBokehShader);
  dofPass.uniforms.tColor.value = sceneTarget.texture;
  dofPass.uniforms.tDepth.value = depthTexture;
  dofPass.uniforms.uResolution.value.set(rw, rh);
  dofPass.uniforms.uCameraNear.value = camera.near;
  dofPass.uniforms.uCameraFar.value = camera.far;
  composer.addPass(dofPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(width, height),
    0.34, // luminous eye & core glow + wet moss highlights
    0.52,
    0.82,
  );
  composer.addPass(bloomPass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  const render = (focusDistance: number, dofStrength: number, isMorning: boolean) => {
    dofPass.uniforms.uFocusDist.value = focusDistance;
    dofPass.uniforms.uDofStrength.value = dofStrength;
    dofPass.uniforms.uMorningMix.value = isMorning ? 1.0 : 0.0;
    bloomPass.strength = isMorning ? 0.28 : 0.34;
    bloomPass.threshold = isMorning ? 0.88 : 0.82;

    renderer.setRenderTarget(sceneTarget);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    composer.render();
  };

  const resize = (newW: number, newH: number, newPixelRatio: number) => {
    const nrw = Math.max(1, Math.floor(newW * newPixelRatio));
    const nrh = Math.max(1, Math.floor(newH * newPixelRatio));

    sceneTarget.setSize(nrw, nrh);
    composer.setPixelRatio(newPixelRatio);
    composer.setSize(newW, newH);
    dofPass.uniforms.uResolution.value.set(nrw, nrh);
    bloomPass.resolution.set(newW, newH);
  };

  const dispose = () => {
    sceneTarget.dispose();
    depthTexture.dispose();
    composer.dispose();
  };

  return {
    render,
    resize,
    dispose,
  };
}
