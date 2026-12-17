# Transcription, owner-facing content, and internal flags

## Extract the inputs
**From Outlook (autopilot):** `read_resource` the message; each inline `IMG_*.jpeg` attachment URI returns the image AND saves it to a local tool-results path — copy those files into `photos/`. Identify the handwritten form photo vs site photos by looking at each.
**From a PDF** (`<Job> Daily Log_M.DD.pdf`, e.g. in `05.2_Daily_Field_Reports/Bills Emails/`):
```bash
pdftotext -layout F.pdf - | head -20      # email sent date/time + subject
pdfimages -list F.pdf                      # usually 480x640 phone images, 1 per page
pdfimages -png F.pdf dMMDD                 # extract originals (better than rendering pages)
```
Convert to JPEG (q88) with PIL. Build contact sheets (4–5 images side by side, filename labels) to sort log vs site photos. For the log: crop header + Sub-Contractor/Work Performed + Visited/Materials and upscale 3x (LANCZOS) before reading; crop further on any unclear word. Margin writing like "Daily Reports" is a folder label — ignore.

## Transcribe the log
Form fields: Date · Clear/Rain/Snow · A.M. Temp · P.M. Temp · Contractor / F-J-L headcount / Work Performed Today · Project Visited By · Material Received · Instruction Received · Testing Performed · Tomorrow's Work · Delays Encountered · Signed.
- Transcribe faithfully; normalize spelling only ("Dens Board" → cover board, "pipe" for an electrician → conduit, "demoing" → demolition/tear-off). Use official sub names (e.g. "CSI 3000", "Caps" → CAP Mechanical, "Cannon Roofing" → M. Cannon Roofing, "Ryan Eltric" → Ryan Electrical).
- Temps as recorded; blank = "Not recorded"; add the italic note "Temperatures as recorded on the superintendent's field log." Implausible highs → carry, flag internally.
- Headcount missing → use a reliable other source and note it internally; otherwise "[headcount not recorded]" and flag.
- Ambiguous line → choose the reading consistent with the log's pattern; flag internally.
- Blank fields → "None." / "None recorded." Blank Tomorrow's Work → next work day from the look-ahead/context, honoring weekends/holidays.
- Photos add facts the log omits (equipment, safety observed, protection, products) — label "(observed in photos)".

## Owner-facing rules
- Factual, neutral, no speculation, no internal commentary; nothing that contradicts other owner-facing records.
- Do not attach the photo of the signed field log (original on file at PBCC; noted in the sign-off line).
- **Weather day** (Rain/Snow checked and production reduced): amber weather row + delays box; Weather Impact "WEATHER DAY — …"; Delays = what didn't advance + crew drop + "Schedule impact will be evaluated on the next look-ahead update. PBCC reserves the right to request a time extension for weather-related delay in accordance with the contract." Record it even if the super left Delays blank.
- Design/owner-driven delays the super writes (e.g. "BLUE PRINTS") → don't silently include or drop; put in NEEDS MIKE and keep neutral wording ("Awaiting drawing clarification") in the owner copy only if Mike has papered it before; otherwise leave it out and flag.
- Owner-directed extra work → flag Field Directive trigger; differing site condition → flag "DSC Notice" (construction-contracts-claims).
- No photos → add Safety row "Photo Documentation | No photographs were submitted with the field log for this date." and omit the photo log.
- Captions: "Area — what it shows", one line; roof/production first, then interior, then protection. Reference photo numbers in Work Performed bullets.

## Internal PM flags (to Mike only — never in the owner copy or 2FM draft)
1. Log timing — sent mid-day with P.M. temp/full-day work filled = a plan, not a record; confirm actuals before closing schedule activities.
2. Weather days — log on look-ahead; check whether the activity actually slipped before claiming time.
3. Work ahead of gates — field work before an open RFI/detail/decision gate; permanent work ahead of its scheduled activity.
4. Permit coverage — trade work before the relevant permit is issued.
5. Disagreements with minutes, look-ahead, or prior dailies.
6. Missing photos / documentation gaps.
7. Ambiguous transcriptions, borrowed headcounts, temp anomalies.
8. Owner property / protection / water intrusion after rain.
9. Manpower trend by sub.
10. Next report owed (date) and any gap in the sequence.
