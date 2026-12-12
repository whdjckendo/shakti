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
      - (Felix-style) lamp light that pools instead of filling the room evenly,
     a faint warm haze with distance, glowing air around each lamp, and a
     film grade (warm highlights, cool shadows)
   Every part can be tuned from LOOK below, or switched off with ?flat.
   Compare switches: ?nohaze ?nofog ?noglow ?falloff=1.15 ?fill=1
------------------------------------------------------------------- */
export const LOOK = {
  exposure: 1.22,
  envIntensity: 0.035,
  contrast: 1.1,
  saturation: 1.14,
  shadowMap: 1024,
  aoRadius: 0.14,       // metres
  aoIntensity: 0.5,
  grain: 0.03,
  vignette: 0.32,
  fringe: 0,            // colour fringing at the edges: off, it read as warping
  // Felix-style atmosphere
  haze: 0.12,           // soft warm air that thickens with distance (0 = off)
  hazeColor: 0x2a1c12,
  lampGlow: 0.32,       // glowing air around each lamp
  lampGlowSize: 0.42,   // metres
  falloff: 1.5,        // how fast lamp light fades with distance (old 1.15; real bulbs 2)
  fill: 0.7,           // even "everywhere" light; lower = lamps make deeper pools
  warmCool: 0.1,        // warm highlights, cool shadows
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

  // 3a. less even fill light, so each lamp makes its own pool (Felix's room
  // is mostly dark between the lamps); ?fill=1 restores the old balance
  const fill = parseFloat((q.match(/[?&]fill=([\d.]+)/) || [])[1] || LOOK.fill);
  scene.traverse((o) => { if (o.isHemisphereLight || o.isAmbientLight || o.isDirectionalLight) o.intensity *= fill; });
  // lamp light fades a little faster with distance: bright near the lamp,
  // dimmer across the room (same brightness 1 m away). ?falloff=1.15 = old
  const falloff = parseFloat((q.match(/[?&]falloff=([\d.]+)/) || [])[1] || LOOK.falloff);
  scene.traverse((o) => { if (o.isPointLight && o.decay < falloff) o.decay = falloff; });

  // 3b. atmosphere: a faint warm haze that grows with distance, so far
  // corners sink softly instead of staying evenly lit (?nohaze to compare)
  const hazeGlows = [];
  if (!/[?&]nohaze\b/.test(q)) {
    if (LOOK.haze > 0 && !/[?&]nofog\b/.test(q)) scene.fog = new THREE.FogExp2(LOOK.hazeColor, LOOK.haze);
    // glowing air around each lamp: a soft camera-facing disc
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,214,160,1)');
    grad.addColorStop(0.25, 'rgba(255,190,120,0.45)');
    grad.addColorStop(0.6, 'rgba(255,170,100,0.1)');
    grad.addColorStop(1, 'rgba(255,160,90,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(1, 1);
    // centre each glow on the lamp itself (near the top, where the bulb is),
    // not on its shadow light, which sits a little to one side
    const glowAt = casters.map(({ light, node }) => {
      if (!node) return light.getWorldPosition(new THREE.Vector3());
      const b = new THREE.Box3().setFromObject(node);
      const c = b.getCenter(new THREE.Vector3());
      c.y = b.max.y - Math.min(0.12, (b.max.y - b.min.y) * 0.3);
      return c;
    });
    if (!/[?&]noglow\b/.test(q)) glowAt.forEach((p, i) => {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: LOOK.lampGlow, depthWrite: false,
        blending: THREE.AdditiveBlending, fog: false,
      }));
      m.position.copy(p);
      m.scale.setScalar(LOOK.lampGlowSize * 2);
      m.renderOrder = 10;
      m.userData.noShadow = true; m.userData.noAO = true;
      m.raycast = () => {};            // never blocks clicks
      scene.add(m);
      m.userData.level = casters[i].level || (() => 1);   // follows the lamp's switch
      hazeGlows.push(m);
    });
  }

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
      uWarm: { value: LOOK.warmCool },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime, uGrain, uVignette, uFringe, uAspect, uContrast, uSat, uWarm; varying vec2 vUv;
      float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
      void main() {
        vec2 d = vUv - 0.5;
        vec2 off = d * uFringe * 2.0;
        vec3 c = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(l), c, uSat);                       // AgX is a little grey: give colour back
        c = (c - 0.5) * uContrast + 0.5;                 // and a touch of contrast
        c = max(c, 0.0);
        // split tone, like a film grade: shadows lean blue, highlights lean amber
        float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c += uWarm * (1.0 - smoothstep(0.0, 0.45, lum)) * vec3(-0.14, -0.02, 0.18);
        c += uWarm * smoothstep(0.35, 1.0, lum) * vec3(0.22, 0.06, -0.2);
        c = max(c, 0.0);
        float r = length(d * vec2(uAspect, 1.0)) / max(uAspect, 1.0);
        c *= 1.0 - uVignette * smoothstep(0.32, 0.85, r);
        float g = hash(gl_FragCoord.xy + fract(uTime) * 97.0) - 0.5;
        c += g * uGrain * (1.0 - 0.6 * dot(c, vec3(0.333)));   // grain shows most in the shadows, like film
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  composer.addPass(finish);

  // Adaptive quality: measure, then cut the cheapest-to-lose thing first.
  // Losing the AO makes the room look flat and milky, so it goes last:
  //   1. lighter AO (fewer samples)  2. slightly lower resolution  3. AO off
  // Each step waits for a fresh ~3 s measurement.
  let last = 0, frames = 0, total = 0, stage = 0, started = 0, win = 0;
  const SLOW = 26;                                             // ms per frame (~38 fps)
  const step = (avg) => {
    const ms = avg.toFixed(1) + ' ms';
    if (stage === 0 && gtao && gtao.enabled) {
      gtao.updateGtaoMaterial({ samples: 6 });
      gtao.updatePdMaterial({ samples: 6, rings: 2 });
      stage = 1; console.info('look: lighter AO, avg', ms); return;
    }
    if (stage <= 1) {
      // never below 1: under that the room looks pixelated
      if (renderer.getPixelRatio() > 1) {
        renderer.setPixelRatio(1); composer.setPixelRatio && composer.setPixelRatio(1);
        stage = 2; console.info('look: pixel ratio 1, avg', ms); return;
      }
      stage = 2;
    }
    if (gtao && gtao.enabled) { gtao.enabled = false; console.info('look: AO off, avg', ms); }
    stage = 3;
  };
  const adapt = (now) => {
    if (stage > 2 || document.hidden || document.getElementById('loading')) { last = now; return; }   // wait until the room is showing
    if (!started) { started = now; last = now; return; }
    if (now - started < 1500) { last = now; return; }          // let the reveal settle
    const dt = now - last; last = now;
    if (dt > 1000) return;                                     // tab switch / long hitch: ignore
    if (!frames) win = now;
    frames++; total += dt;
    if (frames < 120 && now - win < 3000) return;              // 120 frames or 3 s, whichever first
    const avg = total / frames; frames = 0; total = 0;
    if (avg < SLOW) { console.info('look: smooth, avg', avg.toFixed(1), 'ms'); stage = 3; return; }
    step(avg);
  };

  // ?pick (testing): click anything to log what it is
  if (/[?&]pick\b/.test(q)) {
    const rc = new THREE.Raycaster();
    addEventListener('pointerdown', (e) => {
      rc.setFromCamera(new THREE.Vector2(e.clientX / innerWidth * 2 - 1, -e.clientY / innerHeight * 2 + 1), camera);
      const h = rc.intersectObjects(scene.children, true).find((x) => x.object.visible && x.object.isMesh);
      if (!h) return;
      const chain = []; for (let o = h.object; o && o !== scene; o = o.parent) chain.push(o.name);
      const mt = [].concat(h.object.material)[h.face ? h.face.materialIndex || 0 : 0] || {};
      const bb = new THREE.Box3().setFromObject(h.object).getSize(new THREE.Vector3());
      console.info('PICK', chain.slice(0, 6).join(' < '), '| mat', mt.name, mt.type, 'map', !!mt.map, 'col', mt.color && mt.color.getHexString(), 'op', mt.opacity, 'po', mt.polygonOffset, 'tr', mt.transparent, 'size', bb.toArray().map((v) => v.toFixed(3)).join('x'));
    });
  }

  return {
    update(t) {
      adapt(performance.now());
      for (const m of hazeGlows) {
        m.quaternion.copy(camera.quaternion);
        // a glow right next to the camera would cover the whole view in a veil:
        // fade it out when closer than ~1.2 m
        const d = m.position.distanceTo(camera.position);
        m.material.opacity = LOOK.lampGlow * THREE.MathUtils.smoothstep(d, 0.7, 1.2) * m.userData.level();
        m.visible = m.material.opacity > 0.002;
      }
      // grain changes 12 times a second, like film, not every frame (that read as flicker)
      finish.uniforms.uTime.value = reduceMotion() ? 0 : Math.floor(t * 12) * 0.0613;
      finish.uniforms.uAspect.value = camera.aspect;
    },
    // anything moved for good (e.g. a door) -> redraw the shadows once
    refreshShadows() { renderer.shadowMap.needsUpdate = true; },
    gtao,
    hazeGlows,
  };
}
