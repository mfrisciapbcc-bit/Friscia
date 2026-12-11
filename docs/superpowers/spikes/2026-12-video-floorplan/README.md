# Spike: phone walkthrough video → draft floor plan

Phase 0a of `docs/superpowers/specs/2026-12-08-video-floor-plan-staging-design.md`. This is research code, kept so the result can be reproduced. It is not product code. No videos, frames or results are stored here; they show private homes.

## Run it

Needs Python 3.13 with `torch` (CPU is enough, just slow), `mapanything` (Apache checkpoint `facebook/map-anything-apache`), `numpy`, `scipy`, `opencv-python`, and `ffmpeg`.

```bash
SPIKE_DIR=/path/to/work scripts/pipeline.sh IMG_4192
```

`SPIKE_DIR` holds `venv/`, `videos_dl/IMG_4192.MOV`, `scripts/` and `tools/` (copies of the two folders here) and, when the machine cannot reach GitHub, `hub_dinov2/` (a clone of `facebookresearch/dinov2`) with `dinov2-offline.patch` applied to the installed `uniception` package.

## Stages

| Stage | File | What it does |
|---|---|---|
| 1 | `scripts/chunked2.py` | Samples 3 frames a second and runs MapAnything on windows of 16 frames that overlap by half. Each window is anchored on its middle frame. |
| 2 | `tools/curate.py` | Finds "feature shots" to leave out: views out of a window and extreme close-ups. |
| 3 | `tools/plan_v3.py`, `scripts/run_windows.py` | Keeps the clean windows and replaces the rest with bridge windows built from the good frames around each feature shot. |
| 4 | `tools/stitch_graph.py` | Places all windows in one world with a global solve: shared-frame links, floor, wall-direction and camera-height anchors, and closures where the walk returns to a place. |
| 5 | `tools/evalstitch.py` | Draws the top-down picture, writes metrics and a point cloud. |
| 6 | `tools/walls_scan.py` | Drafts walls, doors and windows from the cloud. `tools/walls_space.py` is an alternative that carves free space. |

`tools/levels.py` splits a stitched cloud by storey (by camera height) so each level can be drafted on its own. `tools/link_report.py` shows how well neighbouring windows agree. `tools/chain_tf.py` is the simple baseline stitcher.
