"""Plan the second pass: keep first-pass chunks that contain no feature shots, and replace every stretch of
chunks that do with 'bridge' windows built only from the good frames around the shots.
usage: plan_v3.py CHUNK_DIR_V2 CURATE.json OUT_WINDOWS.json [OUT_SKELETON.json]"""
import sys, json, pathlib, numpy as np
cd = pathlib.Path(sys.argv[1]); cur = json.load(open(sys.argv[2])); bad = set(cur["bad"])
chunks = []
for i in range(10000):
    f = cd / f"c{i:03d}.npz"
    if not f.exists(): break
    z = np.load(f); idx = [int(x) for x in z["idx"]]; chunks.append((f, idx, idx[int(z["ref_pos"])] if "ref_pos" in z.files else idx[0]))
wins = []; i = 0; W, ST = 16, 8
while i < len(chunks):
    f, idx, ref = chunks[i]
    if not (set(idx) & bad):
        wins.append({"frames": idx, "ref": ref, "reuse": str(f)}); i += 1; continue
    j = i
    while j + 1 < len(chunks) and (set(chunks[j + 1][1]) & bad): j += 1
    L = sorted(set(x for k in range(i, j + 1) for x in chunks[k][1]) - bad)
    if len(L) >= 4:
        starts = list(range(0, max(len(L) - W, 0) + 1, ST))
        if starts[-1] + W < len(L): starts.append(len(L) - W)
        for s in starts:
            fr = L[s:s + W]; wins.append({"frames": fr, "ref": fr[len(fr) // 2], "bridge": True})
    i = j + 1
json.dump(wins, open(sys.argv[3], "w"))
nb = sum(1 for w in wins if w.get("bridge"))
print(f"{len(chunks)} first-pass chunks -> {len(wins)} windows: {len(wins) - nb} reused, {nb} new bridge windows")
for w in wins:
    if w.get("bridge"): print("  bridge", w["frames"], "ref", w["ref"])
if len(sys.argv) > 4:
    keys = sorted(set(w["ref"] for w in wins)); json.dump([{"frames": keys, "ref": keys[len(keys) // 2]}], open(sys.argv[4], "w"))
    print("skeleton keyframes", len(keys), keys)
