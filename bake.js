import * as THREE from 'three';

/* ------------------------------------------------------------------
   Baked lighting (made in Blender with Cycles, see tools/bake/).
   The light that falls on every surface was rendered once, offline,
   into two pictures that wrap around the whole room:
     models/lightmap-base.webp   the room with the three lamps off
                                 (windows, door, monitor, rope lights, sky)
     models/lightmap-lamps.webp  red = floor lamp, green = desk lamp,
                                 blue = bedside lamp, each on its own
   Light adds up, so on screen: base + each lamp x its switch (0..1).
   Soft shadows, bounce light and colour bleeding all come for free.
   The live lights stay, dimmed, for shine on glossy things and for the
   few objects made in code (curtain cloth, dust, glows).
   Test switch: ?nobake  (the old fully-live lighting)
------------------------------------------------------------------- */
export const BAKE = {
  strength: 0.55,    // overall brightness of the baked light (1 = exactly as Blender lit it)
  lamps: 2.0,        // the three lamps, relative to that (pools of light over an even fill)
  live: 0.25,        // how much of the old live lighting stays on top
};

const off = /[?&]nobake\b/.test(location.search);
const shared = {
  bakeLamps: { value: null },
  bakeT0: { value: new THREE.Vector3() },
  bakeT1: { value: new THREE.Vector3() },
  bakeT2: { value: new THREE.Vector3() },
  bakeLevel: { value: new THREE.Vector3(1, 1, 1) },
};
let baseTex = null;

// Every standard/physical material that carries the baked base map also
// gets the lamp layer. Set on the prototype so copies made later (lamp
// switches, hover, polish) keep it; polish.js chains onto this.
function patchShaders() {
  const proto = THREE.MeshStandardMaterial.prototype;
  proto.onBeforeCompile = function (sh) {
    if (!baseTex || this.lightMap !== baseTex) return;
    Object.assign(sh.uniforms, shared);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <lightmap_pars_fragment>', `#include <lightmap_pars_fragment>
        uniform sampler2D bakeLamps; uniform vec3 bakeT0, bakeT1, bakeT2, bakeLevel;`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )
          {
            vec3 lt = texture2D( bakeLamps, vLightMapUv ).rgb;
            irradiance += bakeT0 * ( lt.r * bakeLevel.x ) + bakeT1 * ( lt.g * bakeLevel.y ) + bakeT2 * ( lt.b * bakeLevel.z );
          }
        #endif`);
  };
  proto.customProgramCacheKey = function () {
    return baseTex && this.lightMap === baseTex ? 'bake-lamps' : '';
  };
}

const loadTex = (url) => new Promise((res, rej) => new THREE.TextureLoader().load(url, (t) => {
  t.flipY = false;                       // glTF UV convention
  t.colorSpace = THREE.SRGBColorSpace;   // stored with an sRGB curve: decoded to linear light by the GPU
  t.channel = 1;                         // TEXCOORD_1 = the lightmap layout
  t.generateMipmaps = false;             // mipmaps would bleed neighbouring patches into each other
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  res(t);
}, undefined, rej));

// Start downloading as early as possible (alongside the room model).
export function loadBake(dir = './models/') {
  if (off) return Promise.resolve(null);
  return Promise.all([
    fetch(dir + 'lightmap.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error('no lightmap.json')))),
    loadTex(dir + 'lightmap-base.webp'),
    loadTex(dir + 'lightmap-lamps.webp'),
  ]).then(([meta, base, lamps]) => ({ meta, base, lamps }))
    .catch((e) => { console.warn('bake: not used,', e.message); return null; });
}

// Put the baked light on the room. Call right after the model loads, before
// anything clones its materials. Returns null when there is no bake.
export function applyBake(root, bake) {
  if (!bake) return null;
  const { meta, base, lamps } = bake;
  baseTex = base;
  patchShaders();
  // Blender's diffuse bake stores light / pi; three.js wants irradiance.
  const k = Math.PI * BAKE.strength;
  shared.bakeLamps.value = lamps;
  const setTints = () => [shared.bakeT0, shared.bakeT1, shared.bakeT2].forEach((u, i) => {
    const t = meta.lampTint[i], s = meta.lampScale[i] * Math.PI * BAKE.strength * BAKE.lamps;
    u.value.set(t[0] * s, t[1] * s, t[2] * s);
  });
  setTints();
  const mats = new Set();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry.attributes.uv1) return;
    for (const m of [].concat(o.material)) {
      if (!m || !m.isMeshStandardMaterial) continue;
      m.lightMap = base;
      m.lightMapIntensity = meta.baseScale * k;
      m.needsUpdate = true;
      mats.add(m);
    }
  });
  console.info('bake: baked light on', mats.size, 'materials');
  // for tuning in the browser console: __bake.tune({ strength, lamps })
  window.__bake = {
    BAKE, shared,
    tune({ strength = BAKE.strength, lamps: lk = BAKE.lamps } = {}) {
      BAKE.strength = strength; BAKE.lamps = lk;
      setTints();
      // copies made after load (switches, polish) carry their own intensity
      const kk = Math.PI * strength;
      root.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach((m) => { if (m && m.lightMap === base) m.lightMapIntensity = meta.baseScale * kk; }); });
    },
  };
  return {
    live: BAKE.live,
    // follow the light switches (0..1 each): floor lamp, desk lamp, bedside lamp
    setLevels(floor, table, bedside) { shared.bakeLevel.value.set(floor, table, bedside); },
  };
}
