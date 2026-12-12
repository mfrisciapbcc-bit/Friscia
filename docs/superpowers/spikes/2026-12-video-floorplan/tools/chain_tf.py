"""Confidence-weighted chain: each chunk is fitted (robust Sim(3)) to the chunks already placed, using
the shared frames and trusting points only as far as BOTH chunks trust them. Then the canonical frame.
usage: chain_tf.py CHUNK_DIR OUT_TF.npz"""
import sys, numpy as np
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from common import load_chunks, apply, grid_normals, canonical_frame, robust_sim3, shared_points

chunks = load_chunks(sys.argv[1]); C = len(chunks); rng = np.random.default_rng(0)
s = np.ones(C); R = np.stack([np.eye(3)] * C); t = np.zeros((C, 3)); link = []
for c in range(1, C):
    X, Y, Wt = [], [], []
    for p in range(max(0, c - 3), c):
        xa, xb, w = shared_points(chunks[p], chunks[c], rng=rng)
        if len(xa): X.append(xb); Y.append(apply(s[p], R[p], t[p], xa)); Wt.append(w)
    X, Y, Wt = np.concatenate(X), np.concatenate(Y), np.concatenate(Wt)
    if Wt.sum() < 1e-3: Wt = np.ones_like(Wt)          # nobody is confident here: fall back to equal weights
    s[c], R[c], t[c], med = robust_sim3(X, Y, Wt + 1e-4)
    link.append((round(float(s[c] / s[c - 1]), 3), round(med, 3), round(float(Wt.sum() / len(Wt)), 2)))
print("links (relative scale, residual, mean weight):", link)
# canonical frame from trusted points only
P, Nn, cams, down = [], [], [], []
for c, ch in enumerate(chunks):
    for j in range(len(ch["idx"])):
        n, ok = grid_normals(ch["pts"][j], ch["mask"][j]); ok &= ch["conf"][j] > 1.5
        ok &= np.linalg.norm(ch["pts"][j] - ch["poses"][j][:3, 3].astype(np.float32), axis=-1) < 6
        k = np.flatnonzero(ok.ravel())[::5]
        P.append(apply(s[c], R[c], t[c], ch["pts"][j].reshape(-1, 3)[k])); Nn.append(n.reshape(-1, 3)[k] @ R[c].T)
        cams.append(apply(s[c], R[c], t[c], ch["poses"][j][:3, 3])); down.append(R[c] @ ch["poses"][j][:3, 1])
Rg, tg = canonical_frame(np.concatenate(P), np.concatenate(Nn), np.array(cams), np.array(down))
# each frame is supplied by the chunk that trusts it most
nfr = max(int(ch["idx"].max()) for ch in chunks) + 1; best = np.full(nfr, -1.0); owner = np.zeros(nfr, int)
for c, ch in enumerate(chunks):
    for j, fi in enumerate(ch["idx"]):
        v = float(np.median(ch["conf"][j][ch["mask"][j]])) if ch["mask"][j].any() else 0.0
        if v > best[fi]: best[fi] = v; owner[fi] = c
np.savez(sys.argv[2], s=s, R=np.stack([Rg @ R[c] for c in range(C)]), t=np.stack([Rg @ t[c] + tg for c in range(C)]), owner=owner)
print("chunks", C, "scales", np.round(s, 3).tolist())
