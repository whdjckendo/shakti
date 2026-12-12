"""Step 2 of the light bake (run by run_bake.sh, not by hand).

Opens the website's own model (models/room.glb, decoded), gives every visible
mesh a second UV layout called "Lightmap" (all objects share one atlas), copies
the lights and world from "room blender.blend", and saves prep.blend.
Nothing in the user's own .blend is changed: it is only read.
"""
import bpy, sys, math, time
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
GLB, SRC_BLEND, OUT_BLEND = args[:3]
t0 = time.time()
def log(*a): print('[prep %5.0fs]' % (time.time() - t0), *a, flush=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=GLB)
scene = bpy.context.scene
log('imported', len(bpy.data.objects), 'objects')

# Same rule as main.js: meshes whose centre is far off-model (stray rose
# instances) are hidden on the site, so they don't take part in the bake.
meshes = [o for o in scene.objects if o.type == 'MESH']
keep = []
for o in meshes:
    c = o.matrix_world @ (sum((Vector(b) for b in o.bound_box), Vector()) / 8)
    if c.length > 120:
        o.hide_render = True
        o['lm_skip'] = 1
    else:
        keep.append(o)
log('lightmapped meshes', len(keep), 'skipped', len(meshes) - len(keep))

# Instanced meshes need their own copy: each instance gets its own light.
seen = set()
for o in keep:
    if o.data.users > 1:
        if o.data.name in seen:
            o.data = o.data.copy()
        seen.add(o.data.name)

# KEEP_LM=1: the model already has a lightmap layout (2nd UV layer) that the
# site uses; re-bake onto it as it is (only the lightmap pictures change).
import os
KEEP = os.environ.get('KEEP_LM') == '1'
if KEEP:
    lm_objs = []
    for o in keep:
        me = o.data
        if len(me.uv_layers) < 2:
            continue                      # no lightmap on the site either: occluder only
        me.uv_layers[1].name = 'Lightmap'
        me.uv_layers.active = me.uv_layers[1]
        me.uv_layers[0].active_render = True
        lm_objs.append(o)
    log('kept the existing lightmap layout on', len(lm_objs), 'meshes')
    keep = lm_objs
for o in ([] if KEEP else keep):
    me = o.data
    while len(me.uv_layers) > 1:          # an already-baked model: drop the old lightmap layout
        me.uv_layers.remove(me.uv_layers[-1])
    if len(me.uv_layers) == 0:
        me.uv_layers.new(name='UVMap')
    first = me.uv_layers[0]
    lm = me.uv_layers.new(name='Lightmap')
    me.uv_layers.active = lm
    first.active_render = True

# Unwrap at real-world size: the meshes are stored squashed/stretched
# (quantised) with the scale on the object, so move the vertices into world
# space for the unwrap, then put them back exactly as they were.
if not KEEP:
    import numpy as np
    saved = {}
    for o in keep:
        me = o.data
        co = np.zeros(len(me.vertices) * 3)
        me.vertices.foreach_get('co', co)
        saved[o.name] = co
        me.transform(o.matrix_world)
    bpy.ops.object.select_all(action='DESELECT')
    for o in keep:
        o.select_set(True)
    bpy.context.view_layer.objects.active = keep[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    log('smart uv project...')
    ANGLE = float(args[3]) if len(args) > 3 else 66.0
    bpy.ops.uv.smart_project(angle_limit=math.radians(ANGLE), island_margin=0.0,
                             area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
    # then pack every object's islands together into one atlas, ~4 px apart at
    # 4096 (smart_project's own margin wastes most of the sheet on tiny parts)
    log('pack islands...')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, shape_method='CONCAVE',
                            margin_method='FRACTION', margin=0.001)
    bpy.ops.object.mode_set(mode='OBJECT')
    for o in keep:
        o.data.vertices.foreach_set('co', saved[o.name])
        o.data.update()
    log('uv done')

# Lights + world from the user's Blender file (read only).
with bpy.data.libraries.load(SRC_BLEND, link=False) as (src, dst):
    LIGHTS = ('Area', 'door light', 'floor lamp', 'Light', 'monitor', 'table lamp',
              'waste lamp', 'window corridor', 'window scenary')
    dst.objects = [n for n in src.objects if n in LIGHTS or n.startswith('rope light')]
    dst.worlds = list(src.worlds)
n = 0
for o in dst.objects:
    if o is None:
        continue
    if o.type == 'LIGHT':
        scene.collection.objects.link(o); n += 1
    else:
        bpy.data.objects.remove(o)
if dst.worlds:
    scene.world = dst.worlds[0]
log('lights copied', n, 'world', scene.world and scene.world.name)

for o in keep:
    o['lm'] = 1
bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
log('saved', OUT_BLEND)
