import * as THREE from 'three';

/* ------------------------------------------------------------------
   Baked lighting (made in Blender with Cycles, see tools/bake/).
   The light that falls on every surface was rendered once, offline,
   into pictures that wrap around the whole room, one layer per source:
     models/lightmap-base.webp   the room's own fill that no switch controls
                                 (windows, door, ceiling fill, sky)
     models/lightmap-lamps.webp  red = floor lamp, green = desk lamp,
                                 blue = bedside lamp
     models/lightmap-room.webp   red = fairy lights, green = tube light,
                                 blue = monitor glow
   Light from separate sources simply adds up (superposition), so on screen:
     base x AMBIENT  +  each source x its switch level (0..1)
   With every switch off only the monitor and AMBIENT are left: a dark
   room where surfaces keep about 10 % of their lit brightness on screen
   (measured on screen; the fill keeps 18 % of the energy Blender gave it).
   Soft shadows, bounce light and colour bleeding all come from the bake.
   The live lights stay, dimmed, for shine on glossy things and for the
   few objects made in code (curtain cloth, dust, glows).
   Test switch: ?nobake  (the old fully-live lighting)
------------------------------------------------------------------- */
export const BAKE = {
  strength: 0.55,    // overall brightness of the baked light (1 = exactly as Blender lit it)
  lamps: 2.0,        // the switchable lights, relative to that
  ambient: 0.18,     // the light no switch controls -> lights-off room at ~10 % visibility
  live: 0.25,        // how much of the old live lighting stays on top (lamps)
  monitor: 0.5,      // the monitor's glow (always on; 0.5 x lamps = as bright as in Blender)
};

const off = /[?&]nobake\b/.test(location.search);
const v3 = () => ({ value: new THREE.Vector3() });
const shared = {
  bakeLamps: { value: null }, bakeT0: v3(), bakeT1: v3(), bakeT2: v3(),
  bakeLevel: { value: new THREE.Vector3(1, 1, 1) },
  bakeRoom: { value: null }, bakeR0: v3(), bakeR1: v3(), bakeR2: v3(),
  bakeRoomLevel: { value: new THREE.Vector3(1, 0, 1) },
};
let baseTex = null, hasRoom = false;

// Every standard/physical material that carries the baked base map also
// gets the switchable layers. Set on the prototype so copies made later
// (lamp switches, hover, polish) keep it; polish.js chains onto this.
function patchShaders() {
  const proto = THREE.MeshStandardMaterial.prototype;
  proto.onBeforeCompile = function (sh) {
    if (!baseTex || this.lightMap !== baseTex) return;
    Object.assign(sh.uniforms, shared);
    const room = hasRoom ? `
            vec3 rt = texture2D( bakeRoom, vLightMapUv ).rgb;
            irradiance += bakeR0 * ( rt.r * bakeRoomLevel.x ) + bakeR1 * ( rt.g * bakeRoomLevel.y ) + bakeR2 * ( rt.b * bakeRoomLevel.z );` : '';
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <lightmap_pars_fragment>', `#include <lightmap_pars_fragment>
        uniform sampler2D bakeLamps, bakeRoom;
        uniform vec3 bakeT0, bakeT1, bakeT2, bakeLevel, bakeR0, bakeR1, bakeR2, bakeRoomLevel;`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )
          {
            vec3 lt = texture2D( bakeLamps, vLightMapUv ).rgb;
            irradiance += bakeT0 * ( lt.r * bakeLevel.x ) + bakeT1 * ( lt.g * bakeLevel.y ) + bakeT2 * ( lt.b * bakeLevel.z );${room}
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
// lightmap.json is always re-checked with the server, and the pictures are
// asked for by a fingerprint of it: a browser can never mix a new bake's
// numbers with an old bake's pictures from its cache.
const fingerprint = (txt) => { let h = 5381; for (let i = 0; i < txt.length; i++) h = ((h * 33) ^ txt.charCodeAt(i)) >>> 0; return h.toString(36); };
export function loadBake(dir = './models/') {
  if (off) return Promise.resolve(null);
  return fetch(dir + 'lightmap.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('no lightmap.json'))))
    .then((txt) => {
      const meta = JSON.parse(txt), v = '?v=' + fingerprint(txt);
      return Promise.all([
        loadTex(dir + 'lightmap-base.webp' + v),
        loadTex(dir + 'lightmap-lamps.webp' + v),
        meta.room ? loadTex(dir + 'lightmap-room.webp' + v) : null,
      ]).then(([base, lamps, room]) => ({ meta, base, lamps, room }));
    })
    .catch((e) => { console.warn('bake: not used,', e.message); return null; });
}

// Put the baked light on the room. Call right after the model loads, before
// anything clones its materials. Returns null when there is no bake.
export function applyBake(root, bake) {
  if (!bake) return null;
  const { meta, base, lamps, room } = bake;
  baseTex = base;
  hasRoom = !!room;
  patchShaders();
  shared.bakeLamps.value = lamps;
  shared.bakeRoom.value = room;
  // Blender's diffuse bake stores light / pi; three.js wants irradiance.
  const tint = (u, t, s) => u.value.set(t[0] * s, t[1] * s, t[2] * s);
  const setTints = () => {
    const k = Math.PI * BAKE.strength * BAKE.lamps;
    [shared.bakeT0, shared.bakeT1, shared.bakeT2].forEach((u, i) => tint(u, meta.lampTint[i], meta.lampScale[i] * k));
    if (room) [shared.bakeR0, shared.bakeR1, shared.bakeR2].forEach((u, i) =>
      tint(u, meta.roomTint[i], meta.roomScale[i] * k * (i === 2 ? BAKE.monitor : 1)));
  };
  setTints();
  // the fill no switch controls: its own small share
  const baseIntensity = () => meta.baseScale * Math.PI * BAKE.strength * (room ? BAKE.ambient : 1);
  const mats = new Set();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry.attributes.uv1) return;
    for (const m of [].concat(o.material)) {
      if (!m || !m.isMeshStandardMaterial) continue;
      m.lightMap = base;
      m.lightMapIntensity = baseIntensity();
      m.needsUpdate = true;
      mats.add(m);
    }
  });
  console.info('bake: baked light on', mats.size, 'materials', room ? '(fill, lamps, fairy/tube/monitor)' : '(fill, lamps)');
  const scene = () => { let s = root; while (s.parent) s = s.parent; return s; };
  // for tuning in the browser console: __bake.tune({ strength, lamps, ambient })
  window.__bake = {
    BAKE, shared, root,
    tune(o = {}) {
      Object.assign(BAKE, o);
      setTints();
      scene().traverse((x) => { if (x.isMesh) [].concat(x.material).forEach((m) => { if (m && m.lightMap === base) m.lightMapIntensity = baseIntensity(); }); });
    },
  };
  return {
    live: BAKE.live,
    hasRoom: !!room,
    // follow the light switches (0..1 each)
    setLevels(floor, table, bedside, fairy = 1, tube = 0) {
      shared.bakeLevel.value.set(floor, table, bedside);
      shared.bakeRoomLevel.value.set(fairy, tube, 1);
    },
  };
}
