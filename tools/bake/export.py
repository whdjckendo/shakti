"""Step 5 of the light bake (run by run_bake.sh): write the meshes of
prep.blend, now with their "Lightmap" UVs, to a GLB. Only the geometry of
this file is used: graft.mjs copies it into the site's own model, so every
material, texture, name and transform of models/room.glb stays as it was."""
import bpy, sys
out = sys.argv[sys.argv.index('--') + 1:][0]
for o in bpy.data.objects:
    if o.type == 'LIGHT':
        bpy.data.objects.remove(o)
opts = bpy.ops.export_scene.gltf.get_rna_type().properties
kw = dict(filepath=out, export_format='GLB', export_yup=True, export_apply=False,
          export_texcoords=True, export_normals=True, export_materials='EXPORT',
          export_cameras=False, export_lights=False, export_animations=False)
if 'export_image_format' in opts.keys():
    kw['export_image_format'] = 'NONE'
if 'export_all_uvs' in opts.keys():          # some versions drop UV maps no texture uses
    kw['export_all_uvs'] = True
print('uv-related export options:', [k for k in opts.keys() if 'uv' in k.lower() or 'texcoord' in k.lower()])
bpy.ops.export_scene.gltf(**kw)
print('exported', out)
