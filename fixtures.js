import * as THREE from 'three';
import { gsap } from 'gsap';

/* ------------------------------------------------------------------
   Light switches for the room's fixtures. Each fixture can be turned off
   and on: its glowing parts fade, its lights dim, its dust settles.

   fixtures: [{ key, node, on, glow?, light?: {offset, color, intensity, distance},
                adopt?: true (take nearby existing point lights) }]

   How each one comes on and goes off follows its kind of light (GSAP):
     lamps (filament)  warm up fast, cool down a little slower
     fairy (LEDs)      almost instant
     tube (fluorescent) flickers a few times as the starter strikes, then holds
   The fade runs on a perceptual curve: the eye sees brightness roughly as
   a power of the light energy, so the tween moves "perceived" brightness p
   and the light gets p^2.2. A plain linear fade would pop at the dark end.
------------------------------------------------------------------- */
const GAMMA = 2.2;
const FEEL = {
  lamp: { on: [0.28, 'power2.out'], off: [0.5, 'power3.out'] },
  led: { on: [0.12, 'power1.out'], off: [0.18, 'power1.out'] },
};
const KIND = { fairy: 'led', tube: 'tube' };

export function initFixtures(scene, list) {
  const pointLights = [];
  scene.traverse((o) => { if (o.isPointLight) pointLights.push(o); });

  const fx = {};
  for (const f of list) {
    const nodes = [].concat(f.node).filter(Boolean);
    if (!nodes.length) continue;
    const box = new THREE.Box3();
    nodes.forEach((n) => box.expandByObject(n));
    const mats = [];
    nodes.forEach((n) => n.traverse((o) => {
      if (!o.isMesh) return;
      o.material = [].concat(o.material).map((m) => {
        const c = m.clone();
        c.userData.fxEi = c.emissiveIntensity ?? 1;
        c.userData.fxEm = c.emissive ? c.emissive.clone() : null;
        mats.push(c);
        return c;
      });
      if (o.material.length === 1) o.material = o.material[0];
    }));
    // a fixture that is off by default but should glow when on (tube light)
    if (f.glow) for (const m of mats) {
      if (!m.emissive) continue;
      m.userData.fxEm = new THREE.Color(f.glow.color);
      m.userData.fxEi = f.glow.intensity;
    }
    const lights = [];
    if (f.adopt) {
      const near = box.clone().expandByScalar(0.3);
      for (const L of pointLights) if (L.intensity > 0 && near.containsPoint(L.getWorldPosition(new THREE.Vector3()))) {
        L.userData.baseI = L.intensity; lights.push(L);
      }
    }
    if (f.light) {
      const L = new THREE.PointLight(f.light.color, f.light.intensity, f.light.distance, 2);
      L.position.copy(box.getCenter(new THREE.Vector3())).add(f.light.offset || new THREE.Vector3());
      L.userData.baseI = f.light.intensity;
      scene.add(L); lights.push(L);
    }
    const lv = f.on !== false ? 1 : 0;
    fx[f.key] = { key: f.key, on: f.on !== false, p: lv, level: lv, mats, lights, box };
  }

  const reduce = () => document.documentElement.classList.contains('reduce-motion');
  function switchTo(f) {
    gsap.killTweensOf(f);
    const to = f.on ? 1 : 0;
    if (reduce()) { gsap.set(f, { p: to }); return; }
    const kind = KIND[f.key] || 'lamp';
    if (kind === 'tube' && f.on) {
      // fluorescent start: the starter strikes, the tube flickers, then holds
      gsap.timeline({ defaults: { ease: 'none' } }).to(f, { p: 0.75, duration: 0.05 })
        .to(f, { p: 0.08, duration: 0.07 }).to(f, { p: 0.0, duration: 0.18 })
        .to(f, { p: 0.9, duration: 0.04 }).to(f, { p: 0.25, duration: 0.06 })
        .to(f, { p: 1, duration: 0.12, ease: 'power1.out' });
      return;
    }
    const [dur, ease] = kind === 'tube' ? [0.08, 'power1.out'] : FEEL[kind][f.on ? 'on' : 'off'];
    gsap.to(f, { p: to, duration: dur, ease });
  }

  function apply(f) {
    for (const m of f.mats) {
      if (!m.emissive || !m.userData.fxEm) continue;
      m.emissive.copy(m.userData.fxEm);
      m.emissiveIntensity = m.userData.fxEi * f.level;
    }
    for (const L of f.lights) L.intensity = L.userData.baseI * f.level;
  }
  Object.values(fx).forEach(apply);

  return {
    has: (k) => !!fx[k],
    isOn: (k) => !!(fx[k] && fx[k].on),
    level: (k) => (fx[k] ? fx[k].level : 1),
    toggle(k) {
      const f = fx[k];
      if (!f) return false;
      f.on = !f.on;
      switchTo(f);
      return f.on;
    },
    update() {
      for (const f of Object.values(fx)) {
        f.level = Math.pow(Math.max(0, f.p), GAMMA);
        // re-applied every frame: the hover highlight restores materials
        // to how they looked at load, which would switch a lamp back on
        apply(f);
      }
    },
  };
}
