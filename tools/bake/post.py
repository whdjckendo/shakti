"""Step 4 of the light bake (run by run_bake.sh).

Turns the raw bakes into small images for the website:
  lightmap-base.webp   colour light of the room's own fill (no switch)
  lightmap-lamps.webp  red = floor lamp, green = desk lamp, blue = bedside
                       lamp (brightness only; the colour of each lamp's light
                       is stored in lightmap.json and put back in the shader)
  lightmap-room.webp   red = fairy lights, green = tube light, blue = monitor
Each is cleaned of render grain (Intel Open Image Denoise, built into
Blender), halved to the shipping size, and stored with an sRGB curve so dark
corners keep detail in 8 bits. lightmap.json holds the scale factors.
"""
import bpy, sys, json, time
import numpy as np

a = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT_DIR, OUT_RES = a[0], a[1], int(a[2])
t0 = time.time()
def log(*m): print('[post %4.0fs]' % (time.time() - t0), *m, flush=True)

scene = bpy.context.scene
scene.render.engine = 'BLENDER_WORKBENCH'
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = 'Standard'
scene.render.image_settings.file_format = 'OPEN_EXR'
scene.render.image_settings.color_depth = '32'

def denoise(x):
    h, w = x.shape[:2]
    img = bpy.data.images.new('dn_in', w, h, alpha=True, float_buffer=True)
    img.colorspace_settings.is_data = True
    px = np.ones((h, w, 4), np.float32); px[:, :, :3] = x
    img.pixels.foreach_set(px.ravel())
    scene.render.resolution_x, scene.render.resolution_y = w, h
    tree = bpy.data.node_groups.new('dn', 'CompositorNodeTree')
    scene.compositing_node_group = tree
    tree.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    n_in = tree.nodes.new('CompositorNodeImage'); n_in.image = img
    dn = tree.nodes.new('CompositorNodeDenoise')
    dn.inputs['HDR'].default_value = True
    out = tree.nodes.new('NodeGroupOutput')
    tree.links.new(n_in.outputs['Image'], dn.inputs['Image'])
    tree.links.new(dn.outputs[0], out.inputs[0])
    path = SRC + '/_dn.exr'
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    r = bpy.data.images.load(path); r.colorspace_settings.is_data = True
    y = np.empty(w * h * 4, np.float32); r.pixels.foreach_get(y)
    for d in (img, r): bpy.data.images.remove(d)
    bpy.data.node_groups.remove(tree)
    return np.maximum(y.reshape(h, w, 4)[:, :, :3], 0)

def shrink(x, res):
    f = x.shape[0] // res
    return x.reshape(res, f, res, f, -1).mean(axis=(1, 3)) if f > 1 else x

def srgb(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= 0.0031308, v * 12.92, 1.055 * np.power(v, 1 / 2.4) - 0.055)

def save(rgb, name):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.is_data = True        # values are already encoded
    px = np.ones((h, w, 4), np.float32); px[:, :, :3] = rgb
    img.pixels.foreach_set(px.ravel())
    img.filepath_raw = OUT_DIR + '/' + name
    img.file_format = 'WEBP'
    try:
        img.save(quality=92)
    except TypeError:
        img.save()
    log('saved', name)

def load(p):
    x = np.load(SRC + '/lm_%s.npy' % p).astype(np.float32)
    x = shrink(denoise(x), OUT_RES)
    log(p, 'mean %.4f max %.2f' % (x.mean(), x.max()))
    return x

meta = {'res': OUT_RES}
base = load('base')
covered = base.max(axis=2) > 0
bs = float(np.percentile(base.max(axis=2)[covered], 99.7))
save(srgb(base / bs), 'lightmap-base.webp')
meta['baseScale'] = bs

lum = lambda x: x @ np.array([0.2126, 0.7152, 0.0722], np.float32)
def pack(passes, fname):
    """Three switchable lights in one picture: brightness per channel; each
    light's colour goes back in from lightmap.json."""
    chans, scales, tints = [], [], []
    for p in passes:
        x = load(p)
        L = lum(x)
        tint = x.reshape(-1, 3).sum(0) / max(L.sum(), 1e-6)     # average colour of this light
        s = max(float(np.percentile(L[covered], 99.8)), 1e-6)
        chans.append(srgb(L / s)); scales.append(s); tints.append([round(float(t), 4) for t in tint])
    save(np.stack(chans, axis=2), fname)
    return scales, tints

scales, tints = pack(('floor', 'desk', 'bedside'), 'lightmap-lamps.webp')
meta.update(lampScale=scales, lampTint=tints, lamps=['floor', 'table', 'bedside'])
import os
if all(os.path.exists(SRC + '/lm_%s.npy' % p) for p in ('fairy', 'tube', 'monitor')):
    scales, tints = pack(('fairy', 'tube', 'monitor'), 'lightmap-room.webp')
    meta.update(roomScale=scales, roomTint=tints, room=['fairy', 'tube', 'monitor'])
json.dump(meta, open(OUT_DIR + '/lightmap.json', 'w'), indent=1)
log('meta', meta)
