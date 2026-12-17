# Construction Finance — forms, table layouts, formulas

## SOV (G703) columns
| Item No. | Description of Work | Scheduled Value | Work Completed (Previous) | Work Completed (This Period) | Materials Presently Stored | Total Completed | % | Balance to Finish | Retainage |

## Invoice Review Summary
```
INVOICE REVIEW SUMMARY

Invoice #: ___     Vendor: ___     Date: ___
Amount: $___     PO/Contract Ref: ___

SCOPE MATCH: [ ] Yes  [ ] Partial  [ ] No
PRICE MATCH: [ ] Yes  [ ] Variance: $___
DOCUMENTATION: [ ] Complete  [ ] Missing: ___
PRIOR DISPUTES: [ ] None  [ ] Yes — see notes

RECOMMENDATION: [ ] Approve  [ ] Hold — Mike review  [ ] Reject
REASON: ___
```

## Cost report (budget vs actual)
| CSI | Description | Original Budget | Approved COs | Revised Budget | Cost to Date | % Used | Projected Final | Over/Under |
|---|---|---|---|---|---|---|---|---|

Flags: >10% over = yellow · >20% over = red (tell Mike now) · >100% expended with work incomplete = critical · job >5% over = review 2FM notification.

## Change order cost tracker
```
CHANGE ORDER COST TRACKER

PCO/CO #: ___     Description: ___
Status: [Identified / Submitted / Approved / Rejected / In Negotiation]
2FM pricing: CTC lines x <factor> (NPP/reimbursable at 1.0) — supplemental JO #: ___

PBCC INTERNAL COST BREAKDOWN (never sent to 2FM):
  Labor: $___
  Material: $___
  Equipment: $___
  Subcontractor: $___
  Subtotal: $___
  OH&P (____%): $___
  Bond (____% if applicable): $___
  TOTAL: $___

SCHEDULE IMPACT: ___ calendar days
BUDGET LINE ITEM AFFECTED: ___
APPROVAL DATE: ___     CONTRACT MOD / SUPPLEMENTAL JO #: ___
```

## Job cash-flow table
| Month | Projected Billing | Retainage | Net Billing | Expected Receipt (60–75 day lag) | Sub Payments (15 days) | Net Cash | Cumulative |
|---|---|---|---|---|---|---|---|

## WIP schedule columns
Job · contract value (JO + approved supplementals) · est. cost · est. gross profit · cost to date · % complete · earned revenue · billed to date · over/(under) billed · cost to complete · projected GP · GP variance vs original.
Flags: under-billed >5% of contract · GP fade >2 points · cost to complete not updated in 30 days.

## Pay-app status table (month-end package)
| PBCC # | Job | JO # | Contract value | Last pay app # / period | Billed to date | Retainage held | Paid to date | Receivable / age | Billing due this month (Y/N, est. $) | Status | Blockers |
|---|---|---|---|---|---|---|---|---|---|---|---|

Status values: not started · draft · submitted · approved · paid. Blockers: lien waivers, certified payroll, sub pay apps outstanding, insurance expired, unapproved PCO in draft.

## <owner> budget report (one page, same layout monthly)
1. Headline (one sentence: portfolio health and the one thing she needs to know)
2. Money: portfolio contract value · earned · billed · collected · receivables >30 days (Prompt Payment Act citation) 
3. Projected GP by job with trend arrow vs last month
4. 90-day cash forecast
5. Top 3 financial risks (each: $ exposure estimate, mitigation, owner)
6. Decisions needed from <owner> (each with a date)

## Key formulas
- Retainage = Scheduled Value × % Complete × Retainage Rate
- Balance to Finish = Scheduled Value − Total Completed to Date
- Net Pay This Period = (Work this period + Stored materials) − Retainage this period
- Cost-to-Complete = Projected Final Cost − Cost to Date
- Burn Rate = Cost to Date ÷ % Complete (should match budget rate)
- % Complete (cost-to-cost) = Cost to Date ÷ (Cost to Date + Cost to Complete)
- Earned Revenue = Contract Value × % Complete
- Over/(Under) Billed = Billed to Date − Earned Revenue
- JOC price = CTC total × <factor> (NPP/reimbursable/design at 1.0)
- Buyout variance = CTC-derived budget − negotiated value; savings vs quote = proposal total − negotiated value (Buy $)
