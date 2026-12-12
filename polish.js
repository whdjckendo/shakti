import * as THREE from 'three';

/* ------------------------------------------------------------------
   Model polish: fixes for objects that came out of SketchUp/Blender
   looking wrong. Runs once after the room loads, before the look pass.
   - curtain: was a flat 2.6 cm board; now real pleated cloth that sways
   - guitar tuners: were flat white plastic; now chrome
   - wall drawings/posters: no more flicker against the wall
   - surface detail from Poly Haven (polyhaven.com, CC0): plaster bumps on the
     walls, grain in the wood, weave in the cloth, polish variation on the
     floor. Only the relief and shine: every colour/pattern stays the
     original photo. Projected by real-world size (not the model's UVs).
     Test switch: ?nodetail
   Test switch: ?nopolish
------------------------------------------------------------------- */
export function polishModel({ scene, root }) {
  const updates = [];
  if (/[?&]nopolish\b/.test(location.search)) return { update() {} };

  // shiny metal needs something to reflect, even in a dim room
  const chrome = new THREE.MeshPhysicalMaterial({
    color: 0xa8a49c, metalness: 1, roughness: 0.32,
    clearcoat: 0.4, clearcoatRoughness: 0.2,
  });
  chrome.name = 'polish_chrome';
  const useEnv = (m, k) => { m.envMap = scene.environment; m.envMapIntensity = k; m.needsUpdate = true; };

  // ---- guitar tuners -> chrome ----------------------------------------
  // tuners are the tiny parts near the top of each guitar (headstock)
  for (const name of ['Guitare_classique1', 'Untitled_1_1']) {
    const g = root.getObjectByName(name);
    if (!g) continue;
    const gb = new THREE.Box3().setFromObject(g);
    const h = gb.max.y - gb.min.y;
    const size = new THREE.Vector3(), b = new THREE.Box3(), c = new THREE.Vector3();
    g.traverse((o) => {
      if (!o.isMesh) return;
      b.setFromObject(o).getSize(size);
      b.getCenter(c);
      const tiny = Math.max(size.x, size.y, size.z) < 0.04;
      const onHead = c.y > gb.min.y + h * 0.8;
      if (tiny && onHead) o.material = chrome;
    });
  }

  // ---- flicker fix: flat pictures stuck on walls (drawings, posters,
  // paper) sit at exactly the wall's depth, so the GPU flips between the
  // two every frame ("z-fighting"). Nudge them a hair toward the viewer.
  {
    const sz = new THREE.Vector3(), bx = new THREE.Box3();
    scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      bx.setFromObject(o).getSize(sz);
      const thin = Math.min(sz.x, sz.y, sz.z), big = Math.max(sz.x, sz.y, sz.z);
      if (thin > 0.004 || big > 2.2) return;        // only thin decals, not floors/walls
      const mats = [].concat(o.material);
      if (!mats.some((m) => m && (m.map || m.transparent))) return;
      o.material = mats.map((m) => {
        if (!m || m.polygonOffset) return m;
        const c = m.clone();
        c.polygonOffset = true; c.polygonOffsetFactor = -2; c.polygonOffsetUnits = -4;
        return c;
      });
      if (o.material.length === 1) o.material = o.material[0];
    });
  }

  // ---- curtain -> pleated, swaying cloth ------------------------------
  root.updateMatrixWorld(true);
  const slabs = [];
  root.traverse((o) => {
    if (o.isMesh && [].concat(o.material).some((m) => m && m.name === 'Carpet_Diamond_Olive')) slabs.push(o);
  });
  const reduce = () => document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const slab of slabs) {
    const box = new THREE.Box3().setFromObject(slab);
    const s = box.getSize(new THREE.Vector3());
    const ctr = box.getCenter(new THREE.Vector3());
    const thinX = s.x < s.z;                       // which way the board faces
    const width = (thinX ? s.z : s.x) * 1.08, height = s.y;   // a little wider: the two halves overlap, no slit of light
    const seed = slabs.indexOf(slab) * 1.7 + 0.4;
    if (height < 0.5 || Math.min(s.x, s.z) > 0.08) continue;   // not a curtain-like slab
    const cols = 72, rows = 18;
    const geo = new THREE.PlaneGeometry(width, height, cols, rows);
    const pos = geo.attributes.position;
    const base = Float32Array.from(pos.array);
    const pleat = 0.085;                            // metres per fold
    const depth = 0.022;
    // gentle folds; the top is gathered on the rod, the hem flares a little
    const shape = (x, y, t) => {
      const v = 1 - (y / height + 0.5);             // 0 at the top, 1 at the hem
      // uneven folds, like real cloth: two waves of different size, and the
      // folds spread out toward the hem
      const k = (x / pleat) * Math.PI * 2;
      const wob = Math.sin(x * 9.0 + seed) * 0.9 + Math.sin(x * 23.0 + seed * 2.3) * 0.35;
      const fold = (Math.sin(k + wob) * 0.75 + Math.sin(k * 0.5 + seed + v * 0.8) * 0.45) * depth * (0.75 + 0.45 * v);
      const sway = t === null ? 0 : (Math.sin(t * 0.7 + x * 3.1) * 0.006 + Math.sin(t * 1.13 + x * 7.0) * 0.003) * v * v;
      return fold + sway;
    };
    const apply = (t) => {
      for (let i = 0; i < pos.count; i++) {
        const x = base[i * 3], y = base[i * 3 + 1];
        pos.setZ(i, shape(x, y, t));
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
    };
    apply(null);

    const src = [].concat(slab.material).find((m) => m && m.name === 'Carpet_Diamond_Olive');
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, roughness: 0.92, metalness: 0,
      sheen: 0.8, sheenRoughness: 0.6, sheenColor: new THREE.Color(0xc9a46a),   // the soft halo cloth gets at grazing angles
      side: THREE.DoubleSide,
    });
    mat.name = 'polish_curtain';
    if (src && src.map) {
      const map = src.map.clone();
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(width / 0.11, height / 0.11);   // ~11 cm pattern repeat
      map.needsUpdate = true;
      mat.map = map;
    }
    const cloth = new THREE.Mesh(geo, mat);
    cloth.name = 'polish_curtain_' + slab.name;
    cloth.position.copy(ctr);
    if (thinX) cloth.rotation.y = Math.PI / 2;
    cloth.userData.noAO = false;
    scene.add(cloth);
    slab.visible = false;
    // clicks and hover text still work: forward picks on the cloth to the old slab
    cloth.raycast = () => {};

    let acc = 0;
    updates.push((dt) => {
      if (reduce()) return;
      acc += dt;
      if (acc < 1 / 30) return;                     // 30 updates a second is plenty for cloth
      acc = 0;
      apply(performance.now() / 1000);
    });
  }

  // ---- Poly Haven surface detail --------------------------------------
  if (!/[?&]nodetail\b/.test(location.search)) addDetail(scene);

  // reflections for the chrome, once the look pass has set up the environment
  const late = () => { if (scene.environment) useEnv(chrome, 0.35); };

  return {
    afterLook: late,
    update(dt) { for (const u of updates) u(dt); },
  };
}

// ---------------------------------------------------------------------
// Detail maps, projected from three sides by world position ("triplanar"),
// so the size is in metres whatever the model's texture coordinates are.
const DETAIL = {
  plaster: { nor: 'painted_plaster_wall_nor_gl_1k.jpg', rough: 'painted_plaster_wall_rough_1k.jpg', size: 0.9, bump: 0.45, shine: 0.5,
    mats: ['Polished_Concrete_Old', 'Color_D01'] },
  wood: { nor: 'oak_veneer_01_nor_gl_1k.jpg', rough: 'oak_veneer_01_rough_1k.jpg', size: 0.6, bump: 0.3, shine: 0.6,
    mats: ['M_3D_Maple___Unfinished', 'Concrete_Form_4x8', 'Wood_Floor_Dark', '_95', 'b113_BS1'] },
  linen: { nor: 'rough_linen_nor_gl_1k.jpg', rough: 'rough_linen_rough_1k.jpg', size: 0.22, bump: 0.6, shine: 0.35,
    mats: ['polish_curtain', 'Suede_Dark_Gray', 'Color_A05', 'Metal_Brushed', 'M_12_s1'] },
  floor: { rough: 'terrazzo_tiles_rough_1k.jpg', size: 1.2, bump: 0, shine: 0.55,
    mats: ['Concrete_Aggregate_Smoke'] },
};

function addDetail(scene) {
  const loader = new THREE.TextureLoader();
  const load = (f) => {
    const t = loader.load('./textures/detail/' + f);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.NoColorSpace;    // data, not colour
    t.anisotropy = 4;
    return t;
  };
  const byMat = new Map();
  for (const [kind, d] of Object.entries(DETAIL)) {
    const tex = { nor: d.nor ? load(d.nor) : null, rough: load(d.rough) };
    for (const m of d.mats) byMat.set(m, { kind, d, tex });
  }
  const done = new Set();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (!m || done.has(m) || !m.isMeshStandardMaterial) continue;
      const hit = byMat.get(m.name);
      if (!hit) continue;
      done.add(m);
      patch(m, hit);
    }
  });
  console.info('polish: surface detail on', [...done].map((m) => m.name).join(', '));
}

function patch(mat, { kind, d, tex }) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    prev && prev.call(mat, sh, r);
    sh.uniforms.dNor = { value: tex.nor };
    sh.uniforms.dRough = { value: tex.rough };
    sh.uniforms.dScale = { value: 1 / d.size };
    sh.uniforms.dBump = { value: d.bump };
    sh.uniforms.dShine = { value: d.shine };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDPos; varying vec3 vDN;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvDPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vDN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vDPos; varying vec3 vDN;
        uniform sampler2D dNor, dRough; uniform float dScale, dBump, dShine;
        vec3 dW() { vec3 w = pow(abs(vDN), vec3(4.0)); return w / (w.x + w.y + w.z + 1e-5); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        {
          vec3 w = dW(); vec3 p = vDPos * dScale;
          float rr = texture2D(dRough, p.zy).g * w.x + texture2D(dRough, p.xz).g * w.y + texture2D(dRough, p.xy).g * w.z;
          roughnessFactor = clamp(roughnessFactor * mix(1.0, 0.55 + 0.9 * rr, dShine), 0.04, 1.0);
        }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (dBump > 0.0) {
          vec3 w = dW(); vec3 p = vDPos * dScale;
          vec2 a = texture2D(dNor, p.zy).xy * 2.0 - 1.0;
          vec2 b = texture2D(dNor, p.xz).xy * 2.0 - 1.0;
          vec2 c = texture2D(dNor, p.xy).xy * 2.0 - 1.0;
          vec3 off = w.x * vec3(0.0, a.y, a.x) + w.y * vec3(b.x, 0.0, b.y) + w.z * vec3(c.x, c.y, 0.0);
          normal = normalize(normal + dBump * (viewMatrix * vec4(off, 0.0)).xyz);
        }`);
  };
  const prevKey = mat.customProgramCacheKey ? mat.customProgramCacheKey.bind(mat) : () => '';
  mat.customProgramCacheKey = () => prevKey() + '|detail-' + kind;
  if (!d.nor) mat.userData.detailNoBump = true;
  mat.needsUpdate = true;
}
