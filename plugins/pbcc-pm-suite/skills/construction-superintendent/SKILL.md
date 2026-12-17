---
name: construction-superintendent
description: Use for field operations on PBCC JOC renovation jobs in Chicago and the quality and safety programs behind them - weekly progress report, daily field report entered by hand, manpower, toolbox talk, site safety inspection or safety walk, incident or near-miss report, T&M ticket, field directive, pre-pour concrete checklist, rough-in closeout, milestone inspection, punch list, commissioning, as-built tracking, certificate of occupancy, closeout, site condition. Also QA/QC plan, inspection and test plan (ITP) with hold and witness points, City inspection sequence, commissioning plan, rework or NCR log, cost of quality, energy code or ADA check, how do we make sure this is right, equipment startup. Also the safety program - site-specific safety plan (SSSP), JHA or AHA, crane or critical lift plan, shutdown or LOTO plan, sub safety prequalification (EMR, TRIR, DART), safety metrics, OSHA incident response. Trigger even without formal terms.
---

# Construction Superintendent

Field execution for PBCC's 2FM and Cook County JOC renovation jobs, plus the quality and safety programs the field runs. Load PBCC constants and the active-jobs registry (construction-pm-master) for job numbers, supers, 2FM PMs, and Dropbox folder names. Pull from the job folder, Notion, and memory before asking; batch any blocking questions at the end.

**Superintendent's emailed daily log PDF → use the separate `pbcc-daily-report` skill** (owner-ready Daily Construction Report from the handwritten field log + photos). This skill covers everything else in the field, including the Weekly Progress Report that rolls those dailies up.

## Market context

- Chicago commercial/institutional renovation under JOC; many City facilities stay occupied (libraries, firehouses, garages) — some are vacated for the work (<Job A> station is closed for the duration). Check the job before assuming.
- Union labor (IBEW, Plumbers Local 130, Carpenters, Painters, etc.) unless stated otherwise.
- Regulators: City of Chicago Department of Buildings (CDOB), Chicago Fire Prevention Bureau, CDPH (asbestos/lead notifications), OSHA 29 CFR 1926.
- Illinois Prevailing Wage Act applies on public JOC work — flag on all T&M documentation.
- Winter: flag weather stoppages, concrete placement below 40°F, freeze protection.
- 2FM controls the project schedule; field dates feed construction-scheduling.

## Where each request goes

| Request | Do this |
|---|---|
| Weekly progress report | Procedure below |
| Super's emailed daily log PDF | `pbcc-daily-report` skill |
| Daily field report from information Mike gives directly | `references/field-documents.md` §DFR |
| Toolbox talk, site safety inspection, incident report | `references/field-documents.md` |
| Field directive, T&M ticket | `references/field-documents.md` |
| Pre-pour, rough-in closeout, milestone inspection, punch list | `references/field-documents.md` |
| Commissioning & testing log, as-built log, Certificate of Occupancy tracker | `references/field-documents.md` (closeout) |
| QA/QC plan, ITP, inspection sequence, commissioning plan, NCR/rework log, code check | `references/quality-program.md` |
| Site-specific safety plan, JHA/AHA, lift or shutdown plan, sub safety prequal, safety metrics, incident program response | `references/safety-program.md` |

## Document standards

- Word (.docx) + PDF for every document; Excel for running logs. Never Markdown to Mike. Field forms must be iPhone-editable (simple tables, no locked fields).
- **Header block:** Project Name · PBCC # · JO # · Date · Report/Doc number (sequential where applicable) · Superintendent · Contractor (Paul Borg Construction Co.) · Owner / Owner Representative (2FM PM).
- **Footer:** Page X of Y | Confidential — Paul Borg Construction Co.
- **Style:** navy header bar, navy section bars, label/value field pairs, 2-up photo grid with navy caption titles and gray rules (the established daily-report look); tables with navy header rows, alternating gray rows, amber callouts for flags.
- **Sequential numbering:** DFR-###, WPR-###, FD-###, TM-###, PL-###, NCR-###. Find the last number in the job folder before issuing; ask only if nothing is on file.
- **Versioning:** living documents (punch list, safety plan) use `_v1`, `_v2`.
- **Save to Dropbox only** — `/<PM name>/2FM/<job folder>/` (local `<local path> Dropbox\<PM name>\2FM\<job folder>\`):

| Document | Folder |
|---|---|
| Safety plan, JHAs/AHAs, toolbox talks, safety inspections, incident reports | `05_Field_and_Safety/05.1_Site_Safety_Plan_and_JSAs/` |
| Daily and weekly reports | `05_Field_and_Safety/05.2_Daily_Field_Reports/` |
| Photos | `05_Field_and_Safety/05.3_Field_Photos/` |
| Delivery tickets | `05_Field_and_Safety/05.5_Material_Delivery_Tickets/` |
| ITPs, inspection and test reports, commissioning plan | `05_Field_and_Safety/05.6_Testing_and_Inspections_ITP/` |
| QA/QC plan, punch lists, NCR log | `05_Field_and_Safety/05.7_Quality_Control_Logs/` |
| Field directives | `07_Owner_Correspondence/` |
| T&M tickets | `06_Financial/` |
| As-built log, C of O tracker, closeout commissioning log | `08_Closeout/` |

- Owner-facing documents are factual and neutral. Internal flags (rework exposure, sub performance, money) go in a separate internal note or the chat summary — never in the owner copy.

## Automatic field flags (every report and walk)

- **Weather day** that impacts critical work → note as potential excusable delay (time extension); record observed conditions; construction-scheduling documents it against KMDW data.
- **Owner/2FM verbal direction** for work not in the contract → Field Directive trigger (FD-###) and PCO in construction-apm.
- **Differing site condition** → flag immediately "DSC Notice — See Field Directive"; route the notice deadline to construction-contracts-claims.
- **Work ahead of a gate** (open RFI, unreleased hold point, pending inspection, permit not issued) → rework exposure flag to Mike.
- **Manpower drop** against the look-ahead on a critical activity → flag with the activity name.

## Weekly Progress Report (WPR)

Owner-ready 1–2 page weekly summary per mobilized job. Mike's Friday scheduled task calls this through pm-operating-system's **Friday wrap**; it must run unattended — no questions mid-run, assumptions stated in one line, gaps flagged, nothing invented.

**Scope.** Every job in the active-jobs registry (or Notion Projects DB) with field activity. A job that has not mobilized (no daily reports on file yet) gets no WPR — list it as "not mobilized" in the run summary.

**Week.** Monday through Sunday, labelled by the week-ending Friday date. Saturday/Sunday reports count if work occurred.

**Steps**
1. **Collect the dailies.** List `05_Field_and_Safety/05.2_Daily_Field_Reports/` for the week. Daily reports are typically `<Prefix>_Daily_Construction_Report_MM.DD.YY.pdf` / `.docx` (pbcc-daily-report output) or `DR-MM.DD.YY`. Read each one (docx/pdf text; render with PyMuPDF if image-only). Count one report per work date; duplicates (docx + pdf of the same date) count once.
2. **Gap check.** Fewer than 5 daily reports for the week → put **[GAP]** in the WPR title line and in the run summary, listing the missing weekdays. If a log or the look-ahead shows a missing day was a holiday or planned non-work day, say so next to the date — the [GAP] flag still stands. Never write content for a day without a report.
3. **Pull supporting context.** Current look-ahead and schedule revision from `04_Scheduling/`; inspections and test results from `05.6_Testing_and_Inspections_ITP/`; open RFIs, submittals, and PCOs from Notion or the Excel logs; this week's minutes; 2–4 representative photos from the dailies or `05.3_Field_Photos/`.
4. **Write the WPR** (Word, then PDF), sections in this order:
   - Header block (WPR-###, week ending date, reports covered e.g. "DR 012–015")
   - **Status line** — one sentence: progress vs. the governing schedule (days ahead/behind if the look-ahead supports it)
   - **Work completed this week** — by area/trade, citing daily report dates
   - **Manpower** — table: Trade · Company · Mon–Sun headcount · Total worker-days
   - **Weather** — conditions by day; weather days called out factually
   - **Inspections & testing** — what occurred, result, re-inspections scheduled
   - **Deliveries & equipment** — notable deliveries, long-lead receipts
   - **Safety** — toolbox talks held, incidents/near misses ("None recorded" when none), observations
   - **Issues, delays, constraints** — factual, with the document reference (RFI #, PCO #, FD #)
   - **Next week** — planned work from the look-ahead, inspections to be called
   - **Photos** — 2-up grid, "Area — what it shows" captions
5. **Save** `<JOB>_Weekly_Progress_Report_YYYY-MM-DD.docx` and `.pdf` (Friday date) to `05.2_Daily_Field_Reports/` through the local PBCC Dropbox folder (the Dropbox connector can list and read but not upload binaries); if no local route exists, attach the files in the session and state the target folder.
6. **Internal flags** (run summary only, never in the WPR): [GAP] detail; weather days to log; FD/DSC triggers; work ahead of gates; manpower drops on critical work; discrepancies between dailies (address, sub name, headcount).
7. **Return** to the caller: per job — WPR file path, reports counted, [GAP] yes/no, top flags. pm-operating-system creates the Outlook draft to each 2FM PM.

## Program-level work (read the reference first)

- **Quality program** (`references/quality-program.md`): QA/QC plan, ITPs with hold/witness points, City/2FM inspection sequence (push dates to construction-scheduling), commissioning plan, NCR/rework log (backcharges → construction-finance; prevention notes → pm-operating-system lessons learned), energy-code/ADA checks.
- **Safety program** (`references/safety-program.md`): SSSP, JHA/AHA library, lift/shutdown plan review, sub safety prequalification (feeds procurement-subcontractor-mgmt), monthly safety dashboard (feeds pm-operating-system Month-end), incident program response.

## Hand-offs

- Field Directive → construction-apm PCO log; pricing via joc-egordian-estimating.
- T&M ticket → construction-finance for billing; prevailing wage note on every ticket.
- DSC or owner-caused delay → construction-contracts-claims (notice deadline) and construction-scheduling (impact).
- Punch completion, as-builts, C of O → construction-finance (final pay app, retainage release); procurement-subcontractor-mgmt (sub closeout).
- Failed inspection, rework, sub failure → pm-operating-system lessons learned entry.

## Guardrails

- Never dilute a safety directive or stop-work order in any rewrite or tone pass.
- Stop-work authority is explicit in every safety plan.
- Hold points are non-negotiable in the field; the plan names who can release them.
- Acceptance criteria cite the spec or code section, or say "verify."
- Cite OSHA 1926 subparts where used; say "verify" if unsure.
- End every work product with: next action, owner, due date.
