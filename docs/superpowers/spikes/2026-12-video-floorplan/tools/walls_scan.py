"""Right-angle line scan wall drafter: stitched point cloud -> floor-plan wall segments.

usage: python walls.py CLOUD.npz OUT_DIR [--debug] [--main-direction-only]
  CLOUD.npz  the cloud written by tools/evalstitch.py (canonical world: +z up, floor z=0, walls roughly along x / y)
  writes     OUT_DIR/walls.json   {"units","hc","yaw_deg","walls":[{x1,y1,x2,y2,support,...}],"rooms":[...],"openings":[...],"info":{...}}
             OUT_DIR/overlay.png  walls on top of the top-down point picture (red = support >= 0.6, orange = weaker)
             OUT_DIR/plan.svg     the clean drawing (walls, openings, rooms), turned upright
  --debug    also draws raw line-scan segments (green) and dropped candidates (magenta, with length L, support S,
             see-through share T, number of joins J) and writes OUT_DIR/debug_scan*.png (evidence per direction + free space)
  --main-direction-only   ignore parts of the cloud whose walls are rotated >= 6 deg against the main direction

How it works (all lengths internally in units of hc = camera height, about 1.4 m):
 1. yaw refinement: peak of the histogram of horizontal normal directions modulo 90 deg (trusted points only).
    If there are several peaks (parts of a bad stitch are rotated against each other) the strong peak closest to 0
    is the main direction; frames belonging to another peak are scanned separately in their own direction and
    their walls are reported with support capped at 0.5 and a "rotated_part_deg" field.
 2. wall evidence: points at wall height with a horizontal normal, split into the 4 axis directions (+x,-x,+y,-y).
    For each direction a grid (offset across, position along, height) is filled with confidence-weighted counts
    (a trusted point weighs 1, a point with confidence ~1 only 0.1). An (offset, along) cell is wall when it is
    occupied over most of the height range from 0.3 hc to just below the ceiling: walls are floor-to-ceiling,
    furniture and strays are not; a door header alone (nothing below 1.4 hc) is not a wall.
 3. line scan: the 1D histogram over the offset gives wall lines (greedy: strongest peak first, its evidence is
    removed, repeat); the occupied runs along each line give segments.
 4. near-duplicates (two faces of one wall, doubled copies from a bad stitch, the staircase a slightly rotated
    wall leaves) are merged; offsets that nearly agree are put on one common line.
 5. the camera path crossing a wall cuts a door; camera rays that pass through a wall line are evidence against
    it (long see-through stretches are cut out, mostly see-through walls are dropped).
 6. ends are extended / trimmed to the nearest perpendicular wall so corners meet; collinear pieces are joined across
    gaps that nothing shows to be open; hidden corners are guessed over short unobserved distances; short dangling
    pieces, weakly supported pieces and pieces that stop well below the ceiling (furniture, door leaves) are dropped.
 7. bonus: openings (door = camera walked through a gap in a wall line, opening = camera saw through it,
    window = wall below and above but nothing at eye height) and rooms (rectangles between wall lines, joined
    where no wall or door separates them, reported only if >= 90 % of the outline is wall (support >= 0.5) or door).
support (0..1) = share of the wall's length that has full-height evidence, averaged between "all points" and
"trusted points only", times (1 - share that camera rays pass through). Walls made only of untrusted points
therefore cannot exceed 0.5; guessed extensions lower it.
"""
import sys, json, pathlib, argparse, numpy as np, cv2

# ---------------- parameters (hc units unless stated) ----------------
Z0, Z1, DZ = 0.30, 1.70, 0.10      # height band used as "wall height" and its vertical cell
ZEYE = 1.40                        # 0.9..1.4 hc: around eye height, below door headers and inside window openings
ZSPLIT = 0.90                      # below: often hidden by furniture / under windows; above: the reliable part
DP, DA = 0.02, 0.04                # grid cell across / along a wall
NRM_AX = 0.90                      # |normal . axis| needed to count for that axis
NRM_Z = 0.30                       # max |normal_z| for a wall point
W0 = 1.5                           # weighted points for a full cell (a trusted point weighs 1, an untrusted one WMIN)
WMIN = 0.10
BAND = 2                           # half width (cells) of a wall line when collecting its points
T_ON, GAP_CLOSE, MIN_RUN = 0.35, 0.24, 0.20
PEAK_MIN = 0.20                    # a line needs at least this much summed wall evidence (length)
MERGE_D, MERGE_GAP, MERGE_SPAN = 0.22, 0.15, 0.40
ALIGN_D = 0.09                     # offsets closer than this share one line
EXT = 0.35                         # how far an end may move to meet a perpendicular wall
MIN_SUPPORT = 0.35                 # walls below this are not drawn (a wall made only of untrusted points can reach 0.5 at most)
BRIDGE_MAX = 1.5                   # longest unobserved gap bridged between two collinear wall pieces
HIDDEN_EXT = 1.0                   # ... and how far through space that no camera ray ever crossed (a guessed, hidden corner)
DOOR_HALF = 0.30                   # half width cut out where the camera walks through a wall
FCELL = 0.05                       # free-space grid cell

def runs_of(on):
    d = np.diff(np.concatenate([[0], on.astype(np.int8), [0]]))
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))      # [start, end)

def find_runs(prof):
    on = prof > T_ON
    r = runs_of(on)
    for (a, b), (c, d) in zip(r[:-1], r[1:]):                              # close small gaps
        if (c - b) * DA <= GAP_CLOSE: on[b:c] = True
    return [(a, b) for a, b in runs_of(on) if (b - a) * DA >= MIN_RUN and prof[a:b].mean() > 0.45]

def refine_yaw(N, w):
    """Main wall direction modulo 90 deg, in (-45, 45]. Returns (yaw, modes); modes = [(angle, strength relative to the strongest)].
    If the cloud has several directions (parts of a bad stitch are rotated), the strong one closest to 0 wins,
    because the input is supposed to be roughly axis-aligned already."""
    th = np.degrees(np.arctan2(N[:, 1], N[:, 0])) % 90
    h, e = np.histogram(th, bins=360, range=(0, 90), weights=w)
    k = np.exp(-0.5 * (np.arange(-12, 13) / 4.0) ** 2); hs = np.convolve(np.concatenate([h[-12:], h, h[:12]]), k, "valid")
    pk = [i for i in range(360) if hs[i] >= hs[i - 1] and hs[i] > hs[(i + 1) % 360] and hs[i] >= 0.25 * hs.max()
          and hs[i] == max(hs[(i + j) % 360] for j in range(-12, 13))]                        # local maxima at least 3 deg apart
    ang = lambda i: ((i + 0.5) * 0.25 + 45) % 90 - 45
    modes = sorted([(round(float(ang(i)), 1), round(float(hs[i] / hs.max()), 2)) for i in pk], key=lambda q: -q[1])
    strong = [i for i in pk if hs[i] >= 0.5 * hs.max()]                     # the main direction is one of the strong peaks
    best = min(strong, key=lambda i: abs(ang(i))) if strong else int(np.argmax(hs)); pk0 = (best + 0.5) * 0.25
    d = (th - pk0 + 45) % 90 - 45; m = np.abs(d) < 3
    yaw = pk0 + (np.average(d[m], weights=w[m]) if m.any() and w[m].sum() > 0 else 0)
    return float((yaw + 45) % 90 - 45), modes

class Wall:
    __slots__ = "o p a0 a1 prof sign thick nj att seen".split()
    def __init__(s, o, p, a0, a1, prof, sign):
        # prof: (6, n_along) profiles along the wall line: evidence from all points, from trusted points only, top band,
        # upper-middle band, low band (below 0.9 hc), eye band (0.9..1.4 hc)
        s.o, s.p, s.a0, s.a1, s.prof, s.sign, s.thick, s.nj, s.att, s.seen = o, p, a0, a1, prof, sign, 0.0, 0, [False, False], 0.0
    @property
    def length(s): return s.a1 - s.a0

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("cloud"); ap.add_argument("out"); ap.add_argument("--debug", action="store_true"); ap.add_argument("--main-direction-only", action="store_true")
    a = ap.parse_args(); out = pathlib.Path(a.out); out.mkdir(parents=True, exist_ok=True)
    z = np.load(a.cloud); hc = float(z["hc"])
    P = z["xyz"].astype(np.float32) / hc; N = z["nrm"].astype(np.float32); cf = z["conf"].astype(np.float32)
    fid = z["fid"]; cam = z["cam"].astype(np.float32) / hc; cfid = z["cam_fid"]; rgb = z["rgb"]
    lut = np.zeros(int(max(fid.max(), cfid.max())) + 1, int); lut[cfid] = np.arange(len(cfid)); Cp = cam[lut[fid]]
    N = N * np.sign(((Cp - P) * N).sum(1, keepdims=True) + 1e-12)          # normals face the camera that saw them
    w = np.clip((cf - 1) / 1.5, WMIN, 1.0)
    wallm = (P[:, 2] > Z0) & (P[:, 2] < Z1) & (np.abs(N[:, 2]) < NRM_Z)
    info = {"points": int(len(P)), "wall_points": int(wallm.sum()), "trusted_fraction": round(float((cf > 1.5).mean()), 3)}

    # ---- 1. yaw
    wy = np.clip((cf[wallm] - 1.2) / 1.5, 0, 1)                             # trusted points only decide the direction ...
    if wy.sum() < 2000: wy = w[wallm]                                       # ... unless there are hardly any
    fsum = np.bincount(lut[fid[wallm]], weights=wy, minlength=len(cam))[lut[fid[wallm]]]
    wyn = np.where(fsum > 50, wy / np.maximum(fsum, 1e-9), 0.0)             # every frame counts the same, however close it was to a wall
    if wyn.sum() < 3: wyn = wy
    yaw0, modes = refine_yaw(N[wallm], wyn) if wallm.sum() >= 500 else (0.0, [])
    info["wall_direction_modes_deg"] = modes                               # more than one entry: parts of the cloud are rotated against each other
    def scan(yaw, pm, cmask, info, tag):
        """the whole line scan for one wall direction `yaw`, using the points in mask pm (frames of that direction)"""
        c, s = np.cos(np.radians(yaw)), np.sin(np.radians(yaw)); wm = wallm & pm; info = info if info is not None else {}
        if wm.sum() < 500:                                                  # nothing to work with
            info.update(yaw_deg=round(yaw, 2), note="too few wall-height points with a horizontal normal"); c_ = np.array([[c, s], [-s, c]], np.float32)
            return dict(jw=[], jo=[], jr=[], Rz=c_, yaw=yaw, raw=[], dropped=[])
        Rz = np.array([[c, s], [-s, c]], np.float32)                           # world -> scan frame (rotate by -yaw)
        Q = P[:, :2] @ Rz.T; Nq = N[:, :2] @ Rz.T; camq = cam[:, :2] @ Rz.T
        info["yaw_deg"] = round(yaw, 2)
        lo = np.percentile(Q[wm], 0.2, axis=0) - 0.5; hi = np.percentile(Q[wm], 99.8, axis=0) + 0.5
        cm = (N[:, 2] < -0.9) & (P[:, 2] > 1.3) & (P[:, 2] < 2.6) & pm; zc = None  # ceiling: surfaces facing down, above the camera
        if (cm & (cf > 1.5)).sum() > 3000: cm &= cf > 1.5                       # trusted points decide if there are enough
        if cm.sum() > 3000:                                                     # lowest strong peak: with scale drift the ceiling
            hh, ee = np.histogram(P[cm, 2], bins=65, range=(1.3, 2.6))          # height varies, and the band must stay below it
            hh = np.convolve(hh, [1, 1, 1], "same"); zc = float(ee[int(np.flatnonzero(hh >= 0.4 * hh.max())[0])] + 0.03)
        z1 = float(np.clip(zc - 0.08, 1.5, 2.4)) if zc else Z1                  # wall band goes up to just below the ceiling
        NZ = int(round((z1 - Z0) / DZ)); nL = int(round((ZSPLIT - Z0) / DZ)); nT = 3; nM = int(round((ZEYE - Z0) / DZ))
        info["ceiling_hc"] = round(zc, 2) if zc else None
        wm = (P[:, 2] > Z0) & (P[:, 2] < Z0 + NZ * DZ) & (np.abs(N[:, 2]) < NRM_Z) & pm
        wtr = np.where(cf > 1.3, w, 0.0)                                        # trusted points only

        # ---- free space: how many camera rays (to trusted wall-height points) pass over each floor cell
        fn = np.ceil((hi - lo) / FCELL).astype(int) + 1
        rm = np.flatnonzero(wm); rng = np.random.default_rng(0); rsub = rng.choice(rm, min(len(rm), 400000), replace=False)
        A = camq[lut[fid[rsub]]]; B = Q[rsub]; L = np.linalg.norm(B - A, axis=1); keep = L > 0.4
        A, B, L = A[keep], B[keep], L[keep]; wr = w[rsub][keep].astype(np.float64); F = np.zeros(fn[0] * fn[1], np.float32)      # wr: trust in each ray
        tt = np.linspace(0, 1, 72, dtype=np.float32)[None, :] * ((L - 0.25) / L)[:, None]       # stop 0.25 short of the hit
        prev = None
        for k in range(tt.shape[1]):
            q = A + (B - A) * tt[:, k:k + 1]; ij = np.floor((q - lo) / FCELL).astype(int)
            ok = (ij[:, 0] >= 0) & (ij[:, 0] < fn[0]) & (ij[:, 1] >= 0) & (ij[:, 1] < fn[1]); fl = ij[:, 0] * fn[1] + ij[:, 1]
            new = ok if prev is None else ok & (fl != prev); prev = fl
            F += np.bincount(fl[new], weights=wr[new], minlength=len(F))[:len(F)]
        F = F.reshape(fn[0], fn[1]) * (len(rm) / max(len(rsub), 1))
        F_ref = float(np.percentile(F[F > 0], 75)) if (F > 0).any() else 1.0   # a typical well-observed free cell

        def free_along(o, p, a0, a1):
            """ray count along the wall line (max over +-1 cell across), sampled every FCELL"""
            aa = np.arange(a0 + FCELL / 2, a1, FCELL)
            if not len(aa): return np.zeros(0)
            ia = np.clip(((aa - lo[1 - o]) / FCELL).astype(int), 0, fn[1 - o] - 1); ip = int((p - lo[o]) / FCELL)
            v = np.zeros(len(aa))
            for d in (-1, 0, 1):
                j = min(max(ip + d, 0), fn[o] - 1); v = np.maximum(v, F[j, ia] if o == 0 else F[ia, j])
            return v

        # ---- 2+3. evidence grids and greedy line scan, per direction
        walls = []; Emaps = {}
        for o in (0, 1):                       # o = axis of the wall normal (0: wall runs along y, 1: along x)
            n_p = int(np.ceil((hi[o] - lo[o]) / DP)) + 1; n_a = int(np.ceil((hi[1 - o] - lo[1 - o]) / DA)) + 1
            for sg in (1, -1):
                m = wm & (Nq[:, o] * sg > NRM_AX)
                ip = ((Q[m, o] - lo[o]) / DP).astype(int); ia = ((Q[m, 1 - o] - lo[1 - o]) / DA).astype(int); iz = ((P[m, 2] - Z0) / DZ).astype(int)
                ok = (ip >= 0) & (ip < n_p) & (ia >= 0) & (ia < n_a) & (iz >= 0) & (iz < NZ)
                flat = (ip[ok] * n_a + ia[ok]) * NZ + iz[ok]
                def occ(wts):
                    G = np.bincount(flat, weights=wts, minlength=n_p * n_a * NZ).reshape(n_p, n_a, NZ)
                    G3 = G.copy(); G3[1:] += G[:-1]; G3[:-1] += G[1:]              # 3 cells across (noise of the surface) ...
                    G9 = G3.copy(); G9[:, 1:] += G3[:, :-1]; G9[:, :-1] += G3[:, 1:]  # ... and 3 along (far walls are sampled thinly)
                    return np.minimum(G9 / W0, 1.0)
                def evid(O_):
                    """wall evidence 0..1: occupied over the height range; a door header alone (nothing below 1.4 hc) is not a wall"""
                    body = np.maximum(O_[:, :, :nL].mean(2), O_[:, :, nL:nM].mean(2)) >= 0.25
                    return np.minimum(1.0, 0.4 * O_[:, :, :nL].mean(2) + 0.8 * O_[:, :, nL:].mean(2)) * body
                O = occ(w[m][ok]); E = evid(O); Etr = evid(occ(wtr[m][ok])); top = O[:, :, -nT:].mean(2); mid = O[:, :, nL:-nT].mean(2)
                low = O[:, :, :nL].mean(2); eye = O[:, :, nL:nM].mean(2)
                Emaps[(o, sg)] = E.copy()
                for _ in range(400):
                    H = E.sum(1) * DA; i = int(np.argmax(H))
                    if H[i] < PEAK_MIN: break
                    b0, b1 = max(i - BAND, 0), min(i + BAND + 1, n_p)
                    prof = E[b0:b1].max(0); rr = find_runs(prof)
                    if not rr: E[i] = 0; continue
                    for r0, r1 in rr:
                        wts = E[b0:b1, r0:r1].sum(1); pc = lo[o] + (np.average(np.arange(b0, b1), weights=wts) + 0.5) * DP
                        pf = np.zeros((6, n_a), np.float32); pf[0, r0:r1] = prof[r0:r1]
                        for k_, M_ in ((1, Etr), (2, top), (3, mid), (4, low), (5, eye)): pf[k_, r0:r1] = M_[b0:b1, r0:r1].max(0)
                        walls.append(Wall(o, float(pc), float(lo[1 - o] + r0 * DA), float(lo[1 - o] + r1 * DA), pf, sg))
                        E[max(b0 - 2, 0):b1 + 2, max(r0 - 1, 0):r1 + 1] = 0
        info["raw_segments"] = len(walls)
        raw = [(wl.o, wl.p, wl.a0, wl.a1) for wl in walls]

        def along(wl, k_):
            i0 = max(int(round((wl.a0 - lo[1 - wl.o]) / DA)), 0); i1 = max(int(round((wl.a1 - lo[1 - wl.o]) / DA)), i0 + 1)
            return wl.prof[k_, i0:i1]
        def sup(wl): return 0.5 * float(along(wl, 0).mean()) + 0.5 * float(along(wl, 1).mean())
        def reach(wl): return float(along(wl, 2).sum() / max(along(wl, 3).sum(), 1e-6))     # does it go up to the ceiling?

        # ---- 4. merge near-duplicates (closest pairs first), then put nearly equal offsets on one line
        def merge_pass():
            while True:
                best = None
                for i, u in enumerate(walls):
                    for v in walls[i + 1:]:
                        if u.o != v.o: continue
                        d = abs(u.p - v.p)
                        if d > MERGE_D: continue
                        gap = max(u.a0, v.a0) - min(u.a1, v.a1)
                        if gap > MERGE_GAP: continue
                        if d + 0.5 * (u.thick + v.thick) > MERGE_SPAN: continue
                        if best is None or d < best[0]: best = (d, u, v)
                if best is None: return
                d, u, v = best; wu = u.prof[0].sum() + 1e-6; wv = v.prof[0].sum() + 1e-6
                lo_p = min(u.p - u.thick / 2, v.p - v.thick / 2); hi_p = max(u.p + u.thick / 2, v.p + v.thick / 2)
                ov = min(u.a1, v.a1) - max(u.a0, v.a0)
                if u.sign * v.sign < 0 and ov > 0.5 * min(u.length, v.length):   # two faces of one wall: centre line
                    u.p = 0.5 * (u.p + v.p) if min(wu, wv) > 0.3 * max(wu, wv) else (u.p * wu + v.p * wv) / (wu + wv); u.sign = 0
                else:
                    u.p = (u.p * wu + v.p * wv) / (wu + wv)
                    if u.sign != v.sign: u.sign = u.sign if wu > wv else v.sign
                u.thick = hi_p - lo_p; u.a0 = min(u.a0, v.a0); u.a1 = max(u.a1, v.a1); u.prof = np.maximum(u.prof, v.prof)
                walls.remove(v)
        merge_pass()
        for o in (0, 1):                                                         # 1D clustering of offsets
            ws = sorted([wl for wl in walls if wl.o == o], key=lambda q: q.p); grp = []
            for wl in ws + [None]:
                if wl is not None and grp and wl.p - grp[0].p < ALIGN_D: grp.append(wl); continue
                if len(grp) > 1:
                    pm = float(np.average([g.p for g in grp], weights=[g.prof[0].sum() + 1e-6 for g in grp]))
                    for g in grp: g.p = pm
                grp = [wl] if wl is not None else []
        merge_pass()
        info["after_merge"] = len(walls)

        # ---- 5. doors where the camera walked through, see-through test with camera rays
        def crossings(o, p, A_, B_, min_a, min_b, min_sin, wts=None):
            """along-positions where segments A_->B_ cross the line perp=p (A_ at least min_a before it, B_ at least min_b beyond)"""
            dA, dB = A_[:, o] - p, B_[:, o] - p; dl = np.linalg.norm(B_ - A_, axis=1) + 1e-9
            m = (dA * dB < 0) & (np.abs(dA) >= min_a) & (np.abs(dB) >= min_b) & (np.abs(dB - dA) / dl >= min_sin)
            pos = A_[m, 1 - o] + (B_[m, 1 - o] - A_[m, 1 - o]) * dA[m] / (dA[m] - dB[m])
            return pos if wts is None else (pos, wts[m])
        step = (np.linalg.norm(np.diff(camq, axis=0), axis=1) < 1.0) & cmask[:-1] & cmask[1:]     # ignore jumps of the camera track
        camA, camB = camq[:-1][step], camq[1:][step]
        def cut(wl, c0, c1):
            """remove [c0,c1] from wall wl; returns the remaining pieces as walls"""
            res_ = []
            for (x0, x1) in ((wl.a0, min(c0, wl.a1)), (max(c1, wl.a0), wl.a1)):
                if x1 - x0 >= 0.15:
                    nw = Wall(wl.o, wl.p, x0, x1, wl.prof, wl.sign); nw.thick = wl.thick; res_.append(nw)
            return res_
        def group(vals, gap):
            g = []
            for v_ in sorted(vals):
                if g and v_ - g[-1][1] < gap: g[-1][1] = v_
                else: g.append([v_, v_])
            return g
        openings = []; work = list(walls); walls[:] = []
        while work:
            wl = work.pop()
            cs = [c_ for c_ in crossings(wl.o, wl.p, camA, camB, 0.0, 0.0, 0.0) if wl.a0 - 0.05 < c_ < wl.a1 + 0.05]
            if cs:
                g0, g1 = group(cs, 2 * DOOR_HALF)[0]; c0, c1 = g0 - DOOR_HALF, g1 + DOOR_HALF
                work += cut(wl, c0, c1); continue
            walls.append(wl)
        def see_through(o, p, a0, a1):
            """per FCELL along the wall: rays crossing the line vs rays ending on it"""
            nb = max(int(np.ceil((a1 - a0) / FCELL)), 1); cp, cw = crossings(o, p, A, B, 0.1, 0.3, 0.42, wr)
            cr = np.bincount(np.clip((cp - a0) / FCELL, -1, nb).astype(int) + 1, weights=cw, minlength=nb + 2)[1:nb + 1]
            hm = np.abs(B[:, o] - p) < 0.08
            ht = np.bincount(np.clip((B[hm, 1 - o] - a0) / FCELL, -1, nb).astype(int) + 1, weights=wr[hm], minlength=nb + 2)[1:nb + 1]
            return cr > np.maximum(2.0, ht)
        work = list(walls); walls[:] = []
        while work:
            wl = work.pop(); st = see_through(wl.o, wl.p, wl.a0, wl.a1)
            rr = [(r0, r1) for r0, r1 in runs_of(st) if (r1 - r0) * FCELL >= 0.45]
            if rr:                                                              # a long see-through stretch: an opening, not a wall
                r0, r1 = max(rr, key=lambda q: q[1] - q[0]); c0, c1 = wl.a0 + r0 * FCELL, wl.a0 + r1 * FCELL
                work += cut(wl, c0, c1); continue
            wl.seen = float(st.mean()); walls.append(wl)

        # ---- 6. corners: move ends to the nearest perpendicular wall line, drop the weak, guess hidden corners
        def blocked(o, p, a0, a1):
            """True if something shows that [a0,a1] on line (o,p) is open: rays or the camera path pass through"""
            if a1 - a0 < 1e-6: return False
            c1_, w1_ = crossings(o, p, A, B, 0.1, 0.3, 0.42, wr); c2_ = crossings(o, p, camA, camB, 0, 0, 0)
            return w1_[(c1_ > a0) & (c1_ < a1)].sum() > 2 or ((c2_ > a0) & (c2_ < a1)).any()
        def snap(ext, hidden=False):
            for wl in walls: wl.att = [False, False]; wl.nj = 0
            for wl in walls:
                for e in (0, 1):
                    ae = wl.a1 if e else wl.a0; best = None
                    for v in walls:
                        if v.o == wl.o: continue
                        d = abs(v.p - ae); reach = EXT if abs(v.p - ae) <= EXT else ext
                        if d > ext or not (v.a0 - reach <= wl.p <= v.a1 + reach): continue
                        if d > EXT and d > 0.5 * wl.length: continue             # a guess may not be longer than half of what was seen
                        if d > EXT or wl.p < v.a0 - EXT or wl.p > v.a1 + EXT:   # a long reach: only through unobserved space
                            if not hidden or (v.p > wl.a0 + 0.1 and v.p < wl.a1 - 0.1): continue
                            if blocked(wl.o, wl.p, min(ae, v.p), max(ae, v.p)): continue
                            if wl.p < v.a0 and blocked(v.o, v.p, wl.p, v.a0): continue
                            if wl.p > v.a1 and blocked(v.o, v.p, v.a1, wl.p): continue
                        if best is None or d < best[0]: best = (d, v)
                    if best is None: continue
                    v = best[1]; wl.att[e] = True; v.nj += 1
                    if e: wl.a1 = v.p
                    else: wl.a0 = v.p
                    if wl.p < v.a0: v.a0 = wl.p
                    if wl.p > v.a1: v.a1 = wl.p
        dropped = []
        def support(wl): return float(max(0.0, min(1.0, sup(wl) * (1 - wl.seen))))
        rs = [(reach(wl), wl.length) for wl in walls if wl.length > 1.0]
        tops_seen = bool(rs) and float(np.average([r_[0] > 0.5 for r_ in rs], weights=[r_[1] for r_ in rs])) > 0.6   # the camera usually saw the wall tops
        info["wall_tops_visible"] = tops_seen
        def prune(final=False):
            for _ in range(8):
                snap(EXT); snap(EXT); n0 = len(walls); keep = []
                for wl in walls:
                    L, S_, na = wl.length, support(wl), sum(wl.att) + min(wl.nj, 2)
                    ok = L >= 0.2 and S_ >= MIN_SUPPORT and wl.seen < 0.6
                    if tops_seen and reach(wl) < 0.2 and L < 3.0: ok = False     # stops well below the ceiling: furniture, not a wall
                    strong = tops_seen and reach(wl) >= 0.6 and ((S_ >= 0.8 and L >= 0.3) or (S_ >= 0.65 and L >= 0.5))    # solid, right up to the ceiling
                    if na == 1: ok &= strong or (L >= 0.75 and S_ >= 0.35)        # dangling: must be longer than a door leaf
                    elif na == 0: ok &= strong or (L >= 0.75 and S_ >= 0.55)      # touches nothing: must be long and well supported
                    if ok: keep.append(wl)
                    else: dropped.append((wl.o, round(wl.p, 2), round(wl.a0, 2), round(wl.a1, 2), round(L, 2), round(S_, 2), round(wl.seen, 2), na, round(reach(wl), 2)))
                walls[:] = keep
                if len(walls) == n0: break
        def bridge(max_gap):
            """join collinear pieces across a gap that nothing shows to be open (hidden behind furniture, never looked at)"""
            again = True
            while again:
                again = False
                for u in walls:
                    for v in walls:
                        if u is v or u.o != v.o or abs(u.p - v.p) > 0.12: continue
                        gap = v.a0 - u.a1
                        if gap < -0.05 or gap > min(max_gap, 0.6 * (u.length + v.length)): continue
                        lu, lv = max(u.length, 1e-3), max(v.length, 1e-3); pm = (u.p * lu + v.p * lv) / (lu + lv)
                        if gap > 0.05 and blocked(u.o, pm, u.a1, v.a0): continue
                        u.p = pm; u.a1 = max(u.a1, v.a1); u.prof = np.maximum(u.prof, v.prof); u.thick = max(u.thick, v.thick); u.seen = max(u.seen, v.seen)
                        walls.remove(v); again = True; break
                    if again: break
        def align_neighbours():
            """pieces of one wall on either side of an opening get one common line"""
            for u in walls:
                for v in walls:
                    if v is not u and v.o == u.o and 0 < abs(v.p - u.p) <= 0.15 and -0.05 <= v.a0 - u.a1 <= 1.8:
                        lu, lv = max(u.length, 1e-3), max(v.length, 1e-3); u.p = v.p = (u.p * lu + v.p * lv) / (lu + lv)
        bridge(0.6); prune(); bridge(BRIDGE_MAX); align_neighbours()
        snap(HIDDEN_EXT, hidden=True); prune()
        # openings = remaining gaps between collinear walls: a door if the camera walked through, else something the camera saw through
        openings = []
        for u in walls:
            cand = [v for v in walls if v is not u and v.o == u.o and abs(v.p - u.p) <= 0.12 and 0.3 <= v.a0 - u.a1 <= 1.8]
            if not cand: continue
            v = min(cand, key=lambda q: q.a0)
            if any(x.o != u.o and u.a1 + 0.05 < x.p < v.a0 - 0.05 and x.a0 - 0.05 <= u.p <= x.a1 + 0.05 for x in walls): continue   # a wall comes in between
            cc = crossings(u.o, u.p, camA, camB, 0, 0, 0); walked = bool(((cc > u.a1) & (cc < v.a0)).any())
            openings.append(dict(o=u.o, p=0.5 * (u.p + v.p), a0=u.a1, a1=v.a0, type="door" if walked else "opening",
                                 why="camera walked through" if walked else "camera saw through, did not walk through"))
        for wl in walls:                                                        # windows: wall below and above, nothing at eye height
            lw, ey, tp = along(wl, 4), along(wl, 5), along(wl, 2); i0 = max(int(round((wl.a0 - lo[1 - wl.o]) / DA)), 0)
            for r0, r1 in runs_of((ey < 0.7) & (lw >= 0.3) & (tp >= 0.7)):     # frames, blinds and glass leave some points at eye height
                if 0.25 <= (r1 - r0) * DA <= 3.0:                           # (the evidence is smeared one cell along: widen by one)
                    openings.append(dict(o=wl.o, p=wl.p, a0=max(lo[1 - wl.o] + (i0 + r0 - 1) * DA, wl.a0), a1=min(lo[1 - wl.o] + (i0 + r1 + 1) * DA, wl.a1),
                                         type="window", why="wall below and above, little at eye height"))
        info["final_walls"] = len(walls)

        # ---- 7. rooms (bonus): rectangles between wall lines, joined where no wall / door separates them; kept only if closed
        rooms = []
        def lines_of(o):
            ps = sorted([(wl.p, wl.length) for wl in walls if wl.o == o]); out_ = []
            for p_, l_ in ps:
                if out_ and p_ - out_[-1][0] < 0.15:
                    if l_ > out_[-1][1]: out_[-1] = (p_, l_)
                else: out_.append((p_, l_))
            return [q[0] for q in out_]
        X, Y = lines_of(0), lines_of(1)
        if len(X) >= 2 and len(Y) >= 2:
            def closed(o, p, a0, a1):
                """fraction of [a0,a1] on line (o,p) covered by walls, doors or openings"""
                cov = np.zeros(max(int((a1 - a0) / 0.02), 1), bool); aa = a0 + (np.arange(len(cov)) + 0.5) * 0.02
                for q in [wl for wl in walls if support(wl) >= 0.5] + [Wall(op["o"], op["p"], op["a0"], op["a1"], None, 0) for op in openings if op["type"] != "window"]:   # only walls we believe
                    if q.o == o and abs(q.p - p) < 0.15: cov |= (aa >= q.a0) & (aa <= q.a1)
                return float(cov.mean())
            nx, ny = len(X) - 1, len(Y) - 1; Fobs = cv2.dilate((F > 0.03 * F_ref).astype(np.uint8), np.ones((11, 11), np.uint8)) > 0;      # rays stop 0.25 short of what they hit
            inside = np.zeros((nx, ny), bool)
            for i in range(nx):
                for j in range(ny):
                    i0, i1 = int((X[i] - lo[0]) / FCELL) + 1, int((X[i + 1] - lo[0]) / FCELL); j0, j1 = int((Y[j] - lo[1]) / FCELL) + 1, int((Y[j + 1] - lo[1]) / FCELL)
                    sub = Fobs[max(i0, 0):max(i1, i0 + 1), max(j0, 0):max(j1, j0 + 1)]; inside[i, j] = sub.size > 0 and sub.mean() > 0.5
            vx = np.array([[closed(0, X[i], Y[j], Y[j + 1]) for j in range(ny)] for i in range(nx + 1)])      # edge on line x = X[i]
            vy = np.array([[closed(1, Y[j], X[i], X[i + 1]) for j in range(ny + 1)] for i in range(nx)])      # edge on line y = Y[j]
            lab = -np.ones((nx, ny), int); nlab = 0
            for i in range(nx):
                for j in range(ny):
                    if not inside[i, j] or lab[i, j] >= 0: continue
                    st = [(i, j)]; lab[i, j] = nlab; comp = []; leak = 0.0; per = 0.0; shut = 0.0
                    while st:
                        ci, cj = st.pop(); comp.append((ci, cj)); w_, h_ = X[ci + 1] - X[ci], Y[cj + 1] - Y[cj]
                        for (ni, nj, c_, l_) in ((ci - 1, cj, vx[ci, cj], h_), (ci + 1, cj, vx[ci + 1, cj], h_), (ci, cj - 1, vy[ci, cj], w_), (ci, cj + 1, vy[ci, cj + 1], w_)):
                            if c_ >= 0.6: per += l_; shut += l_ * c_; continue
                            if 0 <= ni < nx and 0 <= nj < ny and inside[ni, nj]:
                                if lab[ni, nj] < 0: lab[ni, nj] = nlab; st.append((ni, nj))
                            else: per += l_; shut += l_ * c_; leak += l_ * (1 - c_)
                    area = sum((X[a_ + 1] - X[a_]) * (Y[b_ + 1] - Y[b_]) for a_, b_ in comp); nlab += 1
                    if area < 1.0 or shut / max(per, 1e-6) < 0.9: continue                  # too small, or its outline is not closed by walls
                    cs = set(comp); edges = {}
                    for (a_, b_) in comp:                                                # outline: directed boundary edges, counter-clockwise
                        for nb, e0, e1 in (((a_, b_ - 1), (a_, b_), (a_ + 1, b_)), ((a_ + 1, b_), (a_ + 1, b_), (a_ + 1, b_ + 1)),
                                           ((a_, b_ + 1), (a_ + 1, b_ + 1), (a_, b_ + 1)), ((a_ - 1, b_), (a_, b_ + 1), (a_, b_))):
                            if nb not in cs: edges.setdefault(e0, []).append(e1)
                    loops = []
                    while edges:
                        v0 = next(iter(edges)); loop = [v0]; v = v0
                        while True:
                            nxt = edges[v].pop(); 
                            if not edges[v]: del edges[v]
                            v = nxt
                            if v == v0 or v not in edges: break
                            loop.append(v)
                        loops.append(loop)
                    def parea(lp): return 0.5 * abs(sum(X[lp[k][0]] * Y[lp[(k + 1) % len(lp)][1]] - X[lp[(k + 1) % len(lp)][0]] * Y[lp[k][1]] for k in range(len(lp))))
                    lp = max(loops, key=parea)
                    lp = [v for k, v in enumerate(lp) if not ((lp[k - 1][0] == v[0] == lp[(k + 1) % len(lp)][0]) or (lp[k - 1][1] == v[1] == lp[(k + 1) % len(lp)][1]))]
                    bi, bj = max(comp, key=lambda q: min(X[q[0] + 1] - X[q[0]], 3.0) * min(Y[q[1] + 1] - Y[q[1]], 3.0))
                    rooms.append(dict(poly=[(X[a_], Y[b_]) for a_, b_ in lp], area=area, closed=shut / max(per, 1e-6), label=(0.5 * (X[bi] + X[bi + 1]), 0.5 * (Y[bj] + Y[bj + 1]))))
        info["rooms"] = len(rooms)

        if a.debug:                                                             # scan-frame picture: free space (grey), evidence (colour), walls
            sc_ = 6; img = np.full((fn[1], fn[0], 3), 255, np.float32)
            img *= (1 - 0.3 * np.clip(F.T / max(F_ref, 1e-6), 0, 1))[..., None]
            img = cv2.resize(img, None, fx=sc_, fy=sc_, interpolation=cv2.INTER_NEAREST)
            colr = {(0, 1): (0, 0, 255), (0, -1): (255, 0, 0), (1, 1): (0, 160, 0), (1, -1): (0, 140, 255)}
            for (o, sg), E_ in Emaps.items():
                e2 = E_ if o == 0 else E_.T                                     # -> [x, y]
                e2 = cv2.resize(e2.T.astype(np.float32), (img.shape[1], img.shape[0]), interpolation=cv2.INTER_AREA)[..., None]
                e2 = np.clip(e2 * 2.5, 0, 1); img = img * (1 - e2) + np.array(colr[(o, sg)], np.float32) * e2
            img = img.astype(np.uint8)
            def dp(o, p, av):
                q = np.zeros(2); q[o] = p; q[1 - o] = av; return tuple(int(v) for v in (q - lo) / FCELL * sc_)
            for wl in walls: cv2.line(img, dp(wl.o, wl.p, wl.a0), dp(wl.o, wl.p, wl.a1), (0, 0, 0), 1)
            for d_ in dropped: cv2.line(img, dp(d_[0], d_[1], d_[2]), dp(d_[0], d_[1], d_[3]), (255, 0, 255), 1)
            cq = ((camq - lo) / FCELL * sc_).astype(int)
            for i in range(1, len(cq)): cv2.line(img, tuple(map(int, cq[i - 1])), tuple(map(int, cq[i])), (150, 150, 0), 1)
            cv2.imwrite(str(out / f"debug_scan{tag}.png"), img[::-1])

        # ---- output (back to world coordinates and world units)
        def to_world(o, p, av):
            q = np.zeros(2); q[o] = p; q[1 - o] = av; return (q @ Rz) * hc      # inverse rotation
        jw = []
        for wl in sorted(walls, key=lambda q: -q.length):
            p1, p2 = to_world(wl.o, wl.p, wl.a0), to_world(wl.o, wl.p, wl.a1)
            jw.append(dict(x1=round(float(p1[0]), 3), y1=round(float(p1[1]), 3), x2=round(float(p2[0]), 3), y2=round(float(p2[1]), 3),
                           support=round(float(support(wl)), 2), length=round(float(wl.length * hc), 3), thickness=round(float(wl.thick * hc), 3),
                           seen_through=round(float(wl.seen), 2), ends_joined=[bool(x) for x in wl.att]))
        jo = []
        for op in openings:
            p1, p2 = to_world(op["o"], op["p"], op["a0"]), to_world(op["o"], op["p"], op["a1"])
            jo.append(dict(x1=round(float(p1[0]), 3), y1=round(float(p1[1]), 3), x2=round(float(p2[0]), 3), y2=round(float(p2[1]), 3), type=op["type"], why=op["why"]))
        jr = []
        for r_ in rooms:
            pw = [(np.array(q) @ Rz) * hc for q in r_["poly"]]
            jr.append(dict(polygon=[[round(float(q[0]), 3), round(float(q[1]), 3)] for q in pw], area_world_units2=round(float(r_["area"] * hc * hc), 2),
                           area_m2_if_camera_at_1p4m=round(float(r_["area"] * 1.96), 1), outline_closed_fraction=round(float(r_["closed"]), 2),
                           label_xy=[round(float(v_), 3) for v_ in (np.array(r_["label"]) @ Rz) * hc]))
        if a.debug:
            for k_, wl in enumerate(sorted(walls, key=lambda q: -q.length)):
                print(k_, "o", wl.o, "p %.2f a %.2f..%.2f" % (wl.p, wl.a0, wl.a1), "reach %.2f" % reach(wl), "\n  all", "".join(str(min(int(v_ * 10), 9)) for v_ in along(wl, 0)), "\n  mid", "".join(str(min(int(v_ * 10), 9)) for v_ in along(wl, 3)), "\n  top", "".join(str(min(int(v_ * 10), 9)) for v_ in along(wl, 2)), "\n  low", "".join(str(min(int(v_ * 10), 9)) for v_ in along(wl, 4)), "\n  eye", "".join(str(min(int(v_ * 10), 9)) for v_ in along(wl, 5)))
            for d_ in dropped: print("dropped (o, offset, from, to, length, support, seen-through, joins, reach):", tuple(round(float(x_), 2) for x_ in d_))
        return dict(jw=jw, jo=jo, jr=jr, Rz=Rz, yaw=yaw, raw=[(to_world(o_, p_, a0_), to_world(o_, p_, a1_)) for (o_, p_, a0_, a1_) in raw],
                    dropped=[(to_world(d_[0], d_[1], d_[2]), to_world(d_[0], d_[1], d_[3]), f"L{d_[4]} S{d_[5]} T{d_[6]} J{d_[7]}") for d_ in dropped])

    # ---- which frames belong to which wall direction (only matters when parts of the cloud are rotated against each other)
    sec = [m_[0] for m_ in modes if abs(m_[0] - yaw0) >= 6.0] if len(modes) > 1 and not a.main_direction_only else []
    fmode = np.zeros(len(cam), int)
    if sec:
        cands = [yaw0] + sec; th_ = np.degrees(np.arctan2(N[wallm, 1], N[wallm, 0])); fi_ = lut[fid[wallm]]
        sc_ = np.stack([np.bincount(fi_, weights=wy * (np.abs((th_ - c_ + 45) % 90 - 45) < 3), minlength=len(cam)) for c_ in cands], 1)
        best = np.where(sc_.sum(1) > 50, np.argmax(sc_, 1), -1)
        for i in range(len(best)):                                           # frames with little evidence follow their neighbour in time
            if best[i] < 0: best[i] = best[i - 1] if i > 0 and best[i - 1] >= 0 else -1
        for i in range(len(best) - 2, -1, -1):
            if best[i] < 0: best[i] = best[i + 1]
        best[best < 0] = 0
        fmode = np.array([int(np.bincount(best[max(i - 2, 0):i + 3]).argmax()) for i in range(len(best))])      # no flicker
    parts = [scan(yaw0, (fmode == 0)[lut[fid]], fmode == 0, info, "")]
    for k_, ys in enumerate(sec):
        if (fmode == k_ + 1).sum() < 5: continue
        r_ = scan(ys, (fmode == k_ + 1)[lut[fid]], fmode == k_ + 1, None, f"_part{k_ + 1}"); parts.append(r_)
        def on_top(wa, wb):                                                  # share of wall wa lying within 0.25 hc of wall wb
            t_ = np.linspace(0, 1, 21)[:, None]; q_ = np.array([wa["x1"], wa["y1"]]) * (1 - t_) + np.array([wa["x2"], wa["y2"]]) * t_
            a_ = np.array([wb["x1"], wb["y1"]]); e_ = np.array([wb["x2"], wb["y2"]]) - a_; u_ = np.clip(((q_ - a_) @ e_) / max(e_ @ e_, 1e-9), 0, 1)
            return float((np.linalg.norm(q_ - a_ - u_[:, None] * e_, axis=1) < 0.25 * hc).mean())
        keep2 = []
        for w2 in r_["jw"]:                                                  # the same wall seen in both parts: keep the better supported copy
            rivals = [w1 for w1 in parts[0]["jw"] if on_top(w2, w1) >= 0.5 or on_top(w1, w2) >= 0.5]
            if rivals and w2["support"] <= max(w1["support"] for w1 in rivals) + 0.15: continue
            for w1 in rivals: parts[0]["jw"].remove(w1)
            keep2.append(w2)
        r_["jw"] = keep2
        for w_ in r_["jw"]: w_["support"] = round(min(w_["support"], 0.5), 2); w_["rotated_part_deg"] = round(ys - yaw0, 1)
        r_["jo"] = []; r_["jr"] = []                                         # openings / rooms only from the main direction
    info["frames_per_direction"] = [int((fmode == k_).sum()) for k_ in range(len(sec) + 1)]
    jw = sorted([w_ for r_ in parts for w_ in r_["jw"]], key=lambda q: -q["length"]); jo = parts[0]["jo"]; jr = parts[0]["jr"]
    Rz = parts[0]["Rz"]; yaw = parts[0]["yaw"]; info["final_walls"] = len(jw)
    json.dump({"units": "world", "hc": hc, "yaw_deg": info["yaw_deg"], "walls": jw, "rooms": jr, "openings": jo, "info": info}, open(out / "walls.json", "w"), indent=1)

    # ---- overlay: same top-down picture as the scoring tool, walls on top
    Pw = P[:, :2] * hc; zz = P[:, 2]
    plo = np.percentile(Pw, 0.5, axis=0) - 0.3 * hc; phi = np.percentile(Pw, 99.5, axis=0) + 0.3 * hc
    res = max((phi - plo).max() / 1100, 1e-4); Wd, Hd = ((phi - plo) / res).astype(int) + 1
    def px(q): return ((np.asarray(q, np.float64).reshape(-1, 2) - plo) / res).astype(int)
    ij = px(Pw); ok = (ij[:, 0] >= 0) & (ij[:, 0] < Wd) & (ij[:, 1] >= 0) & (ij[:, 1] < Hd)
    canvas = np.full((Hd, Wd, 3), 255, np.uint8); fl = ok & (np.abs(zz) < 0.12); canvas[ij[fl, 1], ij[fl, 0]] = rgb[fl][:, ::-1]
    canvas = cv2.addWeighted(canvas, 0.35, np.full_like(canvas, 255), 0.65, 0)
    wl_ = ok & wallm & (zz < 1.45); dens = np.zeros((Hd, Wd), np.float32); np.add.at(dens, (ij[wl_, 1], ij[wl_, 0]), 1)
    dens = cv2.GaussianBlur(dens, (3, 3), 0); v = np.clip(dens / max(np.percentile(dens[dens > 0], 60), 1e-6), 0, 1) ** 0.7 if (dens > 0).any() else dens
    canvas = (canvas * (1 - v[..., None] * 0.85)).astype(np.uint8)
    cij = px(cam[:, :2] * hc)
    for i in range(1, len(cij)): cv2.line(canvas, tuple(map(int, cij[i - 1])), tuple(map(int, cij[i])), (200, 160, 60), 1, cv2.LINE_AA)
    canvas = canvas[::-1].copy(); fy = lambda q: (int(q[0]), Hd - 1 - int(q[1]))
    if a.debug:
        for r_ in parts:
            for (p1_, p2_, lab_) in r_["dropped"]:
                q1, q2 = fy(px(p1_)[0]), fy(px(p2_)[0])
                cv2.line(canvas, q1, q2, (255, 0, 255), 2, cv2.LINE_AA); cv2.putText(canvas, lab_, ((q1[0] + q2[0]) // 2, (q1[1] + q2[1]) // 2 + 12), 0, 0.33, (160, 0, 160), 1, cv2.LINE_AA)
            for (p1_, p2_) in r_["raw"]: cv2.line(canvas, fy(px(p1_)[0]), fy(px(p2_)[0]), (0, 200, 0), 1, cv2.LINE_AA)
    if jr:
        lay = canvas.copy()
        for k, r_ in enumerate(jr): cv2.fillPoly(lay, [np.array([fy(q) for q in px(r_["polygon"])], np.int32)], [(255, 225, 170), (190, 240, 190), (200, 215, 255), (240, 200, 240)][k % 4])
        canvas = cv2.addWeighted(canvas, 0.6, lay, 0.4, 0)
    for k, w_ in enumerate(jw):
        q1, q2 = fy(px([w_["x1"], w_["y1"]])[0]), fy(px([w_["x2"], w_["y2"]])[0]); s_ = w_["support"]
        col = (0, 0, 230) if s_ >= 0.6 else (0, 110, 255)                  # red = well supported, orange = weaker
        cv2.line(canvas, q1, q2, col, 4, cv2.LINE_AA); cv2.circle(canvas, q1, 5, (120, 0, 120), -1); cv2.circle(canvas, q2, 5, (120, 0, 120), -1)
        mid = ((q1[0] + q2[0]) // 2 + 5, (q1[1] + q2[1]) // 2 - 5); cv2.putText(canvas, f"{k}:{s_:.2f}", mid, 0, 0.4, (90, 0, 0), 1, cv2.LINE_AA)
    for o_ in jo:
        cv2.line(canvas, fy(px([o_["x1"], o_["y1"]])[0]), fy(px([o_["x2"], o_["y2"]])[0]), (230, 160, 0) if o_["type"] != "window" else (60, 220, 60), 3 if o_["type"] != "window" else 2, cv2.LINE_AA)
    Lb = int(hc / res); cv2.line(canvas, (20, Hd - 22), (20 + Lb, Hd - 22), (180, 60, 0), 5)
    cv2.putText(canvas, "camera height (about 1.3-1.5 m)", (20, Hd - 32), 0, 0.5, (180, 60, 0), 1, cv2.LINE_AA)
    cv2.putText(canvas, f"{len(jw)} walls (red: support>=0.6, orange: weaker; label index:support)  blue: door/opening  green: window",
                (20, 24), 0, 0.5, (30, 30, 30), 1, cv2.LINE_AA)
    cv2.imwrite(str(out / "overlay.png"), canvas)

    # ---- plan.svg: drawn upright (turned by -yaw so walls are horizontal / vertical), y up, 1 world unit = 80 px
    rot = lambda x, y: np.array([x, y]) @ Rz.T
    if jw:
        pts = np.array([rot(w_["x1"], w_["y1"]) for w_ in jw] + [rot(w_["x2"], w_["y2"]) for w_ in jw]); mn = pts.min(0) - 0.4 * hc; mx = pts.max(0) + 0.4 * hc
    else: mn = np.zeros(2); mx = np.ones(2)
    sc = 80.0; Ws, Hs = (mx - mn) * sc; Ws = max(Ws, 760.0)
    def sp(x, y): x, y = rot(x, y); return f"{(x - mn[0]) * sc:.1f},{(mx[1] - y) * sc:.1f}"
    L_ = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{Ws:.0f}" height="{Hs + 50:.0f}" viewBox="0 0 {Ws:.0f} {Hs + 50:.0f}">', f'<rect width="100%" height="100%" fill="white"/>']
    for r_ in jr:
        c_ = sp(*r_["label_xy"]).split(",")
        L_.append(f'<polygon points="{" ".join(sp(x_, y_) for x_, y_ in r_["polygon"])}" fill="#f3efe6"/>')
        L_.append(f'<text x="{c_[0]}" y="{c_[1]}" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#555">about {r_["area_m2_if_camera_at_1p4m"]:.0f} m2</text>')
    for w_ in jw:
        a_, b_ = sp(w_["x1"], w_["y1"]).split(","), sp(w_["x2"], w_["y2"]).split(",")
        L_.append(f'<line x1="{a_[0]}" y1="{a_[1]}" x2="{b_[0]}" y2="{b_[1]}" stroke="{"#111" if w_["support"] >= 0.6 else "#888"}" stroke-width="7" stroke-linecap="square"/>')
    for o_ in jo:
        a_, b_ = sp(o_["x1"], o_["y1"]).split(","), sp(o_["x2"], o_["y2"]).split(",")
        if o_["type"] == "window":
            L_.append(f'<line x1="{a_[0]}" y1="{a_[1]}" x2="{b_[0]}" y2="{b_[1]}" stroke="#fff" stroke-width="5"/><line x1="{a_[0]}" y1="{a_[1]}" x2="{b_[0]}" y2="{b_[1]}" stroke="#111" stroke-width="1"/>')
        else: L_.append(f'<line x1="{a_[0]}" y1="{a_[1]}" x2="{b_[0]}" y2="{b_[1]}" stroke="#999" stroke-width="1.5" stroke-dasharray="5,4"/>')
    L_.append(f'<line x1="15" y1="{Hs + 12:.0f}" x2="{15 + hc / 1.4 * sc:.0f}" y2="{Hs + 12:.0f}" stroke="#06c" stroke-width="3"/><text x="{22 + hc / 1.4 * sc:.0f}" y="{Hs + 17:.0f}" font-family="sans-serif" font-size="12" fill="#06c">about 1 m (if the camera was held at 1.4 m)</text>')
    L_.append(f'<text x="15" y="{Hs + 38:.0f}" font-family="sans-serif" font-size="11" fill="#666">black: well supported wall - grey: weakly supported - dashed: door / opening - thin double line: window - draft, not measured</text></svg>')
    open(out / "plan.svg", "w").write("\n".join(L_))
    print(json.dumps(info))

if __name__ == "__main__":
    main()
