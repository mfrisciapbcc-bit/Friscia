"""Find 'feature shots' that should be left out of the mapping: views out of a window (far depths, sky masked
out) and extreme close-ups (a door or wall filling the frame). Uses a first-pass chunk folder.
usage: curate.py CHUNK_DIR OUT.json
Writes {"n_frames", "bad": [frame indices], "why": {frame: reason}, "stats": {frame: [median_depth, p90_depth, valid]}}.
Depths are divided by the video's typical depth so the rule does not depend on a chunk's overall scale."""
import sys, json, numpy as np
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from common import load_chunks
ch = load_chunks(sys.argv[1]); st = {}
for b in ch:
    for j, fi in enumerate(b["idx"]):
        T = np.linalg.inv(b["poses"][j]); z = (b["pts"][j].reshape(-1, 3) @ T[:3, :3].T.astype(np.float32) + T[:3, 3].astype(np.float32))[:, 2]
        m = b["mask"][j].ravel(); d = z[m] if m.any() else np.array([0.0])
        st.setdefault(int(fi), []).append((float(np.median(d)), float(np.percentile(d, 90)), float(m.mean()), float(np.median(b["conf"][j]))))
typ = float(np.median([v[0] for vs in st.values() for v in vs]))          # typical indoor viewing distance
bad, why, stats = [], {}, {}
for fi in sorted(st):
    v = max(st[fi], key=lambda x: x[3])                                    # the chunk that trusts this frame most
    med, p90, valid = v[0] / typ, v[1] / typ, v[2]; stats[fi] = [round(med, 2), round(p90, 2), round(valid, 2)]
    r = None
    if valid < 0.85 and p90 > 3.0: r = "view out of a window"
    elif med > 2.6: r = "looking far away"
    elif med < 0.42: r = "close-up"
    if r: bad.append(fi); why[fi] = r
# fill 1-2 frame holes between bad frames and drop isolated single bad frames
n = max(st) + 1; flag = np.zeros(n, bool); flag[bad] = True
for i in range(1, n - 1):
    if not flag[i] and flag[i - 1] and (flag[i + 1] or (i + 2 < n and flag[i + 2])): flag[i] = True; why.setdefault(i, "between feature shots")
for i in range(n):
    if flag[i] and not (i > 0 and flag[i - 1]) and not (i + 1 < n and flag[i + 1]): flag[i] = False; why.pop(i, None)
bad = [int(i) for i in np.flatnonzero(flag)]
json.dump({"n_frames": n, "typical_depth": typ, "bad": bad, "why": {str(k): v for k, v in why.items() if flag[k]}, "stats": stats}, open(sys.argv[2], "w"))
runs = []; 
for i in bad:
    if runs and i == runs[-1][1] + 1: runs[-1][1] = i
    else: runs.append([i, i])
print("typical depth", round(typ, 2), "| bad frames", len(bad), "of", n, "| runs", [(a, b, why.get(a)) for a, b in runs])
