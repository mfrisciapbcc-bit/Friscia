"""Shared helpers for the stitching / wall experiments.

Conventions
- A *block* is a dict: idx (n,) frame indices, pts (n,h,w,3) float32, conf (n,h,w) float32,
  poses (n,4,4) cam-to-world float64, mask (n,h,w) bool, cols (n,h,w,3) uint8 RGB.
  Everything is in the block's own coordinate frame (OpenCV camera axes: x right, y down, z forward).
- A *transform set* maps block c into the world:  X_world = s[c] * R[c] @ X_block + t[c].
  The world must be canonical: +z up, floor at z = 0, main wall directions along x and y.
"""
import numpy as np, pathlib

def load_chunk(f, step=3):
    """Load one cNNN.npz, keeping every `step`-th pixel in both image directions."""
    z = np.load(f); o = step // 2
    sl = (slice(None), slice(o, None, step), slice(o, None, step))
    cols = z["cols"]
    return dict(idx=z["idx"].astype(int), pts=z["pts"][sl].astype(np.float32), conf=z["conf"][sl].astype(np.float32),
                poses=z["poses"].astype(np.float64), mask=z["mask"][sl].astype(bool),
                cols=(cols[sl] if cols.ndim == 4 else np.full(z["pts"][sl].shape, 128, np.uint8)))

def load_chunks(chunk_dir, step=3):
    """All consecutive chunks present in chunk_dir (stops at the first gap)."""
    out = []
    for i in range(10000):
        f = pathlib.Path(chunk_dir) / f"c{i:03d}.npz"
        if not f.exists(): break
        try: out.append(load_chunk(f, step))
        except Exception: break            # file still being written
    return out

def load_recon_as_block(recon_npz, step=3):
    """A stitched recon.npz (chunked.py layout) as one single block."""
    z = np.load(recon_npz); o = step // 2
    sl = (slice(None), slice(o, None, step), slice(o, None, step))
    n = len(z["poses"])
    return dict(idx=np.arange(n), pts=z["pts"][sl].astype(np.float32), conf=z["conf"][sl].astype(np.float32),
                poses=z["poses"].astype(np.float64), mask=z["mask"][sl].astype(bool), cols=z["cols"][sl])

def apply(s, R, t, X):
    """X (...,3) -> s R X + t."""
    return (s * (X.reshape(-1, 3).astype(np.float64) @ R.T) + t).reshape(X.shape)

def umeyama(X, Y):
    """s, R, t minimising |s R X + t - Y| (rows are points)."""
    X = X.astype(np.float64); Y = Y.astype(np.float64)
    mx, my = X.mean(0), Y.mean(0); Xc, Yc = X - mx, Y - my
    U, S, Vt = np.linalg.svd(Yc.T @ Xc / len(X))
    D = np.eye(3); D[2, 2] = np.sign(np.linalg.det(U @ Vt))
    R = U @ D @ Vt; s = (S * np.diag(D)).sum() / (Xc ** 2).sum(1).mean()
    return s, R, my - s * R @ mx

def grid_normals(pts, mask):
    """Per-pixel unit normals from a point map (h,w,3) by finite differences. Returns (normals, valid)."""
    du = pts[:, 2:] - pts[:, :-2]; dv = pts[2:, :] - pts[:-2, :]
    n = np.cross(du[1:-1], dv[:, 1:-1]); ln = np.linalg.norm(n, axis=-1)
    N = np.zeros_like(pts); ok = np.zeros(pts.shape[:2], bool)
    N[1:-1, 1:-1] = n / np.maximum(ln, 1e-9)[..., None]
    m = mask[1:-1, 1:-1] & mask[1:-1, 2:] & mask[1:-1, :-2] & mask[2:, 1:-1] & mask[:-2, 1:-1] & (ln > 1e-9)
    ok[1:-1, 1:-1] = m
    return N, ok

def canonical_frame(pts, nrm, cams, cam_down):
    """Estimate (Rg, tg) with X_canon = Rg @ X + tg: +z up, floor at z=0, walls along x / y.
    pts (M,3) points, nrm (M,3) their unit normals, cams (N,3) camera centres,
    cam_down (N,3) each camera's image-down axis (pose[:3,1]) in the same frame."""
    up = -cam_down.mean(0); up /= np.linalg.norm(up)
    for _ in range(3):
        h = pts @ up; horiz = np.abs(nrm @ up) > 0.9          # floor / ceiling-like surfaces
        hh = h[horiz]; camh = np.median(cams @ up)
        below = hh[hh < camh - 0.3 * abs(camh - np.percentile(hh, 2))]
        if len(below) < 100: below = hh[hh < np.percentile(hh, 40)]
        hist, edges = np.histogram(below, bins=120); k = np.argmax(hist)
        f0 = 0.5 * (edges[k] + edges[k + 1]); band = 0.06 * abs(camh - f0) + 1e-3
        inl = horiz & (np.abs(h - f0) < band)
        if inl.sum() < 50: break
        P = pts[inl]; c = P.mean(0); _, _, Vt = np.linalg.svd(P[::max(1, len(P) // 20000)] - c, full_matrices=False)
        n = Vt[2]; n = n if n @ up > 0 else -n; up = n / np.linalg.norm(n)
    h = pts @ up; horiz = np.abs(nrm @ up) > 0.9; hh = h[horiz]; camh = np.median(cams @ up)
    below = hh[hh < camh]; hist, edges = np.histogram(below, bins=160); k = np.argmax(hist)
    floor = 0.5 * (edges[k] + edges[k + 1])
    # yaw: dominant direction of near-horizontal normals, modulo 90 degrees
    a = np.cross(up, [1.0, 0, 0]); a = a if np.linalg.norm(a) > 0.1 else np.cross(up, [0, 1.0, 0]); a /= np.linalg.norm(a)
    b = np.cross(up, a)
    wall = np.abs(nrm @ up) < 0.15
    th = np.arctan2(nrm[wall] @ b, nrm[wall] @ a)
    c4 = np.exp(4j * th).mean(); yaw = np.angle(c4) / 4            # circular mean modulo 90 deg
    hist, edges = np.histogram(np.mod(th - yaw + np.pi / 4, np.pi / 2), bins=90, range=(0, np.pi / 2))
    yaw += 0.5 * (edges[np.argmax(hist)] + edges[np.argmax(hist) + 1]) - np.pi / 4   # refine to the histogram peak
    x = np.cos(yaw) * a + np.sin(yaw) * b; y = np.cross(up, x)
    Rg = np.stack([x, y, up]); tg = np.array([0, 0, -floor])
    return Rg, tg

def umeyama_w(X, Y, w):
    """Weighted version: s, R, t minimising sum w |s R X + t - Y|^2."""
    X = X.astype(np.float64); Y = Y.astype(np.float64); w = w.astype(np.float64) / w.sum()
    mx, my = w @ X, w @ Y; Xc, Yc = X - mx, Y - my
    U, S, Vt = np.linalg.svd((Yc * w[:, None]).T @ Xc)
    D = np.eye(3); D[2, 2] = np.sign(np.linalg.det(U @ Vt))
    R = U @ D @ Vt; s = (S * np.diag(D)).sum() / (w @ (Xc ** 2).sum(1))
    return s, R, my - s * R @ mx

def robust_sim3(X, Y, w, iters=4):
    """Weighted Sim(3) with Cauchy re-weighting. Returns s, R, t, weighted-median residual."""
    ww = w.copy()
    for _ in range(iters):
        s, R, t = umeyama_w(X, Y, ww)
        r = np.linalg.norm(apply(s, R, t, X) - Y, axis=1)
        o = np.argsort(r); cw = np.cumsum(w[o]); med = r[o][np.searchsorted(cw, 0.5 * cw[-1])]
        ww = w / (1 + (r / max(1.5 * med, 1e-6)) ** 2)
    return s, R, t, float(med)

def shared_points(A, B, maxdist=6.0, max_per_frame=3000, rng=None):
    """Exact correspondences between two blocks: same pixel of a shared frame. Returns XA, XB, w
    (w = lower of the two confidences minus 1, so only points both chunks trust count)."""
    rng = rng or np.random.default_rng(0); XA, XB, Wt = [], [], []
    for j, fi in enumerate(B["idx"]):
        k = np.where(A["idx"] == fi)[0]
        if not len(k): continue
        k = k[0]; m = A["mask"][k] & B["mask"][j]
        m &= np.linalg.norm(B["pts"][j] - B["poses"][j][:3, 3].astype(np.float32), axis=-1) < maxdist
        w = np.clip(np.minimum(A["conf"][k], B["conf"][j]) - 1, 0, 20)[m]
        xa, xb = A["pts"][k][m], B["pts"][j][m]
        if len(xa) > max_per_frame:
            q = rng.choice(len(xa), max_per_frame, replace=False); xa, xb, w = xa[q], xb[q], w[q]
        XA.append(xa); XB.append(xb); Wt.append(w)
    if not XA: return np.zeros((0, 3)), np.zeros((0, 3)), np.zeros(0)
    return np.concatenate(XA), np.concatenate(XB), np.concatenate(Wt)
