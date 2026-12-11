"""Run MapAnything on an explicit list of windows (sets of frames), one chunk file per window.
usage: run_windows.py DENSE_DIR WINDOWS.json OUT_CHUNK_DIR
WINDOWS.json: [{"frames": [frame indices in time order], "ref": frame index used as reference, "reuse": optional path
of an existing chunk file to copy instead of computing}, ...]. Resumable: finished chunks are skipped."""
import sys, json, pathlib, time, shutil, numpy as np
dense, wj, out = pathlib.Path(sys.argv[1]), sys.argv[2], pathlib.Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True)
files = sorted(dense.glob("*.jpg")); wins = json.load(open(wj))
for ci, w in enumerate(wins):
    f = out / f"c{ci:03d}.npz"
    if w.get("reuse") and not f.exists(): shutil.copy(w["reuse"], f)
todo = [ci for ci in range(len(wins)) if not (out / f"c{ci:03d}.npz").exists()]
print("windows", len(wins), "to compute", len(todo), flush=True)
if not todo: print("ALL_CHUNKS_DONE", flush=True); raise SystemExit
import torch
from mapanything.models import MapAnything
from mapanything.utils.image import load_images
torch.set_num_threads(4)
model = MapAnything.from_pretrained("facebook/map-anything-apache").to("cpu").eval()
t0 = time.time()
for ci in todo:
    idx = list(wins[ci]["frames"]); ref = wins[ci]["ref"]; order = [ref] + [i for i in idx if i != ref]
    views = load_images([str(files[i]) for i in order])
    with torch.no_grad():
        p = model.infer(views, memory_efficient_inference=True, minibatch_size=1, use_amp=False,
                        apply_mask=True, mask_edges=True, apply_confidence_mask=False)
    back = [order.index(i) for i in idx]
    g = lambda k: np.stack([p[b][k][0].numpy() for b in back])
    extra = {}
    if "intrinsics" in p[0]: extra["intr"] = g("intrinsics").astype(np.float32)
    if "metric_scaling_factor" in p[0]: extra["metric"] = np.array([float(p[b]["metric_scaling_factor"].reshape(-1)[0]) for b in back], np.float32)
    mask = np.stack([p[b]["mask"][0].numpy().squeeze(-1) for b in back]); conf = g("conf").astype(np.float32)
    tmp = out / f"c{ci:03d}.tmp.npz"
    np.savez_compressed(tmp, idx=np.array(idx), ref_pos=idx.index(ref), pts=g("pts3d").astype(np.float16), conf=conf.astype(np.float16),
                        poses=g("camera_poses").astype(np.float64), mask=mask, cols=(g("img_no_norm") * 255).astype(np.uint8), **extra)
    tmp.rename(out / f"c{ci:03d}.npz")
    mc = [round(float(np.median(conf[j][mask[j]])), 1) if mask[j].any() else 0 for j in range(len(idx))]
    print(f"chunk {ci+1}/{len(wins)} done, {time.time()-t0:.0f} s, frames {idx[0]}-{idx[-1]} ({len(idx)}) ref {ref}, median conf {mc}", flush=True)
print("ALL_CHUNKS_DONE", flush=True)
