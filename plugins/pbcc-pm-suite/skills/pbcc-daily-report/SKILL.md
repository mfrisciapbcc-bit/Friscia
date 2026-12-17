---
name: pbcc-daily-report
description: Use when a PBCC superintendent's daily log needs to become an owner-ready PBCC Daily Construction Report - <superintendent>'s iPhone emails to Mike (subject like "Ec49", "Ec49 daily", "Pics daily", "Daily's pics") carrying a photo of the handwritten PBCC Daily Construction Report form plus site photos, or a saved "[Job] Daily Log_M.DD.pdf". Triggers - do the dailies, daily report, daily construction report, turn Bill's log into a report, catch up daily reports, and the scheduled Daily Report Watcher. Produces one Word + PDF report per log date with a photo log, saves both to the job's 05.2_Daily_Field_Reports folder in Dropbox, creates an Outlook draft to the 2FM PM with the PDF attached, and returns internal PM flags to Mike only.
---

# PBCC Daily Construction Report

One report per log date. Deliverables: `<Prefix>_Daily_Construction_Report_MM.DD.YY.docx` + `.pdf` (owner-facing), an Outlook draft to the 2FM PM with the PDF attached, and internal flags to Mike. Never Markdown files to Mike.

## 1. Find the input
- **Autopilot / "do the dailies":** search Outlook for emails from supers (<superintendent> `<email>` → <Job A>; <superintendent> `mikestatler@` → <Job D>) in the last 3 days **with image attachments** and **without** the category `Claude-Processed`. Several emails can cover one date (log photo in one, site pics in another) — group by log date.
- **Manual:** PDFs Mike uploads or names, or new files in `05_Field_and_Safety/05.2_Daily_Field_Reports/Bills Emails/`.
- Skip anything already issued: a `<Prefix>_Daily_Construction_Report_<date>` file already exists in `05.2_Daily_Field_Reports/` (any month subfolder).

## 2. Load project context (don't ask what's on file)
- Job facts from construction-pm-master `references/active-jobs.md` (not included in this public copy) + memory `/areas/<job>.md` (name, address, JO #, PBCC #, contract, owner rep, super, subs). <Job A> header: "CIP – Fire Engine Company 49 Building Upgrades · 4401 S. Ashland Ave., Chicago, IL · <job order no.> · PBCC Job <job> · City of Chicago 2FM — <2FM PM>, Project Manager · AIS 2023 GC the zone SW · <PO number>".
- **Report number:** next after the highest number in issued reports (read the newest `…_Daily_Construction_Report_*.pdf` header via `pdftotext`, or the job's `<Prefix>_Daily_Report_Log.xlsx` if present). Sequential across issued dailies; non-work days don't burn a number.
- Skim the latest look-ahead and OAC minutes in the job folder for gates, open conflicts and forecast dates (drives the flags).

## 3. Extract, transcribe, write
Follow `references/transcription-and-flags.md` exactly (image extraction from Outlook or PDF, transcription rules, owner-facing rules, the 10 internal flag checks).

## 4. Build
Use the docx skill conventions (docx npm). Scratch dir with `photos/` (JPEGs), `data.js` (schema in `references/data-schema.md`), `out/`. Run `scripts/build_daily_report.js`:
`DATA=./data.js PHOTOS=./photos OUT=./out node <skill dir>/scripts/build_daily_report.js`

## 5. Verify (always)
```bash
cd out && soffice --headless --convert-to pdf *.docx && for f in *.pdf; do pdfinfo "$f" | grep Pages; done
pdftoppm -jpeg -r 70 <file>.pdf pg    # stitch pages with PIL and look at them
```
Expected pages: 1 (no photos) · 2 (1–4 photos) · 3 (5–8). If page 1 overflows, shorten text — don't shrink fonts. Photo log heading uses `pageBreakBefore` (never a PageBreak paragraph). Check captions match images; no blank pages.

## 6. Save and file
- Save `.docx` + `.pdf` to `<local path> Dropbox\<PM name>\2FM\<job folder>\05_Field_and_Safety\05.2_Daily_Field_Reports\<Month YY>\` (e.g. `October 26`, matching the existing `September 26` folder; create if missing). Write with `device_commit_files` or Desktop Commander — the cloud Dropbox connector can't upload binaries.
- Append a row to `<Prefix>_Daily_Report_Log.xlsx` in `05.2_Daily_Field_Reports\` (Report No, Log Date, Source email sent date/time + subject, Crew total, Weather day Y/N, Files, Flags count). Create it if missing.
- Add category `Claude-Processed` to each source email.

## 7. Draft to 2FM
- To: the job's 2FM PM (<Job A> → <2FM PM>); Cc: none unless prior daily-report emails in Sent Items show a standing cc list — mirror it.
- Subject: `<Job short name> – Daily Construction Report No. <NNN> – <MM/DD/YY>`; body: two-line neutral cover note + "Thanks,<br><PM name>". No internal flags.
- Attach the PDF with the local helper `New-PbccOutlookDraft.ps1` (pbcc-constants → Tools). If the PC is unreachable: M365 `outlook_create_draft` with subject prefixed `[ATTACH PDF]` and the Dropbox path in the body.
- Weather day, DSC or field-directive trigger, or unreadable log → prefix subject `[REVIEW]` and list why in the flags to Mike.

## 8. Report back (terse)
One line per report built (No., date, photo count, path, draft created). Then **Check before sending:** numbered internal flags, most schedule/cost exposure first, ending with the next report owed. Autopilot runs also log to Notion per construction-pm-master `references/autopilot.md` (not included in this public copy).
