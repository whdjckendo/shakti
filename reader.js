import * as THREE from 'three';
import { gsap } from 'gsap';

/* ------------------------------------------------------------------
   Open-book reader for the Blender room.

   Click the poster (or the book) -> the camera glides to a top view of the
   open book on the desk, which fills ~80% of the screen. Pages come from
   books/bookN/p1.jpg, p2.jpg, … (rendered from the PDF). Page 1 sits alone
   on the right like a real first page; then 2|3, 4|5, …

   Next: click the right half, → key, or ›.  Back: left half, ← key, or ‹.
   Zoom: scroll / pinch (toward the pointer), double-click, + / − keys;
   drag to look around. Zooming loads a sharp copy of the spread
   (books/bookN/hi/). Leave: ×, Esc. The book reopens where you left it.
------------------------------------------------------------------- */

const FILL = 0.90;           // the open spread covers 90% of the screen
const MAX_ZOOM = 5;
const CAM_DUR = 1.1;
const camDur = () => (document.documentElement.classList.contains('reduce-motion') ? 0.05 : CAM_DUR);
const FLIP_DUR = 0.8;
const SEGS = 32;             // flip leaf resolution (for the curl)
const BLANK = 0xf3efe6;
const PAPER = 0xf1ece2;      // uncoated paper: warm off-white, never pure white
const READ_GLOW = 0.62;      // how much the pages light up while being read

// One small tile of paper grain (fibres + tooth), repeated under every page.
let grainTile = null;
function paperPattern(g) {
  if (!grainTile) {
    const n = 256, cv = document.createElement('canvas');
    cv.width = cv.height = n;
    const c = cv.getContext('2d');
    const im = c.createImageData(n, n);
    for (let i = 0; i < n * n; i++) {
      const v = 238 + (Math.random() - 0.5) * 9;
      im.data[i * 4] = v + 2; im.data[i * 4 + 1] = v; im.data[i * 4 + 2] = v - 5; im.data[i * 4 + 3] = 255;
    }
    c.putImageData(im, 0, 0);
    c.globalAlpha = 0.05;                            // a few faint fibres
    for (let i = 0; i < 70; i++) {
      c.strokeStyle = Math.random() < 0.5 ? '#8a7a66' : '#ffffff';
      c.lineWidth = 0.6;
      const x = Math.random() * n, y = Math.random() * n, a = Math.random() * Math.PI, l = 4 + Math.random() * 10;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); c.stroke();
    }
    grainTile = cv;
  }
  return g.createPattern(grainTile, 'repeat');
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function initReader(opts) {
  const { scene, camera, renderer, bloomPass, bookObject, pagesDir, onExit } = opts;
  // surface: 'flat'  -> a flat open book replaces the model book.
  //          'model' -> pages are printed onto the model book's own curved paper
  //                     (material opts.paperMaterial), so its 3D shape stays.
  const MODEL = opts.surface === 'model';
  const baseBloom = bloomPass ? bloomPass.strength : 0;
  const aniso = renderer.capabilities.getMaxAnisotropy();

  // ---- where the real book sits ----
  const box = new THREE.Box3().setFromObject(bookObject);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  center.y = box.max.y + 0.003;
  // Spine runs along the longer-facing axis toward the reader; the room's desk
  // faces −X from the chair, so page "up" is −X and page "right" is −Z.
  // Each page keeps the PDF's proportion (A3 portrait, w/h = 0.707). The open
  // book is sized to sit inside the real book's footprint on the desk.
  const PAGE_ASPECT = 841.89 / 1190.55;
  let PAGE_H = Math.min(size.x, size.z / (2 * PAGE_ASPECT));

  // ---- model mode: collect the upward-facing paper triangles (world space) ----
  const paper = { L: [], R: [], box: new THREE.Box3() };
  if (MODEL) {
    bookObject.updateMatrixWorld(true);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const tris = [];
    bookObject.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry, pos = g.attributes.position, idx = g.index;
      const mats = [].concat(o.material);
      const groups = g.groups.length ? g.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];
      const uv1 = g.attributes.uv1;
      for (const gr of groups) {
        if (!mats[gr.materialIndex] || mats[gr.materialIndex].name !== opts.paperMaterial) continue;
        const pm = mats[gr.materialIndex];
        if (pm.lightMap && uv1) paper.light = { map: pm.lightMap, k: pm.lightMapIntensity };
        for (let i = gr.start; i < gr.start + gr.count; i += 3) {
          const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
          a.fromBufferAttribute(pos, ia).applyMatrix4(o.matrixWorld);
          b.fromBufferAttribute(pos, ib).applyMatrix4(o.matrixWorld);
          c.fromBufferAttribute(pos, ic).applyMatrix4(o.matrixWorld);
          const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
          if (n.y < 0.5) continue;
          const tri = [a.clone(), b.clone(), c.clone()];
          if (uv1) tri.uv1 = [uv1.getX(ia), uv1.getY(ia), uv1.getX(ib), uv1.getY(ib), uv1.getX(ic), uv1.getY(ic)];
          tris.push(tri);
          paper.box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
        }
      }
    });
    // The book may sit slightly turned on the desk: find its angle (the
    // tightest-fitting rectangle) and work in the book's own frame from here on.
    const pts = tris.flat();
    const c0 = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length);
    let best = { area: Infinity, a: 0 };
    for (let deg = -45; deg <= 45; deg += 0.25) {
      const a = THREE.MathUtils.degToRad(deg), ca = Math.cos(a), sa = Math.sin(a);
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const p of pts) {
        const dx = p.x - c0.x, dz = p.z - c0.z;
        const lx = dx * ca - dz * sa, lz = dx * sa + dz * ca;     // Ry(-a)
        x0 = Math.min(x0, lx); x1 = Math.max(x1, lx); z0 = Math.min(z0, lz); z1 = Math.max(z1, lz);
      }
      const area = (x1 - x0) * (z1 - z0);
      if (area < best.area) best = { area, a };
    }
    paper.angle = best.a;
    paper.c0 = c0;
    const Y = new THREE.Vector3(0, 1, 0);
    paper.toLocal = (p) => p.clone().sub(c0).applyAxisAngle(Y, -best.a);
    paper.toWorld = (p) => p.clone().applyAxisAngle(Y, best.a).add(c0);
    paper.box = new THREE.Box3();
    for (const p of pts) paper.box.expandByPoint(paper.toLocal(p));
    const spineZ = (paper.box.min.z + paper.box.max.z) / 2;
    for (const t of tris) {
      const lz = (paper.toLocal(t[0]).z + paper.toLocal(t[1]).z + paper.toLocal(t[2]).z) / 3;
      (lz > spineZ ? paper.L : paper.R).push(t);
    }
    const ps = paper.box.getSize(new THREE.Vector3());
    PAGE_H = ps.x;
    center.copy(paper.toWorld(new THREE.Vector3((paper.box.min.x + paper.box.max.x) / 2, 0, spineZ)));
    center.y = c0.y + paper.box.max.y;
    paper.size = ps;
  }

  // ---- textures ----
  // pages.json lists the PDF pages; a 'spread' page is one double-page image
  // that is split down the middle across the left and right pages.
  const loader = new THREE.TextureLoader();
  const files = new Map();
  // Model mode: each image is fitted (not stretched) onto the book's spread,
  // with white space around it if the proportions differ.
  const HI_W = Math.min(renderer.capabilities.maxTextureSize, matchMedia('(pointer: coarse)').matches ? 4096 : 6144);
  const paddedTex = (f, single, onLeft, hi = false, onReady = null) => {
    const cv = document.createElement('canvas');
    const t = new THREE.CanvasTexture(cv);
    const spreadAspect = paper.size.z / paper.size.x;
    // fixed size up front: the GPU texture can't grow once it's been created
    const W = hi ? HI_W : 2400, H = Math.round(W / spreadAspect);
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.fillStyle = paperPattern(g); g.fillRect(0, 0, W, H);
    const img = new Image();
    img.onload = () => {
      const boxW = single ? W / 2 : W, boxX = single ? (onLeft ? 0 : W / 2) : 0;
      const s = Math.min(boxW / img.width, H / img.height);
      const w = img.width * s, h = img.height * s;
      g.globalCompositeOperation = 'multiply';     // the paper's grain shows through the print
      g.drawImage(img, boxX + (boxW - w) / 2, (H - h) / 2, w, h);
      g.globalCompositeOperation = 'source-over';
      t.needsUpdate = true;
      if (onReady) onReady(t);
    };
    img.src = hi ? `./${pagesDir}/hi/${f}` : `./${pagesDir}/${f}`;
    if (hi) { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; }
    return t;
  };
  const fileTex = (f, single, onLeft) => {
    const key = f + (MODEL && single && onLeft ? '#L' : '');
    if (!files.has(key)) {
      const t = MODEL ? paddedTex(f, single, onLeft) : loader.load(`./${pagesDir}/${f}`);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = aniso;
      files.set(key, t);
    }
    return files.get(key);
  };
  // halves[i] = { file, side: 'full' | 'L' | 'R' } in reading order
  let halves = [];
  const halfCache = new Map();
  const load = (i) => {
    const h = halves[i];
    if (!h) return null;
    const key = h.file + h.side;
    if (halfCache.has(key)) return halfCache.get(key);
    const single = h.side === 'full';
    const onLeft = i % 2 === 0;          // even slots are left-hand pages
    let t = fileTex(h.file, single, onLeft);
    if (!single || MODEL) {
      t = t.clone();
      t.repeat.x = 0.5;
      t.offset.x = (h.side === 'R' || (single && !onLeft)) ? 0.5 : 0;
    }
    halfCache.set(key, t);
    return t;
  };
  // the whole-spread texture a half belongs to (model surfaces carry spread UVs)
  const spreadTexOf = (i) => (halves[i] ? fileTex(halves[i].file, halves[i].side === 'full', i % 2 === 0) : null);
  const mirrored = new Map();
  const mirror = (t) => {
    if (!t) return null;
    if (mirrored.has(t)) return mirrored.get(t);
    const m = t.clone();
    m.wrapS = THREE.RepeatWrapping;
    m.offset.x = t.offset.x + t.repeat.x;
    m.repeat.x = -t.repeat.x;
    m.needsUpdate = true;
    mirrored.set(t, m);
    return m;
  };
  // Pages are matte paper lit by the room (its baked light and the lamps), so
  // on the desk they sit in the same light as the book. While reading, a soft
  // glow lifts them to an easy-to-read paper white (never a glaring #fff).
  const mat = (side) => new THREE.MeshStandardMaterial({
    color: PAPER, side, roughness: 1, metalness: 0, emissive: 0xffffff, emissiveIntensity: 0 });
  const IDLE_SHADE = 0.42;
  let shade = IDLE_SHADE;
  const tint = (m) => {
    if (!m.isMeshStandardMaterial) { if (m.map) m.color.setScalar(shade); else m.color.set(BLANK).multiplyScalar(shade); return; }
    m.color.set(m.map ? PAPER : BLANK);
    if (m.emissiveMap !== m.map) { m.emissiveMap = m.map; m.needsUpdate = true; }
    m.emissive.set(m.map ? 0xfff3e2 : BLANK);       // warm paper white, not blue-white
    m.emissiveIntensity = READ_GLOW * (shade - IDLE_SHADE) / (1 - IDLE_SHADE);
  };
  const setTex = (m, t) => {
    if (m.map !== (t || null)) { m.map = t || null; m.needsUpdate = true; }
    tint(m);
  };
  const setShade = (k) => {
    shade = k;
    for (const m of [left, right, flipFront, flipBack, surfL, surfR]) tint(m.material);
    board.material.color.set(0x3a2a1e).multiplyScalar(k);
  };

  // ---- rig: local +X -> world −Z (page right), local +Y -> world −X (page up),
  //      local +Z -> world +Y (up off the desk) ----
  const rig = new THREE.Group();
  rig.rotation.order = 'YXZ';
  rig.rotation.set(-Math.PI / 2, Math.PI / 2, 0);
  rig.position.copy(center);
  if (MODEL) rig.rotation.y += paper.angle;
  scene.add(rig);
  if (!MODEL) bookObject.visible = false;   // flat mode: the open book on the desk is this rig

  // model mode: two meshes hugging the real paper, UVs spanning the spread
  const surfMesh = (list) => {
    const g = new THREE.BufferGeometry();
    const pos = [], uv = [];
    const lift = 0.0004;
    for (const t of list) for (const p of t) {
      const l = paper.toLocal(p);
      pos.push(p.x, p.y + lift, p.z);
      uv.push((paper.box.max.z - l.z) / paper.size.z, (paper.box.max.x - l.x) / paper.size.x);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();                         // lit paper needs to know which way it faces
    const pm = mat(THREE.FrontSide);
    pm.polygonOffset = true; pm.polygonOffsetFactor = -2; pm.polygonOffsetUnits = -2;
    // same baked light as the paper underneath
    if (paper.light && list.length && list.every((t) => t.uv1)) {
      g.setAttribute('uv1', new THREE.Float32BufferAttribute(list.flatMap((t) => t.uv1), 2));
      pm.lightMap = paper.light.map;
      pm.lightMapIntensity = paper.light.k;
    }
    const m = new THREE.Mesh(g, pm);
    if (MODEL) scene.add(m);
    return m;
  };
  const surfL = surfMesh(paper.L);
  const surfR = surfMesh(paper.R);

  const board = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0x3a2a1e, toneMapped: false }));
  board.position.z = -0.0015;
  const left = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat(THREE.FrontSide));
  const right = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat(THREE.FrontSide));
  const spine = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, toneMapped: false }));
  spine.position.z = 0.0004;
  const flipGeo = new THREE.BufferGeometry();
  const flipFront = new THREE.Mesh(flipGeo, mat(THREE.FrontSide));
  const flipBack = new THREE.Mesh(flipGeo, mat(THREE.BackSide));
  flipFront.visible = flipBack.visible = false;
  if (MODEL) rig.add(flipFront, flipBack);
  else rig.add(board, left, right, spine, flipFront, flipBack);
  // Draw the open book over anything nearby on the desk (a closed book was
  // poking over the top edge of the pages).
  const rigMeshes = MODEL ? [surfL, surfR, flipFront, flipBack] : [board, left, right, spine, flipFront, flipBack];
  rigMeshes.forEach((m, i) => { m.renderOrder = 100 + i; });
  const onTop = (on) => rigMeshes.forEach((m) => { m.material.depthTest = !on; });

  let PW = MODEL ? paper.size.z / 2 : PAGE_H * PAGE_ASPECT;
  function buildGeometry() {
    if (!MODEL) PW = PAGE_H * PAGE_ASPECT;
    left.geometry.dispose(); left.geometry = new THREE.PlaneGeometry(PW, PAGE_H);
    left.position.x = -PW / 2;
    right.geometry.dispose(); right.geometry = new THREE.PlaneGeometry(PW, PAGE_H);
    right.position.x = PW / 2;
    board.geometry.dispose(); board.geometry = new THREE.PlaneGeometry(PW * 2 + 0.012, PAGE_H + 0.012);
    spine.geometry.dispose(); spine.geometry = new THREE.PlaneGeometry(0.006, PAGE_H);
    // flip leaf: (SEGS+1) x 2 grid, x from spine outward, bent every frame
    const pos = new Float32Array((SEGS + 1) * 2 * 3);
    const uv = new Float32Array((SEGS + 1) * 2 * 2);
    const idx = [];
    for (let i = 0; i <= SEGS; i++) {
      for (let j = 0; j < 2; j++) {
        const k = i * 2 + j;
        uv[k * 2] = i / SEGS; uv[k * 2 + 1] = j;
      }
      if (i < SEGS) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    flipGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    flipGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    flipGeo.setIndex(idx);
    flipGeo.computeVertexNormals();
    bendLeaf(0);
  }

  // e: 0 = lying flat on the right, 1 = flat on the left. The page lifts from
  // the spine and its free edge trails behind, so it curls as it turns.
  // height of the real paper (relative to the spine top) along each page
  const profL = [], profR = [];
  if (MODEL) {
    const rc = new THREE.Raycaster();
    const tmp = [surfL, surfR];
    for (let i = 0; i <= SEGS; i++) {
      for (const [arr, sgn] of [[profR, -1], [profL, 1]]) {
        const off = new THREE.Vector3(0, 0.1, sgn * (i / SEGS) * PW * 0.999).applyAxisAngle(new THREE.Vector3(0, 1, 0), paper.angle);
        rc.set(center.clone().add(off), new THREE.Vector3(0, -1, 0));
        const h = rc.intersectObjects(tmp, false)[0];
        arr.push(h ? h.point.y - center.y : (arr.length ? arr[arr.length - 1] : 0));
      }
    }
  }
  function bendLeaf(e, dir = 1) {
    const p = flipGeo.getAttribute('position');
    if (!p) return;
    const settle = 1 - Math.pow(Math.sin(Math.PI * e), 0.5);
    const theta = Math.PI * e;
    const curl = Math.sin(Math.PI * e) * 0.9;
    const lift = Math.sin(Math.PI * e) * 0.002;
    let x = 0, z = 0.0008;
    const du = PW / SEGS;
    for (let i = 0; i <= SEGS; i++) {
      const u = i / SEGS;
      const dz = MODEL ? settle * ((1 - e) * profR[i] + e * profL[i]) : 0;
      for (let j = 0; j < 2; j++) p.setXYZ(i * 2 + j, x, (j - 0.5) * PAGE_H, z + lift * u + dz);
      let phi = theta - dir * curl * u;
      phi = Math.min(Math.PI - 0.003, Math.max(0.003, phi));
      x += Math.cos(phi) * du;
      z += Math.sin(phi) * du;
    }
    p.needsUpdate = true;
    flipGeo.computeVertexNormals();
    flipGeo.computeBoundingSphere();
  }
  buildGeometry();
  setShade(IDLE_SHADE);

  // ---- spreads: halves in order; 0 = [blank | cover], s = [2s-1 | 2s] ----
  let maxSpread = 0;
  let spread = 1;
  let startSpread = 0;
  const PAGE_KEY = 'book-page:' + pagesDir;
  const leftOf = (s) => 2 * s;
  const rightOf = (s) => 2 * s + 1;
  function show(s) {
    setTex(left.material, load(leftOf(s)));
    setTex(right.material, load(rightOf(s)));
    setTex(surfL.material, spreadTexOf(leftOf(s)) || spreadTexOf(rightOf(s)));
    setTex(surfR.material, spreadTexOf(rightOf(s)) || spreadTexOf(leftOf(s)));
    [leftOf(s + 1), rightOf(s + 1), leftOf(s - 1), rightOf(s - 1)].forEach((n) => load(n));
    if (halves.length) try { localStorage.setItem(PAGE_KEY, String(s)); } catch (e) { /* private mode */ }
    updateUi();
  }
  fetch(`./${pagesDir}/pages.json`).then((r) => r.json()).then((j) => {
    halves = [];
    // a single first page is a cover: it sits on the right with nothing opposite
    if (j.pages.length && !j.pages[0].spread) halves.push(null);
    for (const p of j.pages) {
      if (p.spread) halves.push({ file: p.file, side: 'L' }, { file: p.file, side: 'R' });
      else halves.push({ file: p.file, side: 'full' });
    }
    maxSpread = Math.ceil(halves.length / 2) - 1;
    // reopen where the visitor left this book (first page on a first visit)
    let saved = 0;
    try { saved = parseInt(localStorage.getItem(PAGE_KEY), 10) || 0; } catch (e) { /* private mode */ }
    startSpread = Math.max(0, Math.min(maxSpread, saved));
    spread = startSpread;
    show(spread);
  }).catch(() => {});

  // ---- UI overlay ----
  const ui = document.createElement('div');
  ui.id = 'reader-ui';
  ui.innerHTML = `<button class="rx" aria-label="Close">&times;</button>
    <button class="rp" aria-label="Previous page">&#8249;</button>
    <button class="rn" aria-label="Next page">&#8250;</button>
    <div class="rc"></div>`;
  document.body.appendChild(ui);
  const css = document.createElement('style');
  css.textContent = `
  #reader-ui{position:fixed;inset:0;z-index:25;display:none;cursor:pointer}
  #reader-ui.show{display:block}
  #reader-ui button{position:absolute;border:0;border-radius:50%;width:44px;height:44px;
    background:rgba(22,14,10,.45);color:#f6e6cc;font:300 28px/44px var(--ui-font,Lexend,sans-serif);
    cursor:pointer;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);opacity:.85}
  #reader-ui button:hover{opacity:1}
  #reader-ui button:disabled{opacity:.2;cursor:default}
  #reader-ui .rx{top:18px;right:18px;font-size:24px}
  #reader-ui .rp{left:18px;top:50%;transform:translateY(-50%)}
  #reader-ui .rn{right:18px;top:50%;transform:translateY(-50%)}
  #reader-ui .rc{position:absolute;bottom:18px;left:50%;transform:translateX(-50%);
    color:#f6e6cc;font:400 12px/1 var(--ui-font,Lexend,sans-serif);letter-spacing:.08em;
    background:rgba(22,14,10,.45);padding:8px 14px;border-radius:14px}`;
  document.head.appendChild(css);
  const btnPrev = ui.querySelector('.rp');
  const btnNext = ui.querySelector('.rn');
  const counter = ui.querySelector('.rc');
  function updateUi() {
    btnPrev.disabled = spread <= 0;
    btnNext.disabled = spread >= maxSpread;
    counter.textContent = (halves[0] === null && spread === 0) ? 'cover'
      : `${spread + (halves[0] === null ? 0 : 1)} / ${maxSpread + (halves[0] === null ? 0 : 1)}`;
  }
  ui.querySelector('.rx').addEventListener('click', (e) => { e.stopPropagation(); close(); });
  btnPrev.addEventListener('click', (e) => { e.stopPropagation(); turn(-1); });
  btnNext.addEventListener('click', (e) => { e.stopPropagation(); turn(1); });
  ui.addEventListener('click', (e) => {
    if (dragged || zoom.z > 1.02) return;          // a drag, or looking at details: no page turn
    turn(e.clientX > innerWidth / 2 ? 1 : -1);
  });
  addEventListener('keydown', (e) => {
    if (mode === 'off') return;
    if (e.code === 'Escape') close();
    else if (e.key === '+' || e.key === '=') zoomBy(1.5, innerWidth / 2, innerHeight / 2);
    else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.5, innerWidth / 2, innerHeight / 2);
    else if (e.key === '0') zoomTo(1, innerWidth / 2, innerHeight / 2);
    else if (e.code === 'ArrowRight' || e.code === 'KeyD' || e.code === 'Space') turn(1);
    else if (e.code === 'ArrowLeft' || e.code === 'KeyA') turn(-1);
  });

  // ---- page turn ----
  let flip = null;
  function turn(dir) {
    if (mode !== 'read' || flip) return;
    const to = spread + dir;
    if (to < 0 || to > maxSpread) return;
    if (zoom.z > 1.001) { zoomTo(1, innerWidth / 2, innerHeight / 2, 0.25); }
    dropHi();
    if (dir > 0) {
      // lifting the current right page; underneath is the next right page
      setTex(flipFront.material, load(rightOf(spread)));
      setTex(flipBack.material, mirror(load(leftOf(to))));
      setTex(right.material, load(rightOf(to)));
      setTex(surfR.material, spreadTexOf(rightOf(to)) || spreadTexOf(leftOf(to)));
    } else {
      // lifting the current left page back over to the right
      setTex(flipFront.material, load(rightOf(to)));
      setTex(flipBack.material, mirror(load(leftOf(spread))));
      setTex(left.material, load(leftOf(to)));
      setTex(surfL.material, spreadTexOf(leftOf(to)) || spreadTexOf(rightOf(to)));
    }
    flipFront.visible = flipBack.visible = true;
    flip = { t: 0, dir, to };
    bendLeaf(dir > 0 ? 0 : 1, dir);
  }

  // ---- camera ----
  let mode = 'off', t = 0;
  const from = { p: new THREE.Vector3(), q: new THREE.Quaternion(), fov: 60 };
  const target = { p: new THREE.Vector3(), q: new THREE.Quaternion(), fov: 50 };
  const home = { p: new THREE.Vector3(), q: new THREE.Quaternion(), fov: 60 };
  const dummy = new THREE.PerspectiveCamera();

  function computeTarget() {
    const fov = 50;
    const tanV = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
    const bookW = MODEL ? paper.size.z : PW * 2 + 0.012, bookH = MODEL ? paper.size.x : PAGE_H + 0.012;
    const d = Math.max(bookH / (FILL * 2 * tanV), bookW / (FILL * 2 * tanV * camera.aspect));
    zoom.D = d; zoom.W = bookW; zoom.H = bookH; zoom.tanV = tanV;
    target.p.copy(center).add(new THREE.Vector3(0, d, 0));
    dummy.position.copy(target.p);
    dummy.up.set(-1, 0, 0);            // top of the page at the top of the screen
    if (MODEL) dummy.up.applyAxisAngle(new THREE.Vector3(0, 1, 0), paper.angle);
    dummy.lookAt(center);
    target.q.copy(dummy.quaternion);
    target.fov = fov;
  }

  function open() {
    if (mode !== 'off') return false;
    zoom.z = 1; zoom.pan.copy(center);
    home.p.copy(camera.position); home.q.copy(camera.quaternion); home.fov = camera.fov;
    from.p.copy(home.p); from.q.copy(home.q); from.fov = home.fov;
    computeTarget();
    onTop(true);
    mode = 'in'; t = 0;
    document.body.classList.add('reading');
    return true;
  }
  function close() {
    if (mode !== 'read' || flip) return;
    ui.classList.remove('show');
    from.p.copy(camera.position); from.q.copy(camera.quaternion); from.fov = camera.fov;
    mode = 'out'; t = 0;
  }
  addEventListener('resize', () => { if (mode === 'read') { computeTarget(); clampPan(zoom.pan, zoom.z); applyZoom(); } });

  // ---- zoom + pan while reading ----
  // Zooming narrows the lens (like a telephoto) rather than moving closer, so
  // the page never slips inside the camera's near clipping distance; panning
  // slides the camera sideways above the page.
  const zoom = { z: 1, pan: new THREE.Vector3(), D: 1, W: 1, H: 1, tanV: 0.4 };
  const axR = new THREE.Vector3(), axU = new THREE.Vector3();
  const axes = () => { axR.set(1, 0, 0).applyQuaternion(target.q); axU.set(0, 1, 0).applyQuaternion(target.q); };
  function clampPan(p, z) {
    axes();
    const d = zoom.D / z, halfV = d * zoom.tanV, halfH = halfV * camera.aspect;
    const off = p.clone().sub(center);
    const x = THREE.MathUtils.clamp(off.dot(axR), -Math.max(0, zoom.W / 2 - halfH), Math.max(0, zoom.W / 2 - halfH));
    const y = THREE.MathUtils.clamp(off.dot(axU), -Math.max(0, zoom.H / 2 - halfV), Math.max(0, zoom.H / 2 - halfV));
    p.copy(center).addScaledVector(axR, x).addScaledVector(axU, y);
  }
  function applyZoom() {
    if (mode !== 'read') return;
    camera.position.copy(zoom.pan).add(new THREE.Vector3(0, zoom.D, 0));
    camera.quaternion.copy(target.q);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(zoom.tanV / zoom.z));
    camera.updateProjectionMatrix();
    if (zoom.z > 1.1) ensureHi();
  }
  // the page point under a screen position, at zoom z
  function pointAt(cx, cy, z, pan) {
    axes();
    const d = zoom.D / z, x = (cx / innerWidth) * 2 - 1, y = 1 - (cy / innerHeight) * 2;
    return pan.clone().addScaledVector(axR, x * d * zoom.tanV * camera.aspect).addScaledVector(axU, y * d * zoom.tanV);
  }
  function zoomTo(z, cx, cy, dur = 0.35) {
    if (mode !== 'read') return;
    z = THREE.MathUtils.clamp(z, 1, MAX_ZOOM);
    // keep the detail under the pointer where it is while zooming
    const P = pointAt(cx, cy, zoom.z, zoom.pan);
    const d = zoom.D / z, x = (cx / innerWidth) * 2 - 1, y = 1 - (cy / innerHeight) * 2;
    const pan = P.addScaledVector(axR, -x * d * zoom.tanV * camera.aspect).addScaledVector(axU, -y * d * zoom.tanV);
    clampPan(pan, z);
    gsap.to(zoom, { z, duration: dur, ease: 'power2.out', overwrite: true, onUpdate: applyZoom });
    gsap.to(zoom.pan, { x: pan.x, y: pan.y, z: pan.z, duration: dur, ease: 'power2.out', overwrite: true });
  }
  const zoomBy = (k, cx, cy) => zoomTo((gsap.getProperty(zoom, 'z') || zoom.z) * k, cx, cy);
  ui.addEventListener('wheel', (e) => {
    if (mode !== 'read' || e.target.closest('button')) return;
    e.preventDefault();
    zoomBy(Math.exp(-e.deltaY * 0.0018), e.clientX, e.clientY);
  }, { passive: false });
  ui.addEventListener('dblclick', (e) => {
    if (mode !== 'read' || e.target.closest('button')) return;
    zoomTo(zoom.z > 1.2 ? 1 : 2.5, e.clientX, e.clientY);
  });
  // drag to pan (mouse or one finger), pinch to zoom (two fingers)
  const ptrs = new Map();
  let dragged = false, pinch0 = 0, z0 = 1;
  ui.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragged = false;
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); z0 = zoom.z; }
  });
  addEventListener('pointermove', (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p || mode !== 'read') return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch0 > 0) zoomTo(z0 * dist / pinch0, (a.x + b.x) / 2, (a.y + b.y) / 2, 0.08);
      dragged = true;
      return;
    }
    if (Math.abs(dx) + Math.abs(dy) > 0) {
      if (Math.abs(dx) + Math.abs(dy) > 2) dragged = true;
      if (zoom.z <= 1.001) return;
      axes();
      const d = zoom.D / zoom.z;
      gsap.killTweensOf(zoom.pan);
      zoom.pan.addScaledVector(axR, -dx / innerWidth * 2 * d * zoom.tanV * camera.aspect)
        .addScaledVector(axU, dy / innerHeight * 2 * d * zoom.tanV);
      clampPan(zoom.pan, zoom.z);
      applyZoom();
    }
  });
  const lift = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch0 = 0; };
  addEventListener('pointerup', lift);
  addEventListener('pointercancel', lift);

  // ---- sharp copy of the open spread, made when the visitor zooms in ----
  let hi = null;            // { spread, L, R }
  function hiTexOf(i, done) {
    const h = halves[i];
    if (!h) return null;
    return paddedTex(h.file, h.side === 'full', i % 2 === 0, true, done);
  }
  function ensureHi() {
    if (!MODEL || (hi && hi.spread === spread) || flip) return;
    dropHi();
    const s = spread;
    const li = halves[leftOf(s)] ? leftOf(s) : rightOf(s), ri = halves[rightOf(s)] ? rightOf(s) : leftOf(s);
    const same = halves[li] && halves[ri] && halves[li].file === halves[ri].file;   // one picture across both pages
    const cur = { spread: s, L: null, R: null };
    hi = cur;
    const put = () => {
      if (hi !== cur || mode !== 'read' || flip) return;
      if (cur.L && cur.L.userData.ready) setTex(surfL.material, cur.L);
      if (cur.R && cur.R.userData.ready) setTex(surfR.material, cur.R);
    };
    cur.L = hiTexOf(li, (t) => { t.userData.ready = true; put(); });
    cur.R = same ? cur.L : hiTexOf(ri, (t) => { t.userData.ready = true; put(); });
  }
  function dropHi() {
    if (!hi) return;
    const old = hi; hi = null;
    if (surfL.material.map === old.L || surfR.material.map === old.R) show(spread);
    old.L && old.L.dispose();
    old.R && old.R !== old.L && old.R.dispose();
  }

  function update(dt) {
    if (mode === 'in' || mode === 'out') {
      t = Math.min(1, t + dt / camDur());
      const e = ease(t);
      const b = mode === 'in' ? target : home;
      camera.position.lerpVectors(from.p, b.p, e);
      camera.quaternion.copy(from.q).slerp(b.q, e);
      camera.fov = from.fov + (b.fov - from.fov) * e;
      camera.updateProjectionMatrix();
      if (bloomPass) bloomPass.strength = mode === 'in' ? baseBloom * (1 - e) : baseBloom * e;
      setShade(mode === 'in' ? IDLE_SHADE + (1 - IDLE_SHADE) * e : 1 - (1 - IDLE_SHADE) * e);
      if (t >= 1) {
        if (mode === 'in') { mode = 'read'; ui.classList.add('show'); }
        else {
          mode = 'off';
          document.body.classList.remove('reading');
          onTop(false);
          startSpread = spread;           // the book stays open where it was left
          dropHi(); show(spread);
          camera.rotation.setFromQuaternion(home.q, 'YXZ');
          onExit && onExit();
        }
      }
    }
    if (flip) {
      flip.t = Math.min(1, flip.t + dt / (document.documentElement.classList.contains('reduce-motion') ? 0.05 : FLIP_DUR));
      const e = ease(flip.t);
      bendLeaf(flip.dir > 0 ? e : 1 - e, flip.dir);
      if (flip.t >= 1) {
        spread = flip.to;
        flip = null;
        flipFront.visible = flipBack.visible = false;
        show(spread);
      }
    }
  }

  return { open, update, tryOpenFromView: () => false, get active() { return mode !== 'off'; }, bookObject };
}
