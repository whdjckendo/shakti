"""Step 3 of the light bake (run by run_bake.sh).

Bakes the light falling on every surface (Cycles, on the GPU) into the
shared "Lightmap" atlas made by prep.py. One run = one pass:
  base     the room's own fill that no switch controls: windows, door, the
           orange ceiling fill ('Area'), sky. The site keeps it at a few %.
  floor    only the floor lamp      (site switch 'floor',   Group6)
  desk     only the desk lamp       (site switch 'table',   Group5)
  bedside  only the bedside lamp    (site switch 'bedside', Group307)
  fairy    only the rope lights + fairy bulbs (site switch 'fairy')
  tube     only the tube light: a cool strip light added here along
           Tube_Light1 (site switch 'tube'; the .blend has no light there)
  monitor  only the monitor's glow (always on)
Light adds up (superposition), so the site shows the sum of the passes, each x
its switch level. The 'Light' point light by the door is left out everywhere.
Output: raw float pixels (.npy, linear light, no colour) for post.py.
"""
import bpy, sys, math, time
import numpy as np
from mathutils import Matrix, Vector

args = sys.argv[sys.argv.index('--') + 1:]
PASS, RES, SAMPLES, OUT = args[0], int(args[1]), int(args[2]), args[3]
t0 = time.time()
def log(*a): print('[bake %s %5.0fs]' % (PASS, time.time() - t0), *a, flush=True)

LAMP_LIGHT = {'floor': 'floor lamp', 'desk': 'waste lamp', 'bedside': 'table lamp'}
LAMP_MAT = {'floor': 'Translucent_Glass_Sky_Reflection', 'desk': 'Groundcover_Wood_Mix', 'bedside': '_88'}
NEVER_GLOW = {'macbook_aluminium'}          # main.js switches this glow off too
DROPPED = {'Light'}                          # stray white point light behind the floor lamp
AMBIENT_LIGHTS = {'Area', 'door light', 'window corridor', 'window scenary'}
FAIRY_MAT, MONITOR_MAT = '_Translucent_Glass_Gray_2', 'M_0137_Black'
# which lights / glowing materials each pass keeps (everything else is off)
is_rope = lambda n: n.startswith('rope light')
PASS_LIGHT = {
    'base': lambda n: n in AMBIENT_LIGHTS,
    'fairy': is_rope,
    'tube': lambda n: n == 'tube strip',
    'monitor': lambda n: n == 'monitor',
    **{k: (lambda v: (lambda n: n == v))(v) for k, v in LAMP_LIGHT.items()},
}
SWITCHED_MATS = set(LAMP_MAT.values()) | {FAIRY_MAT, MONITOR_MAT} | NEVER_GLOW
PASS_GLOW = {
    'base': lambda m: m not in SWITCHED_MATS,       # small decorative glows stay in the fill
    'fairy': lambda m: m == FAIRY_MAT,
    'tube': lambda m: False,
    'monitor': lambda m: m == MONITOR_MAT,
    **{k: (lambda v: (lambda m: m == v))(v) for k, v in LAMP_MAT.items()},
}

scene = bpy.context.scene
scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
for kind in ('OPTIX', 'CUDA', 'HIP'):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
        if any(d.type == kind for d in prefs.devices):
            break
    except TypeError:
        pass
for d in prefs.devices:
    d.use = d.type != 'CPU'
scene.cycles.device = 'GPU'
log('device', prefs.compute_device_type, [d.name for d in prefs.devices if d.use])
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = False
scene.cycles.sample_clamp_indirect = 6.0
scene.cycles.max_bounces = 8

# Close the room door the same way main.js does (it swings it shut at load),
# so the light is baked for the door where visitors will see it.
H = Vector((0.555, -5.615, 0)); F = Vector((7.865, -0.355, 0)); C = Vector((1.555, -5.615, 0))
ang = lambda v: math.atan2(v.y, v.x)
phi = ang(C - H) - ang(F - H)
R = Matrix.Translation(H) @ Matrix.Rotation(phi, 4, 'Z') @ Matrix.Translation(-H)
for n in ('Mesh285', 'Mesh286', 'Mesh287'):
    o = bpy.data.objects.get(n)
    if o:
        o.matrix_world = R @ o.matrix_world
log('door closed by %.1f deg' % math.degrees(phi))

# The tube light: a 1.3 m cool-white strip on the wall along Tube_Light1,
# shining into the room (-X). (Blender units: x 29.4-30.0, y 5.9-18.6, z ~20)
if PASS == 'tube':
    ld = bpy.data.lights.new('tube strip', 'AREA')
    ld.shape = 'RECTANGLE'; ld.size = 0.5; ld.size_y = 12.4
    ld.energy = 600.0; ld.color = (0.9, 0.95, 1.0)
    lo = bpy.data.objects.new('tube strip', ld)
    lo.location = (29.25, 12.24, 19.95)
    lo.rotation_euler = (0.0, math.radians(90.0), 0.0)     # local -Z (emit) -> world -X
    scene.collection.objects.link(lo)

# Lights for this pass
keep_light = PASS_LIGHT[PASS]
for o in scene.objects:
    if o.type != 'LIGHT':
        continue
    o.hide_render = o.name in DROPPED or not keep_light(o.name)
log('lights on:', sorted(o.name for o in scene.objects if o.type == 'LIGHT' and not o.hide_render))
if PASS != 'base' and scene.world:
    for n in scene.world.node_tree.nodes:
        if n.type == 'BACKGROUND':
            n.inputs['Strength'].default_value = 0.0

# Glowing materials for this pass
keep_glow = PASS_GLOW[PASS]
for m in bpy.data.materials:
    if not m.node_tree:
        continue
    for n in m.node_tree.nodes:
        if n.type != 'BSDF_PRINCIPLED':
            continue
        if not keep_glow(m.name):
            n.inputs['Emission Strength'].default_value = 0.0

# Target image in every material, made the active node so bake writes there
img = bpy.data.images.new('LM', RES, RES, alpha=False, float_buffer=True)
img.colorspace_settings.is_data = True
lm_objs = [o for o in scene.objects if o.type == 'MESH' and o.get('lm') and not o.hide_render]
mats = {s.material for o in lm_objs for s in o.material_slots if s.material}
for m in mats:
    m.use_nodes = True
    node = m.node_tree.nodes.new('ShaderNodeTexImage')
    node.image = img
    m.node_tree.nodes.active = node
# Cycles re-reads the whole scene for every object it bakes, so bake one
# temporary merged copy of all of them instead (same UVs, same light).
copies = []
for o in lm_objs:
    c = o.copy()
    c.data = o.data.copy()
    scene.collection.objects.link(c)
    mw = o.matrix_world.copy()
    c.parent = None
    c.matrix_world = mw
    copies.append(c)
    o.hide_render = True
bpy.ops.object.select_all(action='DESELECT')
for c in copies:
    c.select_set(True)
bpy.context.view_layer.objects.active = copies[0]
bpy.ops.object.join()
merged = bpy.context.view_layer.objects.active
merged.data.uv_layers.active = merged.data.uv_layers['Lightmap']
log('merged into one object:', len(merged.data.polygons), 'faces')
log('baking', len(lm_objs), 'objects', RES, 'px', SAMPLES, 'samples')
bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'},
                    margin=max(2, RES // 512), margin_type='EXTEND', use_clear=True)
log('baked')
px = np.empty(RES * RES * 4, dtype=np.float32)
img.pixels.foreach_get(px)
np.save(OUT, px.reshape(RES, RES, 4)[:, :, :3].astype(np.float16))
log('saved', OUT)
