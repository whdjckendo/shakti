import * as THREE from 'three';

/* ------------------------------------------------------------------
   Model polish: fixes for objects that came out of SketchUp/Blender
   looking wrong. Runs once after the room loads, before the look pass.
   - curtain: was a flat 2.6 cm board; now real pleated cloth that sways
   - guitar tuners: were flat white plastic; now chrome
   - wall drawings/posters: no more flicker against the wall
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

  // reflections for the chrome, once the look pass has set up the environment
  const late = () => { if (scene.environment) useEnv(chrome, 0.35); };

  return {
    afterLook: late,
    update(dt) { for (const u of updates) u(dt); },
  };
}
