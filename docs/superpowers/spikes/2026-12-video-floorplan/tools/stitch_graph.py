#!/usr/bin/env python
"""Global chunk stitcher: pose graph over Sim(3) with strictly verified loop closures.

usage: stitch.py CHUNK_DIR OUT_TF.npz [--no-loops] [--no-priors] [--no-manhattan] [--no-dense] [--debug DIR]

Every chunk is a node with an unknown similarity transform  X_world = s R X_chunk + t.  Edges:
  * shared-frame links: the same pixel of the same image in two chunks is the same physical point; weighted by the
    confidence BOTH chunks have in it. Where the fit is poor (chunks the model does not trust), the largest set of
    shared frames that agree on one transform is used instead of all of them, and the link gets a large sigma.
  * loop closures / skip links between chunks that share NO frame: SIFT matches between frames with trusted geometry,
    lifted to 3D with each chunk's own point map, RANSAC Sim(3) that favours matches spread over many places, then
    four tests (find_closures): spread (not one fan / radiator / window), share of 3D-consistent matches, gravity,
    and a dense two-way visibility test (neither view may look through the other's surfaces).
  * dense wall links (after a first solve): groups the trusted links left apart are tied together where their walls
    already nearly coincide, by a small planar correction that must pass the same visibility test.
All transforms are solved together by re-weighted least squares (a bad link is down-weighted, a closure the rest of the
graph contradicts is dropped), then refined with weak, robust physical priors: floors are horizontal and on the main
level if already close to it, the phone is carried at a roughly constant height, walls follow two perpendicular
directions (--no-manhattan switches the last one off). The output is canonical: +z up, floor z = 0, walls along x / y.
Extra arrays in OUT_TF.npz: owner (chunk that supplies each frame), group (chunks tied together by trusted evidence;
the placement BETWEEN groups is only a guess), closures, dense_links, junk.
"""
import os, sys, time, pathlib, argparse, warnings
for _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"): os.environ.setdefault(_v, "2")
import numpy as np, cv2
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation
cv2.setNumThreads(2)
T0 = time.time()
def log(*a): print(f"[{time.time() - T0:6.1f}s]", *a, flush=True)
def warn(*a): print(f"[{time.time() - T0:6.1f}s] WARNING:", *a, flush=True)

TRUST = 1.5          # confidence above which a point counts as trusted
MAXD = 6.0           # ignore points further than this from their camera (chunk units, roughly metres)

# ----------------------------------------------------------------------------- small geometry helpers
def apply(s, R, t, X):
    return (s * (X.reshape(-1, 3).astype(np.float64) @ R.T) + t).reshape(X.shape)

def compose(A, B):
    """A o B for (s, R, t) triples: x -> A(B(x))."""
    return A[0] * B[0], A[1] @ B[1], A[0] * A[1] @ B[2] + A[2]

def invert(A):
    s, R, t = A
    return 1.0 / s, R.T, -(R.T @ t) / s

def umeyama_w(X, Y, w):
    X = X.astype(np.float64); Y = Y.astype(np.float64); w = w.astype(np.float64) / w.sum()
    mx, my = w @ X, w @ Y; Xc, Yc = X - mx, Y - my
    U, S, Vt = np.linalg.svd((Yc * w[:, None]).T @ Xc)
    D = np.eye(3); D[2, 2] = np.sign(np.linalg.det(U @ Vt))
    R = U @ D @ Vt; s = (S * np.diag(D)).sum() / max(w @ (Xc ** 2).sum(1), 1e-12)
    return s, R, my - s * R @ mx

def robust_sim3(X, Y, w, iters=5):
    """Weighted Sim(3) (X -> Y) with Cauchy re-weighting. Returns s, R, t, weighted-median residual."""
    ww = w.copy(); med = 0.0
    for _ in range(iters):
        s, R, t = umeyama_w(X, Y, ww)
        r = np.linalg.norm(apply(s, R, t, X) - Y, axis=1)
        o = np.argsort(r); cw = np.cumsum(w[o]); med = r[o][min(np.searchsorted(cw, 0.5 * cw[-1]), len(r) - 1)]
        ww = w / (1 + (r / max(1.5 * med, 1e-6)) ** 2)
    return s, R, t, float(med)

def grid_normals(pts, mask):
    du = pts[:, 2:] - pts[:, :-2]; dv = pts[2:, :] - pts[:-2, :]
    n = np.cross(du[1:-1], dv[:, 1:-1]); ln = np.linalg.norm(n, axis=-1)
    N = np.zeros_like(pts); ok = np.zeros(pts.shape[:2], bool)
    N[1:-1, 1:-1] = n / np.maximum(ln, 1e-9)[..., None]
    m = mask[1:-1, 1:-1] & mask[1:-1, 2:] & mask[1:-1, :-2] & mask[2:, 1:-1] & mask[:-2, 1:-1] & (ln > 1e-9)
    ok[1:-1, 1:-1] = m
    return N, ok

def canonical_frame(pts, nrm, cams, cam_down):
    """(Rg, tg) with X_canon = Rg X + tg: +z up, dominant floor at z=0, walls along x / y  (same as tools/common.py)."""
    up = -cam_down.mean(0); up /= np.linalg.norm(up)
    for _ in range(3):
        h = pts @ up; horiz = np.abs(nrm @ up) > 0.9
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
    a = np.cross(up, [1.0, 0, 0]); a = a if np.linalg.norm(a) > 0.1 else np.cross(up, [0, 1.0, 0]); a /= np.linalg.norm(a)
    b = np.cross(up, a)
    wall = np.abs(nrm @ up) < 0.15
    th = np.arctan2(nrm[wall] @ b, nrm[wall] @ a)
    c4 = np.exp(4j * th).mean(); yaw = np.angle(c4) / 4
    hist, edges = np.histogram(np.mod(th - yaw + np.pi / 4, np.pi / 2), bins=90, range=(0, np.pi / 2))
    yaw += 0.5 * (edges[np.argmax(hist)] + edges[np.argmax(hist) + 1]) - np.pi / 4
    x = np.cos(yaw) * a + np.sin(yaw) * b; y = np.cross(up, x)
    return np.stack([x, y, up]), np.array([0, 0, -floor])

# ----------------------------------------------------------------------------- loading
def load_all(chunk_dir, step=3):
    """Consecutive chunks (stops at the first gap or unreadable file). Each chunk keeps a reduced grid for
    geometry plus the full-resolution point map / confidence / grey image for keypoint look-ups."""
    out = []; o = step // 2
    sl = (slice(None), slice(o, None, step), slice(o, None, step))
    for i in range(10000):
        f = pathlib.Path(chunk_dir) / f"c{i:03d}.npz"
        if not f.exists(): break
        try:
            z = np.load(f); idx = z["idx"].astype(int); pts = z["pts"]; conf = z["conf"]; mask = z["mask"].astype(bool)
            poses = z["poses"].astype(np.float64); cols = z["cols"] if "cols" in z.files else None
        except Exception as e:
            warn(f"{f.name} unreadable ({type(e).__name__}); using the chunks before it"); break
        fin = np.isfinite(pts).all(-1) & np.isfinite(conf); mask = mask & fin
        if not fin.all(): pts = np.where(fin[..., None], pts, 0).astype(np.float16); conf = np.where(fin, conf, 1).astype(np.float16)
        gray = None
        if cols is not None and cols.ndim == 4:
            gray = np.stack([cv2.cvtColor(c, cv2.COLOR_RGB2GRAY) for c in cols])
        b = dict(idx=idx, pts=pts[sl].astype(np.float32), conf=conf[sl].astype(np.float32), poses=poses, mask=mask[sl],
                 fpts=pts, fconf=conf, fmask=mask, gray=gray, step=step, off=o)
        b["dist"] = np.linalg.norm(b["pts"] - poses[:, None, None, :3, 3].astype(np.float32), axis=-1)
        b["fmed"] = np.array([float(np.median(b["conf"][j][b["mask"][j]])) if b["mask"][j].any() else 1.0 for j in range(len(idx))])
        b["trusted"] = b["mask"] & (b["conf"] > TRUST) & (b["dist"] < MAXD)
        out.append(b)
    return out

# ----------------------------------------------------------------------------- per-chunk structure (floor, walls)
def chunk_structure(b, weak=False):
    """Floor plane, camera height and dominant wall direction of one chunk, from its trusted points only
    (weak=True: from all its points, for chunks the model does not trust; the result is then used with wide tolerances).
    Returns dict(up, f0, nfloor, camh, wall (unit horizontal dir or None), ntrust, weak)."""
    P, N, = [], []
    for j in range(len(b["idx"])):
        n, ok = grid_normals(b["pts"][j], b["mask"][j]); ok &= (b["mask"][j] & (b["dist"][j] < MAXD)) if weak else b["trusted"][j]
        k = np.flatnonzero(ok.ravel())[::3]; P.append(b["pts"][j].reshape(-1, 3)[k]); N.append(n.reshape(-1, 3)[k])
    P = np.concatenate(P).astype(np.float64); N = np.concatenate(N).astype(np.float64)
    cams = b["poses"][:, :3, 3]; up = -b["poses"][:, :3, 1].mean(0); up /= np.linalg.norm(up)
    st = dict(up=up, f0=None, nfloor=0, camh=None, wall=None, ntrust=len(P), up_from_floor=False, weak=weak)
    if len(P) < 500: return st
    ok_floor = False
    for _ in range(3):
        h = P @ up; horiz = np.abs(N @ up) > 0.9; camh = np.median(cams @ up)
        hh = h[horiz & (h < camh)]
        if len(hh) < 150: ok_floor = False; break
        hist, edges = np.histogram(hh, bins=80); k = np.argmax(hist); f0 = 0.5 * (edges[k] + edges[k + 1])
        band = 0.06 * abs(camh - f0) + 1e-3; inl = horiz & (np.abs(h - f0) < band)
        if inl.sum() < 150: ok_floor = False; break
        Q = P[inl]; c = Q.mean(0); _, sv, Vt = np.linalg.svd(Q[::max(1, len(Q) // 8000)] - c, full_matrices=False)
        n = Vt[2]; n = n if n @ up > 0 else -n
        if np.degrees(np.arccos(np.clip(n @ up, -1, 1))) > 25: ok_floor = False; break      # not a floor (stairs / slanted)
        up = n; ok_floor = True; f0 = float(c @ up); nfl = int(inl.sum())
    if ok_floor:
        camh = float(np.median(cams @ up) - f0)
        if camh > 0.2:
            st.update(up=up, f0=f0, nfloor=nfl, camh=camh, up_from_floor=True)
    up = st["up"]
    a = np.cross(up, [1.0, 0, 0]); a = a if np.linalg.norm(a) > 0.1 else np.cross(up, [0, 1.0, 0]); a /= np.linalg.norm(a); bb = np.cross(up, a)
    wall = np.abs(N @ up) < 0.15
    if wall.sum() > 400:
        th = np.arctan2(N[wall] @ bb, N[wall] @ a); c4 = np.exp(4j * th).mean()
        if abs(c4) > 0.45:                          # clearly two perpendicular wall directions
            yaw = np.angle(c4) / 4
            hist, edges = np.histogram(np.mod(th - yaw + np.pi / 4, np.pi / 2), bins=90, range=(0, np.pi / 2))
            yaw += 0.5 * (edges[np.argmax(hist)] + edges[np.argmax(hist) + 1]) - np.pi / 4
            st["wall"] = np.cos(yaw) * a + np.sin(yaw) * bb; st["wall_strength"] = float(abs(c4))
    return st

# ----------------------------------------------------------------------------- links from shared frames
def sigma_points(X, w):
    """7 points (mean and +-1 sigma along the principal axes) that summarise a weighted point set."""
    w = w / w.sum(); m = w @ X; Xc = X - m; C = (Xc * w[:, None]).T @ Xc
    ev, V = np.linalg.eigh(C); sd = np.sqrt(np.maximum(ev, 1e-12))
    return np.concatenate([[m], m + (V * sd).T, m - (V * sd).T])

def shared_link(A, B, rng, max_per_frame=2500):
    """Relative Sim(3) mapping chunk B coordinates to chunk A coordinates from the pixels of shared frames."""
    XA, XB, Wt, DA, FR = [], [], [], [], []; nsh = 0
    for j, fi in enumerate(B["idx"]):
        k = np.where(A["idx"] == fi)[0]
        if not len(k): continue
        k = k[0]; nsh += 1
        m = A["mask"][k] & B["mask"][j] & (B["dist"][j] < MAXD) & (A["dist"][k] < MAXD)
        if m.sum() < 50: m = A["mask"][k] & B["mask"][j]
        w = np.clip(np.minimum(A["conf"][k], B["conf"][j]) - 1, 0, 20)[m]
        xa, xb, da = A["pts"][k][m], B["pts"][j][m], A["dist"][k][m]
        if len(xa) > max_per_frame:
            q = rng.choice(len(xa), max_per_frame, replace=False); xa, xb, w, da = xa[q], xb[q], w[q], da[q]
        XA.append(xa); XB.append(xb); Wt.append(w); DA.append(da); FR.append(np.full(len(xa), fi))
    if not XA or sum(len(x) for x in XA) < 100: return None
    XA = np.concatenate(XA).astype(np.float64); XB = np.concatenate(XB).astype(np.float64); Wt = np.concatenate(Wt).astype(np.float64); DA = np.concatenate(DA); FR = np.concatenate(FR)
    trust = float(Wt.mean())                         # mean of min(confA, confB) - 1: ~0 when either chunk has no idea
    w = Wt + 1e-3 if Wt.sum() > 1e-2 * len(Wt) else np.ones_like(Wt)
    s, R, t, med = robust_sim3(XB, XA, w)
    if not np.isfinite(s) or s <= 0: return None
    dep = float(np.median(DA)) + 1e-9; pct = med / dep; used = nsh
    if pct > 0.03 and nsh >= 3:
        # In chunks the model does not trust, each frame's own point map is usually fine but the frames are not
        # registered to each other, so no single transform fits all shared frames. Fit each shared frame on its own
        # and keep the largest set of frames that agree with one of these fits.
        fr = np.unique(FR); fits = []
        for f in fr:
            m = FR == f
            fits.append(robust_sim3(XB[m], XA[m], np.ones(int(m.sum())), iters=3) if m.sum() >= 50 else None)
        best = None; errs = []
        for i, fit in enumerate(fits):
            if fit is None or not np.isfinite(fit[0]) or fit[0] <= 0: continue
            errs.append(np.array([np.median(np.linalg.norm(apply(*fit[:3], XB[FR == f][::5]) - XA[FR == f][::5], axis=1)) / dep for f in fr]))
        for thr, need in ((0.08, 2),):                    # (a looser 15 % fallback was tried and made the groups collide more)
            for err in errs:
                agree = err < thr
                if agree.sum() >= need and (best is None or (agree.sum(), -err[agree].mean()) > (best[0].sum(), -best[1])): best = (agree, float(err[agree].mean()))
            if best is not None: break
        if best is not None and best[0].sum() < len(fr):
            m = np.isin(FR, fr[best[0]]); s2, R2, t2, med2 = robust_sim3(XB[m], XA[m], w[m])
            if np.isfinite(s2) and s2 > 0 and med2 / dep < 0.7 * pct:
                s, R, t, med, pct, used = s2, R2, t2, med2, med2 / dep, int(best[0].sum())
                XA, XB, w, Wt = XA[m], XB[m], w[m], Wt[m]
    r = np.linalg.norm(apply(s, R, t, XB) - XA, axis=1); inl = r < 3 * med + 1e-9
    V = sigma_points(XB[inl], w[inl])
    # sigma: the measured disagreement (floor 1 %), inflated when the model itself does not trust the shared pixels
    infl = 1.0 if trust > 1.0 else (2.0 if trust > 0.15 else 4.0)
    return dict(M=(s, R, t), V=V, dep=dep, pct=pct, trust=trust, sigma=float(np.clip(pct, 0.01, 0.6) * infl * (nsh / used) ** 0.5), nshared=nsh, used=used, kind="shared")

def continuity_link(A, B):
    """Last resort when two consecutive chunks cannot be linked: assume the camera did not move between the
    last frame of A and the first frame of B (same pose, same scale)."""
    PA = A["poses"][-1]; PB = B["poses"][0]
    R = PA[:3, :3] @ PB[:3, :3].T; t = PA[:3, 3] - R @ PB[:3, 3]
    V = sigma_points(B["poses"][:, :3, 3] + np.random.default_rng(0).normal(0, 1.0, (len(B["poses"]), 3)), np.ones(len(B["poses"])))
    return dict(M=(1.0, R, t), V=V, dep=2.0, pct=1.0, trust=0.0, sigma=2.0, nshared=0, kind="continuity")

# ----------------------------------------------------------------------------- loop closures
class Features:
    """Lazy RootSIFT features per frame (computed on the image stored in the chunk, 2x upsampled)."""
    def __init__(self, chunks, nfeat=450):
        self.src = {}; self.cache = {}; self.nfeat = nfeat
        for c, b in enumerate(chunks):
            if b["gray"] is None: continue
            for j, fi in enumerate(b["idx"]): self.src.setdefault(int(fi), (c, j))
        self.chunks = chunks; self.sift = cv2.SIFT_create(nfeatures=nfeat, contrastThreshold=0.02)
    def get(self, fi):
        if fi not in self.cache:
            c, j = self.src[fi]; g = cv2.resize(self.chunks[c]["gray"][j], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
            kp, de = self.sift.detectAndCompute(g, None)
            if de is None or len(kp) < 8: self.cache[fi] = (np.zeros((0, 2), np.float32), np.zeros((0, 128), np.float32))
            else:
                de = de[:self.nfeat]; kp = kp[:self.nfeat]
                de = np.sqrt(de / (de.sum(1, keepdims=True) + 1e-9)).astype(np.float32)
                self.cache[fi] = (np.array([k.pt for k in kp], np.float32) / 2, de)
        return self.cache[fi]

def match_pair(fa, fb, ratio=0.8):
    """Mutual nearest neighbours passing the ratio test. Returns index pairs (k,2)."""
    da, db = fa[1], fb[1]
    if len(da) < 8 or len(db) < 8: return np.zeros((0, 2), int)
    S = da @ db.T; i1 = S.argmax(1); r = np.arange(len(da)); best = S[r, i1].copy()
    S2 = S.copy(); S2[r, i1] = -1; sec = S2.max(1)
    ok = (2 - 2 * best) < ratio ** 2 * (2 - 2 * sec); ok &= S.argmax(0)[i1] == r
    return np.stack([r[ok], i1[ok]], 1)

def ransac_sim3(X, Y, dX, dY, rng, iters=1500, tau=0.04):
    """Sim(3) X -> Y by 3-point RANSAC; a pair is an inlier when the error is below tau * its viewing distance
    (checked in both chunks' units). Returns (s, R, t), inlier mask."""
    n = len(X)
    if n < 4: return None, np.zeros(n, bool)
    idx = np.stack([rng.permutation(n)[:3] for _ in range(iters)]) if n < 40 else rng.integers(0, n, (iters, 3))
    A, B = X[idx], Y[idx]; mA, mB = A.mean(1, keepdims=True), B.mean(1, keepdims=True); Ac, Bc = A - mA, B - mB
    H = np.einsum("nki,nkj->nij", Bc, Ac) / 3
    U, S, Vt = np.linalg.svd(H); d = np.sign(np.linalg.det(U @ Vt)); D = np.stack([np.ones_like(d), np.ones_like(d), d], 1)
    R = np.einsum("nij,nj,njk->nik", U, D, Vt); var = (Ac ** 2).sum((1, 2)) / 3
    s = (S * D).sum(1) / np.maximum(var, 1e-12); t = mB[:, 0] - s[:, None] * np.einsum("nij,nj->ni", R, mA[:, 0])
    good = np.isfinite(s) & (s > 0.4) & (s < 2.5) & (var > 1e-6)
    pred = s[:, None, None] * np.einsum("nij,mj->nmi", R, X) + t[:, None, :]
    err = np.linalg.norm(pred - Y[None], axis=-1)
    inl = (err < tau * dY[None]) & (err < tau * dX[None] * s[:, None]) & good[:, None]
    # score = number of distinct places (voxels of 15 % of the viewing distance) that hold inliers, then inlier count:
    # a hypothesis fitted to one repeated object (a ceiling fan, a radiator) must not beat one that explains the room
    vox = np.floor(Y / (0.15 * np.median(dY))).astype(np.int64); _, vid = np.unique(vox, axis=0, return_inverse=True); vid = vid.ravel()
    onehot = np.zeros((n, vid.max() + 1), np.float32); onehot[np.arange(n), vid] = 1
    places = ((inl.astype(np.float32) @ onehot) > 0).sum(1)
    k = int(np.argmax(places + inl.sum(1) / (n + 1.0))); m = inl[k]
    if m.sum() < 4: return None, m
    T = (s[k], R[k], t[k])
    for _ in range(4):
        T = umeyama_w(X[m], Y[m], np.ones(int(m.sum())))
        e = np.linalg.norm(apply(*T, X) - Y, axis=1); m2 = (e < tau * dY) & (e < tau * dX * T[0])
        if m2.sum() < 4 or (m2 == m).all(): break
        m = m2
    return T, m

_INTR = {}
def frame_cam(b, c, j):
    """(fx, cx, fy, cy, depth map) of frame j of chunk b, in reduced-grid pixel units, fitted from its own point map."""
    key = (c, j)
    if key not in _INTR:
        P = b["poses"][j]; Xc = (b["pts"][j].astype(np.float64) - P[:3, 3]) @ P[:3, :3]; z = Xc[..., 2]
        m = b["mask"][j] & (z > 1e-3); h, w = z.shape; uu, vv = np.meshgrid(np.arange(w), np.arange(h))
        if m.sum() < 100: _INTR[key] = None
        else:
            fx, cx = np.polyfit((Xc[..., 0] / np.where(m, z, 1))[m], uu[m], 1); fy, cy = np.polyfit((Xc[..., 1] / np.where(m, z, 1))[m], vv[m], 1)
            _INTR[key] = (fx, cx, fy, cy, z)
    return _INTR[key]

def see_through(b, c, j, X, tol=0.10):
    """Project points X (already in chunk b's coordinates) into frame j of b and compare with what that frame saw.
    Returns counts (agree, violate): agree = lands on the observed surface, violate = floats in front of it
    (the frame looked straight through it, which cannot happen if the transform is right)."""
    cam = frame_cam(b, c, j)
    if cam is None: return 0, 0
    fx, cx, fy, cy, depth = cam; P = b["poses"][j]; Xc = (X - P[:3, 3]) @ P[:3, :3]; z = Xc[:, 2]; ok = z > 0.05
    u = np.round(fx * Xc[:, 0] / np.where(ok, z, 1) + cx).astype(int); v = np.round(fy * Xc[:, 1] / np.where(ok, z, 1) + cy).astype(int)
    h, w = depth.shape; ok &= (u >= 0) & (u < w) & (v >= 0) & (v < h)
    u, v, z = u[ok], v[ok], z[ok]; D = depth[v, u]; val = b["trusted"][j][v, u]
    agree = val & (np.abs(z - D) < tol * D); viol = val & (z < (1 - 1.5 * tol) * D)
    return int(agree.sum()), int(viol.sum())

def dense_check(chunks, a, b, M, fa, fb, rng, nmax=5000):
    """Dense two-way visibility test of a candidate transform M (b -> a) using the given frame positions."""
    A, B = chunks[a], chunks[b]; out = []
    for (S, s_, fs, D, d_, fd, T) in ((B, b, fb, A, a, fa, M), (A, a, fa, B, b, fb, invert(M))):
        P = np.concatenate([S["pts"][j][S["trusted"][j]] for j in fs]) if fs else np.zeros((0, 3))
        if len(P) > nmax: P = P[rng.choice(len(P), nmax, replace=False)]
        if len(P) < 50: out.append((0, 0, len(P))); continue
        X = apply(*T, P.astype(np.float64)); ag = vi = 0
        for j in fd:
            g, v = see_through(D, d_, j, X); ag += g; vi += v
        out.append((ag, vi, len(P)))
    return out

def find_closures(chunks, struct, rng, debug=None):
    """Loop closures and skip links between chunks that share no frame. Returns list of edge dicts."""
    C = len(chunks)
    if any(b["gray"] is None for b in chunks):
        warn("chunks carry no images: loop closures skipped"); return [], []
    frames_of = [set(b["idx"].tolist()) for b in chunks]
    share = lambda a, b: a == b or bool(frames_of[a] & frames_of[b])
    # which chunks can give trusted 3D for a frame (best two)
    by_frame = {}
    for c, b in enumerate(chunks):
        tf = b["trusted"].reshape(len(b["idx"]), -1).mean(1)
        for j, fi in enumerate(b["idx"]):
            if tf[j] > 0.15: by_frame.setdefault(int(fi), []).append((float(b["fmed"][j]), c, j))
    for fi in by_frame: by_frame[fi] = sorted(by_frame[fi], reverse=True)[:2]
    usable = sorted(by_frame)
    if len(usable) < 4: return [], []
    kstep = max(2, int(np.ceil(len(usable) / 90)))          # at most ~90 keyframes keeps the search under a minute on long videos
    keys = usable[::kstep]
    feats = Features(chunks)
    for f in keys: feats.get(f)
    log(f"loop search: {len(usable)} frames with trusted geometry, {len(keys)} keyframes, SIFT done")
    # --- stage 1: keyframe x keyframe matching (padded descriptor bank, one matrix product per query frame)
    K = feats.nfeat; bank = np.zeros((len(keys), K, 128), np.float32); cnt = np.zeros(len(keys), int)
    for q, f in enumerate(keys): d = feats.get(f)[1]; bank[q, :len(d)] = d; cnt[q] = len(d)
    flat = bank.reshape(-1, 128); kchunks = [set(c for _, c, _ in by_frame[f]) for f in keys]
    hits = {}
    for q, f in enumerate(keys):
        if cnt[q] < 8: continue
        cand = [r for r in range(q + 1, len(keys)) if cnt[r] >= 8 and not any(share(a, b) for a in kchunks[q] for b in kchunks[r])]
        if not cand: continue
        S = (bank[q, :cnt[q]] @ flat.T).reshape(cnt[q], len(keys), K)[:, cand]          # (nq, ncand, K)
        i1 = S.argmax(2); best = np.take_along_axis(S, i1[..., None], 2)[..., 0]
        np.put_along_axis(S, i1[..., None], -1, 2); sec = S.max(2); np.put_along_axis(S, i1[..., None], best[..., None], 2)
        ok = (2 - 2 * best) < 0.8 ** 2 * (2 - 2 * sec)
        back = S.argmax(0)                                                              # (ncand, K) best query for each db feature
        rr = np.arange(cnt[q])[:, None]; ok &= back[np.arange(len(cand))[None, :], i1] == rr
        for ci in np.flatnonzero(ok.sum(0) >= 8):
            qi = np.flatnonzero(ok[:, ci]); hits[(f, keys[cand[ci]])] = np.stack([qi, i1[qi, ci]], 1)
    log(f"loop search: {len(hits)} keyframe pairs with >= 8 raw matches")
    # --- stage 2: densify around hits (neighbouring frames), 2D epipolar check
    pairs = {}
    todo = set()
    for (x, y) in hits:
        todo.add((x, y))
        if len(hits[(x, y)]) < 14: continue
        for dx in sorted({-1, 0, 1, -(kstep // 2), kstep // 2}):
            for dy in sorted({-1, 0, 1, -(kstep // 2), kstep // 2}):
                if x + dx in by_frame and y + dy in by_frame: todo.add((x + dx, y + dy))
    for (x, y) in sorted(todo):
        if any(share(a, b) for _, a, _ in by_frame[x] for _, b, _ in by_frame[y]): continue
        fa, fb = feats.get(x), feats.get(y)
        m = hits[(x, y)] if (x, y) in hits else match_pair(fa, fb)
        if len(m) < 8: continue
        _, inl = cv2.findFundamentalMat(fa[0][m[:, 0]], fb[0][m[:, 1]], cv2.FM_RANSAC, 2.0, 0.999)
        if inl is None or inl.sum() < 8: continue
        pairs[(x, y)] = m[inl.ravel() > 0]
    log(f"loop search: {len(pairs)} frame pairs pass the 2D check")
    # --- stage 3: pool 3D-3D matches per chunk pair
    pool = {}
    def lift(b, j, uv):
        u = np.clip(np.round(uv[:, 0]).astype(int), 0, b["fpts"].shape[2] - 1); v = np.clip(np.round(uv[:, 1]).astype(int), 0, b["fpts"].shape[1] - 1)
        X = b["fpts"][j][v, u].astype(np.float64); d = np.linalg.norm(X - b["poses"][j][:3, 3], axis=1)
        ok = b["fmask"][j][v, u] & (b["fconf"][j][v, u].astype(np.float32) > TRUST) & (d < MAXD)
        return X, d, ok
    for (x, y), m in pairs.items():
        fa, fb = feats.get(x), feats.get(y)
        for _, a, ja in by_frame[x]:
            for _, b, jb in by_frame[y]:
                if share(a, b): continue
                Xa, da, oa = lift(chunks[a], ja, fa[0][m[:, 0]]); Xb, db, ob = lift(chunks[b], jb, fb[0][m[:, 1]]); ok = oa & ob
                if ok.sum() < 3: continue
                pool.setdefault((a, b), []).append(dict(Xa=Xa[ok], Xb=Xb[ok], da=da[ok], db=db[ok], ja=np.full(ok.sum(), ja), jb=np.full(ok.sum(), jb),
                                                        ua=fa[0][m[:, 0]][ok], ub=fb[0][m[:, 1]][ok], x=np.full(ok.sum(), x), y=np.full(ok.sum(), y)))
    edges, report = [], []
    for (a, b), L in sorted(pool.items()):
        P = {k: np.concatenate([l[k] for l in L]) for k in L[0]}; n = len(P["Xa"])
        if n < 12: continue
        M, inl = ransac_sim3(P["Xb"], P["Xa"], P["db"], P["da"], rng)
        rep = dict(a=a, b=b, n=n, inl=int(inl.sum()), ok=False, why="")
        report.append(rep)
        if M is None or inl.sum() < 15: rep["why"] = "too few 3D-consistent matches"; continue
        if debug: _draw_closure(debug, chunks, feats, a, b, P, inl, rep)
        Xa, Xb = P["Xa"][inl], P["Xb"][inl]; dep = float(np.median(P["da"][inl]))
        # (1) the matches must come from several distinct places, not one repeated object (radiator, fan, door)
        vox = np.unique(np.floor(Xa / (0.15 * dep)).astype(int), axis=0); rep["places"] = len(vox)
        sd = np.sqrt(np.maximum(np.linalg.eigvalsh(np.cov(Xa.T)), 0)); rep["spread"] = round(float(sd[1] / dep), 3)
        rep["frac"] = round(float(inl.mean()), 2)
        if len(vox) < 8 or sd[1] < 0.15 * dep: rep["why"] = "matches not spread out (one object?)"; continue
        if inl.mean() < 0.2: rep["why"] = "only a small share of the matches is 3D-consistent"; continue
        # (2) plausible relative scale
        rep["scale"] = round(float(M[0]), 3)
        # (3) gravity: the transform must map chunk b's up direction onto chunk a's
        ang = float(np.degrees(np.arccos(np.clip((M[1] @ struct[b]["up"]) @ struct[a]["up"], -1, 1)))); rep["tilt"] = round(ang, 1)
        lim = 8.0 if all(struct[q]["up_from_floor"] and not struct[q]["weak"] for q in (a, b)) else 20.0
        if ang > lim: rep["why"] = f"up directions disagree by {ang:.0f} deg"; continue
        # (4) dense two-way visibility test on the frames that carry the matches
        ja, ca = np.unique(P["ja"][inl], return_counts=True); jb, cb = np.unique(P["jb"][inl], return_counts=True)
        fa_ = [int(j) for j in ja[np.argsort(-ca)][:3]]; fb_ = [int(j) for j in jb[np.argsort(-cb)][:3]]
        dc = dense_check(chunks, a, b, M, fa_, fb_, rng)
        ratios = [ag / max(ag + vi, 1) for ag, vi, _ in dc]; rep["dense"] = [(ag, vi) for ag, vi, _ in dc]; rep["dense_ratio"] = round(min(ratios), 3)
        if min(ag for ag, _, _ in dc) < 500: rep["why"] = "too little dense overlap"; continue
        if min(ratios) < 0.88: rep["why"] = "dense check: one view looks through the other's surfaces"; continue
        r = np.linalg.norm(apply(*M, Xb) - Xa, axis=1); pct = float(np.median(r)) / dep
        rep.update(ok=True, why="accepted", pct=round(pct, 4), frames=sorted(set(zip(P["x"][inl].tolist(), P["y"][inl].tolist()))))
        edges.append(dict(a=a, b=b, M=M, V=sigma_points(Xb, np.ones(len(Xb))), dep=dep, pct=pct, trust=5.0,
                          sigma=float(np.clip(1.5 * pct, 0.02, 0.2)), nshared=0, kind="closure", rep=rep))
    return edges, report

def _draw_closure(debug, chunks, feats, a, b, P, inl, rep):
    xs, cnt = np.unique(np.stack([P["x"][inl], P["y"][inl]], 1), axis=0, return_counts=True)
    x, y = xs[np.argmax(cnt)]; sel = inl & (P["x"] == x) & (P["y"] == y)
    A = cv2.cvtColor(chunks[feats.src[int(x)][0]]["gray"][feats.src[int(x)][1]], cv2.COLOR_GRAY2BGR); B = cv2.cvtColor(chunks[feats.src[int(y)][0]]["gray"][feats.src[int(y)][1]], cv2.COLOR_GRAY2BGR)
    im = np.hstack([A, B]); w = A.shape[1]; rg = np.random.default_rng(1)
    for p, q in zip(P["ua"][sel], P["ub"][sel]):
        col = tuple(int(v) for v in rg.integers(0, 255, 3)); cv2.line(im, (int(p[0]), int(p[1])), (int(q[0]) + w, int(q[1])), col, 1, cv2.LINE_AA)
    cv2.putText(im, f"c{a} f{x} - c{b} f{y}  inl {rep['inl']}", (5, 15), 0, 0.45, (0, 255, 255), 1)
    pathlib.Path(debug).mkdir(parents=True, exist_ok=True); cv2.imwrite(f"{debug}/closure_c{a:03d}_c{b:03d}.jpg", im)

# ----------------------------------------------------------------------------- global solve
def spanning_init(C, edges, root):
    """Initial transforms by walking the most reliable edges first (Prim's algorithm from the root)."""
    T = [None] * C; T[root] = (1.0, np.eye(3), np.zeros(3)); used = []
    adj = {}
    for k, e in enumerate(edges): adj.setdefault(e["a"], []).append(k); adj.setdefault(e["b"], []).append(k)
    while True:
        best = None
        for k, e in enumerate(edges):
            if (T[e["a"]] is None) != (T[e["b"]] is None) and (best is None or e["sigma"] < edges[best]["sigma"]): best = k
        if best is None: break
        e = edges[best]; used.append(best)
        if T[e["a"]] is not None: T[e["b"]] = compose(T[e["a"]], e["M"])
        else: T[e["a"]] = compose(T[e["b"]], invert(e["M"]))
    return T, used

def solve_graph(C, edges, T, root, priors=None, iters=6, anchor_w=None):
    """Re-weighted least squares over all chunk transforms. Edge residual: the 7 summary points of the link, mapped
    b -> world -> a, against where the link's own measurement puts them, in units of (sigma * viewing distance).
    Being expressed in chunk a's own units it has no bias towards shrinking the world."""
    E = len(edges); ea = np.array([e["a"] for e in edges]); eb = np.array([e["b"] for e in edges])
    V = np.stack([e["V"] for e in edges]); Y = np.stack([apply(*e["M"], e["V"]) for e in edges])
    wn = np.array([1.0 / (e["sigma"] * e["dep"]) for e in edges])
    s0 = np.array([t[0] for t in T]); R0 = np.stack([t[1] for t in T]); t0 = np.stack([t[2] for t in T])
    tscale = float(np.median([e["dep"] * s0[e["a"]] for e in edges])) if E else 1.0
    def unpack(x):
        x = x.reshape(C, 7); s = s0 * np.exp(x[:, 0]); R = R0 @ Rotation.from_rotvec(x[:, 1:4]).as_matrix(); t = t0 + tscale * x[:, 4:7]
        return s, R, t
    def edge_res(s, R, t):
        Xw = s[eb, None, None] * np.einsum("eij,ekj->eki", R[eb], V) + t[eb, None, :]
        Xa = np.einsum("eji,ekj->eki", R[ea], Xw - t[ea, None, :]) / s[ea, None, None]
        return (Xa - Y) * wn[:, None, None]
    def prior_res(s, R, t):
        if not priors: return np.zeros(0)
        out = []
        for p in priors:
            c = p["c"]
            if p["type"] == "up": out.append(((R[c] @ p["n"])[:2]) / p["sig"])
            elif p["type"] == "floor": out.append([((s[c] * R[c] @ p["p"] + t[c])[2] - p["z"]) / p["sig"]])
            elif p["type"] == "height": out.append([np.log(s[c] * p["h"] / p["H"]) / p["sig"]])
            elif p["type"] == "yaw":
                d = R[c] @ p["d"]; th = np.arctan2(d[1], d[0]); out.append([np.sin(4 * th) / 4 / p["sig"]])
        return np.concatenate([np.atleast_1d(o) for o in out])
    ew = np.ones(E); aw = np.full(7, 1e3) if anchor_w is None else np.asarray(anchor_w, float)
    psize = [2 if p["type"] == "up" else 1 for p in (priors or [])]; pw = np.ones(int(np.sum(psize)))
    def fun(x):
        s, R, t = unpack(x); r = edge_res(s, R, t) * np.sqrt(ew)[:, None, None]
        anchor = x.reshape(C, 7)[root] * aw
        return np.concatenate([r.ravel(), prior_res(s, R, t) * np.sqrt(pw), anchor])
    x = np.zeros(C * 7)
    for it in range(iters):
        sol = least_squares(fun, x, method="trf", x_scale=1.0, max_nfev=60, xtol=1e-9, ftol=1e-9)
        x = sol.x; s, R, t = unpack(x)
        e2 = (edge_res(s, R, t) ** 2).sum((1, 2)) / 21.0          # mean squared normalised residual per edge
        new = 1.0 / (1.0 + e2 / 4.0)                              # Cauchy weights, knee at 2 sigma
        if priors: pw = 1.0 / (1.0 + prior_res(s, R, t) ** 2 / 9.0)   # priors are robust too (knee at 3 sigma): trusted links can overrule them
        if np.abs(new - ew).max() < 0.02 and it > 0: ew = new; break
        ew = new
    s, R, t = unpack(x); e2 = (edge_res(s, R, t) ** 2).sum((1, 2)) / 21.0
    return [(s[c], R[c], t[c]) for c in range(C)], np.sqrt(e2), ew

def to_world_cloud(chunks, T, sub=5):
    P, Nn, cams, down = [], [], [], []
    for c, b in enumerate(chunks):
        s, R, t = T[c]
        for j in range(len(b["idx"])):
            n, ok = grid_normals(b["pts"][j], b["mask"][j]); ok &= b["trusted"][j]
            k = np.flatnonzero(ok.ravel())[::sub]
            P.append(apply(s, R, t, b["pts"][j].reshape(-1, 3)[k])); Nn.append(n.reshape(-1, 3)[k] @ R.T)
            cams.append(apply(s, R, t, b["poses"][j][:3, 3])); down.append(R @ b["poses"][j][:3, 1])
    return np.concatenate(P), np.concatenate(Nn), np.array(cams), np.array(down)

def canonicalise(chunks, T):
    P, Nn, cams, down = to_world_cloud(chunks, T)
    try:
        if len(P) < 2000: raise ValueError("too few trusted points")
        Rg, tg = canonical_frame(P, Nn, cams, down)
        if not (np.isfinite(Rg).all() and np.isfinite(tg).all()): raise ValueError("non-finite")
    except Exception as e:
        warn(f"canonical frame from trusted points failed ({e}); using camera directions and the lowest points instead")
        up = -down.mean(0); up /= np.linalg.norm(up); a = np.cross(up, [1.0, 0, 0]); a /= np.linalg.norm(a)
        Rg = np.stack([a, np.cross(up, a), up])
        allp = np.concatenate([apply(*T[c], b["pts"][b["mask"]][::50]) for c, b in enumerate(chunks)])
        tg = np.array([0, 0, -np.percentile(allp @ up, 5)])
    return [(T[c][0], Rg @ T[c][1], Rg @ T[c][2] + tg) for c in range(len(T))]

def build_priors(chunks, struct, T, manhattan=True):
    """Weak physical priors in the (already canonical) world. They only act where a chunk has a trusted floor /
    clear walls, and only when the chunk is already close to satisfying them, so a second storey, stairs or a
    slanted wing are left alone."""
    pri = []; hs = []
    for c, st in enumerate(struct):
        if st["up_from_floor"] and not st["weak"]: hs.append(T[c][0] * st["camh"])
    if not hs: hs = [T[c][0] * st["camh"] for c, st in enumerate(struct) if st["up_from_floor"]]
    H = float(np.median(hs)) if hs else None; stats = dict(up=0, floor=0, height=0, yaw=0, other_level=0)
    for c, st in enumerate(struct):
        s, R, t = T[c]; upw = R @ st["up"]; tilt = np.degrees(np.arccos(np.clip(upw[2], -1, 1))); k = 3.0 if st["weak"] else 1.0
        if st["up_from_floor"] and H is not None:
            if tilt < 12 * k: pri.append(dict(type="up", c=c, n=st["up"], sig=np.radians(1.0 * k))); stats["up"] += 1
            z = (s * R @ (st["f0"] * st["up"]) + t)[2]
            if abs(z) < 0.2 * H * k and tilt < 12 * k: pri.append(dict(type="floor", c=c, p=st["f0"] * st["up"], z=0.0, sig=0.02 * H * k)); stats["floor"] += 1
            elif tilt < 12 and not st["weak"]: stats["other_level"] += 1; stats.setdefault("off_level_chunks", []).append(c)
            if abs(np.log(s * st["camh"] / H)) < 0.35 * k: pri.append(dict(type="height", c=c, h=st["camh"], H=H, sig=0.08 * k)); stats["height"] += 1
        elif tilt < 30:
            pri.append(dict(type="up", c=c, n=st["up"], sig=np.radians(12.0)))          # camera 'down' only: very weak
        if manhattan and st["wall"] is not None:
            d = R @ st["wall"]; th = np.arctan2(d[1], d[0]); off = np.degrees(np.angle(np.exp(4j * th)) / 4)
            if abs(off) < 25: pri.append(dict(type="yaw", c=c, d=st["wall"], sig=np.radians(2.0 * k))); stats["yaw"] += 1
    return pri, stats, H

# ----------------------------------------------------------------------------- dense wall alignment between groups
def wall_points(b, T, H, rng, nmax=6000):
    """Trusted wall points of a chunk in the world: 3D chunk coords, 2D world position, 2D world normal."""
    P, N = [], []
    for j in range(len(b["idx"])):
        n, ok = grid_normals(b["pts"][j], b["mask"][j]); ok &= b["trusted"][j]
        P.append(b["pts"][j][ok]); N.append(n[ok])
    P = np.concatenate(P).astype(np.float64); N = np.concatenate(N).astype(np.float64)
    if len(P) == 0: return None
    W = apply(*T, P); Nw = N @ T[1].T
    m = (np.abs(Nw[:, 2]) < 0.3) & (W[:, 2] > 0.2 * H) & (W[:, 2] < 1.6 * H)
    if m.sum() < 300: return None
    k = np.flatnonzero(m); k = k if len(k) <= nmax else rng.choice(k, nmax, replace=False)
    n2 = Nw[k, :2]; n2 /= np.linalg.norm(n2, axis=1, keepdims=True)
    return dict(X=P[k], p=W[k, :2], n=n2)

def dense_links(chunks, T, group, H, rng):
    """Tie together groups that the trusted links left apart but whose walls already nearly coincide: a planar
    (x, y, heading) wall-to-wall alignment, accepted only as a small correction that passes the two-way visibility test.
    Returns new edges (kind 'dense')."""
    from scipy.spatial import cKDTree
    C = len(chunks); good = [c for c in range(C) if chunks[c]["trusted"].mean() > 0.2]
    WP = {c: wall_points(chunks[c], T[c], H, rng) for c in good}; out = []
    for a in good:
        for b in good:
            if b <= a or group[a] == group[b] or WP[a] is None or WP[b] is None: continue
            A, B = WP[a], WP[b]; tree = cKDTree(A["p"]); th, t = 0.0, np.zeros(2); npair = 0
            for it in range(14):
                r = (0.35 - 0.015 * it) * H; c_, s_ = np.cos(th), np.sin(th); Rz = np.array([[c_, -s_], [s_, c_]])
                q = B["p"] @ Rz.T + t; nq = B["n"] @ Rz.T; d, i = tree.query(q, distance_upper_bound=r)
                ok = np.isfinite(d); ok[ok] &= (A["n"][i[ok]] * nq[ok]).sum(1) > 0.8; npair = int(ok.sum())
                if npair < 400: break
                na = A["n"][i[ok]]; e = (na * (q[ok] - A["p"][i[ok]])).sum(1)
                J = np.stack([(na * (q[ok] @ np.array([[0, 1.0], [-1.0, 0]]))).sum(1), na[:, 0], na[:, 1]], 1)   # d e / d(theta, tx, ty)
                w = 1 / (1 + (e / (0.03 * H)) ** 2); dx = np.linalg.lstsq(J * w[:, None] ** 0.5, -e * w ** 0.5, rcond=None)[0]
                c2, s2 = np.cos(dx[0]), np.sin(dx[0]); R2 = np.array([[c2, -s2], [s2, c2]]); th += dx[0]; t = R2 @ t + dx[1:]
            if npair < 400: continue
            # both wall directions must be present, the correction must be small, the fit tight
            ev = np.linalg.eigvalsh(na.T @ na / len(na)); rms = float(np.sqrt(np.median(e ** 2)))
            moved = float(np.linalg.norm((B["p"].mean(0) @ np.array([[np.cos(th), np.sin(th)], [-np.sin(th), np.cos(th)]]) + t) - B["p"].mean(0)))
            info = dict(a=a, b=b, pairs=npair, both_dirs=round(float(ev[0]), 2), rms=round(rms / H, 3), moved=round(moved / H, 2), yaw=round(float(np.degrees(th)), 1))
            if ev[0] < 0.12 or rms > 0.03 * H or moved > 0.8 * H or abs(np.degrees(th)) > 8: info["why"] = "rejected (one wall direction only / loose fit / large jump)"; out.append((None, info)); continue
            D3 = (1.0, np.array([[np.cos(th), -np.sin(th), 0], [np.sin(th), np.cos(th), 0], [0, 0, 1.0]]), np.array([t[0], t[1], 0.0]))
            M = compose(invert(T[a]), compose(D3, T[b]))
            fa = [j for j in range(len(chunks[a]["idx"])) if chunks[a]["trusted"][j].mean() > 0.3][::3]; fb = [j for j in range(len(chunks[b]["idx"])) if chunks[b]["trusted"][j].mean() > 0.3][::3]
            dc = dense_check(chunks, a, b, M, fa, fb, rng, nmax=8000); ratios = [ag / max(ag + vi, 1) for ag, vi, _ in dc]
            info["dense"] = [(ag, vi) for ag, vi, _ in dc]
            if min(ratios) < 0.9 or max(ag for ag, _, _ in dc) < 1500: info["why"] = "rejected (visibility test)"; out.append((None, info)); continue
            info["why"] = "accepted"
            out.append((dict(a=a, b=b, M=M, V=sigma_points(B["X"][ok], np.ones(npair)), dep=float(np.median(chunks[a]["dist"][chunks[a]["trusted"]])), pct=rms / H, trust=5.0,
                             sigma=0.03, nshared=0, kind="dense"), info))
    return out

def compute_groups(C, edges, ew=None):
    """Connected components over the links backed by trusted evidence."""
    par = list(range(C))
    def find(i):
        while par[i] != i: par[i] = par[par[i]]; i = par[i]
        return i
    for k, e in enumerate(edges):
        solid = (e["kind"] in ("closure", "dense") or (e["kind"] == "shared" and e["trust"] > 0.15 and e["pct"] < 0.04)) and (ew is None or ew[k] > 0.5)
        if solid: par[find(e["a"])] = find(e["b"])
    return np.unique(np.array([find(c) for c in range(C)]), return_inverse=True)[1]

# ----------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(); ap.add_argument("chunk_dir"); ap.add_argument("out_tf")
    ap.add_argument("--no-loops", action="store_true"); ap.add_argument("--no-priors", action="store_true"); ap.add_argument("--no-manhattan", action="store_true"); ap.add_argument("--no-dense", action="store_true")
    ap.add_argument("--debug", default=None); a = ap.parse_args()
    rng = np.random.default_rng(0)
    chunks = load_all(a.chunk_dir); C = len(chunks)
    if C == 0: sys.exit("no chunks found in " + a.chunk_dir)
    log(f"{C} chunks loaded, frames {min(int(b['idx'].min()) for b in chunks)}-{max(int(b['idx'].max()) for b in chunks)}")
    qual = np.array([float(np.median(b["conf"][b["mask"]])) if b["mask"].any() else 1.0 for b in chunks])
    junk = [c for c in range(C) if chunks[c]["trusted"].mean() < 0.03]
    if junk: warn(f"chunks the model itself does not trust (almost no confident pixels): {junk}")
    struct = [chunk_structure(b) for b in chunks]
    for c in range(C):                       # untrusted chunks: a rough floor / wall estimate from all their points, used loosely
        if c in junk or not struct[c]["up_from_floor"]:
            w = chunk_structure(chunks[c], weak=True)
            if w["up_from_floor"] and not struct[c]["up_from_floor"]: struct[c] = w
    nofloor = [c for c in range(C) if not struct[c]["up_from_floor"]]
    if nofloor: warn(f"chunks without a usable floor (gravity from camera orientation only, no height prior): {nofloor}")

    # ---- edges
    edges = []
    for b in range(1, C):
        got = False
        for p in range(max(0, b - 4), b):
            l = shared_link(chunks[p], chunks[b], rng)
            if l is not None: l.update(a=p, b=b); edges.append(l); got = got or True
        if not any(e["b"] == b for e in edges):
            warn(f"chunk {b} shares no usable frame with earlier chunks: assuming the camera did not move between chunk {b-1} and {b}")
            l = continuity_link(chunks[b - 1], chunks[b]); l.update(a=b - 1, b=b); edges.append(l)
    for e in edges:
        if e["kind"] == "shared" and e["b"] - e["a"] == 1 and (e["pct"] > 0.05 or e["trust"] < 0.15):
            log(f"  weak link {e['a']}-{e['b']}: disagreement {100 * e['pct']:.1f} % on {e['used']} of {e['nshared']} shared frames, trust {e['trust']:.2f}, sigma {e['sigma']:.3f}")
    closures, report = ([], []) if (a.no_loops or C < 3) else find_closures(chunks, struct, rng, a.debug)
    for r in report:
        log("  closure candidate c%d-c%d: %d matches, %d 3D-consistent, places %s, spread %s, scale %s, tilt %s, dense %s -> %s" % (
            r["a"], r["b"], r["n"], r["inl"], r.get("places", "-"), r.get("spread", "-"), r.get("scale", "-"), r.get("tilt", "-"), r.get("dense", "-"), r["why"]))
    edges += closures
    log(f"graph: {C} nodes, {sum(e['kind'] == 'shared' for e in edges)} shared-frame links, {len(closures)} verified closures (of {len(report)} candidates)")

    # ---- solve
    root = int(np.argmax([b["trusted"].mean() for b in chunks]))
    T, used = spanning_init(C, edges, root)
    if any(t is None for t in T): sys.exit("internal error: graph not connected")
    if C > 1:
        T, res, ew = solve_graph(C, edges, T, root)
        # a closure that the rest of the graph strongly contradicts is dropped, and the graph solved again
        bad = [k for k, e in enumerate(edges) if e["kind"] == "closure" and ew[k] < 0.3]
        if bad:
            for k in bad: warn(f"closure c{edges[k]['a']}-c{edges[k]['b']} contradicts the rest of the graph (residual {res[k]:.1f} sigma): dropped")
            edges = [e for k, e in enumerate(edges) if k not in bad]
            T, used = spanning_init(C, edges, root); T, res, ew = solve_graph(C, edges, T, root)
    T = canonicalise(chunks, T)
    if C > 1 and not a.no_priors:
        for rnd in range(3):
            pri, stats, H = build_priors(chunks, struct, T, manhattan=not a.no_manhattan)
            if not pri: break
            # the root keeps its scale and its place in x / y (so the world cannot shrink); its tilt, height and heading follow the priors
            T, res, ew = solve_graph(C, edges, T, root, priors=pri, anchor_w=[1e3, 0.3, 0.3, 0.3, 1e3, 1e3, 0.3])
            T = canonicalise(chunks, T)
        if pri and H is not None and not a.no_dense:
            # groups the trusted links left apart: tie them where their walls already nearly coincide (small planar correction)
            for rnd in range(2):
                group = compute_groups(C, edges, ew); new = dense_links(chunks, T, group, H, rng)
                for e, info in new:
                    if e is not None or info["pairs"] >= 800: log(f"  dense wall alignment c{info['a']}-c{info['b']}: {info}")
                new = [e for e, _ in new if e is not None]
                if not new: break
                edges += new
                for r2 in range(2):
                    pri, stats, H = build_priors(chunks, struct, T, manhattan=not a.no_manhattan)
                    T, res, ew = solve_graph(C, edges, T, root, priors=pri, anchor_w=[1e3, 0.3, 0.3, 0.3, 1e3, 1e3, 0.3])
                    T = canonicalise(chunks, T)
        if pri:
            log(f"priors: {stats}, camera height {H if H is None else round(H, 3)}")
            if stats["other_level"]: warn(f"chunks {stats['off_level_chunks']} have their floor well off the main level (second storey / stairs / a sill mistaken for floor?): height left free")
    if C > 1:
        for k, e in enumerate(edges):
            if e["kind"] == "closure":
                Trel = compose(invert(T[e["a"]]), T[e["b"]]); dR = Trel[1].T @ e["M"][1]
                ang = np.degrees(np.arccos(np.clip((np.trace(dR) - 1) / 2, -1, 1))); dt = np.linalg.norm(apply(*Trel, e["V"][0]) - apply(*e["M"], e["V"][0])) / e["dep"]
                log(f"  closure c{e['a']}-c{e['b']} after the solve: residual {res[k]:.2f} sigma, rotation bent {ang:.1f} deg, position {100 * dt:.1f} % of viewing distance, scale ratio {Trel[0] / e['M'][0]:.3f}")
        for k, e in enumerate(edges):
            if ew[k] < 0.5: log(f"  down-weighted {e['kind']} link c{e['a']}-c{e['b']}: residual {res[k]:.1f} sigma (sigma {e['sigma']:.3f}), weight {ew[k]:.2f}")
    # ---- groups of chunks held together by trusted evidence (between groups the placement rests on untrusted links + priors)
    group = compute_groups(C, edges, ew if C > 1 else None)
    members = [np.flatnonzero(group == g).tolist() for g in range(group.max() + 1)]
    big = [m for m in members if len(m) > 1 or m[0] not in junk]
    log(f"groups of chunks tied together by trusted links / closures: {big}")
    if len(big) > 1: warn("the relative placement of different groups rests on untrusted links and the priors only: treat it as a guess")
    # ---- owner: the chunk that trusts a frame most supplies it
    nfr = max(int(b["idx"].max()) for b in chunks) + 1; best = np.full(nfr, -1.0); owner = np.zeros(nfr, int)
    for c, b in enumerate(chunks):
        for j, fi in enumerate(b["idx"]):
            if b["fmed"][j] > best[fi]: best[fi] = b["fmed"][j]; owner[fi] = c
    s = np.array([t[0] for t in T]); R = np.stack([t[1] for t in T]); t = np.stack([t[2] for t in T])
    if not (np.isfinite(s).all() and np.isfinite(R).all() and np.isfinite(t).all()): sys.exit("internal error: non-finite transforms")
    pathlib.Path(a.out_tf).resolve().parent.mkdir(parents=True, exist_ok=True)
    np.savez(a.out_tf, s=s, R=R, t=t, owner=owner,
             closures=np.array([(e["a"], e["b"]) for e in edges if e["kind"] == "closure"], int).reshape(-1, 2),
             dense_links=np.array([(e["a"], e["b"]) for e in edges if e["kind"] == "dense"], int).reshape(-1, 2), junk=np.array(junk, int), group=group)
    log(f"wrote {a.out_tf}: {C} chunks, scales {np.round(s, 3).tolist()}")

if __name__ == "__main__":
    main()
