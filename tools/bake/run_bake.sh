#!/usr/bin/env bash
# Re-bake the room's lighting from scratch (Git Bash on Windows).
#   tools/bake/run_bake.sh [work folder]
# Needs: Blender at D:/blender.exe (or $BLENDER), Node 18+ ($NODE) with this
# folder's packages installed (npm install in tools/bake).
# Reads models/room.glb (shapes) and "room blender.blend" (lights, materials; never changed).
# Writes models/room.glb, models/room.glbz, models/lightmap-*.webp, lightmap.json
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="${1:-$HERE/work}"
BLENDER="${BLENDER:-D:/blender.exe}"
NODE="${NODE:-node}"
RES="${RES:-4096}"; SAMPLES="${SAMPLES:-256}"; OUT_RES="${OUT_RES:-2048}"
mkdir -p "$WORK"
SRC_GLB="${SRC_GLB:-$WORK/room_source.glb}"
# keep the un-baked model as the source, so a re-bake never bakes onto a bake
[ -f "$SRC_GLB" ] || cp "$REPO/models/room.glb" "$SRC_GLB"

echo "1/7 decode the site's model for Blender"
"$NODE" "$HERE/decode.mjs" "$SRC_GLB" "$WORK/room_plain.glb"
echo "2/7 lightmap layout + lights"
"$BLENDER" -b --factory-startup --python "$HERE/prep.py" -- "$WORK/room_plain.glb" "$REPO/room blender.blend" "$WORK/prep.blend"
echo "3/7 bake (Cycles, GPU): base, floor, desk, bedside"
for P in base floor desk bedside fairy tube monitor; do
  "$BLENDER" -b "$WORK/prep.blend" --python "$HERE/bake.py" -- $P "$RES" "$SAMPLES" "$WORK/lm_$P.npy"
done
echo "4/7 clean up + encode the lightmaps"
"$BLENDER" -b --factory-startup --python "$HERE/post.py" -- "$WORK" "$REPO/models" "$OUT_RES"
echo "5/7 geometry with lightmap UVs -> site model"
"$BLENDER" -b "$WORK/prep.blend" --python "$HERE/export.py" -- "$WORK/lm_geom.glb"
"$NODE" "$HERE/graft.mjs" "$SRC_GLB" "$WORK/lm_geom.glb" "$WORK/room_baked.glb"
echo "6/7 materials + pictures from the .blend (shapes and lightmap layout unchanged)"
"$NODE" "$HERE/decode.mjs" "$WORK/room_baked.glb" "$WORK/room_baked_plain.glb"
"$BLENDER" -b --factory-startup --python "$HERE/remat.py" -- "$WORK/room_baked_plain.glb" "$REPO/room blender.blend" "$REPO/textures" "$WORK/room_remat.glb"
"$NODE" "$HERE/finish.mjs" "$WORK/room_remat.glb" "$REPO/models/room.glb" "$WORK/room_baked.glb"
echo "7/7 pre-gzip"
gzip -9 -n -c "$REPO/models/room.glb" > "$REPO/models/room.glbz"
ls -la "$REPO/models"
