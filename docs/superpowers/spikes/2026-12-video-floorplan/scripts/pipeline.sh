#!/bin/bash
# Whole spike pipeline for one video. Resumable: every stage skips work that is already saved.
# usage: pipeline.sh VIDEO_NAME      (expects videos_dl/VIDEO_NAME.MOV; writes runs/VIDEO_NAME_dense and work/final/VIDEO_NAME)
S=${SPIKE_DIR:?set SPIKE_DIR to a working folder holding venv/, videos_dl/, hub_dinov2/, scripts/ and tools/}; V=$1; R=$S/runs/${V}_dense; O=$S/work/final/$V; L=$S/runs/${V}_pipeline.log
. $S/venv/bin/activate; export DINOV2_LOCAL_REPO=$S/hub_dinov2 HF_HUB_OFFLINE=1; mkdir -p $O
PY="python -I -u -W ignore"
echo "== 1 first pass: half-overlapping chunks anchored on their middle frame" >> $L
$PY $S/scripts/chunked2.py $S/videos_dl/$V.MOV $R 2>&1 | grep --line-buffered -vi warn >> $L
echo "== 2 find feature shots (window views, close-ups)" >> $L
python $S/tools/curate.py $R/chunks_v2 $O/curate.json >> $L 2>&1
echo "== 3 plan and run the second pass that skips them" >> $L
python $S/tools/plan_v3.py $R/chunks_v2 $O/curate.json $O/windows.json >> $L 2>&1
$PY $S/scripts/run_windows.py $R/dense $O/windows.json $R/chunks_v3 2>&1 | grep --line-buffered -vi warn >> $L
python $S/tools/link_report.py $R/chunks_v3 > $O/links.txt 2>&1; tail -1 $O/links.txt >> $L
echo "== 4 stitch (global solve with anchors and closures) and score" >> $L
python $S/tools/stitch_graph.py $R/chunks_v3 $O/tf.npz > $O/stitch.txt 2>&1; tail -2 $O/stitch.txt | cut -c1-300 >> $L
python $S/tools/evalstitch.py $R/chunks_v3 $O/tf.npz $O/stitched --title "$V" >> $L 2>&1
echo "== 5 draft walls" >> $L
python $S/tools/walls_scan.py $O/stitched/cloud.npz $O/walls >> $L 2>&1
echo PIPELINE_DONE >> $L
