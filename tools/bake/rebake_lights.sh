#!/usr/bin/env bash
# Re-bake only the light (Git Bash on Windows): keeps the site model and its
# lightmap layout as they are, bakes with the current materials and lights,
# and replaces models/lightmap-*.webp + lightmap.json.
#   tools/bake/rebake_lights.sh [model with lightmap UVs + materials]
# Default model: work/room_remat.glb from run_bake.sh step 6 (full-size
# pictures, best for bounce colour). models/room.glb also works (decode it
# first with decode.mjs).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="$HERE/work"
BLENDER="${BLENDER:-D:/blender.exe}"
RES="${RES:-4096}"; SAMPLES="${SAMPLES:-256}"; OUT_RES="${OUT_RES:-2048}"
SRC="${1:-$WORK/room_remat.glb}"

echo "1/3 keep the existing lightmap layout + copy lights"
KEEP_LM=1 "$BLENDER" -b --factory-startup --python "$HERE/prep.py" -- "$SRC" "$REPO/room blender.blend" "$WORK/prep_remat.blend"
echo "2/3 bake (Cycles, GPU): one layer per switchable source"
for P in base floor desk bedside fairy tube monitor; do
  "$BLENDER" -b "$WORK/prep_remat.blend" --python "$HERE/bake.py" -- $P "$RES" "$SAMPLES" "$WORK/lm_$P.npy"
done
echo "3/3 clean up + encode the lightmaps"
"$BLENDER" -b --factory-startup --python "$HERE/post.py" -- "$WORK" "$REPO/models" "$OUT_RES"
ls -la "$REPO/models"
