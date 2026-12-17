# Submittal Stamp Workflow ("create submittals")

Established on <Job A> (PBCC <job>); applies to every PBCC/2FM JOC job. When Mike says "create submittals": take the sub's raw submittal PDFs, fill his PBCC stamp, prepend it as the cover page (page 1) of each PDF, and build or update the submittal log.

## Why a cover sheet, not a corner stamp
The MJF stamp is a **full-page PBCC letterhead certification sheet** ("I hereby certify that I have checked this submittal for conformance…"), not a corner stamp. It goes in front as page 1. The sub's source pages stay untouched — never draw on or reflow them.

## Template
- File: `MJF_Submittal_Stamp_Template.docx`.
- Look in the job's Dropbox folder first: `/<PM name>/2FM/<job folder>/02_Design_and_Engineering/02.3_Submittals_and_Shop_Drawings/`. If not there, search Dropbox for the file name (another job's 02.3 folder will have it). A copy also exists on SharePoint (PaulBorgConstruction site → <Job A> Upgrades → From Subs) — that connector returns text only, so binary editing needs the file from Dropbox or uploaded to chat. If none of these work, ask Mike to upload it.
- Check that the PBCC letterhead logo renders on the filled stamp. <Job A> stamp pages once went out missing the logo because a stripped copy of the template was used — if the logo is missing, get the original DOCX before issuing.

## Stamp fields
| Field | Value |
|---|---|
| Date Submitted | Date Mike forwards it (default today) |
| Project | Project name from the active-jobs registry |
| PBCC # | PBCC job number (e.g., <job>) |
| 2FM # | Job Order number (e.g., <job order no.>) |
| Subcontractor | Official sub name (use the name on the subcontract, not the field nickname) |
| Submittal Package | Package type (e.g., Product Data, Shop Drawings, Samples) |
| Spec Section | CSI section |
| Description | Short description of the contents |

## Numbering and dates
- Sequential: 001, 002, 003… per job (confirmed on <Job A>). Resubmittals keep the number and increment Rev.
- Required Return = **10 business days** from the forward date.

## File naming
- Stamped PDF: `<JOB>_Submittal_###_<Type>_STAMPED_YYYY-MM-DD.pdf` (e.g., `EC49_Submittal_004_ProductData_STAMPED_2026-09-15.pdf`)
- Log: `<JOB>_Submittal_Log_YYYY-MM-DD.xlsx`
- Save both to `02_Design_and_Engineering/02.3_Submittals_and_Shop_Drawings/`. Rejected or Revise & Resubmit returns go in its `Rejected_Resubmit/` subfolder.

## Log columns (in this order)
Submittal # · Spec Section · Package Type · Description · Subcontractor · Date Rec'd · Date Rev'd/Fwd · Required Return · Rev · Status · To (Reviewer) · Notes

Confirm the 2FM PM / A/E reviewer name before distributing. When Notion is connected, mirror each row's status to the PBCC Project Hub Submittals database.

## Tooling that works
1. **python-docx** — fill the stamp table: replace only the non-bold value runs, keep the bold labels and all formatting.
2. **LibreOffice** — `soffice --headless --convert-to pdf <filled>.docx` for the cover page.
3. **pypdf** — prepend: write the stamp page first, then every page of the sub's PDF, unchanged.
4. Render page 1 with `pdftoppm` and look at it (logo, fields, no overflow) before delivering.
5. Fallback if the DOCX route fails: rebuild the cover sheet with ReportLab to match the template layout, then prepend with pypdf.

## Hand-off
Deliver the stamped PDFs plus the updated log, and create one Outlook draft per reviewer transmitting the package (subject per the APM email format). Never send unless Mike says "send."
