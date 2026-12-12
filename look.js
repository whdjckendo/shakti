import * as THREE from 'three';
import { GTAOPass } from './vendor/three/jsm/postprocessing/GTAOPass.js';
import { ShaderPass } from './vendor/three/jsm/postprocessing/ShaderPass.js';
import { RoomEnvironment } from './vendor/three/jsm/environments/RoomEnvironment.js';

/* ------------------------------------------------------------------
   Photoreal "look" pass, three.js only (no baked lighting):
   - AgX filmic tone mapping (softer highlights, natural colour)
   - a faint room environment so glossy things catch reflections
   - soft lamp shadows, rendered once (the room never moves)
   - ambient occlusion where objects meet (desktop only: it is heavy)
   - film grain, vignette and a hint of lens colour fringing
   Every part can be tuned from LOOK below, or switched off with ?flat.
------------------------------------------------------------------- */
export const LOOK = {
  exposure: 1.22,
  envIntensity: 0.035,
  contrast: 1.1,
  saturation: 1.14,
  shadowMap: 1024,
  aoRadius: 0.14,       // metres
  aoIntensity: 0.5,
  grain: 0.045,
  vignette: 0.32,
  fringe: 0.0012,
};

export function upgradeLook({ renderer, scene, camera, composer, lamps, coarse }) {
  if (/[?&]flat\b/.test(location.search)) return { update() {} };

  // 1. filmic tone mapping
  const tm = (location.search.match(/[?&]tm=(\w+)/) || [])[1];   // ?tm=aces compares the old tone style
  renderer.toneMapping = tm === 'aces' ? THREE.ACESFilmicToneMapping : THREE.AgXToneMapping;
  renderer.toneMappingExposure = tm === 'aces' ? 1.18 : LOOK.exposure;

  // 2. faint environment reflections (a neutral studio room, kept very low
  // so the warm lamp light still sets the mood)
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
  pmrem.dispose();
  scene.environment = envRT.texture;
  scene.environmentIntensity = LOOK.envIntensity;

  // 3. soft lamp shadows, drawn once
  const q = location.search;
  renderer.shadowMap.enabled = !/[?&]noshadow\b/.test(q);   // testing switches: ?noshadow ?noao
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const casters = lamps.filter((l) => l && l.light);
  for (const { light } of casters) {
    light.castShadow = true;
    const sm = coarse ? 512 : LOOK.shadowMap;   // a point-light shadow is 4x2 tiles: 1024 = 32 MB of GPU memory, 512 = 8 MB
    light.shadow.mapSize.set(sm, sm);
    light.shadow.camera.near = 0.04;
    light.shadow.camera.far = Math.max(2, light.distance || 6);
    light.shadow.bias = -0.0012;
    light.shadow.normalBias = 0.012;
    light.shadow.radius = 4;
  }
  const lightPos = casters.map(({ light }) => light.getWorldPosition(new THREE.Vector3()));
  // every part of a lamp (shade, bulb, stand) lets its own light through
  const lampParts = new Set();
  for (const { node } of casters) if (node) node.traverse((o) => lampParts.add(o));
  const box = new THREE.Box3();
  scene.traverse((o) => {
    if (!o.isMesh || o.userData.noShadow) return;
    const mats = [].concat(o.material);
    const seeThrough = mats.some((m) => m.transparent || m.opacity < 1 || m.alphaTest > 0);
    const glows = mats.some((m) => m.emissive && m.emissiveIntensity > 0.4 && m.emissive.getHex() !== 0);
    o.receiveShadow = !glows;
    if (seeThrough || glows) { o.castShadow = false; return; }
    // a lamp's own shade and bulb would put the whole room in its shadow
    if (lampParts.has(o)) { o.castShadow = false; return; }
    box.setFromObject(o);
    o.castShadow = !lightPos.some((p) => box.distanceToPoint(p) < 0.25);
  });
  renderer.shadowMap.needsUpdate = true;

  // 4. ambient occlusion (desktop only)
  let gtao = null;
  if (!coarse && !/[?&]noao\b/.test(q)) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    gtao = new GTAOPass(scene, camera, size.x, size.y);
    gtao.updateGtaoMaterial({ radius: LOOK.aoRadius, distanceExponent: 1.5, thickness: 1.2, scale: 1, samples: 12 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    gtao.blendIntensity = LOOK.aoIntensity;
    composer.insertPass(gtao, 1);   // right after the scene is drawn
  }

  // 5. lens finish: grain, vignette, a hint of colour fringing (display space)
  const reduceMotion = () => document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finish = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uGrain: { value: LOOK.grain },
      uVignette: { value: LOOK.vignette },
      uFringe: { value: LOOK.fringe },
      uAspect: { value: 1 },
      uContrast: { value: LOOK.contrast },
      uSat: { value: LOOK.saturation },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime, uGrain, uVignette, uFringe, uAspect, uContrast, uSat; varying vec2 vUv;
      float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
      void main() {
        vec2 d = vUv - 0.5;
        vec2 off = d * uFringe * 2.0;
        vec3 c = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, uSat);                       // AgX is a little grey: give colour back
        c = (c - 0.5) * uContrast + 0.5;                 // and a touch of contrast
        c = max(c, 0.0);
        float r = length(d * vec2(uAspect, 1.0)) / max(uAspect, 1.0);
        c *= 1.0 - uVignette * smoothstep(0.32, 0.85, r);
        float g = hash(gl_FragCoord.xy + fract(uTime) * 97.0) - 0.5;
        c += g * uGrain * (1.0 - 0.6 * dot(c, vec3(0.333)));   // grain shows most in the shadows, like film
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  composer.addPass(finish);

  // Adaptive quality (idea from the 3d-web-pack perf auditor: measure, then
  // cut the most expensive thing first). For ~4 s after the room is showing,
  // average the frame time; a device that can't hold ~40 fps loses the AO,
  // and if it is still slow, renders at a lower resolution.
  let last = 0, frames = 0, total = 0, stage = 0, started = 0, win = 0;
  const adapt = (now) => {
    if (stage > 1 || document.hidden || document.getElementById('loading')) { last = now; return; }   // wait until the room is showing
    if (!started) { started = now; last = now; return; }
    if (now - started < 1500) { last = now; return; }          // let the reveal settle
    const dt = now - last; last = now;
    if (dt > 1000) return;                                     // tab switch / long hitch: ignore
    if (!frames) win = now;
    frames++; total += dt;
    if (frames < 120 && now - win < 3000) return;              // 120 frames or 3 s, whichever first
    const avg = total / frames; frames = 0; total = 0;
    if (avg < 24) { stage = 2; return; }                       // fast enough: done measuring
    if (stage === 0 && gtao && gtao.enabled) { gtao.enabled = false; stage = 1; console.info('look: AO off, avg', avg.toFixed(1), 'ms'); return; }
    renderer.setPixelRatio(1); composer.setPixelRatio && composer.setPixelRatio(1);
    stage = 2; console.info('look: pixel ratio 1, avg', avg.toFixed(1), 'ms');
  };

  return {
    update(t) {
      adapt(performance.now());
      finish.uniforms.uTime.value = reduceMotion() ? 0 : t * 0.73;
      finish.uniforms.uAspect.value = camera.aspect;
    },
    // anything moved for good (e.g. a door) -> redraw the shadows once
    refreshShadows() { renderer.shadowMap.needsUpdate = true; },
    gtao,
  };
}
