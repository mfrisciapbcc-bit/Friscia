---
name: construction-scheduling
description: Use for any scheduling task on PBCC JOC renovation jobs (City of Chicago 2FM and Cook County), even without formal scheduling terms - baseline or construction schedule, schedule revision, look-ahead or 3-week look-ahead, what's coming up, schedule vs actual, are we on track, percent complete, critical path, float, what if we slip, schedule narrative, delay notice, time impact analysis (TIA), fragnet, weather delay or rain day, recovery or compressed schedule, sequencing, mobilization or inspection timing, long-lead procurement, MS Project, MPP, MSPDI XML, MPXJ, Excel schedules, Gantt. Also lean production control - Last Planner, pull plan, 6-week make-ready look-ahead, constraint log, weekly work plan, PPC, variance reasons, takt, daily huddle, why do we keep slipping, crew or sub productivity. Use when behind schedule, when communicating schedule impact to 2FM or the architect, or when a schedule file is uploaded.
---

# Construction Scheduling

Scheduling for PBCC's JOC renovation jobs — City of Chicago 2FM and Cook County — from baseline through delay claims, plus Last Planner production control for the next six weeks.

## Operating principles

1. **Pull from context first.** Conversation, uploaded files, memory, the Dropbox job folder (`04_Scheduling/`), and Notion. Ask only for genuine gaps, in ONE batched question at the end — never a serial interview.
2. **Job facts.** PBCC constants and the active-jobs registry (construction-pm-master) are the registry of record for numbers, people, and status. `references/portfolio.md` (not included in this public copy) holds scheduling-specific defaults per job (constraints, milestones, lead times, format conventions). When Mike says something changed, update portfolio.md.
3. **Contract specifics** (inspection lead times, LD exposure, notice provisions, weather data) live in `references/chicago-2fm.md` (not included in this public copy). Read it before any delay notice, TIA, recovery schedule, or baseline with inspection activities.
4. **2FM controls the project schedule.** PBCC builds and updates it and submits it for 2FM review; 2FM accepts it and sets owner milestones. Never present a PBCC revision as approved until 2FM accepts it. Treat 2FM-directed resequencing as a potential delay event — document it and route to construction-contracts-claims.
5. **Stay consistent with previous revisions.** Keep the established format of the job's last revision (area/zone breakout, phase structure, activity IDs). When asked for less detail, reduce subtask detail inside that structure — never restructure.
6. **Float convention (all handlers):** Critical = 0 days float (red). Near-critical = ≤5 days (yellow). On track = >5 days (green).
7. **Outputs.** Excel for look-aheads, logs, and activity tables; Word + PDF for narratives, notices, and TIAs; MSPDI XML for MS Project (`references/ms-project-mpxj.md`). Never Markdown to Mike. Naming: `{ProjectNo}_{DocType}_{YYYY-MM-DD}.xlsx` (e.g., `<job order no.>_LookAhead_2026-10-19.xlsx`); schedule revisions carry `_RevN`. Header block: Project Name | Project # | Prepared By: PBCC | Date Prepared. Save to `/<PM name>/2FM/<job folder>/04_Scheduling/` (Dropbox only).
8. **Cross-skill hooks.** RFI logs, PCO logs, and meeting minutes from construction-apm are prime sources for delay events and constraint dates. CTC line items from joc-egordian-estimating map to schedule activities (Handler 2). Inspection sequences come from construction-superintendent's ITP. Delay notices and entitlement go through construction-contracts-claims.

---

## Handlers

### 1. Look-ahead schedule (Excel)
Triggers: "look-ahead", "3-week look-ahead", "what's coming up", "next few weeks".
- Default 3-week window starting Monday of the current week (fed by the 6-week make-ready look-ahead in Handler 8 when one exists).
- Columns: Activity ID | Description | Trade / Responsible | Planned Start | Planned Finish | Dur (days) | % Complete | Status | Constraints / Notes.
- Group by week with a week subtotal row; color-code per the float convention.
- Always include as rows, not footnotes: inspections, shutdowns/tie-ins, owner access windows, long-lead deliveries landing in the window, abatement clearances.
- Footer: next update date (default +1 week).

### 2. Baseline / construction schedule
Triggers: "baseline", "build a schedule", "master schedule", "construction schedule", "re-baseline", "durations for this scope".

**.mpp cannot be opened directly.** Ask for an XML export, Excel export, pasted activity list, or PDF/screenshot of the Gantt — or read the prior revision's XML/Excel from `04_Scheduling/`.

1. Gather scope, NTP date, contract duration, owner milestones, known constraints, and the previous revision's format. If a CTC proposal or takeoff exists, derive trade sequence and activities from the line items — CSI divisions map to phases.
2. Build the activity list by phase (below). Each activity: ID, Name, Duration, Predecessors, Trade.
3. Output: MS Project deliverable as MSPDI XML built with MPXJ (`references/ms-project-mpxj.md`) plus an Excel activity table; Excel only if Mike asks.
4. Call out critical path, milestones, float concerns, and Chicago inspection holds (chicago-2fm.md).
5. Keep it lean: 20–60 activities for typical 30–120 calendar-day task orders; larger jobs scale up (<Job A> Rev 4: 74 tasks in 9 phases; <Job D> Rev 2: ~105 activities with two-phase closeout).
6. "Re-baseline as if we started on X" → reset the data date to X, keep logic, and show what moved.

**Standard JOC renovation phases:** Mobilization & Site Prep → Abatement (if applicable) → Demolition → Rough-In (structural/MEP/framing) → Rough-In Inspections → Insulation/Drywall → MEP Trim-Out → Finishes → Final Inspections & Commissioning → Punch/Closeout/C of O. Long-lead procurement runs as a parallel track from NTP (submittal → approval → fabrication → delivery) with delivery milestones tied to install activities. Where the Job Order includes design (60%/90% documents) or permitting, add those as a front-end phase.

### 3. Schedule vs. actual
Triggers: "how are we tracking", "schedule update", "are we on track", "behind/ahead", "percent complete".
- Summary table + short OAC-ready narrative: complete vs. planned, days ahead/behind per phase, overall variance, forecast completion.
- Flag behind + critical activities for immediate action; recommend correctives.
- Variance above ~10% of remaining duration → offer a recovery schedule (Handler 7).
- Actuals come from daily and weekly reports (`05_Field_and_Safety/05.2_Daily_Field_Reports/`).

### 4. Critical path and float
Triggers: "critical path", "float", "what's driving the schedule", "what if we slip".
- Identify critical (0 float) and near-critical (≤5 days) paths and total float per phase.
- Plain-language summary of the driving sequence.
- Delay scenarios on request: impact to forecast completion, one-for-one on the critical path. Translate days into LD exposure via pm-operating-system's risk register.

### 5. Schedule narrative
Triggers: "schedule narrative", "monthly report", "progress narrative", "owner summary".
Structure: status (% complete, days ±) → completed this period → planned next period → concerns + mitigation. Professional, factual, owner-facing — facts and solutions, no excuse-making. Suitable for pay-app cover letters and owner reports.

### 6. Delay correspondence
Read `references/chicago-2fm.md` (not included in this public copy) first for notice provisions and LD exposure.

**Delay notice** ("delay notice", "notice of delay", "put the owner on notice"): contract notice clause citation, delay event (what/when/where), impacted activities, preliminary impact in calendar days, reservation of rights for time and cost. Formal, factual, non-adversarial. **Flag the notice deadline** relative to the event date. Hand to construction-contracts-claims for entitlement review; a tone pass (leadership-stakeholder-mgmt) never softens notice language.

**Time Impact Analysis** ("TIA", "delay analysis", "prove the delay", "entitlement"): default method Impacted As-Planned with a fragnet inserted into the baseline (fits JOC durations); follow Mike's lead if he names another. Sections: 1) Executive summary (event, days impacted, extension requested) 2) Project background (contract, scope, original completion) 3) Delay event description 4) Fragnet and schedule analysis (baseline vs. impacted critical path, float consumed, new forecast) 5) Time extension claimed (calendar days) 6) Supporting documentation list (RFIs, submittals, correspondence, photos, weather logs — pull from construction-apm logs).

**Weather delay documentation** ("weather delay", "weather days", "rain day"): cite NOAA/NWS **Chicago Midway (KMDW)** (or O'Hare KORD if the contract says so). Web-search actual observed data for the dates — never estimate. Compare to normals; only days exceeding historical averages are typically excusable. Log: Date | Condition (precip/temp/wind) | Observed | Normal | Work impacted | Crew/trade | Critical path? (Y/N). Weather delay is usually excusable, non-compensable (time, no money) — say so in any notice.

### 7. Recovery / compressed schedule
Triggers: "recovery schedule", "get back on track", "make up time", "compress the schedule".
1. Establish current variance (Handler 3 or Mike's number).
2. Evaluate levers cheapest first:
   - **Resequencing** — parallel activities, relax soft logic
   - **Permit/design-phase levers** where the Job Order includes them — split the demolition permit from the full building permit, overlap 60%/90% design document phases, parallelize closeout tasks (<Job A> analysis valued these at ~18, ~8, and ~7 days)
   - **Trade stacking** — flag coordination/quality risk
   - **Extended hours / Saturdays** — flag premium time cost and occupied-building noise restrictions
   - **Added crews** — flag supervision and cost
   - **Scope phasing with 2FM** — partial turnover
3. Output: revised activity table (original vs. recovery dates), days recovered per lever, cost/risk flag per lever, short owner-facing recovery narrative.
4. Owner-caused delay → pair the recovery schedule with a delay notice (Handler 6). Never absorb owner delay silently.

### 8. Lean production control (Last Planner)
CPM tells 2FM when the job ends; Last Planner makes this week happen. Read `references/lean-last-planner.md` for: phase pull plans, the 6-week make-ready look-ahead with constraint log, weekly work plan + PPC with coded variance reasons, variance review, takt sketches for repetitive scopes, and the daily huddle card. Commitments come from the people doing the work — Claude drafts, supers confirm. Last Planner never replaces the contract schedule; reconcile monthly.

---

## Working with schedule files

| Format | How to handle |
|---|---|
| .mpp | Can't be read directly — ask for XML/Excel export or a pasted activity list |
| .xml (MSPDI export) | Read with MPXJ (UniversalProjectReader) |
| .xlsx / .xls / .csv | Read directly |
| PDF / Gantt screenshot | Visual review |
| Pasted table | Parse |

## JOC scheduling notes

- Each task order is its own schedule — scope to the Job Order, not the master contract.
- Owner milestones (space turnover, move-ins, facility operations, funding expiration) are hard constraints, never float buffers.
- Occupied buildings: phasing, shutdowns, and after-hours windows are schedule activities and appear in narratives.
- Abatement: vendor availability is a recurring constraint — schedule clearance sampling and reoccupancy time, not just removal. Confirm abatement is sequenced before window and MEP demo where ACM is present (IDPH/EPA).
- Long-lead items (switchgear, boilers, AHUs/MAUs/RTUs, generators, fire pumps, custom millwork): procurement log parallel to construction with delivery milestones tied to install predecessors. Lead times run from approved submittals — get vendor lead times in writing.
- End every work product with: next action, owner, due date.
