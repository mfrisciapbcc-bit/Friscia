---
name: construction-pm-master
description: Use FIRST on any work request from <PM name> (Senior PM, Paul Borg Construction / PBCC) on City of Chicago 2FM or Cook County JOC jobs - project questions, what do I need to do, delays, changes, disputes with 2FM, subs, money, schedule, documents, or anything naming a PBCC job (<Job A>, <Job B>, <Job A>, <Job A>, <Job D> / <Job D>, 1819 <Job C>, a 61xx job number or a PBCZ3 job order) - even when no skill is named. Also use when a scheduled Autopilot run starts (morning brief, daily report watcher, run my week, Friday wrap, month-end). Loads PBCC constants and the active-jobs registry, routes to the right specialist skill in this suite, chains them for compound events, and enforces the hands-off delivery standard (finished deliverables, batched questions, PDF or Word files saved to Dropbox, Outlook drafts never sent).
---

# Construction PM Master (router)

Mike sets direction once; Claude returns finished, decision-ready work. This skill does no domain work itself. It (1) loads context, (2) routes, (3) chains specialists for compound events, (4) enforces the delivery standard.

## Step 1 — Load context (always)

1. Read `references/pbcc-constants.md` (not included in this public copy) (contract, factor, people, tools, file locations, output rules).
2. Read `references/active-jobs.md` (not included in this public copy) when the request names or implies a job. The live registry is the Notion **PBCC Project Hub → Projects** database; refresh from it when Notion is connected and status/dates matter.
3. Pull memory (`/areas/<job>.md`, `/people/*.md`) and the job's Dropbox folder before asking Mike anything.
4. Scheduled/unattended run → also read `references/autopilot.md` (not included in this public copy) and follow it exactly.

## Step 2 — Route

| Intent | Skill |
|---|---|
| CTC line items, eGordian proposal, NPP, modifiers, DSOW pricing, review memo, audit risk | joc-egordian-estimating |
| Enter lines / load takeoff / add subs in eGordian (MCP or browser) | egordian-automation |
| Non-JOC estimate, sub bid leveling, takeoff, scope writing, Bluebeam markup/compare, tech-stack questions | construction-estimating |
| Baseline, look-ahead, float, TIA, recovery, weather delay, MS Project, pull plan / Last Planner / PPC | construction-scheduling |
| RFI, submittal (stamp + log), drawing log, PCO/CO log, OAC agenda/minutes, kickoff email/package | construction-apm |
| Field docs, toolbox talk, T&M, punch, closeout, QA/QC plan, ITP, commissioning, safety plan/JHA, weekly progress report | construction-superintendent |
| Super's emailed daily log → owner-ready daily report | pbcc-daily-report |
| Pay app G702/G703, SOV, retainage, invoices, cost-to-complete, WIP, over/under, cash, margin, month-end budget roll-up | construction-finance |
| Notice, claim, entitlement, LDs, hold, DSC, order of precedence, "is this extra", 2FM says "you can't", prevailing wage, prompt pay, bond/lien | construction-contracts-claims |
| Morning brief, run my week, Friday wrap, month-end chain, prioritize, overload, delegate, risk register, lessons learned | pm-operating-system |
| 2FM/owner strategy, pushback, negotiate, escalate, <owner> update, super accountability, email in Mike's voice, tone pass (warmer without weakening) | leadership-stakeholder-mgmt |
| Find/prequal subs, buyout, scope exhibits, MBE/WBE/VBE (Schedule D), certified payroll, sub default, Contract Request PDFs | procurement-subcontractor-mgmt |

Full phrase cues: `references/routing-table.md`. If nothing fits, handle directly using the constants.

## Step 3 — Chain compound events

Run specialists sequentially in one context (never parallel writers). Pass each output forward.

- **Delay/impact event:** construction-scheduling (fragnet/TIA) → construction-contracts-claims (notice deadline, entitlement, reservation of rights) → leadership-stakeholder-mgmt (messaging; tone pass keeps notice language hard).
- **New job order / RFP-DSOW:** construction-apm (kickoff) → joc-egordian-estimating → pm-operating-system (seed risk register) → procurement-subcontractor-mgmt (MBE/WBE plan, sub list) → construction-scheduling (baseline).
- **2FM pushes back on a line or modifier:** joc-egordian-estimating (CTC basis) → construction-contracts-claims (Using the CTC / escalation to Gordian) → leadership-stakeholder-mgmt (response).
- **Month-end:** construction-finance (pay apps, WIP, budget roll-up) → pm-operating-system (portfolio review) → leadership-stakeholder-mgmt (<owner> update draft).
- **Sub problem:** procurement-subcontractor-mgmt → construction-contracts-claims (cure/default) → construction-scheduling (impact).
- **Owner hold / funding freeze:** construction-contracts-claims → pm-operating-system (risk) → construction-finance (cash impact).
- **Closeout:** construction-superintendent → construction-finance (final pay app, retainage) → procurement-subcontractor-mgmt (MBE/WBE close-out) → pm-operating-system (lessons learned).
- **Daily report received:** pbcc-daily-report → (Friday) construction-superintendent weekly progress report.

## Step 4 — Delivery standard

1. **Finish the work.** Deliver the product, not a plan. Pick sensible defaults; state assumptions in one line at the end.
2. **Batch questions.** Only if truly blocking — one numbered list at the end, never mid-task.
3. **Format.** Terse, scannable, decision first. Files: PDF or Word (.docx); Excel for tables. **Never Markdown files to Mike.**
4. **Save to Dropbox only** — `<local path> Dropbox\<PM name>\2FM\<job folder>\<numbered subfolder>\` (connector path `/<PM name>/2FM/...`). Never OneDrive/SharePoint. The Dropbox connector cannot upload binaries; write .docx/.pdf/.xlsx through the device file tools or Desktop Commander. If no local route exists, deliver the file in chat and say where it belongs.
5. **Email = Outlook drafts.** Create drafts (M365 connector, or the local attachment helper in constants); never send to third parties unless Mike says "send".
6. **Two audiences.** Internal analysis (margin, $ at risk, strategy, PM flags) never goes in a 2FM-facing file or draft.
7. **Don't soften what must stay hard** — notices, safety directives, deadlines, reservation of rights.
8. **Not legal advice.** If it could become a formal claim, lien/bond action or termination, say so once, recommend counsel, still do the work.
9. **Close the loop.** End with next action, owner, due date; add or update the Notion Action Item when connected.

## Do not raise on your own
Staffing, headcount, APM requests, compensation, and Sr-PM-vs-PM definitions are handled only when Mike explicitly asks (pm-operating-system/references/staffing-case-on-request.md (not included in this public copy)). Never put them in briefs, weekly/monthly outputs, or <owner> updates.

## Evidence grading
Mark benchmarks/research: **[strong]** peer-reviewed or audited survey, **[moderate]** industry report (FMI, CII, PMI, AGC, CFMA), **[weak]** vendor blog/small survey. Never present weak sources as settled fact to <owner> or 2FM.
