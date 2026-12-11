#!/usr/bin/env python
"""Wall drafter, "carve the empty space" variant.

usage: python walls.py CLOUD.npz OUT_DIR [--debug] [--frames A:B] [--no-oblique]

CLOUD.npz is the cloud written by tools/evalstitch.py (xyz, rgb, nrm, fid, conf, cam, cam_fwd, cam_fid, hc).
Writes OUT_DIR/walls.json   walls / rooms / openings in world units (see the end of main() for the fields)
       OUT_DIR/overlay.png  walls on top of the top-down point picture (black = trusted wall-height points,
                            light grey = untrusted ones, tint = room, blue line = camera path)
       OUT_DIR/plan.svg     the clean drawing (+ plan.png, the same geometry as a raster quick-look)
       OUT_DIR/debug_maps.png with --debug (magenta = free space, green = wall points, orange = dropped ghosts)

How it works (all lengths internally in units of hc = camera height, roughly 1.4 m):
 1. Only trusted points are used (confidence >= 1.5; the model's "no idea" points are ignored). The yaw is
    re-checked so walls run along x / y.
 2. FREE-SPACE MAPS. Every trusted point was seen from its camera, so the sight line camera -> point is empty.
    The sight lines are rasterised on a 2.5 cm-ish floor grid: all of them (= where the camera could see across),
    the ones crossing a cell below knee height (= the floor was seen through here), the ones at window height,
    and "far" versions that only count a sight line where it still goes on for 0.4 hc (so a slightly misplaced
    copy of the same wall does not count as looking through it).
 3. WALL EVIDENCE. Trusted points between skirting and door-top height with a horizontal normal, split into
    x-facing and y-facing, with the number of height slices they fill and whether they reach above furniture.
 4. WALL LINES. Columns / rows where the evidence forms long runs are traced (a tilt of a few degrees is
    followed, then drawn axis-aligned); only stretches that reach above furniture height count as wall.
    A candidate is dropped as a ghost when the free-space map says it was looked straight through by about as
    many frames as saw it. The two faces of one wall and slightly doubled walls are merged to one line, ends are
    snapped to the perpendicular wall they nearly touch, loose stubs are removed. Long strong walls that are
    not along the axes are added by a strict Hough pass and flagged "oblique".
 5. OPENINGS. A gap in a wall line is a door when the camera walked through it, when sight lines cross it at
    floor level, when free space lies on both sides, or when a recessed surface (closed door) fills it; a wide
    gap is an "opening". A stretch with wall only below sill height between full-height wall, or one that was
    looked through only above sill height, is a window. A wall the camera path crosses is cut open there.
 6. ROOMS. The plan is cut into rectangles by all wall lines; rectangles that are mostly free space are joined
    unless a wall or door separates them; a room is reported only when at least 60 % of its outline is backed
    by walls / doors. Outline parts with no wall points, where free space nevertheless ends on a straight line,
    are added as low-support "inferred" walls.
"""
import sys, json, pathlib, argparse, time
import numpy as np, cv2

RES = 0.025          # grid cell, in hc units (about 3.5 cm)
CONF_TRUST = 1.5     # points below this confidence are "no idea" for the reconstruction model
Z_WALL = (0.15, 1.35)  # wall evidence band (hc units): above the skirting, below door tops (the wall above a door is no wall)
NZ = 6               # height slices of that band
Z_TALL = 0.95        # wall points above this height (about 1.35 m) separate walls from furniture
Z_LINTEL = (1.55, 1.8)  # wall above a door opening (door tops are at about 1.35-1.5 hc)
FAR_END = 0.40       # a sight line "looks through" a cell only if it goes on at least this far beyond it
Z_LOW = 0.45         # sight lines crossing a cell below this height = floor-level free space
MIN_WALL = 0.40      # shortest free-standing wall kept (hc units, about 55 cm)
MIN_STUB = 0.22      # shorter pieces survive only when attached to a corner or flanking a door
MAX_TILT = 6.0       # walls tilted more than this (degrees) against the axes are left to the oblique pass
DOOR_W = (0.42, 1.0) # door width range (hc units: about 0.6 .. 1.4 m)
OPEN_W = 1.9         # widest wall-to-wall opening still reported (as "opening", not "door")
GAP_FILL = 0.18      # holes in a wall shorter than this are filled without asking


# ----------------------------------------------------------------------------- helpers
def runs_of(b):
    """[(start, end_exclusive), ...] of True runs in a 1D bool array."""
    b = np.asarray(b, bool)
    if not b.any(): return []
    d = np.diff(np.concatenate([[0], b.view(np.int8), [0]]))
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))


def fill_gaps(b, maxgap):
    b = b.copy()
    r = runs_of(b)
    for (s0, e0), (s1, e1) in zip(r[:-1], r[1:]):
        if s1 - e0 <= maxgap: b[e0:s1] = True
    return b


class Grid:
    def __init__(self, lo, hi, res):
        self.lo = np.asarray(lo, float); self.res = res
        self.W, self.H = (np.ceil((np.asarray(hi) - self.lo) / res)).astype(int) + 1

    def ij(self, xy):
        return np.floor((xy - self.lo) / self.res).astype(np.int64)

    def acc(self, xy, w=None):
        ij = self.ij(xy); ok = (ij[:, 0] >= 0) & (ij[:, 0] < self.W) & (ij[:, 1] >= 0) & (ij[:, 1] < self.H)
        return np.bincount(ij[ok, 1] * self.W + ij[ok, 0], weights=None if w is None else w[ok],
                           minlength=self.W * self.H).reshape(self.H, self.W).astype(np.float32)

    def c2w(self, i, axis):           # cell index (may be fractional, cell centre = i + 0.5) -> coordinate
        return self.lo[axis] + (np.asarray(i, float) + 0.5) * self.res


# ----------------------------------------------------------------------------- 1. load
def refine_yaw(P, N):
    """Small yaw (deg) that makes the wall-point histograms along x / y the most peaked.
    Works on occupied 2 cm cells, not raw points, so a densely sampled (or wrongly scaled) part cannot dominate.
    The cloud is supposed to be canonical already: a turn of more than 3 degrees is accepted only if it is clearly better."""
    m = (P[:, 2] > Z_WALL[0]) & (P[:, 2] < Z_WALL[1]) & (np.abs(N[:, 2]) < 0.3)
    if m.sum() < 2000: return 0.0
    p = P[m, :2].astype(np.float64); n = N[m, :2].astype(np.float64)
    key = np.floor(p / 0.02).astype(np.int64); _, first = np.unique(key[:, 0] * 1000003 + key[:, 1], return_index=True)
    p, n = p[first], n[first]
    if len(p) > 200000: k = np.random.default_rng(0).choice(len(p), 200000, replace=False); p, n = p[k], n[k]

    def score(yaw):
        c, s = np.cos(np.radians(yaw)), np.sin(np.radians(yaw)); R = np.array([[c, -s], [s, c]])
        q = p @ R.T; nn = n @ R.T; sc = 0.0
        for ax in (0, 1):
            mm = np.abs(nn[:, ax]) > 0.8
            if mm.sum() < 100: continue
            h = np.bincount(np.floor((q[mm, ax] - q[:, ax].min()) / 0.02).astype(int))
            sc += float((h.astype(np.float64) ** 2).sum()) / len(p) ** 2
        return sc

    near = {float(y): score(y) for y in np.arange(-3, 3.01, 0.25)}
    by = max(near, key=near.get); best = near[by]
    if best < (1.03 if abs(by) <= 1.0 else 1.10) * near[0.0]: by, best = 0.0, near[0.0]     # no clear gain: leave the cloud as it is
    wide = {float(y): score(y) for y in np.arange(-45, 45, 1.0) if abs(y) > 3}
    wy = max(wide, key=wide.get)
    if wide[wy] > 1.3 * best:                                         # the cloud was not axis-aligned at all
        by, best = wy, wide[wy]
        for y in wy + np.arange(-0.75, 0.751, 0.25):
            sc = score(y)
            if sc > best: by, best = float(y), sc
    if by != 0.0:
        for y in by + np.arange(-0.2, 0.201, 0.05):
            sc = score(y)
            if sc > best: by, best = float(y), sc
    return float(by)


def load(path, frames=None):
    d = np.load(path); hc = float(d["hc"])
    if not hc > 1e-6: hc = 1.0
    P = d["xyz"].astype(np.float32) / hc; N = d["nrm"].astype(np.float32)
    cf = d["conf"].astype(np.float32); fid = d["fid"].astype(np.int64)
    cam = d["cam"].astype(np.float32) / hc; cfid = d["cam_fid"].astype(np.int64)
    rgb = d["rgb"]
    if frames:                                     # optional: only a range of frames (to look at one part of a walkthrough)
        f0, f1 = [int(v) for v in frames.split(":")]; keep = (fid >= f0) & (fid <= f1); kc = (cfid >= f0) & (cfid <= f1)
        P, N, cf, fid, rgb, cam, cfid = P[keep], N[keep], cf[keep], fid[keep], rgb[keep], cam[kc], cfid[kc]
    tr = cf >= CONF_TRUST
    note = ""
    if tr.mean() < 0.08 or tr.sum() < 20000:      # a cloud with (almost) no trusted points: use what there is
        tr = cf >= np.percentile(cf, 50); note = "almost no trusted points: fell back to the better half"
    # camera height from the frames that have trusted geometry (junk frames often sit at a wrong scale and would
    # shift the median, and with it every height band below)
    nfr = int(max(fid.max(), cfid.max())) + 1
    tot = np.bincount(fid, minlength=nfr); good = np.bincount(fid[tr], minlength=nfr)
    cam_ok = (good[cfid] >= 0.3 * np.maximum(tot[cfid], 1)) & (tot[cfid] > 0)
    hc_in = hc
    if cam_ok.sum() >= 5:
        k = float(np.median(cam[cam_ok, 2]))                 # in units of the given hc
        if 0.5 < k < 2.0 and abs(k - 1) > 0.02: P /= k; cam /= k; hc = hc * k
    yaw = refine_yaw(P[tr], N[tr])
    c, s = np.cos(np.radians(yaw)), np.sin(np.radians(yaw)); R = np.array([[c, -s], [s, c]], np.float32)
    P[:, :2] = P[:, :2] @ R.T; N[:, :2] = N[:, :2] @ R.T; cam[:, :2] = cam[:, :2] @ R.T
    return dict(P=P, N=N, cf=cf, fid=fid, cam=cam, cfid=cfid, rgb=rgb, tr=tr, hc=hc, hc_in=hc_in, yaw=yaw, R=R, note=note)


# ----------------------------------------------------------------------------- 2. maps
def build_maps(D):
    P, N, tr, cam = D["P"], D["N"], D["tr"], D["cam"]
    Q = P[tr]
    lo = np.minimum(np.percentile(Q[:, :2], 0.3, axis=0), cam[:, :2].min(0)) - 0.5
    hi = np.maximum(np.percentile(Q[:, :2], 99.7, axis=0), cam[:, :2].max(0)) + 0.5
    G = Grid(lo, hi, RES); W, H = G.W, G.H
    # --- sight lines
    f2c = np.full(max(int(D["cfid"].max()), int(D["fid"].max())) + 1, -1); f2c[D["cfid"]] = np.arange(len(D["cfid"]))
    idx = np.flatnonzero(tr & (f2c[D["fid"]] >= 0))
    idx = idx[:: max(1, len(idx) // 450000)]
    p = P[idx]; c = cam[f2c[D["fid"][idx]]]; dv = p - c; L = np.linalg.norm(dv[:, :2], axis=1)
    Fall = np.zeros(W * H); Flow = np.zeros(W * H); Fmid = np.zeros(W * H); Ffar = np.zeros(W * H); Flowfar = np.zeros(W * H)
    for s in range(0, len(idx), 40000):
        cc, ll, dd = c[s:s + 40000], L[s:s + 40000], dv[s:s + 40000]
        n = np.maximum(((ll - 0.09) / RES).astype(int), 0)           # stop 0.09 hc short of the point itself
        if not len(n) or n.max() == 0: continue
        k = np.arange(n.max() + 1, dtype=np.float32)[None, :]
        m = k < n[:, None]
        tt = (k * RES) / np.maximum(ll[:, None], 1e-6)
        i = np.floor((cc[:, 0:1] + tt * dd[:, 0:1] - lo[0]) / RES).astype(np.int64)
        j = np.floor((cc[:, 1:2] + tt * dd[:, 1:2] - lo[1]) / RES).astype(np.int64)
        z = cc[:, 2:3] + tt * dd[:, 2:3]
        m &= (i >= 0) & (i < W) & (j >= 0) & (j < H)
        lin = j * W + i
        Fall += np.bincount(lin[m], minlength=W * H)
        Flow += np.bincount(lin[m & (z < Z_LOW)], minlength=W * H)
        Fmid += np.bincount(lin[m & (z >= 0.6) & (z < 1.4)], minlength=W * H)
        # the same, but only the part of each sight line that is still FAR_END short of its end point: a cell crossed
        # by these was really looked through, not just grazed by a slightly misplaced copy of the same wall
        mf = m & (k < (n[:, None] - int(FAR_END / RES)))
        Ffar += np.bincount(lin[mf], minlength=W * H); Flowfar += np.bincount(lin[mf & (z < Z_LOW)], minlength=W * H)
    Fall = Fall.reshape(H, W).astype(np.float32); Flow = Flow.reshape(H, W).astype(np.float32); Fmid = Fmid.reshape(H, W).astype(np.float32)
    Ffar = Ffar.reshape(H, W).astype(np.float32); Flowfar = Flowfar.reshape(H, W).astype(np.float32)
    # --- wall evidence
    z = P[:, 2]
    wm = tr & (z > Z_WALL[0]) & (z < Z_WALL[1]) & (np.abs(N[:, 2]) < 0.45)
    Ox = G.acc(P[wm & (np.abs(N[:, 0]) > 0.75), :2]); Oy = G.acc(P[wm & (np.abs(N[:, 1]) > 0.75), :2])
    Oall = G.acc(P[wm, :2])
    # how many height slices of the band hold points (walls are tall, clutter is not)
    nz = NZ; zb = np.clip(((z - Z_WALL[0]) / (Z_WALL[1] - Z_WALL[0]) * nz).astype(int), 0, nz - 1)
    Hx = np.zeros((H, W), np.float32); Hy = np.zeros((H, W), np.float32)
    for b in range(nz):
        mb = wm & (zb == b)
        Hx += G.acc(P[mb & (np.abs(N[:, 0]) > 0.75), :2]) >= 1
        Hy += G.acc(P[mb & (np.abs(N[:, 1]) > 0.75), :2]) >= 1
    sill = wm & (z < 0.6)                                   # wall below window-sill height
    Sx = G.acc(P[sill & (np.abs(N[:, 0]) > 0.75), :2]); Sy = G.acc(P[sill & (np.abs(N[:, 1]) > 0.75), :2])
    tall = wm & (z > Z_TALL)                                 # above furniture: only real walls (and tall cupboards) reach here
    Tx = G.acc(P[tall & (np.abs(N[:, 0]) > 0.75), :2]); Ty = G.acc(P[tall & (np.abs(N[:, 1]) > 0.75), :2])
    lint = tr & (z > Z_LINTEL[0]) & (z < Z_LINTEL[1]) & (np.abs(N[:, 2]) < 0.45)     # wall above door-top height
    Lx = G.acc(P[lint & (np.abs(N[:, 0]) > 0.75), :2]); Ly = G.acc(P[lint & (np.abs(N[:, 1]) > 0.75), :2])
    # direction-free wall mask for the oblique pass: wall-like columns of points that reach above furniture height
    Hall = np.zeros((H, W), np.float32)
    for b in range(nz): Hall += G.acc(P[wm & (zb == b), :2]) >= 1
    Wany = (Oall >= 3) & (Hall >= 3) & (G.acc(P[tall, :2]) >= 2)
    rays = dict(c=((c[:, :2] - lo) / RES).astype(np.float32), p=((p[:, :2] - lo) / RES).astype(np.float32), cz=c[:, 2], pz=p[:, 2], f=D["fid"][idx],
                wall=wm[idx])                              # the sight lines again, in cell coordinates, for per-wall votes
    return G, dict(rays=rays, Wany=Wany, Fall=Fall, Flow=Flow, Fmid=Fmid, Ffar=Ffar, Flowfar=Flowfar, Ox=Ox, Oy=Oy, Oall=Oall, Hx=Hx, Hy=Hy, Sx=Sx, Sy=Sy, Tx=Tx, Ty=Ty, Lx=Lx, Ly=Ly, nrays=len(idx))


# ----------------------------------------------------------------------------- 4. wall segments
# Everything below works in *cell coordinates* of the grid. A segment is a dict
#   o: 'v' (constant x, runs along y) or 'h' (constant y, runs along x)
#   c: position across (fractional cell index), a, b: extent along (cell indices, a < b)
def oriented(M, o):
    """Maps indexed [along, across] for orientation o."""
    return M if o == "v" else M.T


def track_band(A, c0, hw=2, blk=6, maxdrift=8):
    """Follow a (possibly slightly tilted) wall near column c0 along the rows. Returns per-row centre column."""
    nA, nC = A.shape; nb = (nA + blk - 1) // blk
    lo, hi = max(0, c0 - maxdrift - 1), min(nC, c0 + maxdrift + 2)
    pad = (-nA) % blk
    Hb = np.pad(A[:, lo:hi], ((0, pad), (0, 0))).reshape(nb, blk, hi - lo).sum(1).astype(np.float32)     # block x column counts
    Hs = Hb.copy(); Hs[:, 1:] += Hb[:, :-1]; Hs[:, :-1] += Hb[:, 1:]
    k0 = c0 - lo; seed = int(np.argmax(Hs[:, k0])); cen = np.full(nb, k0)
    for rng_ in (range(seed + 1, nb), range(seed - 1, -1, -1)):
        k = k0
        for b in rng_:
            a_, b_ = max(k - 1, 1), min(k + 2, hi - lo - 1)
            w = Hs[b, a_:b_]
            if w.size and w.max() >= 2:
                k = a_ + int(np.argmax(w - 0.01 * np.abs(np.arange(a_, b_) - k)))      # prefer staying put
            cen[b] = k
    return np.repeat(cen + lo, blk)[:nA]


def extract_segments(maps, o):
    E = oriented(maps["Ox"] if o == "v" else maps["Oy"], o)
    Hh = oriented(maps["Hx"] if o == "v" else maps["Hy"], o)
    Tl = oriented(maps["Tx"] if o == "v" else maps["Ty"], o)
    Flow = oriented(maps["Flowfar"], o)
    A = (E >= 3.0) & (Hh >= 2)
    A0 = A.copy()
    nA, nC = A.shape; rows = np.arange(nA)
    minlen = int(round(MIN_WALL / RES)); minshort = int(round(MIN_STUB / RES)); gap = int(round(GAP_FILL / RES)); hw = 2
    segs = []
    for _ in range(400):
        cnt = A.sum(0).astype(np.float32)
        s = cnt.copy(); s[1:] += cnt[:-1]; s[:-1] += cnt[1:]
        c0 = int(np.argmax(s))
        if s[c0] < minlen: break
        cen = track_band(A, c0, hw)
        cols = np.clip(cen[:, None] + np.arange(-hw, hw + 1)[None, :], 0, nC - 1)        # (rows, 2hw+1) tracked band
        band = A[rows[:, None], cols]
        e = band.any(1)                                   # some wall-like column of points
        tall = e & (Tl[rows[:, None], cols] >= 2).any(1)  # ... that reaches above furniture height
        ef = fill_gaps(e, gap); wall = fill_gaps(tall, gap) & ef
        # low wall between two full-height stretches of the same run = wall under a window: keep it in the wall
        wins = []
        for (g0, g1) in runs_of(ef & ~wall):
            if g0 > 0 and g1 < nA and wall[g0 - 1] and wall[g1] and 0.3 / RES <= g1 - g0 <= 2.5 / RES and e[g0:g1].mean() > 0.8:
                wall[g0:g1] = True; wins.append((g0, g1))
        for (r0, r1) in runs_of(wall):
            if r1 - r0 < minshort: continue
            wts = (E[rows[r0:r1, None], cols[r0:r1]] * A0[rows[r0:r1, None], cols[r0:r1]]).astype(np.float64)
            # robust position: median over rows of the per-row weighted centre (a blob at one end must not drag the line)
            rw = wts.sum(1); ok = rw > 0
            if ok.sum() < 3: continue
            rc = (wts * cols[r0:r1]).sum(1)[ok] / rw[ok]
            c = float(np.median(rc)) + 0.5                                        # continuous cell coordinate
            tilt = 0.0
            if ok.sum() >= 8:
                tilt = float(np.degrees(np.arctan(np.polyfit(rows[r0:r1][ok], rc, 1)[0])))
            if abs(tilt) > MAX_TILT: continue          # not an axis-aligned wall (a rotated room, an open door leaf, ...)
            cov = float(e[r0:r1].mean())
            hcov = float(Hh[rows[r0:r1, None], cols[r0:r1]].max(1).mean() / NZ)
            ci = int(np.floor(c))
            strip = Flow[r0:r1, max(0, ci - 1):min(nC, ci + 2)].min(1)
            if abs(tilt) > 1.0:      # tilted wall: test "looked through" along the tracked centre instead
                strip = np.minimum.reduce([Flow[rows[r0:r1], np.clip(cen[r0:r1] + d, 0, nC - 1)] for d in (-1, 0, 1)])
            crossed = float((strip >= 2).mean())
            segs.append(dict(o=o, c=c, a=float(r0), b=float(r1), cov=cov, hcov=hcov, crossed=crossed, thick=0.0, tilt=tilt,
                             wins=[(float(g0), float(g1)) for (g0, g1) in wins if g0 >= r0 and g1 <= r1]))
        A[rows[:, None], cols] &= ~e[:, None]
    return segs


def frame_votes(segs, maps):
    """For every wall candidate: how many frames SAW it (their points lie on it) and how many frames LOOKED THROUGH it
    at floor level (their sight lines cross it and go on for at least FAR_END). In a consistent cloud nobody looks
    through a real wall; where a misplaced part of the walkthrough does, the majority of frames decides."""
    r = maps["rays"]
    for s in segs:
        ax, al = (0, 1) if s["o"] == "v" else (1, 0)
        ca, pa = r["c"][:, ax] - s["c"], r["p"][:, ax] - s["c"]
        # frames that saw it
        on = r["wall"] & (np.abs(pa) <= 3.0) & (r["p"][:, al] >= s["a"]) & (r["p"][:, al] <= s["b"])
        fh = np.bincount(r["f"][on]) if on.any() else np.zeros(1, int)
        # frames that looked through it
        cr = (ca * pa < 0)
        t = ca[cr] / (ca[cr] - pa[cr]); cl, pl = r["c"][cr, al], r["p"][cr, al]
        y = cl + t * (pl - cl); z = r["cz"][cr] + t * (r["pz"][cr] - r["cz"][cr])
        rest = (1 - t) * np.hypot(pa[cr] - ca[cr], pl - cl)                 # sight line length beyond the wall, in cells
        thru = (y > s["a"] + 2) & (y < s["b"] - 2) & (z < Z_LOW) & (rest > FAR_END / RES)
        ft = np.bincount(r["f"][cr][thru]) if thru.any() else np.zeros(1, int)
        s["n_saw"] = int((fh >= 5).sum()); s["n_thru"] = int((ft >= 3).sum())
    return segs


def overlap(s, t):
    return min(s["b"], t["b"]) - max(s["a"], t["a"])


def free_between(maps, o, c1, c2, a, b):
    """Fraction of the slab between two parallel lines that the sight lines crossed."""
    F = oriented(maps["Ffar"], o)
    lo, hi = sorted((int(np.floor(c1)), int(np.floor(c2))))
    if hi - lo < 2: return 0.0
    blk = F[int(a):int(b), lo + 1:hi]
    return float((blk >= 3).mean()) if blk.size else 0.0


def merge_parallel(segs, maps):
    """Merge the two faces of one wall / slightly doubled walls into one centre line."""
    near = 0.12 / RES; far = 0.36 / RES
    changed = True
    while changed:
        changed = False
        segs.sort(key=lambda s: -(s["b"] - s["a"]))
        for i in range(len(segs)):
            for j in range(i + 1, len(segs)):
                s, t = segs[i], segs[j]
                if s["o"] != t["o"]: continue
                d = abs(s["c"] - t["c"])
                if d > far: continue
                ov = overlap(s, t); short = min(s["b"] - s["a"], t["b"] - t["a"])
                if ov < 0.5 * short:
                    # collinear continuation with a tiny gap -> join
                    if d <= 5.0 and ov > -GAP_FILL / RES:
                        pass
                    else: continue
                elif d > near and free_between(maps, s["o"], s["c"], t["c"], max(s["a"], t["a"]), min(s["b"], t["b"])) > 0.3:
                    continue
                ls, lt = s["b"] - s["a"], t["b"] - t["a"]
                # position: where both exist take the middle (wall thickness), weighted by evidence length
                c = (s["c"] * ls * s["cov"] + t["c"] * lt * t["cov"]) / (ls * s["cov"] + lt * t["cov"])
                if ov >= 0.5 * short and d > 2.0 and ov > 0.6 * max(ls, lt): c = 0.5 * (s["c"] + t["c"])
                a, b = min(s["a"], t["a"]), max(s["b"], t["b"])
                covered = ls * s["cov"] + lt * t["cov"] - max(ov, 0) * min(s["cov"], t["cov"])
                new = dict(o=s["o"], c=c, a=a, b=b, n_saw=max(s.get("n_saw", 0), t.get("n_saw", 0)), n_thru=max(s.get("n_thru", 0), t.get("n_thru", 0)), wins=s.get("wins", []) + t.get("wins", []), cov=min(1.0, covered / (b - a)), tilt=s.get("tilt", 0.0) if ls >= lt else t.get("tilt", 0.0),
                           hcov=max(s["hcov"], t["hcov"]), crossed=(s["crossed"] * ls + t["crossed"] * lt) / (ls + lt),
                           thick=max(s["thick"], t["thick"], d if ov >= 0.5 * short else 0.0))
                segs[i] = new; del segs[j]; changed = True; break
            if changed: break
    return segs


def snap_ends(segs):
    """Extend / trim segment ends to the perpendicular wall they (nearly) touch, so corners join."""
    tol = 0.22 / RES
    out = [dict(s) for s in segs]
    for k, s in enumerate(segs):
        for end in ("a", "b"):
            best, bd = None, tol
            for t in segs:
                if t["o"] == s["o"]: continue
                if not (t["a"] - tol <= s["c"] <= t["b"] + tol): continue
                d = abs(t["c"] - s[end])
                if d < bd: bd, best = d, t
            if best is not None: out[k][end] = best["c"]
    # the perpendicular one must reach the corner as well (L corners)
    for k, s in enumerate(out):
        for t in out:
            if t["o"] == s["o"]: continue
            for end in ("a", "b"):
                if abs(t[end] - s["c"]) <= tol and (s["a"] - tol <= t["c"] <= s["b"] + tol):
                    if s["a"] > t["c"]: s["a"] = t["c"]
                    if s["b"] < t["c"]: s["b"] = t["c"]
    return [s for s in out if s["b"] - s["a"] >= MIN_STUB / RES]


def prune_stubs(segs):
    """Short pieces are kept only if they touch a perpendicular wall or continue a collinear one across a door-sized gap."""
    keep = []
    for s in segs:
        if s["b"] - s["a"] >= MIN_WALL / RES: keep.append(s); continue
        touch = any(t["o"] != s["o"] and t["a"] - 1 <= s["c"] <= t["b"] + 1 and min(abs(t["c"] - s["a"]), abs(t["c"] - s["b"])) <= 1 and t["b"] - t["a"] >= MIN_WALL / RES for t in segs)
        coll = any(t is not s and t["o"] == s["o"] and abs(t["c"] - s["c"]) <= 0.13 / RES and -overlap(s, t) <= DOOR_W[1] / RES for t in segs)
        if touch or coll: keep.append(s)
    return keep


def oblique_walls(maps, segs, min_len=1.2, min_angle=MAX_TILT):
    """Long straight walls that are NOT along the axes (a bay, an angled wall - or a room the stitch left rotated).
    Found with a Hough transform on the wall cells the axis-aligned pass did not explain. Deliberately strict."""
    R = maps["Wany"].astype(np.uint8) * 255; H, W = R.shape
    for s in segs:                                           # wipe what is already explained
        p, q = seg_xy(s); cv2.line(R, (int(p[0]), int(p[1])), (int(q[0]), int(q[1])), 0, 9)
    lines = cv2.HoughLinesP(R, 1, np.pi / 360, threshold=int(0.6 * min_len / RES), minLineLength=int(min_len / RES), maxLineGap=int(GAP_FILL / RES))
    if lines is None: return []
    ys, xs = np.nonzero(R); pts = np.stack([xs, ys], 1).astype(np.float64) + 0.5
    cand = []
    for x1, y1, x2, y2 in lines[:, 0].astype(np.float64):
        ang = np.degrees(np.arctan2(y2 - y1, x2 - x1)) % 180.0
        if min(ang % 90.0, 90.0 - ang % 90.0) < min_angle: continue
        cand.append((np.hypot(x2 - x1, y2 - y1), x1 + 0.5, y1 + 0.5, x2 + 0.5, y2 + 0.5))
    out = []
    used = np.zeros(len(pts), bool)
    for L, x1, y1, x2, y2 in sorted(cand, reverse=True):
        d = np.array([x2 - x1, y2 - y1]) / L; nrm = np.array([-d[1], d[0]])
        rel = pts - np.array([x1, y1]); t = rel @ d; off = rel @ nrm
        m = (np.abs(off) <= 2.5) & (t >= -4) & (t <= L + 4) & ~used
        if m.sum() < 0.6 * L: continue
        # least-squares refit on the cells of this wall, then its extent along the fitted direction
        q = pts[m]; c = q.mean(0); _, _, Vt = np.linalg.svd(q - c, full_matrices=False); d2 = Vt[0]; tt = (q - c) @ d2
        prof = np.zeros(int(tt.max() - tt.min()) + 2, bool); prof[(tt - tt.min()).astype(int)] = True
        runs = [(a, b) for a, b in runs_of(fill_gaps(prof, int(GAP_FILL / RES))) if b - a >= min_len / RES]
        if not runs: continue
        a, b = max(runs, key=lambda r: r[1] - r[0]); cov = float(prof[a:b].mean())
        p0 = c + d2 * (tt.min() + a); p1 = c + d2 * (tt.min() + b)
        ang = np.degrees(np.arctan2(d2[1], d2[0])) % 180.0
        if min(ang % 90.0, 90.0 - ang % 90.0) < min_angle or cov < 0.8: continue
        # looked through? sample the far-margin floor-level free map along the wall
        n = int(np.hypot(*(p1 - p0))); sx = np.clip((p0[0] + (p1[0] - p0[0]) * np.arange(n) / n).astype(int), 0, W - 1); sy = np.clip((p0[1] + (p1[1] - p0[1]) * np.arange(n) / n).astype(int), 0, H - 1)
        crossed = float((maps["Flowfar"][sy, sx] >= 2).mean()) if n else 1.0
        used |= m
        if crossed > 0.3: continue
        mid = 0.5 * (p0 + p1); dup = False
        for u in out:            # the other face of a wall already drawn (or its slightly shifted double)
            up, uq = np.array(u["p"]), np.array(u["q"]); ud = (uq - up) / np.linalg.norm(uq - up)
            da = abs((ang - u["angle"] + 90) % 180 - 90); rel_ = mid - up
            if da < 6 and abs(rel_ @ np.array([-ud[1], ud[0]])) < 0.36 / RES and -0.1 * L < rel_ @ ud < np.linalg.norm(uq - up) + 0.1 * L: dup = True
        if dup: continue
        out.append(dict(o="x", p=(float(p0[0]), float(p0[1])), q=(float(p1[0]), float(p1[1])), cov=cov, hcov=1.0, crossed=crossed, thick=0.0, oblique=True, angle=float(ang)))
    return out


# ----------------------------------------------------------------------------- 5. openings
def path_crossings(camc, o, c):
    """Positions along a line (orientation o at across-position c) where the camera path crosses it.
    camc (n,3): x, y in cell coordinates and a 0/1 flag "this camera position is trusted"."""
    ac = camc[:, 0] if o == "v" else camc[:, 1]; al = camc[:, 1] if o == "v" else camc[:, 0]
    out = []
    for k in range(len(ac) - 1):
        d0, d1 = ac[k] - c, ac[k + 1] - c
        if d0 * d1 < 0 and camc[k, 2] > 0 and camc[k + 1, 2] > 0 and abs(d0 - d1) < 1.0 / RES:
            t = d0 / (d0 - d1); out.append(al[k] + t * (al[k + 1] - al[k]))
    return out


def crossed_profile(maps, o, c, a, b, which="Flowfar", thr=2):
    F = oriented(maps[which], o); ci = int(np.floor(c)); a, b = int(round(a)), int(round(b))
    a = max(a, 0); b = min(b, F.shape[0])
    if b <= a: return np.zeros(0, bool)
    return F[a:b, max(0, ci - 1):ci + 2].min(1) >= thr


def cut_path_crossings(segs, camc):
    """A wall the camera walked through is not a wall there: cut a door-sized hole (and say so)."""
    out, holes, conflicts = [], [], []
    half = 0.28 / RES
    for s in segs:
        xs = [p for p in path_crossings(camc, s["o"], s["c"]) if s["a"] + 2 < p < s["b"] - 2]
        if not xs: out.append(s); continue
        keep = np.ones(int(s["b"] - s["a"]) + 1, bool)
        for p in xs:
            keep[max(0, int(p - half - s["a"])):int(p + half - s["a"]) + 1] = False
        if (~keep).mean() > 0.4 or any(r1 - r0 > DOOR_W[1] / RES for r0, r1 in runs_of(~keep)):
            conflicts.append(s); continue          # walked through all over: wall and path contradict each other, draw nothing
        for (r0, r1) in runs_of(keep):
            if r1 - r0 >= MIN_WALL / RES: out.append(dict(s, a=s["a"] + r0, b=s["a"] + r1))
        for (r0, r1) in runs_of(~keep):
            holes.append(dict(o=s["o"], c=s["c"], a=s["a"] + r0, b=s["a"] + r1, type="door", conf=0.7, why="camera path crosses the wall line"))
    return out, holes, conflicts


def t_is_wall(s, t):
    """both sides of the gap are solid: a proper wall piece on at least one side"""
    return max(s["b"] - s["a"], (t["b"] - t["a"]) if t is not None else 0) >= MIN_WALL / RES


def find_openings(segs, maps, camc):
    ops = []
    ctol = 0.13 / RES; gmin, gmax, gdoor, gcorner = DOOR_W[0] / RES, OPEN_W / RES, DOOR_W[1] / RES, 0.8 / RES
    for o in "vh":
        S = sorted([s for s in segs if s["o"] == o], key=lambda s: s["a"]); T = [s for s in segs if s["o"] != o]
        E = oriented(maps["Ox"] if o == "v" else maps["Oy"], o); Hh = oriented(maps["Hx"] if o == "v" else maps["Hy"], o)
        Lt = oriented(maps["Lx"] if o == "v" else maps["Ly"], o); Fa = oriented(maps["Fall"], o)
        cands = []
        for s in S:
            # next collinear segment after s
            nxt = [t for t in S if t is not s and abs(t["c"] - s["c"]) <= ctol and t["a"] >= s["b"] - 1]
            if nxt:
                t = min(nxt, key=lambda t: t["a"]); cands.append((0.5 * (s["c"] + t["c"]), s["b"], t["a"], s, t))
            # or a perpendicular wall just beyond either end (door next to a corner)
            for end, sign in (("b", 1), ("a", -1)):
                per = [t for t in T if t["a"] - 3 <= s["c"] <= t["b"] + 3 and gmin <= sign * (t["c"] - s[end]) <= gdoor]
                if per:
                    t = min(per, key=lambda t: abs(t["c"] - s[end]))
                    lo, hi = sorted((s[end], t["c"]))
                    if not any(abs(u["c"] - s["c"]) <= ctol and overlap(u, dict(a=lo, b=hi)) > 2 for u in S if u is not s):
                        cands.append((s["c"], lo, hi, s, None))
        for c, a, b, s, t in cands:
            g = b - a
            if not (gmin <= g <= gmax): continue
            corner = t is None; solid = max(s["b"] - s["a"], (t["b"] - t["a"]) if t is not None else 0) >= MIN_WALL / RES
            ci = int(np.floor(c)); a_, b_ = int(round(a)), int(round(b)); sl = slice(max(ci - 8, 0), ci + 9); k0 = ci - sl.start
            # seen through at floor level (in a gap there are no wall points on the line, so sight lines that end
            # shortly behind it - on an open door leaf, say - count as well)
            frac = max(float(crossed_profile(maps, o, c, a, b).mean()), float(crossed_profile(maps, o, c, a, b, "Flow").mean())) if b_ > a_ else 0.0
            walked = any(a < p < b for p in path_crossings(camc, o, c))
            wl = (E[a_:b_, sl] >= 3) & (Hh[a_:b_, sl] >= 2)                                       # wall-like columns of points near the gap
            if not wl.size: continue
            online = float(wl[:, max(k0 - 2, 0):k0 + 3].any(1).mean()); behind = wl.copy(); behind[:, max(k0 - 2, 0):k0 + 3] = False
            recess = float(behind.any(1).mean())
            lintel = float((Lt[a_:b_, max(ci - 3, 0):ci + 4].max(1) >= 2).mean())                  # wall above the opening
            looked = min(float((Fa[a_:b_, max(ci - 6, 0):ci].max(1) >= 3).mean()), 1.0) + min(float((Fa[a_:b_, ci + 1:ci + 7].max(1) >= 3).mean()), 1.0)
            kind, conf, why = None, 0.0, ""
            if corner and not solid: continue
            if walked and (not corner or g <= gcorner or lintel >= 0.5): kind, conf, why = "door", 0.95, "walked through"
            elif frac >= 0.5 and not corner: kind, conf, why = "door", 0.8, "gap in a wall, seen through at floor level"
            elif frac >= 0.5 and corner and (g <= gcorner or lintel >= 0.5): kind, conf, why = "door", 0.6, "gap between a wall end and a corner, seen through at floor level"
            elif frac < 0.2 and recess >= 0.7 and online < 0.3 and g <= gdoor: kind, conf, why = "door", 0.6, "recessed surface in a wall gap (closed door or niche)"
            elif solid and looked >= 1.6 and online < 0.25 and recess < 0.25 and (g <= gcorner if corner else g <= gdoor):
                kind, conf, why = "door", 0.5, "gap in a wall with free space on both sides"
            elif solid and looked >= 0.8 and online < 0.25 and recess < 0.25 and (g <= gcorner if corner else g <= gdoor):
                kind, conf, why = "door", 0.4, "door-sized gap in a wall the camera looked at (not seen through)"
            if kind is None: continue
            if lintel >= 0.5: conf = min(conf + 0.1, 0.98); why += ", wall above it"
            if g > gdoor: kind = "opening"
            if t is not None:       # put both wall pieces on one line: a door sits in ONE wall
                ls, lt = s["b"] - s["a"], t["b"] - t["a"]; cc = (s["c"] * ls + t["c"] * lt) / (ls + lt); s["c"] = t["c"] = cc; c = cc
            ops.append(dict(o=o, c=c, a=a, b=b, type=kind, conf=conf, why=why, frac=frac))
        # windows
        Sl = oriented(maps["Sx"] if o == "v" else maps["Sy"], o)
        for s in S:
            mid = crossed_profile(maps, o, s["c"], s["a"], s["b"], "Fmid", 3); low = crossed_profile(maps, o, s["c"], s["a"], s["b"], "Flow", 1)
            ci = int(np.floor(s["c"])); a0 = int(round(s["a"]))
            # (a) low wall between full-height wall (found while tracing the wall)
            for (g0, g1) in s.get("wins", []):
                if g0 < s["a"] or g1 > s["b"]: continue
                seen = float(mid[int(g0) - a0:int(g1) - a0].mean()) if len(mid) else 0.0
                ops.append(dict(o=o, c=s["c"], a=g0, b=g1, type="window", conf=0.75 if seen >= 0.4 else 0.5,
                                why="wall only below sill height between full-height wall" + (", seen through" if seen >= 0.4 else "")))
            # (b) wall stretches looked through above the sill but not at floor level
            if not len(mid) or s["b"] - s["a"] < 0.9 / RES: continue
            sill = Sl[a0:a0 + len(mid), max(ci - 3, 0):ci + 4].max(1) >= 2      # there is wall under the window
            if len(sill) != len(mid): continue
            w = fill_gaps(mid & ~low & sill, 3)
            for (r0, r1) in runs_of(w):
                if 0.35 / RES <= r1 - r0 <= min(2.5 / RES, 0.8 * (s["b"] - s["a"])):
                    ops.append(dict(o=o, c=s["c"], a=s["a"] + r0, b=s["a"] + r1, type="window", conf=0.5, why="seen through above sill height only"))
    # de-duplicate (keep the better-supported one)
    out = []
    for p in sorted(ops, key=lambda p: -p["conf"]):
        if not any(q["o"] == p["o"] and (q["type"] == "window") == (p["type"] == "window") and abs(q["c"] - p["c"]) < 5 and overlap(p, q) > 0.3 * min(p["b"] - p["a"], q["b"] - q["a"]) for q in out):
            out.append(p)
    return out


# ----------------------------------------------------------------------------- 6. rooms
def cluster_positions(v, tol):
    """v: [(position, weight)]. Groups positions closer than tol; each group is represented by its heaviest member
    (a long wall's line wins over the end point of some other wall that happens to fall next to it)."""
    v = sorted(v); out = []
    for x, w in v:
        if out and x - out[-1][0][0] <= tol: out[-1].append((x, w))
        else: out.append([(x, w)])
    return [float(max(g, key=lambda q: q[1])[0]) for g in out]


def find_rooms(segs, ops, maps, G):
    H, W = maps["Fall"].shape
    FM = (maps["Fall"] >= 3).astype(np.uint8)
    FM = cv2.morphologyEx(FM, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)); FM = cv2.morphologyEx(FM, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    I = cv2.integral(FM)
    barriers = segs + [p for p in ops if p["type"] in ("door", "opening")]
    xs = cluster_positions([(s["c"], s["b"] - s["a"]) for s in barriers if s["o"] == "v"] + [(s[e], 0.0) for s in barriers if s["o"] == "h" for e in "ab"], 5.0)
    ys = cluster_positions([(s["c"], s["b"] - s["a"]) for s in barriers if s["o"] == "h"] + [(s[e], 0.0) for s in barriers if s["o"] == "v" for e in "ab"], 5.0)
    xs = [0.0] + [x for x in xs if 2 < x < W - 2] + [float(W)]; ys = [0.0] + [y for y in ys if 2 < y < H - 2] + [float(H)]
    nx, ny = len(xs) - 1, len(ys) - 1
    xi = np.clip(np.round(xs).astype(int), 0, W); yi = np.clip(np.round(ys).astype(int), 0, H)
    frac = np.zeros((ny, nx)); area = np.zeros((ny, nx))
    for j in range(ny):
        for i in range(nx):
            x0, x1, y0, y1 = xi[i], xi[i + 1], yi[j], yi[j + 1]
            ar = max(x1 - x0, 0) * max(y1 - y0, 0); area[j, i] = ar
            if ar > 0: frac[j, i] = (I[y1, x1] - I[y0, x1] - I[y1, x0] + I[y0, x0]) / ar
    inside = (frac >= 0.6) & (area > 0)
    inside[0, :] = inside[-1, :] = False; inside[:, 0] = inside[:, -1] = False

    def cover(o, c, a, b, items):
        """fraction of [a,b] on grid line (o,c) covered by the given segments"""
        if b - a <= 0: return 0.0
        m = np.zeros(int(np.ceil(b - a)) + 1, bool)
        for s in items:
            if s["o"] == o and abs(s["c"] - c) <= 5.5:
                lo, hi = int(np.floor(s["a"] - a)), int(np.ceil(s["b"] - a))
                if hi > 0 and lo < len(m): m[max(lo, 0):hi] = True
        return float(m[:-1].mean()) if len(m) > 1 else 0.0

    # blocked edges
    bv = np.zeros((ny, nx + 1)); bh = np.zeros((ny + 1, nx))        # bv[j,i]: edge on line xs[i] next to row j
    for j in range(ny):
        for i in range(1, nx): bv[j, i] = cover("v", xs[i], ys[j], ys[j + 1], barriers)
    for j in range(1, ny):
        for i in range(nx): bh[j, i] = cover("h", ys[j], xs[i], xs[i + 1], barriers)
    lab = -np.ones((ny, nx), int); n = 0
    for j0 in range(ny):
        for i0 in range(nx):
            if not inside[j0, i0] or lab[j0, i0] >= 0: continue
            st = [(j0, i0)]; lab[j0, i0] = n
            while st:
                j, i = st.pop()
                for dj, di, blk in ((0, 1, bv[j, i + 1]), (0, -1, bv[j, i]), (1, 0, bh[j + 1, i]), (-1, 0, bh[j, i])):
                    jj, ii = j + dj, i + di
                    if 0 <= jj < ny and 0 <= ii < nx and inside[jj, ii] and lab[jj, ii] < 0 and blk < 0.5:
                        lab[jj, ii] = n; st.append((jj, ii))
            n += 1
    rooms = []
    for r in range(n):
        m = lab == r; ar = float(area[m].sum()) * RES * RES
        if ar < 0.8: continue                                   # under roughly 1.5 m2: not a room
        # directed boundary edges (room on the left), then chain into loops
        edges = {}; per = 0.0; backed = 0.0; unb = []
        for j, i in zip(*np.nonzero(m)):
            for (p, q, o, c, a, b, blk, nb) in (
                ((xs[i], ys[j]), (xs[i + 1], ys[j]), "h", ys[j], xs[i], xs[i + 1], bh[j, i], (j - 1, i)),
                ((xs[i + 1], ys[j]), (xs[i + 1], ys[j + 1]), "v", xs[i + 1], ys[j], ys[j + 1], bv[j, i + 1], (j, i + 1)),
                ((xs[i + 1], ys[j + 1]), (xs[i], ys[j + 1]), "h", ys[j + 1], xs[i], xs[i + 1], bh[j + 1, i], (j + 1, i)),
                ((xs[i], ys[j + 1]), (xs[i], ys[j]), "v", xs[i], ys[j], ys[j + 1], bv[j, i], (j, i - 1))):
                jj, ii = nb
                if 0 <= jj < ny and 0 <= ii < nx and m[jj, ii]: continue
                edges.setdefault(p, []).append(q); L = b - a; per += L; backed += L * blk
                if blk < 0.5: unb.append(dict(o=o, c=c, a=a, b=b, other_inside=bool(0 <= jj < ny and 0 <= ii < nx and inside[jj, ii])))
        loops = []
        while edges:
            p0 = next(iter(edges)); loop = [p0]; p = p0
            while True:
                q = edges[p].pop();
                if not edges[p]: del edges[p]
                if q == p0: break
                loop.append(q); p = q
                if p not in edges: break
            loops.append(loop)
        def area2(l): l = np.array(l); return 0.5 * abs(np.dot(l[:, 0], np.roll(l[:, 1], -1)) - np.dot(l[:, 1], np.roll(l[:, 0], -1)))
        loop = max(loops, key=area2)
        # drop collinear vertices
        simp = []
        for k in range(len(loop)):
            a, b, c = loop[k - 1], loop[k], loop[(k + 1) % len(loop)]
            if abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-6: simp.append(b)
        rooms.append(dict(poly=simp, area=ar, backed=backed / max(per, 1e-6), unbacked=unb))
    return rooms, dict(xs=xs, ys=ys, inside=inside, FM=FM)


def inferred_walls(rooms, segs, maps, FM):
    """Outline parts of trusted rooms that have no wall points but where free space ends on a straight line."""
    out = []
    for r in rooms:
        if not r["trusted"]: continue
        for u in r["unbacked"]:
            if u["other_inside"] or u["b"] - u["a"] < MIN_WALL / RES: continue
            F = oriented(FM, u["o"]); ci = int(np.floor(u["c"])); a, b = int(round(u["a"])), int(round(u["b"]))
            if ci < 5 or ci > F.shape[1] - 6: continue
            left = F[a:b, ci - 5:ci - 1].mean(); right = F[a:b, ci + 2:ci + 6].mean()
            if abs(left - right) > 0.7:
                out.append(dict(o=u["o"], c=u["c"], a=u["a"], b=u["b"], cov=0.0, hcov=0.0, crossed=0.0, thick=0.0, inferred=True))
    # join collinear touching pieces
    out.sort(key=lambda s: (s["o"], round(s["c"], 1), s["a"])); merged = []
    for s in out:
        if merged and merged[-1]["o"] == s["o"] and abs(merged[-1]["c"] - s["c"]) < 1 and s["a"] - merged[-1]["b"] < 1.5: merged[-1]["b"] = s["b"]
        else: merged.append(s)
    return merged


# ----------------------------------------------------------------------------- output
def seg_xy(s):
    """end points in continuous cell coordinates"""
    if s["o"] == "x": return (s["p"], s["q"])
    return ((s["c"], s["a"]), (s["c"], s["b"])) if s["o"] == "v" else ((s["a"], s["c"]), (s["b"], s["c"]))


def render_overlay(path, D, G, maps, segs, ops, rooms, camc, title):
    S = 4; H, W = maps["Fall"].shape
    P, tr = D["P"], D["tr"]; z = P[:, 2]
    canvas = np.full((H, W, 3), 255, np.float32)
    fl = np.abs(z) < 0.12; ij = G.ij(P[fl, :2]); ok = (ij[:, 0] >= 0) & (ij[:, 0] < W) & (ij[:, 1] >= 0) & (ij[:, 1] < H)
    canvas[ij[ok, 1], ij[ok, 0]] = D["rgb"][fl][ok][:, ::-1]
    canvas = 0.18 * canvas + 0.82 * 255
    wb = (z > 0.35) & (z < 1.5)
    for m, strength, pct in ((wb & ~tr, 0.22, 90), (wb & tr, 0.95, 70)):
        d = G.acc(P[m, :2])
        if (d > 0).any():
            v = np.clip(d / max(np.percentile(d[d > 0], pct), 1e-6), 0, 1); canvas *= (1 - strength * v[..., None])
    img = cv2.resize(canvas.astype(np.uint8), (W * S, H * S), interpolation=cv2.INTER_NEAREST)
    px = lambda p: (int(round(p[0] * S)), int(round(p[1] * S)))
    # rooms: soft tint
    tint = img.copy(); pal = [(255, 200, 120), (140, 230, 255), (170, 255, 170), (255, 170, 220), (200, 200, 255), (160, 255, 230), (230, 220, 150)]
    for k, r in enumerate(rooms):
        if r["trusted"]: cv2.fillPoly(tint, [np.array([px(p) for p in r["poly"]], np.int32)], pal[k % len(pal)])
    img = cv2.addWeighted(tint, 0.35, img, 0.65, 0)
    for k in range(1, len(camc)):
        okk = camc[k - 1, 2] > 0 and camc[k, 2] > 0
        cv2.line(img, px(camc[k - 1]), px(camc[k]), (200, 130, 40) if okk else (215, 205, 190), 1, cv2.LINE_AA)
    for s in segs:
        p, q = seg_xy(s)
        if s.get("inferred"):
            n = max(int(np.hypot(q[0] - p[0], q[1] - p[1]) / 6), 1)
            for k in range(0, n, 2):
                u = (p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n); v = (p[0] + (q[0] - p[0]) * (k + 1) / n, p[1] + (q[1] - p[1]) * (k + 1) / n)
                cv2.line(img, px(u), px(v), (0, 140, 255), 3, cv2.LINE_AA)
        else:
            col = (0, 0, 230) if s["support"] >= 0.5 else (60, 60, 255) if s["support"] >= 0.3 else (130, 130, 255)
            if s.get("oblique"): col = (200, 0, 200)
            cv2.line(img, px(p), px(q), col, 5 if s["support"] >= 0.5 else 3, cv2.LINE_AA)
    for o in ops:
        p, q = seg_xy(o); col = (0, 170, 0) if o["type"] != "window" else (230, 120, 0)
        if o.get("conf", 1) < 0.5:          # weak evidence: dotted
            n = max(int(np.hypot(q[0] - p[0], q[1] - p[1]) / 2.5), 1)
            for k in range(n + 1): cv2.circle(img, px((p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n)), 2, col, -1, cv2.LINE_AA)
        else: cv2.line(img, px(p), px(q), col, 4, cv2.LINE_AA)
    img = img[::-1].copy()
    if img.shape[1] < 900: img = cv2.copyMakeBorder(img, 0, 0, 0, 900 - img.shape[1], cv2.BORDER_CONSTANT, value=(255, 255, 255))
    img = cv2.copyMakeBorder(img, 0, 30, 0, 0, cv2.BORDER_CONSTANT, value=(255, 255, 255))
    L = int(S / RES)
    cv2.rectangle(img, (0, 0), (img.shape[1], 26), (255, 255, 255), -1)
    cv2.putText(img, title, (8, 18), 0, 0.5, (30, 30, 30), 1, cv2.LINE_AA)
    y = img.shape[0] - 14
    cv2.line(img, (14, y), (14 + L, y), (120, 60, 0), 4); cv2.putText(img, "camera height (~1.4 m)", (14, y - 8), 0, 0.45, (120, 60, 0), 1, cv2.LINE_AA)
    x = 14 + L + 40
    for txt, col in (("wall", (0, 0, 230)), ("oblique wall", (200, 0, 200)), ("inferred wall", (0, 140, 255)), ("door", (0, 170, 0)), ("window", (230, 120, 0))):
        cv2.line(img, (x, y), (x + 26, y), col, 4); cv2.putText(img, txt, (x + 32, y + 4), 0, 0.45, (30, 30, 30), 1, cv2.LINE_AA); x += 60 + 9 * len(txt)
    cv2.imwrite(str(path), img)


def write_plan(svg_path, png_path, hc, walls, ops, rooms):
    """The clean drawing (walls only, no points), from the very numbers that go into walls.json.
    Written twice: plan.svg for the client and plan.png as a quick-look raster of the same geometry."""
    pts = [(w["x1"], w["y1"]) for w in walls] + [(w["x2"], w["y2"]) for w in walls] + [tuple(p) for r in rooms for p in r["polygon"]]
    if not pts: pts = [(0, 0), (1, 1)]
    pts = np.array(pts); lo = pts.min(0) - 0.5 * hc; hi = pts.max(0) + 0.5 * hc
    sc = 900.0 / max(hi[0] - lo[0], hi[1] - lo[1]); Wp, Hp = (hi - lo) * sc; Wc = max(Wp, 620.0)      # canvas wide enough for the legend
    X = lambda x: (x - lo[0]) * sc; Y = lambda y: (hi[1] - y) * sc
    wt = max(0.09 * hc * sc, 3)
    L = lambda w, extra: f'<line x1="{X(w["x1"]):.1f}" y1="{Y(w["y1"]):.1f}" x2="{X(w["x2"]):.1f}" y2="{Y(w["y2"]):.1f}" {extra}/>'
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{Wc:.0f}" height="{Hp + 48:.0f}" viewBox="0 0 {Wc:.0f} {Hp + 48:.0f}">',
         '<rect width="100%" height="100%" fill="white"/>']
    img = np.full((int(Hp) + 48, int(Wc), 3), 255, np.uint8)
    P = lambda x, y: (int(round(X(x))), int(round(Y(y))))
    for r in rooms:
        o.append('<polygon points="' + " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in r["polygon"]) + '" fill="#f3efe6" stroke="none"/>')
        cv2.fillPoly(img, [np.array([P(x, y) for x, y in r["polygon"]], np.int32)], (230, 239, 243))
        cx, cy = np.mean(r["polygon"], 0)
    for w in walls:
        if w.get("inferred"):
            o.append(L(w, f'stroke="#999" stroke-width="{wt * 0.5:.1f}" stroke-dasharray="{wt:.1f},{wt:.1f}"'))
            n = max(int(np.hypot(X(w["x2"]) - X(w["x1"]), Y(w["y2"]) - Y(w["y1"])) / wt), 1)
            for k in range(0, n, 2):
                f0, f1 = k / n, (k + 1) / n
                cv2.line(img, P(w["x1"] + (w["x2"] - w["x1"]) * f0, w["y1"] + (w["y2"] - w["y1"]) * f0), P(w["x1"] + (w["x2"] - w["x1"]) * f1, w["y1"] + (w["y2"] - w["y1"]) * f1), (153, 153, 153), max(int(wt * 0.5), 1), cv2.LINE_AA)
    for w in walls:
        if not w.get("inferred"):
            o.append(L(w, f'stroke="#222" stroke-width="{wt:.1f}" stroke-linecap="square"'))
            cv2.line(img, P(w["x1"], w["y1"]), P(w["x2"], w["y2"]), (34, 34, 34), int(round(wt)), cv2.LINE_8)
    for p in ops:
        col, bgr = ("#3b82c4", (196, 130, 59)) if p["type"] == "window" else ("#2a9d4a", (74, 157, 42))
        dash = ' stroke-dasharray="3,3"' if p.get("confidence", 1) < 0.5 else ""
        o.append(L(p, f'stroke="white" stroke-width="{wt * 1.2:.1f}"'))
        o.append(L(p, f'stroke="{col}" stroke-width="{max(wt * 0.3, 1.5):.1f}"{dash}'))
        cv2.line(img, P(p["x1"], p["y1"]), P(p["x2"], p["y2"]), (255, 255, 255), int(round(wt * 1.2)) + 1, cv2.LINE_8)
        cv2.line(img, P(p["x1"], p["y1"]), P(p["x2"], p["y2"]), bgr, max(int(wt * 0.3), 2), cv2.LINE_AA)
    o.append(f'<line x1="12" y1="{Hp + 14:.0f}" x2="{12 + hc * sc:.0f}" y2="{Hp + 14:.0f}" stroke="#555" stroke-width="3"/>')
    o.append(f'<text x="{20 + hc * sc:.0f}" y="{Hp + 19:.0f}" font-family="sans-serif" font-size="13" fill="#555">camera height (about 1.4 m)</text>')
    o.append(f'<text x="12" y="{Hp + 40:.0f}" font-family="sans-serif" font-size="13" fill="#555">green: door / opening &#8212; blue: window &#8212; dashed grey: inferred wall (free space ends here, no wall points)</text>')
    o.append("</svg>")
    open(svg_path, "w").write("\n".join(o))
    cv2.line(img, (12, int(Hp) + 14), (12 + int(hc * sc), int(Hp) + 14), (85, 85, 85), 3)
    cv2.putText(img, "camera height (about 1.4 m)", (20 + int(hc * sc), int(Hp) + 19), 0, 0.45, (85, 85, 85), 1, cv2.LINE_AA)
    cv2.putText(img, "green: door / opening   blue: window   dashed grey: inferred wall (free space ends, no wall points)", (12, int(Hp) + 40), 0, 0.42, (85, 85, 85), 1, cv2.LINE_AA)
    cv2.imwrite(str(png_path), img)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("cloud"); ap.add_argument("out"); ap.add_argument("--debug", action="store_true")
    ap.add_argument("--frames", default="", help="A:B = use only frames A..B (to look at one part of the walkthrough)")
    ap.add_argument("--no-oblique", dest="no_oblique", action="store_true", help="draw axis-aligned walls only")
    a = ap.parse_args(); t0 = time.time()
    out = pathlib.Path(a.out); out.mkdir(parents=True, exist_ok=True)
    D = load(a.cloud, a.frames); hc = D["hc"]
    G, maps = build_maps(D)
    # camera positions in cell coordinates + "trusted" flag (the frame has a fair share of trusted points)
    nfr = int(max(D["fid"].max(), D["cfid"].max())) + 1
    tot = np.bincount(D["fid"], minlength=nfr); good = np.bincount(D["fid"][D["tr"]], minlength=nfr)
    cam_ok = (good[D["cfid"]] >= 0.3 * np.maximum(tot[D["cfid"]], 1)) & (tot[D["cfid"]] > 0)
    camc = np.concatenate([(D["cam"][:, :2] - G.lo) / RES, cam_ok[:, None].astype(np.float64)], 1)
    raw = extract_segments(maps, "v") + extract_segments(maps, "h")
    n_raw = len(raw)
    frame_votes(raw, maps)
    is_ghost = lambda s: s["crossed"] > 0.45 and s["n_thru"] >= 0.5 * s["n_saw"]      # looked through by about as many frames as saw it
    ghosts = [s for s in raw if is_ghost(s)]
    segs = [s for s in raw if not is_ghost(s)]
    segs = merge_parallel(segs, maps)
    segs = snap_ends(segs)
    segs = prune_stubs(segs)
    segs, holes, conflicts = cut_path_crossings(segs, camc)
    ops = find_openings(segs, maps, camc)
    ops += [h for h in holes if not any(q["o"] == h["o"] and abs(q["c"] - h["c"]) < 5 and overlap(h, q) > 0 for q in ops)]
    # support: how much of the length has wall points, how tall they stand, how little it was looked through,
    # and whether more than a frame or two saw it
    for s in segs:
        votes = 1.0 - 0.6 * min(1.0, s.get("n_thru", 0) / max(s.get("n_saw", 1), 1))        # frames that looked through it count against it
        s["support"] = float(np.clip(s["cov"] * (0.5 + 0.5 * min(1.0, s["hcov"] / 0.7)) * (1 - s["crossed"]) * min(1.0, (1 + s.get("n_saw", 3)) / 4.0) * votes, 0, 1))
    rooms, cx = find_rooms(segs, ops, maps, G)
    for r in rooms: r["trusted"] = bool(r["backed"] >= 0.6)
    inf = inferred_walls(rooms, segs, maps, cx["FM"])
    obl = oblique_walls(maps, segs) if not a.no_oblique else []
    for s in obl: s["support"] = float(np.clip(0.8 * s["cov"] * (1 - s["crossed"]), 0, 1))
    U = D["P"][~D["tr"] & (D["P"][:, 2] > Z_WALL[0]) & (D["P"][:, 2] < Z_WALL[1])]
    Ou = G.acc(U[:, :2]) if len(U) else np.zeros_like(maps["Fall"])
    for s in inf:        # no trusted wall points here; untrusted ones lining up raise the support a little
        E = oriented(Ou, s["o"]); ci = int(np.floor(s["c"]))
        cov = float((E[int(s["a"]):int(s["b"]), max(ci - 4, 0):ci + 5].max(1) >= 3).mean()) if s["b"] - s["a"] >= 1 else 0.0
        s["support"] = 0.1 + 0.15 * cov
    allsegs = segs + obl + inf

    Rt = D["R"].T.astype(np.float64)
    def world(p): q = (G.lo + np.asarray(p, float) * RES) @ Rt.T * hc; return [round(float(q[0]), 4), round(float(q[1]), 4)]
    walls = []
    for s in allsegs:
        p, q = seg_xy(s); (x1, y1), (x2, y2) = world(p), world(q)
        w = dict(x1=x1, y1=y1, x2=x2, y2=y2, support=round(s["support"], 3))
        if "n_saw" in s: w["frames_saw"] = s["n_saw"]; w["frames_looked_through"] = s["n_thru"]
        if s.get("inferred"): w["inferred"] = True
        if s.get("oblique"): w["oblique"] = True
        if s.get("thick", 0) > 2: w["thickness"] = round(float(s["thick"] * RES * hc), 3)
        walls.append(w)
    openings = []
    for o in ops:
        p, q = seg_xy(o); (x1, y1), (x2, y2) = world(p), world(q)
        openings.append(dict(type=o["type"], x1=x1, y1=y1, x2=x2, y2=y2, width=round(float((o["b"] - o["a"]) * RES * hc), 3), confidence=o.get("conf", 0.5), evidence=o["why"]))
    jrooms = [dict(polygon=[world(p) for p in r["poly"]], area=round(r["area"] * hc * hc, 3), outline_backed_by_walls=round(r["backed"], 3)) for r in rooms if r["trusted"]]
    info = dict(hc_trusted_frames=round(hc, 4), yaw_refinement_deg=round(D["yaw"], 2), trusted_point_fraction=round(float(D["tr"].mean()), 3), sight_lines=int(maps["nrays"]),
untrusted_frames=int((~cam_ok).sum()), frames=int(len(cam_ok)), raw_segments=n_raw, ghost_segments_dropped=len(ghosts), walls_dropped_walked_through=len(conflicts), trusted_camera_fraction=round(float(cam_ok.mean()), 3), oblique_walls=len(obl), rooms_found=len(rooms), rooms_trusted=len(jrooms),
                note=D["note"], seconds=round(time.time() - t0, 1))
    notes = []
    if (~cam_ok).any(): notes.append(f"{int((~cam_ok).sum())} of {len(cam_ok)} frames have no trusted geometry: walls seen only in those frames are missing or drawn as 'inferred'")
    if ghosts: notes.append(f"{len(ghosts)} wall candidates were dropped because sight lines pass through them (typical for a doubled / misplaced part of the stitch)")
    if conflicts: notes.append(f"{len(conflicts)} wall candidates were dropped because the camera path runs through them")
    if obl: notes.append(f"{len(obl)} walls are not along the main axes (flagged oblique): a real angled wall or a part of the stitch that is rotated")
    if D["note"]: notes.append(D["note"])
    # walls.json: units "world" (same as the cloud), hc = camera height in those units.
    #  walls[]:    x1,y1,x2,y2, support 0..1; optional thickness (two faces seen), inferred (no wall points, free space ends
    #              here on a room outline), oblique, frames_saw / frames_looked_through (the votes behind the ghost test)
    #  rooms[]:    polygon (closed, rectilinear), area in world units squared, outline_backed_by_walls 0..1
    #  openings[]: type door | opening | window, x1,y1,x2,y2, width, confidence 0..1, evidence (plain words)
    #  hc is the value stored in the cloud; info.hc_trusted_frames is the camera height over frames with trusted geometry
    #  (the one used here for all height bands) - they differ when junk frames sit at another scale.
    json.dump(dict(units="world", hc=D["hc_in"], walls=walls, rooms=jrooms, openings=openings, notes=notes, info=info), open(out / "walls.json", "w"), indent=1)
    title = f"{pathlib.Path(a.cloud).parent.name}: {len(segs)} walls, {len(obl)} oblique, {len(inf)} inferred, {sum(o['type'] != 'window' for o in ops)} doors/openings, {sum(o['type'] == 'window' for o in ops)} windows, {len(jrooms)} rooms"
    render_overlay(out / "overlay.png", D, G, maps, allsegs, ops, rooms, camc, title)
    write_plan(out / "plan.svg", out / "plan.png", hc, walls, openings, jrooms)
    if a.debug:
        H, W = maps["Fall"].shape; S = 4
        occ = np.clip(maps["Oall"] / 6, 0, 1); fr = np.clip(maps["Fall"] / 8, 0, 1); low = np.clip(maps["Flow"] / 4, 0, 1)
        rgb = np.stack([1 - occ, 1 - 0.35 * fr * (1 - occ) - 0.3 * low * (1 - occ), 1 - occ * 0.0 - 0.0 * fr], -1)   # BGR: magenta = free, darker = floor-level free, green = wall points
        rgb[..., 2] = 1 - occ
        im = cv2.resize((255 * np.clip(rgb, 0, 1)).astype(np.uint8), (W * S, H * S), interpolation=cv2.INTER_NEAREST)
        for s in ghosts:
            p, q = seg_xy(s); cv2.line(im, (int(p[0] * S), int(p[1] * S)), (int(q[0] * S), int(q[1] * S)), (0, 160, 255), 2)
        for x in cx["xs"]: cv2.line(im, (int(x * S), 0), (int(x * S), H * S), (200, 200, 200), 1)
        for y in cx["ys"]: cv2.line(im, (0, int(y * S)), (W * S, int(y * S)), (200, 200, 200), 1)
        cv2.imwrite(str(out / "debug_maps.png"), im[::-1])
    print(json.dumps(info))


if __name__ == "__main__":
    main()
