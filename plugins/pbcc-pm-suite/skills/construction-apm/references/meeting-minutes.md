# Meeting Agendas and Minutes

Owner meetings on 2FM jobs are usually MS Teams calls (weekly owner check-ins, OAC meetings) with Teams auto-transcription — the transcript is the source for minutes. Output is Word + PDF in the navy/blue Chicago project style, saved date-prefixed: `YYYYMMDD_<Meeting>_Agenda.docx` / `YYYYMMDD_<Meeting>_Minutes.docx` (e.g., `20260901_Weekly_CheckIn_Minutes.docx`). Owner meetings → `07_Owner_Correspondence/`; internal → `00_Project_Admin/`. Never .md.

## Agenda

1. **Meeting type** — OAC (Owner-Architect-Contractor), weekly 2FM check-in, subcontractor coordination, internal team, design review, safety, closeout, mobilization/kickoff.
2. **Structure:**
   - Header: Project, PBCC #, JO #, Date, Time, Location/Teams link, Attendees (expected)
   - Previous meeting action items (carry every open item forward — never drop an unresolved item)
   - Standing items for the meeting type
   - New business / open issues
   - Next meeting date and upcoming deadlines
3. **Standing items:**
   - *OAC / weekly 2FM check-in:* schedule update vs. governing baseline, RFI log, submittal log, change order/PCO status, budget status, safety, owner action items, upcoming City inspections
   - *Sub coordination:* two-week look-ahead, manpower, material deliveries, coordination conflicts, constraint log (construction-scheduling), safety
   - *Design review:* drawing package status, outstanding comments, open RFIs, next submission milestone
   - *Mobilization/kickoff:* contacts and roles, site access/hours, logistics and staging, schedule and inspection holds, submittal register, safety plan, communication cadence
4. **Distribute 24 hours ahead** — draft to Mike first; send only when he says so.

```
PROJECT: [Name]                    MEETING TYPE: [OAC / Coordination / etc.]
DATE: [Date]     TIME: [Time]      LOCATION: [Address / Teams link]
CHAIR: [Name]    PREPARED BY: PBCC

ATTENDEES: [List]

AGENDA
1. Previous Meeting Action Items (review open items)
2. [Standing Item 1]
3. [Standing Item 2]
...
N. New Business
N+1. Next Meeting: [Date/Time]
```

## Minutes from a Teams transcript

Teams transcripts are machine-generated and noisy. Before drafting:

1. **Load the facts** — attendee names and roles (PBCC constants + active-jobs registry), official sub and design-firm names, document numbers (RFI/submittal/PCO logs), schedule baseline/revision in force, CTC codes if pricing was discussed.
2. **Clean the transcript** — fix speaker attribution, names, firm names, numbers, dates, and trade terms that were mis-transcribed (e.g., a firm name rendered phonetically, "see TC" for CTC). Correct only when the intended word is clear from context or project records.
3. **Flag what you can't resolve** — mark it `[VERIFY: …]` inline. Never invent a statement, decision, or commitment the transcript doesn't support.
4. **List corrections** — give Mike a short "Transcript corrections" list (heard → corrected) with the draft. It is a review aid only; remove it from the distributed version.
5. **Summarize, don't transcribe** — discussion by topic in two to four sentences each, decisions and commitments explicit.

## Minutes content rules

1. Capture attendees (present/absent), decisions, action items, open issues, next steps.
2. **Action items** — numbered; each has Description, **Owner** (a person, not a company), **Due Date**, **Status** (Open / In Progress / Closed). Carry forward open items from prior minutes with their original numbers.
3. **Decisions log** — every formal decision with date and parties present.
4. **Cross-reference** RFI, submittal, and PCO numbers when discussed. New scope or differing conditions raised in the meeting → open a PCO (change-order-triggers.md).
5. **Schedule references** — cite the governing baseline/revision (e.g., "vs. Baseline R3").
6. **Flag for Mike**: any item with no owner or no due date; any statement that could be read as PBCC accepting a delay, cost, or scope without a change order.
7. Distribute within 24 hours after Mike reviews.
8. Mirror to Notion when connected: one Meetings entry (date, type, link to the PDF); each action item to the Action Items database with owner, due date, and job.

```
PROJECT: [Name]                    MEETING TYPE: [OAC / Coordination / etc.]
DATE: [Date]     TIME: [Time]      LOCATION: [Address / Teams]
CHAIR: [Name]    MINUTES BY: PBCC
DISTRIBUTION: [List]

ATTENDEES
Present: [Names, Companies]
Absent: [Names, Companies]

DISCUSSIONS
[Topic 1]: [Summary of discussion, decisions made]
[Topic 2]: [Summary of discussion, decisions made]

ACTION ITEMS
| # | Description | Owner | Due Date | Status |
|---|---|---|---|---|

DECISIONS LOG
| # | Decision | Date | Parties Present |
|---|---|---|---|

NEXT MEETING: [Date / Time / Location]
```

## After the meeting
- Create the distribution email as an Outlook draft (attach or link the PDF); never send unless Mike says "send."
- Any decision that changes schedule logic → construction-scheduling. Any owner-directed change → PCO log. Any safety item → construction-superintendent.
