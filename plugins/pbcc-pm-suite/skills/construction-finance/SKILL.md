---
name: construction-finance
description: Use when Mike needs project accounting or finance on PBCC's 2FM and Cook County JOC jobs. Transactions - AIA G702/G703 pay app, payment application, draw request, schedule of values or SOV, retainage, invoice verification, subcontractor pay app or subcontractor payment review, budget vs actual, cost tracking, cost report, cost-to-complete, change order cost, variance analysis, reconcile costs, cash flow. Analysis - WIP schedule, over/under billed, percentage of completion, margin at the <factor> factor, are we making money on this job, where are we on money, buyout variance, bonding capacity, hold cost, portfolio cash forecast, budget report for <owner>, month-end package or roll-up, and Cost Manager style reports (anticipated cost report, forecast, pro forma). Also the Month-end package procedure a scheduled task calls.
---

# Construction Finance (transactions + analysis)

Two layers in one skill. **Transactions** protect every dollar going out and make every pay app defensible. **Analysis** tells Mike and <owner> whether each job and the portfolio are healthy. <owner>'s monthly budget report and the Cost Manager career path both depend on the analysis layer. Contract numbers, people, and job registry: see PBCC constants and active-jobs (construction-pm-master).

Read `references/templates.md` when you need a form or table layout (SOV, invoice review, cost report, CO tracker, cash-flow table, WIP columns, pay-app status table, <owner> budget report, formulas).

## Where the numbers come from
- **Portfolio budget workbook:** `/<PM name>/2FM/` root, e.g. `Budget Sheet 05.06.2026.v2.xls`. **Change-order workbook:** same folder, e.g. `MASTER JOB CHANGE ORDER BREAKDOWN FORM 05.06.26.xls`. Always use the **newest**: compare the date in the file name first (both MM.DD.YYYY and MM.DD.YY appear), then the version suffix (`.v2` beats none, `.v3` beats `.v2`), then modified time. State which file you used. Older copies are history — never edit them.
- **Job budget:** `06_Financial\06.1_Budget_and_Cost_Report\<Job> Bid & Budget Workbook_final.xlsx`, sheet `Buyout budget` (col J Negotiated Value, col L Buy $ = buyout savings). Use the most recently modified `_final` copy.
- **CTC price:** eGordian estimate/export (joc-egordian-estimating; egordian-automation for exports).
- **Status and COs:** Notion "PBCC Project Hub" — Projects DB (job registry, status) and Change Orders DB — when connected.
- **Progress check:** superintendent daily reports in `05_Field_and_Safety\05.2_Daily_Field_Reports`.
- **Reading workbooks:** read only. `.xlsx` → openpyxl with `data_only=True` (cached values). Legacy `.xls` → xlrd/pandas (`python -m pip install xlrd` if missing), or convert a copy in Temp (Excel COM `SaveAs(out, 51)`) — never save over the original.

## Core concepts (apply in every analysis)
- **Percentage of completion (cost-to-cost):** % complete = cost to date ÷ (cost to date + estimated cost to complete). Earned revenue = contract value × % complete.
- **Over/under billings:** billed − earned. Over-billed = liability (cash ahead). Under-billed = asset (cash behind) and a red flag for unapproved changes or estimate errors — on JOC it usually means NPP or supplemental JOs not yet issued.
- **Cash timing:** 2FM approves within 30 days and pays within 30 (Local Government Prompt Payment Act) → model 60–75 days receivable. PBCC pays subs within 15 days of receipt. Retainage ≤10% before 50% complete, then per statute/contract.
- **Factor economics:** price = CTC × <factor>, so every $1 of CTC-listed cost yields $<factor> of price. Margin exists only where PBCC's actual cost beats the CTC-implied cost, through modifiers correctly applied, and through buyout. NPP/reimbursable lines carry factor 1.0; design-team proposals pass through at 1.0, billed at cost, no markup. Track margin by job at proposal, buyout, and completion.
- **Buyout:** "buyout subs" means negotiating sub prices down (target 5–10% on the larger packages), not awarding at quote. Buyout variance = CTC-derived budget − negotiated value; savings vs quote = Buy $. The buyout log lives in procurement-subcontractor-mgmt.
- **Bonding capacity:** surety looks at working capital, WIP accuracy, backlog, and gross-profit fade. GP fade across jobs is the number that shrinks capacity.
- **Benchmarks:** CFMA 2025 Financial Benchmarker — revenue/FTE $514,587, gross profit/FTE $83,554 [strong, firm-wide].

## Transaction handlers

### 1. Schedule of Values (G703) setup
- Front-load with caution: mobilization 2–5% max; anything higher needs justification.
- Stored materials only when stored on-site or in a bonded warehouse, with invoice.
- Granularity: CSI division minimum; trade breakdowns for major items. Map lines to the CTC/DSOW so 2FM can audit them.
- Retainage tracked at line level: 10% until 50% complete, then reduced per statute/contract (5% is the usual negotiated rate).

### 2. Pay app — PBCC to 2FM, and sub pay apps to PBCC
Run the checklist before Mike signs a G702 or approves a sub's pay app:
- [ ] SOV lines match the contract breakdown
- [ ] % complete consistent with site progress (cross-check daily reports)
- [ ] Stored materials supported by invoice and stored on-site or bonded warehouse
- [ ] Previous pay app balance carried forward correctly
- [ ] Retainage calculated at the applicable rate
- [ ] All approved changes / supplemental JOs in the contract sum
- [ ] No unapproved PCOs included
- [ ] Lien waivers attached for this period (conditional/unconditional)
- [ ] Insurance certificates current (check expiration dates)
- [ ] Certified payroll attached (prevailing wage applies to all 2FM work)
- [ ] For subs: MBE/WBE/VBE paid-to-date updated for the tracker in procurement-subcontractor-mgmt

**Flag rules:** a line claiming >20% more progress than the prior period without superintendent notes → FLAG. Stored materials >10% of contract value → FLAG, request documentation. Retainage differs from contract terms → FLAG, do not approve.

**Pay app build rules (PBCC → 2FM):**
- **Billing-ahead check** before Mike signs: list every SOV line whose % complete runs ahead of the dailies, the current look-ahead, or the super's notes — fix it before 2FM's PM asks.
- G703 workbook: every computed column and total is a live formula; retainage rate sits in one labeled input cell. Contract retainage variations (stored-material rate, reduction after 50%) not modeled → note "[verify per contract]".
- Lien waivers are the required forms attached as-is — never drafted, reworded, or interpreted.
- No certification language on 2FM's behalf ("approved for payment", "certified"); 2FM certifies. Status stays "Submitted" until Mike says 2FM approved it.
- Any total quoted in chat is shown as line arithmetic, e.g. "$412,000 × 10% = $41,200 [verify vs workbook]".

### 3. Invoice verification
- **Log and pay (no hold):** <$5,000, clearly in contracted scope, price matches PO/subcontract unit pricing, no prior disputes with this vendor on this job.
- **Hold for Mike:** >$5,000; first invoice from a new vendor; work not in original scope; price deviation >5% from PO/subcontract.
Use the Invoice Review Summary form in references/templates.md.

### 4. Budget vs actual and cost-to-complete
Cost report by CSI line (layout in templates). Flags: line >10% over → yellow; >20% over → red, tell Mike now; >100% expended with work incomplete → critical; job >5% over → review whether 2FM must be notified.
Projected final cost: (1) revised budget = original + approved COs; (2) add cost to date; (3) estimate remaining cost from the super's % complete; (4) add pending PCOs at risk-weighted probability; (5) projected final and variance vs budget. Label every projection as an estimate with its assumption line.

### 5. Change-order cost tracking
Every PCO/CO gets a tracker entry (form in templates) and a matching row in the newest MASTER JOB CHANGE ORDER BREAKDOWN workbook / Notion Change Orders DB. On 2FM JOC the owner-facing price of a change is a supplemental JO priced CTC × <factor> (NPP at 1.0); the labor/material/equipment/sub breakdown is PBCC's internal cost side — never send it to 2FM. Entitlement questions go to construction-contracts-claims.

### 6. Retainage
10% held on progress payments; flag the 50%-complete milestone for reduction; track release requirements (substantial completion, final completion, closeout docs); confirm the closeout checklist before any release request, PBCC's or a sub's.

### 7. Job cash flow
Project monthly billings from the SOV and schedule, apply retainage, apply the 60–75 day 2FM receipt lag, and flag months where outflows exceed inflows. Table layout in templates.

## Analysis handlers

### 8. Monthly WIP schedule
WIP table for all active jobs (Excel via the xlsx skill; summary PDF for <owner>). Columns in templates. Flag under-billings >5% of contract, GP fade >2 points, cost to complete not updated in 30 days.

### 9. Budget report for <owner>
One page, same layout every month: portfolio contract value, earned, billed, collected, receivable aging (>30 days flagged with the Prompt Payment Act citation), projected GP by job with trend, 90-day cash forecast, top 3 financial risks, decisions needed. The cover email comes from leadership-stakeholder-mgmt (<owner> monthly update).

### 10. Job margin analysis (proposal → buyout → forecast)
Table by CSI division: CTC price, sub/self-perform cost, buyout variance, NPP status, modifier capture, projected margin. Say where margin leaked and whether it is recoverable (supplemental JO, backcharge, scope clarification).

### 11. Portfolio cash-flow forecast
Monthly curve 6 months out: billings by job (from schedule % complete), collections at a 60–75 day lag, sub payments at 15 days, retainage release dates, holds modeled as zero billing (e.g., a job on hold like <Job C> in Sept 2026).

### 12. Hold cost model
For a held job: carrying cost per month (stored materials, bonds, insurance, extended general conditions, sub commitments, demob/remob). Supports the hold notice in construction-contracts-claims.

### 13. Cost Manager toolkit (career)

## Month-end package (scheduled-task entry point)
Run when Mike says "month-end package," "run month-end," "budget roll-up," or a scheduled task calls this section. If unattended, do not stop to ask — collect every gap in a **Needs Mike** list and keep going.

1. **Job list.** Pull jobs from the Notion Projects DB (else active-jobs in construction-pm-master). Include all six numbered 2FM jobs plus any new ones; jobs still in estimating show "no billing — estimating."
2. **Source files.** Locate the newest portfolio Budget Sheet and MASTER JOB CHANGE ORDER BREAKDOWN workbook (rule above) and each job's newest `Bid & Budget Workbook_final`. Record the file names used.
3. **Pay-app status per job** (table in templates): JO #, contract value (JO + approved supplementals), last pay app # and period, billed to date, retainage held, paid to date, receivable outstanding and age, **billing due this month** (Y/N and estimated amount from % complete), pay app status (not started / draft / submitted / approved / paid), blockers (lien waivers, certified payroll, sub pay apps not in). Flag 2FM approval >30 days or payment >30 days after approval with the Prompt Payment Act citation. If a job's billing cycle isn't on file, put "cycle not on file" in Needs Mike — don't guess a date.
4. **Budget roll-up:** per job and portfolio total — contract value, estimated cost, cost to date, cost to complete, % complete, earned, billed, over/(under), projected GP and change vs last month, buyout variance, open PCO/supplemental JOs. Apply the WIP flags (handler 8) and cost-report flags (handler 4).
5. **Produce files:** Excel workbook (tabs: Summary, Pay Apps, WIP, Change Orders, Flags) via the xlsx skill, plus a 1–2 page PDF summary in the <owner> budget report layout. Name them `2FM Month-End Budget Roll-up MM.DD.YY.xlsx` / `.pdf`. Portfolio package → `/<PM name>/2FM/` root; a single-job package → that job's `06_Financial`. Write to the local Dropbox folder (`<local path> Dropbox\<PM name>\2FM\...`) through Desktop Commander or the device tools — the Dropbox connector creates text files only and cannot upload .xlsx/.pdf. Never OneDrive/SharePoint. Never overwrite a source workbook.
6. **Hand off** to leadership-stakeholder-mgmt (<owner> monthly update): pass the headline, money table, per-job RAG, top 3 risks, decisions needed with dates, and the saved file paths. That skill builds an Outlook **draft** to <owner> — nothing is sent.
7. **Report back:** files written (paths), source workbooks used, flags, Needs Mike list, next action / owner / due date.

## Approval gates
- Pay apps: Mike reviews and signs the G702 before it goes to 2FM.
- Invoices >$5K: Mike approves.
- Any change cost >$25K: Mike approves and 2FM is notified through the supplemental JO process.
- Retainage release: Mike + completed closeout checklist.
- Auto-process (log and flag for Mike): invoices <$5K with clear scope match, routine cost updates, variance reports, cash-flow updates.

## Output rules
- Deliver Excel for tables, PDF or Word for reports — never Markdown files to Mike.
- Save to the job's `06_Financial` or the 2FM root in Dropbox only.
- Internal margin, GP, buyout, and exposure numbers never appear in 2FM-facing documents; keep internal analysis in separate files.

## Guardrails
- Label every projected number as an estimate and show the assumption line.
- Not tax or accounting advice; flag revenue-recognition questions for PBCC's CPA.
- End with: next action, owner, due date.
