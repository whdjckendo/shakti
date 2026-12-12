"""Put the materials from "room blender.blend" onto the baked site model.

  blender -b --factory-startup --python remat.py -- BAKED_PLAIN.glb ROOM.blend TEXTURES_DIR OUT.glb

The site model keeps its shapes and its lightmap layout (2nd UV layer); only the
materials change. Each face takes the material of the nearest face of the same
object in the .blend, so objects re-textured in Blender after the last export
get their new materials. The .blend is opened read-only and never saved.

Fixes made on the way (in the export only):
  - pictures whose file path no longer exists are re-linked by file name from
    TEXTURES_DIR (except SKIP_IMAGES, left blank as on the current site)
  - glow (emission) wired by mistake is removed from NO_GLOW materials
  - notebook paper is made matte
"""
import bpy, sys, os
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index('--') + 1:]
BAKED, BLEND, TEXDIR, OUT = argv[:4]

SKIP_IMAGES = {'Screenshot_2026_11_22_123106.png'}      # left blank (as on the site now)
ALIAS = {'Carpet_Loop_Pattern1.jpg': 'Carpet_Loop_Pattern1_.jpg'}
NO_GLOW = {'M_3D_Maple___Unfinished'}                    # laptop stand + vase stems glowed with a wall drawing
MATTE = {'_13': 0.95, '_14': 0.95}                       # notebook paper: matte, not satin

bpy.ops.wm.open_mainfile(filepath=BLEND)
orig_mats = set(bpy.data.materials.keys())
# move the .blend's own objects/meshes out of the way so the import keeps exact names
orig = {}
for o in list(bpy.data.objects):
    orig[o.name] = o
    o.name = '__o__' + o.name
for me in bpy.data.meshes:
    me.name = '__o__' + me.name

bpy.ops.import_scene.gltf(filepath=BAKED)
new = [o for o in bpy.data.objects if not o.name.startswith('__o__')]

changed = missing = 0
for o in new:
    if o.type != 'MESH':
        continue
    src = orig.get(o.name)
    if not src or src.type != 'MESH' or not src.material_slots:
        missing += 1
        print('remat: no source for', o.name)
        continue
    sm = src.data
    tree = BVHTree.FromPolygons([src.matrix_world @ v.co for v in sm.vertices],
                                [p.vertices[:] for p in sm.polygons], all_triangles=False)
    smats = [s.material for s in src.material_slots]
    me = o.data
    before = [me.materials[p.material_index].name.split('.')[0] if me.materials else '' for p in me.polygons]
    mw = o.matrix_world
    idx = []
    for p in me.polygons:
        loc, nrm, fi, dist = tree.find_nearest(mw @ p.center)
        idx.append(sm.polygons[fi].material_index if fi is not None else 0)
    me.materials.clear()
    for m in smats:
        me.materials.append(m)
    me.polygons.foreach_set('material_index', idx)
    after = [(smats[i].name if smats[i] else '').split('.')[0] for i in idx]
    if before != after:
        changed += 1
print('remat: objects with new materials', changed, 'without a source', missing)

# drop the .blend's own objects (lights, cameras, the old meshes)
for o in orig.values():
    bpy.data.objects.remove(o, do_unlink=True)
for me in list(bpy.data.meshes):
    if me.users == 0:
        bpy.data.meshes.remove(me)
for m in list(bpy.data.materials):
    if m.users == 0:
        bpy.data.materials.remove(m)
for m in bpy.data.materials:
    if m.name not in orig_mats:
        print('remat: material from the site model kept', m.name)

# re-link pictures whose path is gone
for im in bpy.data.images:
    if im.source != 'FILE' or im.packed_file:
        continue
    if os.path.exists(bpy.path.abspath(im.filepath)):
        continue
    fn = os.path.basename(bpy.path.abspath(im.filepath).replace('\\', '/'))
    if fn in SKIP_IMAGES:
        print('remat: left blank on purpose', fn)
        continue
    cand = os.path.join(TEXDIR, ALIAS.get(fn, fn))
    if os.path.exists(cand):
        im.filepath = cand
        im.reload()
        print('remat: re-linked', fn)
    else:
        print('remat: picture still missing', fn)

for m in bpy.data.materials:
    if not m.node_tree:
        continue
    b = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if not b:
        continue
    if m.name in NO_GLOW:
        for l in list(b.inputs['Emission Color'].links):
            m.node_tree.links.remove(l)
        b.inputs['Emission Strength'].default_value = 0.0
        b.inputs['Emission Color'].default_value = (0, 0, 0, 1)
        print('remat: glow removed from', m.name)
    if m.name in MATTE:
        b.inputs['Roughness'].default_value = MATTE[m.name]
        si = b.inputs.get('Specular IOR Level')
        if si is not None and not si.is_linked:
            si.default_value = 0.25

want = dict(filepath=OUT, export_format='GLB', export_materials='EXPORT', export_texcoords=True,
            export_texcoord=True, export_normals=True, export_yup=True, export_apply=False,
            export_lights=False, export_cameras=False, export_extras=False, export_image_format='AUTO')
props = bpy.ops.export_scene.gltf.get_rna_type().properties.keys()
kw = {k: v for k, v in want.items() if k in props}
print('remat: export options', sorted(kw))
bpy.ops.export_scene.gltf(**kw)
print('remat: wrote', OUT)
