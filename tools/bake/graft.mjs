// Step 5 (end) of the light bake (run by run_bake.sh).
// Copies the geometry of Blender's export (same meshes, plus the "Lightmap"
// UVs as TEXCOORD_1) into the site's own model, keeping every name, material,
// texture and transform of the original exactly. Then compresses (meshopt).
//   node graft.mjs <original room.glb> <blender lm_geom.glb> <out.glb>
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, prune, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [ORIG, GEOM, OUT] = process.argv.slice(2);
await MeshoptDecoder.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const A = await io.read(ORIG);
const B = await io.read(GEOM);
const buf = A.getRoot().listBuffers()[0];

const bNodes = new Map(B.getRoot().listNodes().map((n) => [n.getName(), n]));
const copyAcc = (src) => A.createAccessor(src.getName())
  .setArray(src.getArray().slice()).setType(src.getType())
  .setNormalized(src.getNormalized()).setBuffer(buf);
const near = (a, b, e) => a.every((v, i) => Math.abs(v - b[i]) <= e * Math.max(1, Math.abs(v)));

let done = 0, problems = [], merged = [];
for (const node of A.getRoot().listNodes()) {
  let mesh = node.getMesh();
  if (!mesh) continue;
  const name = node.getName();
  const bn = bNodes.get(name);
  const bm = bn && bn.getMesh();
  if (!bm) { problems.push(`${name}: not in Blender export`); continue; }
  if (!near(node.getTranslation(), bn.getTranslation(), 1e-3) || !near(node.getScale(), bn.getScale(), 1e-3))
    problems.push(`${name}: transform differs`);
  // instanced mesh: give this node its own copy (each instance has its own light)
  const users = mesh.listParents().filter((p) => p.propertyType === 'Node');
  if (users.length > 1) {
    const own = A.createMesh(mesh.getName());
    for (const p of mesh.listPrimitives()) own.addPrimitive(p.clone());
    node.setMesh(own); mesh = own;
  }
  let ap = mesh.listPrimitives();
  const bp = bm.listPrimitives();
  const mname = (p) => (p.getMaterial() ? p.getMaterial().getName() : '');
  // Blender merges parts that use the same material twice into one part; do
  // the same here (looks identical; none of these parts is named in the code)
  if (new Set(ap.map(mname)).size < ap.length && bp.length < ap.length) {
    const seen = new Set();
    for (const p of ap) {
      if (seen.has(mname(p))) { mesh.removePrimitive(p); p.dispose(); } else seen.add(mname(p));
    }
    ap = mesh.listPrimitives();
    merged.push(name);
  }
  if (ap.length !== bp.length || ap.some((p, i) => mname(p) !== mname(bp[i]))) {
    problems.push(`${name}: primitives differ ${ap.map(mname)} vs ${bp.map(mname)}`); continue;
  }
  ap.forEach((p, i) => {
    const q = bp[i];
    // sanity: same place in space
    const pa = p.getAttribute('POSITION'), pb = q.getAttribute('POSITION');
    const ea = [pa.getMinNormalized([]), pa.getMaxNormalized([])], eb = [pb.getMinNormalized([]), pb.getMaxNormalized([])];
    if (!merged.includes(name) && (!near(ea[0], eb[0], 2e-3) || !near(ea[1], eb[1], 2e-3))) problems.push(`${name}[${i}]: bounds differ`);
    for (const s of p.listSemantics()) p.setAttribute(s, null);
    for (const s of ['POSITION', 'NORMAL', 'TEXCOORD_0', 'TEXCOORD_1']) {
      const acc = q.getAttribute(s);
      if (acc) p.setAttribute(s, copyAcc(acc));
    }
    p.setIndices(copyAcc(q.getIndices()));
  });
  done++;
}
console.log('grafted', done, 'mesh nodes; merged doubled parts in', merged.join(' ') || 'none', '; problems:', problems.length);
problems.slice(0, 30).forEach((p) => console.log('  ', p));
if (problems.length) { console.error('stopping: fix the problems above first'); process.exit(1); }
await A.transform(
  prune({ attributes: false, keepAttributes: true }),
  weld(),
  meshopt({ encoder: MeshoptEncoder, level: 'high', quantizeTexcoord: 14 }),
);
await io.write(OUT, A);
console.log('wrote', OUT);
