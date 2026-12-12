"""Dense frames -> MapAnything in half-overlapping chunks, each anchored on its MIDDLE frame.
The model is most confident near its reference (first) view, so the reference is put in the middle of
each window and windows overlap by half: every frame is within stride/2 of some reference.
usage: chunked2.py VIDEO OUT_DIR [--fps 3] [--chunk 16] [--stride 8] [--tag v2] [--first 0] [--last -1]
Writes OUT_DIR/chunks_<tag>/cNNN.npz (frames in time order; ref_pos = position of the reference frame;
pts/poses are in the reference camera's frame). Resumable: finished chunks are skipped."""
import argparse, subprocess, pathlib, time, numpy as np, torch, cv2

ap = argparse.ArgumentParser()
ap.add_argument("video"); ap.add_argument("out")
ap.add_argument("--fps", type=float, default=3); ap.add_argument("--chunk", type=int, default=16)
ap.add_argument("--stride", type=int, default=8); ap.add_argument("--tag", default="v2")
ap.add_argument("--first", type=int, default=0); ap.add_argument("--last", type=int, default=-1)
a = ap.parse_args()
out = pathlib.Path(a.out); fr = out / "dense"; fr.mkdir(parents=True, exist_ok=True)
if not any(fr.glob("*.jpg")):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", a.video, "-vf", f"fps={a.fps},scale=-2:1024", "-q:v", "2", str(fr / "d_%05d.jpg")], check=True)
files = sorted(fr.glob("*.jpg")); N = len(files); print("frames", N, flush=True)
cd = out / f"chunks_{a.tag}"; cd.mkdir(exist_ok=True)

def sharp(i):
    g = cv2.imread(str(files[i]), cv2.IMREAD_GRAYSCALE); g = cv2.resize(g, (0, 0), fx=0.25, fy=0.25)
    return cv2.Laplacian(g, cv2.CV_64F).var()

half = a.chunk // 2
refs = list(range(a.stride // 2, N, a.stride))
if not refs or refs[-1] + a.stride // 2 < N: refs.append(min(N - 1, (refs[-1] if refs else 0) + a.stride))
wins = []
for r in refs:
    lo, hi = max(0, r - half), min(N, r + half)
    cand = [i for i in (r - 1, r, r + 1) if lo <= i < hi]
    wins.append((lo, hi, max(cand, key=sharp)))
print("chunks", len(wins), flush=True)
todo = [ci for ci in range(len(wins)) if not (cd / f"c{ci:03d}.npz").exists() and ci >= a.first and (a.last < 0 or ci <= a.last)]
if not todo: print("nothing to do"); raise SystemExit

from mapanything.models import MapAnything
from mapanything.utils.image import load_images
torch.set_num_threads(4)
model = MapAnything.from_pretrained("facebook/map-anything-apache").to("cpu").eval()
t0 = time.time()
for ci in todo:
    lo, hi, ref = wins[ci]; idx = list(range(lo, hi)); order = [ref] + [i for i in idx if i != ref]
    views = load_images([str(files[i]) for i in order])
    with torch.no_grad():
        p = model.infer(views, memory_efficient_inference=True, minibatch_size=1, use_amp=False,
                        apply_mask=True, mask_edges=True, apply_confidence_mask=False)
    if ci == todo[0]: print("output keys", sorted(p[0].keys()), flush=True)
    back = [order.index(i) for i in idx]                    # time order
    g = lambda k: np.stack([p[b][k][0].numpy() for b in back])
    extra = {}
    if "intrinsics" in p[0]: extra["intr"] = g("intrinsics").astype(np.float32)
    if "metric_scaling_factor" in p[0]: extra["metric"] = np.array([float(p[b]["metric_scaling_factor"].reshape(-1)[0]) for b in back], np.float32)
    mask = np.stack([p[b]["mask"][0].numpy().squeeze(-1) for b in back]) if "mask" in p[0] else np.ones(g("conf").shape, bool)
    conf = g("conf").astype(np.float32)
    tmp = cd / f"c{ci:03d}.tmp.npz"
    np.savez_compressed(tmp, idx=np.array(idx), ref_pos=idx.index(ref), pts=g("pts3d").astype(np.float16), conf=conf.astype(np.float16),
                        poses=g("camera_poses").astype(np.float64), mask=mask, cols=(g("img_no_norm") * 255).astype(np.uint8), **extra)
    tmp.rename(cd / f"c{ci:03d}.npz")
    mc = [round(float(np.median(conf[j][mask[j]])), 1) if mask[j].any() else 0 for j in range(len(idx))]
    print(f"chunk {ci+1}/{len(wins)} done, {time.time()-t0:.0f} s, frames {lo}-{hi-1} ref {ref}, median conf by frame {mc}", flush=True)
print("ALL_CHUNKS_DONE", flush=True)
