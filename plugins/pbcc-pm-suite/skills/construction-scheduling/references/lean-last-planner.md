# Lean Production Control — Last Planner for small JOC jobs

CPM tells 2FM when the job ends; Last Planner makes this week happen. On 6–20-sub renovation jobs, the **constraint log** (what's blocking a task: RFI, submittal, material, abatement clearance, inspection, 2FM decision) is the most useful document a super can own. Baseline CPM and TIAs stay in the main SKILL.md handlers; this file makes the next six weeks reliable.

Outputs: Excel for logs and plans; one-page Word/PDF for pull plans; iPhone-editable cards for the field. Save to `04_Scheduling/`.

## 1. Phase pull plan
Work backward from a milestone (e.g., boiler startup, trench drains + underground conduit complete) with each sub naming its handoff. Output a one-page sequence: activity, sub, duration, handoff condition ("what I need from the trade before me"), and the date each handoff must happen.

## 2. Make-ready look-ahead (6 weeks) with constraint log
Tasks × constraint categories: design, materials, labor, prior work, space, equipment, approvals, inspections.

Constraint log columns: Task · Constraint · Category · Constraint owner · Need-by date · Status (Open / Cleared) · Notes (RFI #, submittal #, PO #).

A task enters the 3-week look-ahead (SKILL.md Handler 1) only when its constraints are cleared or have a credible clear-by date. Feed open RFIs/submittals from construction-apm logs and inspection lead times from chicago-2fm.md.

## 3. Weekly work plan + PPC
- Monday: commitments listed per sub/crew — only tasks that are made-ready.
- Friday: **PPC = completed ÷ committed.**
- Variance reasons coded: owner decision · sub no-show · material · prerequisite work · weather · design.
- Target >70%; trend weekly on a simple chart in the Excel file.

## 4. Variance review
Top reasons → action:
- Repeated "owner decision" → escalation memo to the 2FM PM via leadership-stakeholder-mgmt.
- "Sub no-show" → procurement-subcontractor-mgmt (performance / cure).
- "Material" → long-lead log and expediting.
- "Design" → RFI in construction-apm.
Recurring reasons across two jobs → pm-operating-system lessons learned.

## 5. Takt sketch (repetitive scopes)
For repetitive work (ceiling fans across a facility, fixture replacements, door hardware): zones × crews × takt time. Output a zone-by-day grid showing which crew is in which zone each day and the handoff sequence.

## 6. Daily huddle card (iPhone)
- Yesterday: done / not done (and why)
- Today's commitments
- Constraints to clear (owner + by when)
- Safety note

## Guardrails
- Commitments come from the people doing the work; Claude drafts, supers confirm.
- Never replace the contract schedule; reconcile Last Planner dates to the CPM schedule monthly.
