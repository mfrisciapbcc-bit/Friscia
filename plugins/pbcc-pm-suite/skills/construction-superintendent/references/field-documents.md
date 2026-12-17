# Field Documents — specs

All outputs: Word + PDF with the standard header block and footer from SKILL.md, saved to the folder listed there. Ask for project name/number only if not in the registry; carry header fields forward after the first document in a session.

---

## SAFETY (field)

The site-specific safety plan is built in `safety-program.md` §1.

### Toolbox Talk
Ask for the topic only if none is given — otherwise suggest one from current scope/season:
- Winter: slip/fall prevention, cold stress, freeze protection
- Concrete work: silica exposure, formwork/shoring
- Occupied buildings: dust containment, egress maintenance, fire watch
- Electrical: lockout/tagout, temporary power
- Abatement interface, roof work/fall protection, lifts — pull from the JHA library in safety-program.md

Format:
- **Topic** and date
- **Why it matters** (2–3 sentences, plain language)
- **Key hazards** (bulleted)
- **Safe work practices** (bulleted, specific and actionable)
- **Today's reminder** (one bold takeaway sentence)
- **Attendance sign-in table**: Name | Company | Signature | Date

### Site Safety Inspection Report
Collect: inspection date, areas inspected, inspector name.

Checklist with Pass / Fail / N-A for each item, by category:
- Housekeeping & General Site Conditions
- PPE Compliance
- Fall Protection (guardrails, hole covers, ladder safety)
- Fire Protection (extinguisher locations, hot work permits, egress)
- Electrical Safety (GFCI, cord management, panel labeling)
- Confined Space (if applicable)
- Hazardous Materials (containment, labeling, disposal)
- Tool & Equipment Condition
- Subcontractor Compliance

**Findings table:** Item # | Location | Deficiency Description | Responsible Party | Due Date | Corrected (Y/N)

Close with superintendent signature block and certification statement. Findings not corrected within 24 hours count against the leading indicators in safety-program.md.

### Incident Report & Corrective Action
Collect:
- Incident type: Near Miss / First Aid / Recordable / Lost Time
- Date, time, location
- Personnel involved (name, company, trade)
- Description of what happened
- Witnesses

Generate:
1. Incident Report (narrative + facts table)
2. Root Cause Analysis (table: Immediate Cause | Contributing Factors | Root Cause)
3. Corrective Action Plan (table: Action Item | Responsible Party | Due Date | Status)
4. Signature blocks: Superintendent | Safety Officer | Project Manager | Date Reported

Flag if the incident may be OSHA recordable — note the 300-log obligation and reporting deadlines (fatality 8 hours; inpatient hospitalization, amputation, or eye loss 24 hours). Program-level response (evidence, insurer notice, 5-why) is in safety-program.md §6.

---

## DOCUMENTATION

### DFR — Daily Field Report (manual entry)
Use only when Mike provides the day's information directly. A super's emailed log PDF goes to the `pbcc-daily-report` skill instead.

Collect (ask only for what's missing):
- Date, weather (temp, conditions, any weather impacts)
- Manpower by trade (table: Trade | Company | # Workers | Hours)
- Work performed (narrative by area/scope)
- Materials delivered
- Equipment on site
- Visitors / inspections
- Issues, delays, or conditions to note
- Photos taken (descriptions; user supplies photos)

Number sequentially (DFR-001, DFR-002…). Apply the automatic field flags from SKILL.md (weather day, Field Directive trigger, DSC Notice).

### Field Directive (FD)
Documents owner-directed work outside the contract scope — the written record before a formal change order.

Collect:
- FD number (sequential: FD-001…)
- Date issued
- Issued by (2FM PM / owner rep name)
- Description of directed work
- Location on project
- Basis (verbal direction, RFI response, drawing revision, etc.)

Generate:
- Header block
- Directive description (clear, factual, no editorial)
- Contract reference (what scope this falls outside of)
- Notice: "This work is being performed under protest / subject to pricing" (standard protective language)
- Request for written confirmation block
- Superintendent signature + date

Then open the PCO in construction-apm.

### T&M Ticket
Documents extra work for owner billing; supports prevailing wage compliance.

Collect:
- T&M Ticket # (sequential: TM-001…)
- Date and work location
- Work description
- Labor (table: Name | Trade | Craft Classification | ST/OT Hours | Rate | Total)
- Materials (table: Description | Quantity | Unit | Unit Cost | Total)
- Equipment (table: Description | Hours | Rate | Total)
- Related Field Directive # (if applicable)

Include:
- Subtotals per category
- Markup lines (labor burden, overhead, profit) — leave blank for Mike to fill or ask for values
- Owner signature line + date (acknowledging work performed — not approval of cost)
- Superintendent signature + date
- Footer note: prevailing wage rates apply per the Illinois Prevailing Wage Act.

---

## QUALITY CONTROL (field execution of the ITP)

### Pre-Pour Concrete Inspection Report
Collect: pour date/time, location, mix design specified, weather forecast.

Checklist covering:
- Subgrade/sub-base preparation (compaction, moisture, vapor barrier)
- Form integrity (dimensions, bracing, chamfers, form release agent)
- Reinforcing steel (size, spacing, cover, ties, chairs/supports)
- Embeds and sleeves (locations, sizes, secured)
- Weather conditions and concrete temperature plan (critical below 40°F in Chicago)
- Pumping/placement plan
- Testing requirements (slump, air content, cylinders per ACI 301 / spec section)
- Cold/hot weather concrete protection plan (if applicable)
- Inspector/special inspector present (Y/N) — Chicago requires special inspection for structural concrete

Table: Item | Spec Requirement | Field Condition | Pass/Fail/N-A | Notes
Close with superintendent sign-off certifying conditions acceptable to proceed.

### Rough-In Closeout Inspection
Documents milestone completion before drywall close-in or other concealment. Ask which trades/systems are being inspected. Standard categories:

**Framing & Structure** — layout per approved drawings; blocking for millwork, accessories, wall-mounted equipment; opening sizes for doors, frames, soffits
**Mechanical (HVAC)** — ductwork routing and support per spec; insulation requirements met; equipment rough-ins at correct locations
**Plumbing** — rough-in locations per fixture schedule; pressure test complete and witnessed; slope on drain lines
**Electrical** — conduit routing and support; box locations per plan; panel schedule matches drawings; temporary power removed/addressed
**Fire Protection** — head locations per approved drawings; rough-in inspection by AHJ (Chicago Fire Prevention Bureau) — flag if pending

Same table format as pre-pour. Include a photo description log.

### Punch List — generate and maintain
Living document. File name: `<JOB>_PunchList_v[N].docx` (+ PDF).

New punch list — collect project, date initiated, areas to cover. Generate:
- Summary table (Total Items | Open | In Progress | Complete | % Complete)
- Items organized by area/trade

| Item # | Area/Location | Trade | Description | Assigned To | Due Date | Status | Notes |
|--------|--------------|-------|-------------|-------------|----------|--------|-------|

Status: Open | In Progress | Complete | Owner-Accepted. Number items PL-001, PL-002…

Updating — add new items (next sequential numbers), update statuses, regenerate the summary table, increment the version, and show the last-updated date in the header.

### Milestone Inspection Report (general)
For any milestone not covered above (ceiling grid, waterproofing, etc.):
- Scope of inspection
- Specification references
- Checklist table (Item | Spec Req | Field Condition | Result | Notes)
- Deficiency log
- Sign-off block

---

## CLOSEOUT

### Punch List Completion Tracker
Same document as the punch list. In closeout mode:
- Sort open items by trade for subcontractor assignment
- Generate per-trade punch lists as separate documents if requested
- Track completion dates and owner acceptance

### Commissioning & Testing Log
Collect: systems to be commissioned, design engineer, commissioning agent (if any). The commissioning *plan* is in quality-program.md §4; this log records execution.

- System list (HVAC, plumbing, electrical, fire alarm, security, etc.)
- Per system: testing required (per spec) · test date · technician/company · result (Pass/Fail/Retest) · deficiencies · retest date/result
- Owner training scheduled/completed (Y/N, date)
- O&M manuals submitted (Y/N, date)
- Attic stock delivered (Y/N, list)

### As-Built Tracking Log
- Drawing number
- Revision description (what changed in the field)
- Trade responsible for markup
- Markup confirmed (Y/N)
- Submitted to designer (Y/N, date)

As-built markups are typically required for Final Completion and retainage release on JOC contracts.

### Certificate of Occupancy (C of O) Process Tracker
(Written "C of O" to avoid confusion with change orders.)

**Pre-inspection requirements**
- Final inspections scheduled with CDOB (Building, Plumbing, Electrical, Mechanical, Fire)
- Chicago Fire Prevention Bureau sign-off
- Elevator inspection if applicable (earlier template listed "IDOT DOLI" — verify the inspecting authority for a Chicago building before relying on it)
- Special inspections final report submitted to CDOB
- Energy code compliance documentation

**Inspection log:** Inspection Type | Inspector | Date Scheduled | Date Completed | Result | Re-Inspection Date

**Issuance checklist**
- All inspections passed
- All plan review comments resolved
- As-builts submitted (if required by permit)
- TCO vs. full C of O — note the distinction if the building is partially occupied

**Post-C of O owner handoff**
- Keys, access cards, combinations delivered
- Warranties and guarantees delivered
- Final lien waivers collected
- Final pay application submitted (construction-finance)
