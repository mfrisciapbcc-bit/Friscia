"""Split a stitched cloud by storey, using how high the camera was when each frame was taken.
usage: levels.py CLOUD.npz OUT_DIR    -> OUT_DIR/level1.npz, level2.npz ... (same layout, floor of each level at z=0)"""
import sys, pathlib, numpy as np
z = np.load(sys.argv[1]); out = pathlib.Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
hc = float(z["hc"]); cam = z["cam"]; cf = z["cam_fid"]; h = cam[:, 2] / hc
# storeys = groups of camera heights more than ~1.2 camera heights apart; frames on the stairs (in between) are dropped
levels = [1.0]
hi = h[h > 2.2]
if len(hi) > 0.05 * len(h): levels.append(float(np.median(hi)))
print("camera heights of the levels (in camera heights):", np.round(levels, 2), "frames:", [int((np.abs(h - L) < 0.35).sum()) for L in levels], "on stairs / unassigned:", int(sum(np.all(np.abs(h - np.array(levels)[:, None]) >= 0.35, axis=0))))
for k, L in enumerate(levels):
    fr = cf[np.abs(h - L) < 0.35]; m = np.isin(z["fid"], fr); P = z["xyz"][m].copy(); N = z["nrm"][m].astype(np.float32)
    fl = (np.abs(N[:, 2]) > 0.9) & (P[:, 2] < (L - 0.5) * hc) & (P[:, 2] > (L - 1.6) * hc)
    hist, edges = np.histogram(P[fl, 2], bins=120); f0 = 0.5 * (edges[np.argmax(hist)] + edges[np.argmax(hist) + 1])
    P[:, 2] -= f0; keep = (P[:, 2] > -0.3 * hc) & (P[:, 2] < 2.3 * hc)
    cm = np.isin(cf, fr); c2 = cam[cm].copy(); c2[:, 2] -= f0
    np.savez_compressed(out / f"level{k+1}.npz", xyz=P[keep], rgb=z["rgb"][m][keep], nrm=z["nrm"][m][keep], fid=z["fid"][m][keep], conf=z["conf"][m][keep],
                        cam=c2, cam_fwd=z["cam_fwd"][cm], cam_fid=cf[cm], hc=float(np.median(c2[:, 2])))
    print(f"level {k+1}: floor at {f0/hc:.2f} camera heights, {int(keep.sum())} points, {int(cm.sum())} frames")
