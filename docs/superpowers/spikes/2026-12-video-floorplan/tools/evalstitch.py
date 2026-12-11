"""Score and draw a transform set, the same way for every candidate.
usage: evalstitch.py CHUNK_DIR TF.npz OUT_DIR [--title T] [--maxdist 3.5]
   or: evalstitch.py --recon RECON.npz OUT_DIR [--title T]     (a stitched recon.npz, canonicalised first)
TF.npz holds s (C,), R (C,3,3), t (C,3) with X_world = s R X_chunk + t, world canonical
(+z up, floor z=0, walls along x/y); optional owner (n_frames,) = chunk that supplies each shared frame.
Writes OUT_DIR/topdown.png, OUT_DIR/metrics.json, OUT_DIR/cloud.npz.
All lengths in metrics are divided by hc = median camera height above the floor, so candidates with
different overall scale compare fairly (1.0 is roughly 1.3-1.5 m in the real world)."""
import argparse, json, pathlib, sys, numpy as np, cv2
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from common import load_chunks, load_recon_as_block, apply, grid_normals, canonical_frame

ap = argparse.ArgumentParser()
ap.add_argument("a"); ap.add_argument("b"); ap.add_argument("c", nargs="?")
ap.add_argument("--recon", action="store_true"); ap.add_argument("--title", default=""); ap.add_argument("--maxdist", type=float, default=3.5); ap.add_argument("--minconf", type=float, default=0.0)
a = ap.parse_args()
rng = np.random.default_rng(0)

if a.recon:
    blocks = [load_recon_as_block(a.a)]; out = pathlib.Path(a.b); b = blocks[0]
    P, Nn = [], []
    for j in range(len(b["idx"])):
        n, ok = grid_normals(b["pts"][j], b["mask"][j]); ok &= b["conf"][j] >= np.percentile(b["conf"][j], 25)
        ok &= np.linalg.norm(b["pts"][j] - b["poses"][j][:3, 3].astype(np.float32), axis=-1) < 6
        k = np.flatnonzero(ok.ravel())[::7]; P.append(b["pts"][j].reshape(-1, 3)[k]); Nn.append(n.reshape(-1, 3)[k])
    Rg, tg = canonical_frame(np.concatenate(P), np.concatenate(Nn), b["poses"][:, :3, 3], b["poses"][:, :3, 1])
    S_, R_, T_ = np.ones(1), Rg[None], tg[None]; owner = None
else:
    blocks = load_chunks(a.a); out = pathlib.Path(a.c); tf = np.load(a.b)
    S_, R_, T_ = tf["s"], tf["R"], tf["t"]; owner = tf["owner"] if "owner" in tf.files else None
    if len(S_) > len(blocks): sys.exit(f"transform set has {len(S_)} chunks but only {len(blocks)} chunk files exist")
    blocks = blocks[:len(S_)]
out.mkdir(parents=True, exist_ok=True); C = len(blocks)

# ---- everything into the world
W = []                       # per block: dict of world arrays
for c, b in enumerate(blocks):
    pw = apply(S_[c], R_[c], T_[c], b["pts"]).astype(np.float32)
    cw = apply(S_[c], R_[c], T_[c], b["poses"][:, :3, 3]); fw = b["poses"][:, :3, 2] @ R_[c].T
    nw = np.zeros_like(pw); ok = np.zeros(pw.shape[:3], bool)
    for j in range(len(b["idx"])):
        n, o = grid_normals(pw[j], b["mask"][j]); nw[j] = n; ok[j] = o & (b["conf"][j] >= np.percentile(b["conf"][j], 25)) & (b["conf"][j] >= a.minconf)
    W.append(dict(p=pw, cam=cw, fwd=fw, n=nw, ok=ok))
seen = {}; cam_by_frame = {}; fwd_by_frame = {}
for c, b in enumerate(blocks):
    for j, fi in enumerate(b["idx"]):
        own = (owner[fi] == c) if owner is not None and fi < len(owner) else (fi not in seen)
        if own: seen[fi] = (c, j); cam_by_frame[fi] = W[c]["cam"][j]; fwd_by_frame[fi] = W[c]["fwd"][j]
frames = sorted(seen); cam = np.array([cam_by_frame[f] for f in frames])
hc = float(np.median(cam[:, 2])); M = {"chunks": C, "frames": len(frames), "hc_world_units": round(hc, 3)}
if not hc > 0.05:
    M["error"] = "cameras are not above the floor: world is not canonical (+z up, floor z=0)"; hc = max(abs(hc), 1.0)

# ---- metrics
ov = []
for c in range(1, C):
    A, B = blocks[c - 1], blocks[c]; r = []
    for j, fi in enumerate(B["idx"]):
        k = np.where(A["idx"] == fi)[0]
        if not len(k): continue
        k = k[0]; m = W[c - 1]["ok"][k] & W[c]["ok"][j]
        m &= np.linalg.norm(W[c]["p"][j] - W[c]["cam"][j].astype(np.float32), axis=-1) < a.maxdist * hc
        if m.sum(): r.append(np.linalg.norm(W[c]["p"][j][m] - W[c - 1]["p"][k][m], axis=-1))
    ov.append(float(np.median(np.concatenate(r))) / hc if r else float("nan"))
if ov and np.isfinite(ov).any(): M["overlap_residual"] = {"median": round(float(np.nanmedian(ov)), 4), "p90": round(float(np.nanpercentile(ov, 90)), 4), "worst": round(float(np.nanmax(ov)), 4)}
ch_h, ch_floor, ch_tilt, ch_yaw = [], [], [], []
for c in range(C):
    w = W[c]; ch_h.append(float(np.median(w["cam"][:, 2])) / hc)
    p = w["p"][w["ok"]]; n = w["n"][w["ok"]]
    fl = (np.abs(n[:, 2]) > 0.9) & (p[:, 2] < 0.5 * hc) & (p[:, 2] > -0.5 * hc)
    if fl.sum() > 200:
        ch_floor.append(float(np.median(p[fl, 2])) / hc)
        q = p[fl][::max(1, fl.sum() // 5000)]; _, _, Vt = np.linalg.svd(q - q.mean(0), full_matrices=False)
        ch_tilt.append(float(np.degrees(np.arccos(min(1.0, abs(Vt[2, 2]))))))
    wl = (np.abs(n[:, 2]) < 0.15) & (p[:, 2] > 0.3 * hc) & (p[:, 2] < 1.6 * hc)
    if wl.sum() > 200:
        th = np.arctan2(n[wl, 1], n[wl, 0]); ch_yaw.append(float(np.degrees(np.angle(np.exp(4j * th).mean()) / 4)))
M["cam_height_per_chunk"] = {"cv": round(float(np.std(ch_h) / max(np.mean(ch_h), 1e-9)), 4), "min": round(min(ch_h), 3), "max": round(max(ch_h), 3)}
if ch_floor: M["floor_height_per_chunk"] = {"std": round(float(np.std(ch_floor)), 4), "max_abs": round(float(np.max(np.abs(ch_floor))), 4), "chunks_with_floor": len(ch_floor)}
if ch_tilt: M["floor_tilt_deg"] = {"median": round(float(np.median(ch_tilt)), 2), "max": round(float(np.max(ch_tilt)), 2)}
if ch_yaw: M["wall_yaw_off_axis_deg"] = {"median_abs": round(float(np.median(np.abs(ch_yaw))), 2), "max_abs": round(float(np.max(np.abs(ch_yaw))), 2)}
med_conf = [float(np.median(b["conf"][b["mask"]])) for b in blocks]
M["low_confidence_chunks"] = [c for c, v in enumerate(med_conf) if v < 1.05]      # the model itself was unsure here
M["chunk_scales"] = {"min": round(float(S_.min()), 3), "max": round(float(S_.max()), 3)}

# ---- one deduplicated cloud
P, Col, Nn, Fid, Cf = [], [], [], [], []
for fi in frames:
    c, j = seen[fi]; w = W[c]; m = w["ok"][j] & (np.linalg.norm(w["p"][j] - w["cam"][j].astype(np.float32), axis=-1) < a.maxdist * hc)
    P.append(w["p"][j][m]); Col.append(blocks[c]["cols"][j][m]); Nn.append(w["n"][j][m]); Fid.append(np.full(m.sum(), fi, np.int32)); Cf.append(blocks[c]["conf"][j][m])
P = np.concatenate(P); Col = np.concatenate(Col); Nn = np.concatenate(Nn); Fid = np.concatenate(Fid); Cf = np.concatenate(Cf)
z = P[:, 2] / hc
wallb = (z > 0.35) & (z < 1.5) & (np.abs(Nn[:, 2]) < 0.3)
if wallb.sum() > 1000:
    q = P[wallb][rng.choice(wallb.sum(), min(wallb.sum(), 300000), replace=False)] / hc
    ij = np.floor(q[:, :2] / 0.03).astype(np.int64); _, cnt = np.unique(ij[:, 0] * 100003 + ij[:, 1], return_counts=True)
    p = cnt / cnt.sum(); M["wall_entropy_bits"] = round(float(-(p * np.log2(p)).sum()), 3)
    eff = 0.0
    for ax in (0, 1):
        m = wallb & (np.abs(Nn[:, ax]) > 0.9)
        if m.sum() > 100:
            _, cnt = np.unique(np.floor(P[m, ax] / hc / 0.02).astype(int), return_counts=True); p = cnt / cnt.sum(); eff += 1 / (p ** 2).sum()
    M["effective_wall_bins"] = round(float(eff), 1)
lo = np.percentile(P[:, :2], 0.5, axis=0); hi = np.percentile(P[:, :2], 99.5, axis=0)
M["extent"] = {"hc_units": [round(float(v), 2) for v in (hi - lo) / hc], "world_units": [round(float(v), 2) for v in (hi - lo)]}
json.dump(M, open(out / "metrics.json", "w"), indent=1)

# ---- picture
lo -= 0.3 * hc; hi += 0.3 * hc; res = max((hi - lo).max() / 1100, 1e-4); Wd, Hd = ((hi - lo) / res).astype(int) + 1
def px(q): return ((q[:, :2] - lo) / res).astype(int)
ij = px(P); ok = (ij[:, 0] >= 0) & (ij[:, 0] < Wd) & (ij[:, 1] >= 0) & (ij[:, 1] < Hd)
canvas = np.full((Hd, Wd, 3), 255, np.uint8)
fl = ok & (np.abs(z) < 0.12); canvas[ij[fl, 1], ij[fl, 0]] = Col[fl][:, ::-1]
canvas = cv2.addWeighted(canvas, 0.45, np.full_like(canvas, 255), 0.55, 0)
wl = ok & (z > 0.35) & (z < 1.5); dens = np.zeros((Hd, Wd), np.float32); np.add.at(dens, (ij[wl, 1], ij[wl, 0]), 1)
dens = cv2.GaussianBlur(dens, (3, 3), 0); v = np.clip(dens / max(np.percentile(dens[dens > 0], 90), 1e-6), 0, 1) if (dens > 0).any() else dens
canvas = (canvas * (1 - v[..., None] * 0.9)).astype(np.uint8)
cij = px(cam); cmap = cv2.applyColorMap(np.linspace(0, 255, len(cij)).astype(np.uint8)[:, None], cv2.COLORMAP_TURBO)[:, 0]
for i in range(1, len(cij)): cv2.line(canvas, tuple(map(int, cij[i - 1])), tuple(map(int, cij[i])), tuple(int(x) for x in cmap[i]), 2, cv2.LINE_AA)
cv2.circle(canvas, tuple(map(int, cij[0])), 8, (0, 170, 0), -1); cv2.rectangle(canvas, tuple(map(int, cij[-1] - 6)), tuple(map(int, cij[-1] + 6)), (0, 0, 200), -1)
canvas = canvas[::-1].copy()          # y up on screen
L = int(hc / res); cv2.line(canvas, (20, Hd - 22), (20 + L, Hd - 22), (180, 60, 0), 5)
cv2.putText(canvas, "camera height (about 1.3-1.5 m)", (20, Hd - 32), 0, 0.55, (180, 60, 0), 2)
txt = a.title + f"  |  overlap {M.get('overlap_residual', {}).get('median', '-')}  entropy {M.get('wall_entropy_bits', '-')}  wall bins {M.get('effective_wall_bins', '-')}"
cv2.putText(canvas, txt, (20, 30), 0, 0.6, (30, 30, 30), 2)
cv2.imwrite(str(out / "topdown.png"), canvas)

k = rng.choice(len(P), min(len(P), 3000000), replace=False); k.sort()
np.savez_compressed(out / "cloud.npz", xyz=P[k], rgb=Col[k], nrm=Nn[k].astype(np.float16), fid=Fid[k], conf=Cf[k].astype(np.float16),
                    cam=cam.astype(np.float32), cam_fwd=np.array([fwd_by_frame[f] for f in frames], np.float32), cam_fid=np.array(frames, np.int32), hc=hc)
print(json.dumps(M))
