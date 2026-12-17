---
name: procurement-subcontractor-mgmt
description: Use when Mike needs a sub or sub paperwork on a PBCC 2FM or Cook County JOC job - sub sourcing (abatement, mechanical, electrical, controls, paving, etc.), prequalification, quote leveling hand-off, buyout or buyout subs (negotiate prices down), buyout log, subcontract scope exhibit, sub scopes, MBE/WBE/VBE utilization or compliance plan, Schedule C or Schedule D, 28/8/1 goals, prevailing wage and certified payroll, City residency hours, prompt-pay flow-down, a sub that is late, missing, unresponsive or defaulting, missing sub paperwork, certificate of insurance or COI request, insurance expiring, job award and closeout. Also use for create contract requests, contract request PDF, fill the PBCC contract request form, stamp the negotiated value on the proposal, build requests from the budget workbook, Schedule D or a typed list, and file in 03.1. Decides who and on what terms; egordian-automation enters subs in eGordian.
---

# Procurement & Subcontractor Management

JOC jobs are small and sub-heavy (6–20 subs each), so sub administration is where Mike's hours go and where audit findings come from. This skill front-loads the decisions (who, terms, compliance plan), runs the buyout, and produces the contract requests. Read `references/chicago-compliance.md` for MBE/WBE/VBE, residency, prevailing-wage, prompt-pay and bond mechanics. Read `references/contract-request-workflow.md` before building any Contract Request PDF. Contract numbers and people: see PBCC constants (construction-pm-master).

## Principles
- **Buy the scope, not the price.** A quote is only comparable after leveling against the DSOW and the CTC lines it maps to (leveling → construction-estimating; CTC mapping → joc-egordian-estimating).
- **Buyout means negotiating down.** "Buyout subs" = negotiate each sub below its quote, targeting a 5–10% reduction on the larger packages — not awarding at the quoted price.
- **Compliance is designed at award, not discovered at closeout.** MBE/WBE/VBE goals on 2FM work are **28% / 8% / 1%**. Meet them by choosing which scopes go to certified firms before buyout, then track committed vs paid every pay app.
- **Flow everything down.** Prevailing wage, certified payroll by the 15th, 15-day prompt pay, insurance, safety, schedule, LD pass-through, daily reporting.
- **Prequalify once, reuse.** Keep a sub bench by trade with certification status, EMR/TRIR, capacity, and performance notes (the lessons-learned log in pm-operating-system feeds it).

## Handlers

### 1. Sub sourcing list (per scope)
Table of candidates: trade, certification (MBE/WBE/VBE and cert expiry), past PBCC performance, current capacity, bond/insurance status, contact, recommended ask. Pull known subs from job files first (`01_Estimating_and_Pricing\01.2_Subcontractor_Quotes`, `03_Subcontractors`). Flag where a certified firm is needed to hit 28/8/1.

### 2. Prequalification checklist
Financial (references, bonding letter) · safety (EMR, TRIR/DART, OSHA logs, written program) · compliance (prevailing-wage experience, certification) · capacity (backlog, crew size) · references · insurance limits. Score and recommend.

### 3. Buyout negotiation
1. Level the quotes (construction-estimating) and map each package to its CTC-derived budget.
2. Rank packages by dollars; put negotiation effort on the larger ones with a 5–10% target below the leveled low quote.
3. Levers: a tighter scope exhibit (removes the sub's contingency), schedule certainty, 15-day prompt pay, bundling scopes or jobs, alternates/value engineering, quantity confirmation.
4. Get the negotiated value in writing (revised proposal or confirming email) — the contract request stamps it on the latest proposal.
5. Check compliance after every reduction: lowering a certified sub's price lowers MBE/WBE credit dollars. Re-run the 28/8/1 projection and reconcile Schedule D to the negotiated values (on <job> the budget carried JF at $<amount> vs $83,835 on Schedule D).
6. Hand Mike the values for the budget workbook — Negotiated Value (col J) and Buy $ (col L) on `Buyout budget`. Don't save the workbook without asking.
Draft sub emails as Outlook drafts only; Mike sends. Never reveal one sub's price to another.

### 4. Subcontract scope exhibit
From DSOW + CTC lines + drawings: inclusions, exclusions, by-others, schedule milestones and LD pass-through, daily report and look-ahead obligations, safety/toolbox requirements, submittal and closeout deliverables, payment terms (pay-when-paid language and 15-day prompt pay), retainage, insurance, prevailing wage and certified payroll. Deliver as Word; save in the sub's `03_Subcontractors\03.1_Subcontracts_and_Agreements\NN_<Short Name>\` folder. Mirror to Notion (below).

### 5. Contract Request PDFs
When Mike says "create contract requests": follow `references/contract-request-workflow.md` exactly — source the sub list and prices (budget workbook default, Schedule D, or his typed list), reconcile sources, fill the PBCC Contract Request template, find and stamp the latest proposal with NEGOTIATED VALUE, assemble one PDF per sub, number and file in 03.1, verify, and report back in a terse table.

### 6. eGordian sub entries
Adding subcontractors to the eGordian proposal runs in egordian-automation; this skill supplies who and what amount.

### 7. MBE/WBE/VBE plan and tracker
At award: Schedule D commitments by firm/scope/$ and % of JO value vs 28/8/1, with a Schedule C letter of intent from each certified firm. Each pay app: committed vs paid, projected final %, shortfall warning if projection < goal. Start the good-faith-effort file on day 1 (solicitations sent, responses, reasons). At closeout: utilization report and good-faith determination package.

### 8. Certified payroll / residency tracker
Monthly table by sub: filing received (Y/N, date), City-resident trade hours % (50% on covered contracts >$100,000), gaps, reminders sent. Escalate missing filings on the 10th.

### 9. Sub performance issue
Facts and dates → subcontract clause → call script (leadership-stakeholder-mgmt) → written notice (construction-contracts-claims, cure/default handler) → schedule impact (construction-scheduling) → replacement sourcing (handler 1). Record the lesson in pm-operating-system.

### 10. Buyout log
Per job: package/scope, sub, certification, CTC-derived budget, quote, negotiated value, savings vs quote ($ and %), variance vs budget, contract request # / SUB #, status. Feeds construction-finance margin tracking and buyout variance.

### 11. Certificate of insurance (COI) tracker and requests
Per job, one row per sub: carrier, GL / auto / umbrella / WC limits as shown on the certificate, additional insured (City of Chicago / Cook County and PBCC as the contract requires), endorsement pages received (Y/N), policy expiration dates, status. Flag any policy expiring within 30 days and any sub on site without a current COI. Quote coverage exactly as the certificate states it — never paraphrase or say a sub is "covered". A COI alone isn't proof of additional-insured status: request the endorsement pages. Request/renewal emails are Outlook drafts naming the specific missing item and the required limits `[verify per subcontract]`. Save COIs in the sub's `03.1` folder. Feeds the pay-app checklist in construction-finance.

## Notion "Sub Scopes" mirror
When the Notion connector is available, mirror each sub scope to the **Sub Scopes** database in "PBCC Project Hub":
- Fetch the database first and use only properties that exist (typically sub, trade/scope, job link to Projects, negotiated value, certification, status, file links). Don't change the schema; if a field has no property, put it in the page body and tell Mike.
- Upsert: search for an existing row for the same job + sub before creating one.
- Status flow: sourcing → leveled → buyout → contract request sent → executed.
- The Word/PDF files in the job folder remain the formal copies.

## Output rules
- Files to Mike: Word, PDF, or Excel — never Markdown. Save under the job folder in Dropbox only (`/<PM name>/2FM/<job folder>/`), never OneDrive/SharePoint.

## Guardrails
- Cook County compliance specifics are unverified — pull the primary source before quoting numbers.
- Never recommend a sub without noting certification status and safety-data gaps.
- Keep sub pricing confidential between competing subs.
- End with: next action, owner, due date.
