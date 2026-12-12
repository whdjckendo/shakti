// Shrink a Blender export for the web: pictures to 1024 px webp, weld, meshopt.
//   node finish.mjs IN.glb OUT.glb [REFERENCE.glb]
// With REFERENCE (the previous site model) it also checks that every object
// kept its name, place and lightmap layout, and stops if not.
import { NodeIO, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, weld, meshopt, textureCompress, dedup } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [IN, OUT, REF] = process.argv.slice(2);
await MeshoptDecoder.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(IN);

const summary = (d) => {
  const m = new Map();
  for (const n of d.getRoot().listNodes()) {
    const me = n.getMesh();
    if (!me) continue;
    const lo = [1e9, 1e9], hi = [-1e9, -1e9], e = [0, 0];
    let has = false;
    for (const p of me.listPrimitives()) {
      const a = p.getAttribute('TEXCOORD_1');
      if (!a) continue;
      has = true;
      for (let i = 0; i < a.getCount(); i++) { a.getElement(i, e); for (let k = 0; k < 2; k++) { lo[k] = Math.min(lo[k], e[k]); hi[k] = Math.max(hi[k], e[k]); } }
    }
    m.set(n.getName(), { w: n.getWorldMatrix(), lm: has ? [...lo, ...hi] : null });
  }
  return m;
};

if (REF) {
  const ref = summary(await io.read(REF)), got = summary(doc);
  const bad = [];
  for (const [k, r] of ref) {
    const g = got.get(k);
    if (!g) { bad.push('missing ' + k); continue; }
    if (r.w.some((v, i) => Math.abs(v - g.w[i]) > 1e-3 * Math.max(1, Math.abs(v)))) bad.push('moved ' + k);
    if (!r.lm !== !g.lm || (r.lm && r.lm.some((v, i) => Math.abs(v - g.lm[i]) > 2e-3))) bad.push('lightmap layout differs ' + k);
  }
  for (const k of got.keys()) if (!ref.has(k)) bad.push('extra ' + k);
  console.log('check against reference:', ref.size, 'objects,', bad.length, 'problems');
  if (bad.length) { console.log(bad.slice(0, 30).join('\n')); process.exit(1); }
}

await doc.transform(
  dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.TEXTURE] }),   // materials stay separate: the site finds some by name
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 80 }),
  prune({ keepAttributes: true }),
  weld(),
  meshopt({ encoder: MeshoptEncoder, level: 'high', quantizeTexcoord: 14 }),
);
await io.write(OUT, doc);
console.log('wrote', OUT);
