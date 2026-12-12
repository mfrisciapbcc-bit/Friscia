"""Probe a walkthrough video and sample sharp frames.
usage: probe_extract.py VIDEO OUT_DIR [--fps 2] [--max 120] [--long 1024]"""
import argparse, json, subprocess, pathlib, cv2, numpy as np
ap=argparse.ArgumentParser(); ap.add_argument("video"); ap.add_argument("out")
ap.add_argument("--fps",type=float,default=2); ap.add_argument("--max",type=int,default=120); ap.add_argument("--long",type=int,default=1024)
a=ap.parse_args(); out=pathlib.Path(a.out); raw=out/"raw"; keep=out/"frames"; raw.mkdir(parents=True,exist_ok=True); keep.mkdir(exist_ok=True)
info=json.loads(subprocess.check_output(["ffprobe","-v","error","-print_format","json","-show_format","-show_streams",a.video]))
v=[s for s in info["streams"] if s["codec_type"]=="video"][0]
rot=0
for sd in v.get("side_data_list",[]) or []:
    if "rotation" in sd: rot=sd["rotation"]
summary={"file":pathlib.Path(a.video).name,"size_mb":round(int(info["format"]["size"])/1e6,1),"duration_s":round(float(info["format"]["duration"]),1),
 "codec":v["codec_name"],"width":v["width"],"height":v["height"],"rotation":rot,"fps":v.get("avg_frame_rate"),"bitrate_mbps":round(int(info["format"].get("bit_rate",0))/1e6,2)}
# ffmpeg auto-rotates; scale long edge
vf=f"fps={a.fps},scale='if(gt(iw,ih),{a.long},-2)':'if(gt(iw,ih),-2,{a.long})'"
subprocess.run(["ffmpeg","-v","error","-y","-i",a.video,"-vf",vf,"-q:v","2",str(raw/"f_%05d.jpg")],check=True)
files=sorted(raw.glob("*.jpg")); sharp=[]
for f in files:
    g=cv2.imread(str(f),cv2.IMREAD_GRAYSCALE); sharp.append(cv2.Laplacian(g,cv2.CV_64F).var())
sharp=np.array(sharp); thr=np.percentile(sharp,15) if len(sharp)>10 else 0
good=[f for f,s in zip(files,sharp) if s>=thr]
step=max(1,int(np.ceil(len(good)/a.max))); chosen=good[::step][:a.max]
for i,f in enumerate(chosen): (keep/f"k_{i:04d}.jpg").write_bytes(f.read_bytes())
summary.update({"sampled":len(files),"kept":len(chosen),"sharpness_median":round(float(np.median(sharp)),1) if len(sharp) else None,
 "sharpness_p15":round(float(thr),1)})
(out/"probe.json").write_text(json.dumps(summary,indent=1)); print(json.dumps(summary,indent=1))
