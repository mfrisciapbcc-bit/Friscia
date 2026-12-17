# APM Templates — logs and forms

Build these as Word/Excel with the house style (navy header row, alternating gray rows, amber flag callouts). Formats below are content specs, not the deliverable format.

## Standard RFI
```
PROJECT: [Name]          RFI #: [###]
DATE: [Date]             REQUIRED BY: [Date +7 days default]
FROM: Paul Borg Construction Co. (PBCC)   TO: [Architect/Engineer; cc 2FM PM]
SUBJECT: [Brief title]

QUESTION:
[Clear, specific question referencing drawing/spec number]

REFERENCE DOCUMENTS:
- Drawing: [Sheet #, Rev #]
- Spec Section: [##.##.##]

PROPOSED SOLUTION (if applicable):
[Contractor's proposed approach]

COST IMPACT: [None / To be determined / Est. $X]
SCHEDULE IMPACT: [None / To be determined / X days]

POTENTIAL CHANGE ORDER: [Yes / No / Under Review]
```

## RFI log columns
RFI # · Date Sent · Subject · Question summary · Drawing/Spec ref · To · Required By · Date Answered · Response summary · Cost impact · Schedule impact · PCO # (if any) · Status (Open / Answered / Closed) · Days open

Escalation: past Required By → follow-up Outlook draft to the reviewer. If the late answer is holding up work, flag it to Mike as a potential owner-caused delay event (late RFI responses are owner-caused per construction-scheduling's delay guide) and route to construction-contracts-claims for the notice deadline.

## Submittal log
Use the column set in submittal-stamp-workflow.md (Mike's established log). Generic minimum if a job has no log yet:

| # | Spec Section | Description | Contractor | Date Sub | Date Ret | Rev | Status | Notes |
|---|---|---|---|---|---|---|---|---|

## Drawing log
| Sheet # | Title | Discipline | Current Rev | Rev Date | Issued For | Superseded sheets | Related RFIs/ASIs | Notes |
|---|---|---|---|---|---|---|---|---|

Revision delta summary per issuance: sheets added, sheets removed/missing, sheets revised (with what changed), clouded areas affecting pricing or schedule, follow-up RFIs needed.

## Change Order log
| CO # | PCO # | Description | Initiated By | Source Doc | Date Submitted | Cost Impact | Sched Impact (days) | Status | Executed Date | Notes |
|---|---|---|---|---|---|---|---|---|---|---|

Status codes: PCO Open → Pricing Submitted → Under Review → Approved → Executed / Rejected / On Hold

## Running Budget Summary (on request)
```
Original Contract Value:       $[X]
Approved COs (Executed):      +$[X]   ([count] COs)
Pending COs (Under Review):   +$[X]   ([count] COs)
Open PCOs (Not Yet Priced):    Unpriced ([count] PCOs)
──────────────────────────────────────
Revised Contract Value:        $[X]
```
The Running Budget Summary with margin or internal $-at-risk notes is internal only. The 2FM-facing version shows contract value, executed COs, and pending COs submitted to 2FM — nothing else.

## Communication standards
- All written communications: professional, factual, reference document numbers.
- Email subject: `[Project Name] - [RFI/Submittal/Drawing/PCO] #[Number] - [Brief Description]`.
- Minutes: action items in bold, owner assigned, due date set.
