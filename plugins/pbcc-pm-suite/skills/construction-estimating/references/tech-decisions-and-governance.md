# Technology decisions and governance

Rule: technology on JOC jobs ($100K–$1.5M typical job orders, a few much larger) must pay back inside one job order. Default to Bluebeam, photos and the structured Dropbox folder tree.

## 1. Model / scan decision

Score each factor, then recommend **none / scan / partial model**, with the cost/benefit in hours (hours to produce vs. hours of rework, RFIs or field conflicts avoided).

| Factor | Low → none | Medium → scan | High → partial model |
|---|---|---|---|
| Existing-conditions uncertainty | Drawings match field | Partial as-builts, visible conflicts | No as-builts, concealed conditions drive scope |
| MEP density | Single-trade, open ceilings | Two trades sharing space | Hydronic routing in existing mechanical rooms; congested ceilings |
| Deferred engineering / delegated design | None | Minor | Significant (sub-designed systems) |
| New structural / roof penetrations | None | Few, coordinated on drawings | New RTUs or equipment needing structural/roof coordination |
| 2FM as-built requirement | Redlines accepted | Dimensioned as-builts | Model or scan deliverable required |

Never recommend a model when photos + Bluebeam overlays would answer the question.

## 2. As-built capture plan (renovation)

- **Photo stations** — fixed, numbered locations per floor/room shot before cover-up (walls, ceilings, underground before backfill); filed to `05_Field_and_Safety/05.3_Field_Photos` with station numbers in the filename.
- **Drawing overlays** — field redlines and RFI/CO changes overlaid in Bluebeam on the current set.
- **Equipment nameplate log** — make, model, serial, capacity and location for every installed or relocated unit (Excel).
- **Closeout package** — as-builts, nameplate log, O&Ms, warranties, attic stock, test reports, filed in `08_Closeout`.

## 3. Document-control structure

Job folder tree (Dropbox `/<PM name>/2FM/<job folder>/`):
`00_Project_Admin` · `01_Estimating_and_Pricing` (`01.2_Subcontractor_Quotes`, `01.3_Material_Takeoffs`) · `02_Design_and_Engineering` (`02.1_Drawings`, `02.3_Submittals_and_Shop_Drawings/Rejected_Resubmit`) · `03_Subcontractors` (`03.1` contracts) · `04_Scheduling` · `05_Field_and_Safety` (`05.1_Site_Safety_Plan_and_JSAs`, `05.2_Daily_Field_Reports`, `05.3_Field_Photos`, `05.5_Material_Delivery_Tickets`, `05.6_Testing_and_Inspections_ITP`, `05.7_Quality_Control_Logs`) · `06_Financial` · `07_Owner_Correspondence` · `08_Closeout` · `09_Photo's`.

- Naming: `<Job>_<Document>_<date>` with revision tags where relevant (e.g. `<job>-EC99_FS99_CTC_Takeoff_R2_2026-08-27.xlsx`, `<Job D>_Switchgear Review_Open Items_7.17.2026`).
- Reference docs (CTC catalog, TGG specs): `/<PM name>/2FM/2FM JOC Reference Documents/`.
- Dropbox only — never OneDrive or SharePoint.
- Trackers: Notion "PBCC Project Hub" (Projects, Action Items, RFIs, Submittals, Change Orders, Meetings, Sub Scopes). "Tasks" = Action Items DB. Excel logs in the job folder stay the formal transmittal copies.

## 4. Custom-tool governance

For each tool record: owner, data source, where it runs, backup/export path, and what breaks if Mike is out. Every tool needs an Excel/PDF export so PBCC isn't locked in. Known tools:

| Tool | Runs where | Export / backup path |
|---|---|---|
| eGordian MCP connector (in calibration since Oct 2026) | Mike's PC, drives a shared Edge window | `egordian_export_report` → Excel + PDF with Category 1 subtotals |
| Bluebeam MCP | Mike's PC, Revu active tab | Markup lists via `export_custom_columns` / `list_markups_in_pdf` |
| Notion PBCC Project Hub | Notion | Excel logs in job folders remain formal copies |
| PBCC PM Suite skills + Cowork scheduled tasks (e.g. daily report email → pbcc-daily-report → Outlook draft) | Claude / Cowork | Outputs saved to Dropbox job folders |
| JOC Project Controls Tracker, daily report app, 2FM portfolio dashboard | Ask Mike for current location and data source before advising | Confirm an Excel/PDF export exists |

Recommend a one-page runbook per tool (how to start it, where its data lives, how to export) so someone else could run it if Mike is out.

## 5. Automation candidates

List repeated workflows and map each to a skill, scheduled task or script:

| Workflow | Owner skill |
|---|---|
| Meeting minutes, RFI/submittal/CO logs | construction-apm (+ Notion DBs) |
| Daily reports from the super's email | pbcc-daily-report (Cowork scheduled task → Outlook draft) |
| Certified payroll and sub paperwork chasing | procurement-subcontractor-mgmt |
| Pay-app assembly | construction-finance |
| CTC entry, read-back, exports | egordian-automation |
| Look-aheads and schedule updates | construction-scheduling |

Automate a workflow only when it recurs on most jobs and the output has a clear human check point (Mike sends; Claude drafts).
