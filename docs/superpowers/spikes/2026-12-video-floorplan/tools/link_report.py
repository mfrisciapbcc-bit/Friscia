"""How well do neighbouring chunks agree? For every pair of consecutive chunks, fit a robust Sim(3) on their
shared frames and report the relative scale, the 3D disagreement as % of viewing distance, and how much the
shared cameras' directions differ. Good links are ~1-2 % and under ~1 degree.
usage: link_report.py CHUNK_DIR"""
import sys, numpy as np
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from common import load_chunks, shared_points, robust_sim3, apply
ch = load_chunks(sys.argv[1]); bad = 0
for c in range(1, len(ch)):
    A, B = ch[c - 1], ch[c]; xa, xb, w = shared_points(A, B)
    if len(xa) < 100: print(f"link {c-1}-{c}: NO SHARED FRAMES"); bad += 1; continue
    s, R, t, med = robust_sim3(xb, xa, np.ones(len(xa))); dep = np.median(np.linalg.norm(xa - np.median(xa, 0), axis=1)) + 1e-9
    ang = []
    for j, fi in enumerate(B["idx"]):
        k = np.where(A["idx"] == fi)[0]
        if len(k):
            Rd = A["poses"][k[0]][:3, :3].T @ (R @ B["poses"][j][:3, :3]); ang.append(np.degrees(np.arccos(np.clip((np.trace(Rd) - 1) / 2, -1, 1))))
    pct = 100 * med / dep; flag = "" if pct < 4 and np.median(ang) < 3 else "   <-- WEAK"; bad += bool(flag)
    print(f"link {c-1}-{c}: frames {A['idx'][0]}-{A['idx'][-1]} | {B['idx'][0]}-{B['idx'][-1]}  shared {len(ang)}  scale {s:.3f}  disagreement {pct:.1f}%  rotation {np.median(ang):.1f} deg  conf {np.median(A['conf']):.1f}/{np.median(B['conf']):.1f}{flag}")
print("weak links:", bad, "of", len(ch) - 1)
