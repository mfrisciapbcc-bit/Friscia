# Walkthrough video → floor plan → 3D → client staging: design

Date: 2026-12-08
Status: draft, reviewed by a builder, awaiting approval
Working name: **Walkthrough** (change freely)

This is a separate product from Groundwork. It is written up here because this is the repository available today. The app itself gets its own repository when building starts.

## 1. Why this exists

The first user is a residential real-estate agent. She already films walkthrough videos of homes on her phone. She wants to turn those videos into rough floor plans for her clients. She also wants each plan turned into a 3D model of the home, so her clients can virtually stage it with furniture.

She wants **one app** that does all of it. Chaining existing tools was considered and rejected: CamPlan for the plan plus a 3D planner, about $25–45 a month and 25–45 minutes of hand work per home.

Success means two things:

- She can go from a video she already shot to a client link in about 15 minutes of her own time, most of it fixing the draft plan.
- Her clients actually open the link and play with the furniture.

It is built for her first. If it works, other agents may use it later.

## 2. Goals, non-goals, anti-goals

**Goals**

- G1. Accept an ordinary walkthrough video from her phone's camera roll (iPhone or Android) or from a computer. No special capture app, no LiDAR.
- G2. Produce a draft floor plan automatically: walls and rooms, plus doors and windows where they can be detected.
- G3. Let her correct the draft quickly on a phone or computer, with frames from the video shown for reference, and set the scale by typing one real wall length.
- G4. Build a furnished 3D model of the home from the corrected plan.
- G5. Give her client a link: no account, no install, works on a phone. The client can:
  1. see the home's 3D model with the rooms labelled;
  2. tap a room and pick a style (for example Modern, Farmhouse, Coastal, Scandinavian, Traditional), which fills the room with furniture in that style;
  3. tap any piece to swap it for an alternative, remove it, or drag it to move it;
  4. walk or orbit through the result, and send their version back to her.
- G6. Let her see every version clients send back.
- G7. Export the floor plan as a clean image and PDF, marked "approximate".

**Non-goals (v1)**

- Measurement-grade accuracy. Within about 5–10% is the target. No square-footage figure is shown anywhere.
- Real, purchasable furniture products or affiliate links.
- Photo-real renders. The 3D look is clean and simple, like a quality game. Photo-real stills of a staged view are a later add-on.
- A native App Store or Play Store app.
- Several agents, teams or brokerages. The data model has an `owner` on everything so this can come later, but v1 has one account.
- Multi-storey homes in one video. Each floor is its own video and its own plan; linking floors is later.
- Capturing video inside the app. She uses the phone's normal camera.

**Anti-goals: failures even if it technically works**

- Losing her work. Lost scans and crashes are the top complaint across about 1,900 competitor app reviews. Every edit autosaves.
- Anything a client could mistake for an exact measurement or a real photo of the home.
- A client link that is slow, broken or confusing on an ordinary phone. If it only works on a new iPhone, it has failed.
- Breaking MLS or advertising rules on altered media (§5).

## 3. Constraints

- **No scale in ordinary video.** A plain video file holds no real-world size. Scale comes from her typing one wall length. A guess from an assumed 80-inch interior door, or from a metric-depth model, pre-fills it, but she confirms.
- **Licences.** Everything shipped must allow commercial use.
  - Allowed: MapAnything (Apache-2.0 checkpoint `facebook/map-anything-apache`), VGGT-1B-Commercial, LingBot-Map v1, Depth Anything 3 Base/Small/Metric-Large, MoGe-2, Pascal Editor (MIT), openPlan3D (MIT), Kenney / KayKit / Quaternius / Poly Haven assets (CC0), Amazon Berkeley Objects (CC BY 4.0, with attribution).
  - Not allowed: DUSt3R, MASt3R, MASt3R-SLAM, CUT3R, Pi3, SpatialLM, SceneScript, Depth Anything 3 Giant/Large/Nested, and Pascal's bundled furniture catalogue (no licence record, some brand-named items).
- **Cost.** Hobby scale: a few to a few hundred videos a month. The GPU work is about $0.03–0.30 per video. Hosting should stay on free or low tiers.
- **Privacy.** Videos show the inside of people's homes, sometimes occupied ones. Store sampled frames only, never the full video. Delete frames 90 days after a plan is finished. Client links are unguessable and can be revoked.
- **Phones.** Her phone model is unknown, and clients' phones are anything. The client page must run on a three-year-old iPhone in Safari and a mid-range Android phone in Chrome.

## 4. Approaches considered

1. **Chain existing tools** (CamPlan for the plan, Pascal's hosted editor for 3D, Pascal's view-only link for clients). No build at all, but two apps, CamPlan's limits (3 minutes, 2,150 sq ft, iPhone only), and clients cannot change furniture. **Rejected by her:** she wants one app.
2. **Build only the client staging page; keep CamPlan for the plan.** A medium build, but still two apps. **Rejected for the same reason.**
3. **Build the whole chain in one web app.** **Chosen.** This is the largest build, and we own the riskiest step: video to walls. No open tool does that step reliably on multi-room homes, so the design is "automatic draft, then a quick human fix", and a spike (Phase 0) tests it on her real videos before the editor is built.

Within approach 3, three calls were made by the builder, not by her:

- **Web app instead of a native app.** It reaches iPhone, Android and computers with one codebase and needs no App Store review. Native would only buy access to the phone's motion tracking, which her already-shot videos don't have anyway.
- **Pascal Editor's engine for 3D and staging, instead of writing a three.js viewer from scratch or forking openPlan3D.** Pascal is MIT and very active. It builds a 3D model from plan data, has a read-only viewer with touch walk-through, and has rule-based room furnishing. Its gaps (no "client picks furniture" mode, unsafe furniture catalogue) are filled by our own staging panel and our own furniture set. Fallback if it fails the phone test: a custom three.js / react-three-fiber viewer.
- **A small purpose-built 2D editor for the correction step, instead of adopting Pascal's or openPlan3D's editor.** The job is narrow: drag corners, split or delete walls, place doors and windows, name rooms, set scale. It must work well by touch on a phone, and neither project is proven there.

## 5. Rules the product must follow

- Every 3D view and staged image carries a visible **"Virtually staged"** label. It is drawn into the view and any exported image, not only shown as a caption.
- Floor plans carry **"Approximate. Not to scale. Dimensions are estimates."** No square-footage total is computed or shown.
- The client page shows her name, brokerage and licence number from her profile (state rules on first-contact material). A setting hides these for an unbranded link, which MLS virtual-tour fields require.
- Homes she does not list (filming as a buyer's agent) are marked private by default, and the app reminds her that sharing needs the seller's consent through the listing agent.
- Frames are deleted 90 days after a plan is finished (§3).

## 6. How it works

### 6.1 Pieces

| Piece | Choice | Why |
|---|---|---|
| Web app | Next.js + React 19 + TypeScript | Pascal's packages need React 19; Next is what Pascal targets |
| Hosting | Netlify | Already in use for Groundwork |
| Sign-in, database, file storage, jobs | Supabase (Postgres, auth, storage, edge functions), a **new project separate from Groundwork**, on the Pro plan (about $25/month) so it never pauses and has room for frames | Already in use; row-level security; a paused free project would break client links |
| 3D reconstruction (GPU) | Replicate `vufinder/map-anything` (Apache weights) to start; self-hosted VGGT-1B-Commercial or LingBot-Map v1 on Modal if Phase 0 shows multi-room drift | About $0.03 a run, no server to keep warm |
| Plan drafting (CPU) | Python worker on Modal (numpy, Open3D, OpenCV) | Point-cloud maths; pennies per run |
| Correction editor | Custom SVG editor in the web app | Narrow job, touch-first |
| 3D view and staging | `@pascal-app/viewer` (and core) plus our own staging panel | §4 |
| Furniture | Curated CC0 set (Kenney, KayKit, Quaternius, Poly Haven), later Amazon Berkeley Objects pieces optimised for phones | Licence-safe |

### 6.2 The flow

1. **Upload (browser).** She picks a video. The browser samples it, using WebCodecs where available and a `<video>` + canvas fallback otherwise:
   - 2–3 frames a second, resized to about 1024 px on the long edge, saved as JPEG;
   - blurred and near-duplicate frames dropped.

   Only the frames, about 20–60 MB, are uploaded, and the upload is resumable. Rotation metadata is respected, so vertical 9:16 video works. Before upload, a one-screen filming checklist is shown the first time.
2. **Reconstruct (GPU job).** An edge function creates a job and starts the Replicate prediction with a webhook. The result is a point cloud and camera poses. If more frames are needed than one run handles, they are chunked and aligned; that is a builder decision, informed by Phase 0.
3. **Draft the plan (CPU job).** In order:
   1. Find the floor plane (RANSAC) and level the cloud.
   2. Estimate the main wall directions (Manhattan frame).
   3. Project points above floor height to a top-down density image.
   4. Detect wall lines and snap them to the main directions.
   5. Build a wall graph and derive rooms as closed regions.
   6. Guess the scale from the reconstruction plus an 80-inch-door or metric-depth check.
   7. Save the density image, the camera path and the draft plan.

   Doors and windows are detected from frames only if a licence-safe detector does it well enough in Phase 1. Otherwise she places them by tapping a wall.
4. **Correct (her, about 10 minutes).** Layout:
   - The editor shows the draft plan over the density image.
   - Tapping anywhere on the plan shows the video frame that was looking at that spot, using the camera poses.
   - Tools: drag a corner, split, add or delete a wall, place or resize a door or window, name a room (with name suggestions), and set scale by tapping a wall and typing its length.
   - Undo, redo and autosave on every edit.
5. **Build 3D (server).** The corrected plan is converted to a Pascal scene: walls with height, floors, door and window openings. Default ceiling height is 8 ft, editable. Each room gets a default style.
6. **Stage and share.** Before sharing, she sets the starting staging in the same staging panel the client uses: a style per room, or leave a room empty. *(Builder's call.)* Then she creates a client link (an unguessable token), optionally naming the client. She can preview it, revoke it, and choose branded or unbranded.
7. **Client stages (client's phone).**
   - The link opens the 3D model, top-down first, rooms labelled.
   - It opens with her starting staging.
   - Tap a room → pick a different style → the room fills with furniture from our catalogue using a deterministic placer: per-room-type templates, wall-aware, collision-checked.
   - Tap a piece → swap, remove or move it by drag, constrained to the floor and walls.
   - Walk-through and orbit modes.
   - "Send to [agent]" saves the client's version, which she sees in her dashboard.
8. **Export.** A floor-plan PNG and PDF with room names, approximate labels and her branding.

### 6.3 Data (Supabase)

- `homes`: owner, address or nickname, status, privacy, notes.
- `captures`: home, frame count, job status, reconstruction result paths, draft plan.
- `plans`: home, plan JSON (current), scale, version history.
- `stagings`: home, share token, client name, branded flag, revoked flag, base scene.
- `staging_versions`: staging, submitted scene JSON, submitted-at.
- Storage buckets: frames (auto-delete), reconstruction outputs, exports.

Plan JSON is a wall graph:

- `nodes`: id, x, y in metres;
- `walls`: id, a, b, thickness;
- `openings`: id, wall, type (door or window), offset along the wall, width, height, sill;
- `rooms`: id, name, type, boundary wall ids;
- `scale`: factor and source (typed, door guess or model).

## 7. Phases

**Phase 0: spikes (decide before building screens).**

- 0a. Run 2–3 of her real walkthrough videos (incoming) through frame sampling and MapAnything. Make the top-down density image and a quick automatic wall draft. Record:
  - cost and run time per video;
  - whether every room's walls are visible;
  - how far the drafted walls are off against 3–5 taped walls she measures.

  **Pass mark:** every room appears, and at least 80% of taped walls come out within 10% after scale is set from one wall.

  **Gate:**
  1. If MapAnything misses the pass mark, try the VGGT / LingBot-Map route before building the editor.
  2. If neither route passes, Phase 1 ships a **trace mode** instead of an automatic draft. She draws the walls over the top-down image and camera path, with the same tap-to-see-frame help. That costs her more time per home, perhaps 20–30 minutes, but the rest of the product is unchanged.

  *(Builder's call; she should confirm the longer time is acceptable if it comes to that.)*
  **Findings so far (11 Dec 2026, one of three videos; code in `docs/superpowers/spikes/2026-12-video-floorplan/`).** Not yet scored against the pass mark: no taped walls have been received.

  1. Sampling one frame a second is too sparse for her panning speed. Three frames a second works.
  2. MapAnything is only confident near the first frame of a window. Windows of 16 frames, half-overlapping and anchored on the middle frame, agree with their neighbours to about 1% of viewing distance.
  3. Her "feature shots" break the reconstruction: pointing the camera out of a window, and close-ups while opening a closet. Scale jumps by up to 2× there. Detecting those frames and bridging across them cut the weak joins in the 73-second video from 12 of 27 to 4 of 25.
  4. A plain chain of windows still drifts. A global solve with floor, wall-direction and camera-height anchors, plus closures where the walk returns to a place, held scale within 0.91–1.00 and gave one right-angled plan with single walls.
  5. An automatic wall drafter then produced 22 walls with doors and windows from that plan.
  6. One join (hallway, into a closet, then into a bedroom) has no usable frames linking the two sides. The pipeline places it by best guess and reports it. The editor must let her move or turn a group of rooms as one block, and should show where such a join is.
  7. Run time on a 4-core CPU was about 90 minutes for a 73-second video. A GPU is needed in production, as planned.
  8. The other two videos, both shot at night, did worse. The 148-second high-rise had 18 weak joins of 47 and came out as six groups of rooms whose placement relative to each other is a guess. The 154-second two-level home had 14 weak joins of 57; its upper level drafted cleanly, and its furnished lower level only partly. Individual rooms were clean in both.
  9. Two-level homes work in principle: the camera's height separates the storeys, and each level is drafted on its own. The upper level's size is less certain (camera height above its floor came out at 0.78 of the lower level's).
  10. So the editor's unit of correction is a block of rooms, not only a wall. Most weak joins are at doorways, where she turns straight to a closet or window.

- 0b. Load a furnished six-room Pascal scene in the Pascal viewer on an older iPhone (Safari) and a mid-range Android phone. Record load time, frame rate and crashes. Try swapping one piece of furniture from a small custom panel.

  **Gate:** if it is too heavy, switch to the custom three.js viewer.

**Phase 1: video → corrected floor plan.**

- Upload, reconstruct, draft, correct, export.
- Her sign-in and dashboard.
- She can use it on real listings at the end of this phase.

**Phase 2: 3D + client staging.**

- Plan → 3D, the furniture set and styles, the placer, the client link and staging panel, sent-back versions, labels and branding.

## 8. Left to the builder

- Frame-sampling rate, frame size and chunking for long videos.
- Exact wall-detection method and thresholds.
- Whether door and window auto-detection makes v1.
- Styles: how many, which, and the furniture list in each.
- Placer templates per room type.
- Visual design of every screen.
- Job retry and timeout handling.
- Test strategy. At minimum, a fixture set made from her Phase 0 videos with taped measurements, and phone checks on real devices.

## 9. Open questions

- **Raw or edited video?** Are her walkthrough videos one continuous raw take per floor, or edited clips with cuts and transitions? Assumed for now: she films raw continuous takes for this, slowing down as she said. If a home arrives as several clips, v1 accepts several clips per floor and reconstructs each one separately; she joins them in the editor.
- **Budget.** Is about $25/month for Supabase plus pennies per video acceptable? Assumed yes.
- **Deadline.** Is there a date she needs Phase 1 by? Assumed none; Phase 1 is built desktop-and-phone together.
- Her phone model and the state she is licensed in. These are settings, not blockers.
- Whether she wants clients to see each other's versions. Assumed no.
