# Sub Contract Request Builder (PBCC / 2FM JOC)

Use this when Mike asks to "create contract requests" for subs. Each output is one PDF:
- Page 1 is the filled Contract Request form.
- The sub's most recent proposal follows, stamped with the negotiated value.

## Access
Work on Mike's PC through Desktop Commander (`start_process` in PowerShell, plus `write_file` / `read_file`).
- Python 3.12 is installed with pypdf and openpyxl. If pymupdf is missing, run `python -m pip install pymupdf`.
- Word COM is available for .doc/.docx conversion.
- Don't stage files to the cloud. Write temporary scripts to `<local path>`.

PowerShell gotcha: `$` inside double-quoted strings gets expanded, and the output file names contain `$`. Put all logic in `.py` files and run them with `python file.py`. Never use inline `python -c`.

Job folder: `<local path> Dropbox\<PM name>\2FM\<job folder>\` — exact folder names are in active-jobs (construction-pm-master); they are not all `<PBCC#>-<Job Name>` (e.g. `<job>-<Job A> Upgrades`, `<job>- <Job A> Equal Access`).

## Inputs: where the sub list and prices come from
Mike can point at any of these three sources. Use what he names. If he says "from the budget" or gives no source, default to the budget workbook.

### A. Budget workbook (primary source)
File: `06_Financial\06.1_Budget_and_Cost_Report\<Job> Bid & Budget Workbook_final.xlsx`.
- A copy also lives in `01_Estimating_and_Pricing\01.1_Bid Budget-leveling\`. Use the most recently modified `_final` copy, and say which one you used.
- Open it with `openpyxl.load_workbook(f, data_only=True)`, so you get the cached values rather than formulas.
- **Read only. Never save the workbook.** If Mike wants the SUB # written back into the CON # column, ask first.

**Sheet `Buyout budget`, job header** (value in col E):
| Row | Field | Maps to |
|---|---|---|
| 5 | PBCC JOB # | form PBCC # |
| 6 | OWNERS WORK ORDER # | form 2FM # |
| 7 | WORK ORDER $ | context only |
| 8 | JOB NAME | context only |
| 9 | ADDRESS | context only |

The template's own Project and Location values win. Flag it if the workbook disagrees with them.

**Sheet `Buyout budget`, SUBCONTRACTOR & MATERIAL COST section.** Find the header row where col B = `PBCC#` and col E = `SUBCONTRACTOR` (row 34 on <job>). Read down to the `TOTAL:` row.
| Col | Header | Use |
|---|---|---|
| A | line # | order |
| E | SUBCONTRACTOR | short name. Strip the `(M)` / `(W)` tags and fix typos (e.g. "Commerical" → "Commercial") |
| F | ACTIVITY | form SOW (Text11) |
| G | M/WBE | MBE / WBE flag |
| I | CON # | sub/contract # if already filled in |
| J | Negotiated Value | form Price (Text6) and the stamp value |
| L | Buy $ | buyout savings: proposal ≈ J + L |

**Row filters.** Include a row only if col E names a real sub and col J > 0. Skip:
- blank, `0` or `TBD` subs
- `plug` in col I
- `In drywall` / `In trade $` carry-ins
- rows whose J is blank or 0 (for example Paving by CSI3000 with only a Buy $)

Retail or material vendors (Home Depot, Uline) aren't subcontracts. List them as skipped rather than building a request.

**Proposal cross-check.** Proposal total should equal J + L (e.g. <Sub> 400,000 + 7,090 = 407,090).
- Use this to confirm you picked the right proposal file.
- If there's no match, check `SUB ESTIMATES` (col D company, col F / H / J bid, col L low bid) and the other revisions before flagging.

**If Mike asks for only some subs,** filter the rows to those names. For everything else, show the list of rows you'll build (sub / activity / negotiated $) in one line each, then proceed.

### B. Schedule D (MBE/WBE affidavit PDF)
Read it with pdftotext / pypdf. Each firm row gives the type of work (→ SOW) and the MBE or WBE credit $ (→ Price).

### C. A list Mike types
For example "<Sub> @ $400,000". His typed price overrides everything else.

### Reconcile
When more than one source is available, compare them sub by sub and report every mismatch; don't guess.

For <job>, the budget has JF at $<amount> while Schedule D has $83,835, and the MW Powell Schedule C has $456,000 where the budget and Schedule D have $456,900.

Price priority:
1. Mike's typed price
2. the source he named
3. budget Negotiated Value
4. Schedule D

Flag the others.

## Template and form fields
Template: `03_Subcontractors\03.1_Subcontracts_and_Agreements\BLANK Contract Request-SUBXX_PBCC#_XXX-$__Date.pdf` (that is the template's actual file name).
- The master copy is in `2FM\2FM JOC Reference Documents\Templates\`.
- If Mike uploads a pre-filled template, use that one.

| Field | Label | Value |
|---|---|---|
| Text1 | Subcontractor | Full legal name from the proposal letterhead |
| Text2 | Date | Today (m/d/yy) |
| Text3 / 4 / 5 | Project / PBCC # / 2FM # | Keep the template values (check against the budget header) |
| Text6 | Price | Negotiated value, `$#,###.00` |
| Text7 | GC Contract Date | NTP / task order date (<job> = 9/16/26). Check the job registry; ask if unknown |
| Text8 | Bonds | `N/A` unless Mike says otherwise |
| Text9 | Retention | Keep the template value (<job> = 10%) |
| Text10 | Location | Keep |
| Text11 | SOW | Budget ACTIVITY / Schedule D type of work, cleaned up |
| Text12 | Plans & Specs | Keep |
| Text13 | Attach Sub Proposal | Yes |

## Finding the most recent proposal
Look in `01_Estimating_and_Pricing\01.2_Subcontractor_Quotes\<NN - Trade>\`.
- Prefer the latest revision by the name or date on the document, then by modified time.
- Ignore anything under `Old\`.
- Confirm the vendor from the letterhead text, not the file name.
- Use the J + L check above to confirm you have the right file.
- If there's a later adds or revision email, append it after the base proposal.
- **Adobe portfolio PDFs:** pull out the embedded PDF with `pypdf.PdfReader(f).attachments`.
- **.doc/.docx:** convert to PDF in Temp with Word COM (`Documents.Open(p,$false,$true)`, `SaveAs(out,17)`). Never change the originals.
- Leave existing markups or white-out boxes in the sub's file as they are. Mention them if they hide the total.

## Negotiated-value stamp
On the page that shows the proposal's total:
1. Draw a red box around the price.
2. Put **NEGOTIATED VALUE: $X** in bold red Helvetica (`hebo`), about 22 pt, in a white-filled box with a red border, in the clear space nearest the price.
3. Detect clear space from word boxes plus small images. Don't use text blocks.
4. If nothing fits, step the font down.
5. Stamp even when the proposal equals the negotiated value.

```python
import pymupdf
def stamp(doc, needle, price):
    txt = f"NEGOTIATED VALUE: ${price:,.2f}"
    for pno, page in enumerate(doc):
        hits = page.search_for(needle)
        if not hits: continue
        hit = hits[-1]; pr = page.rect
        obs = [pymupdf.Rect(w[:4]) for w in page.get_text('words') if w[4].strip()]
        obs += [pymupdf.Rect(i['bbox']) for i in page.get_image_info() if pymupdf.Rect(i['bbox']).get_area() < pr.get_area()*0.25]
        obs = [b+(-2,-2,2,2) for b in obs]
        hc = pymupdf.Point((hit.x0+hit.x1)/2, (hit.y0+hit.y1)/2)
        for fs in (22,20,18,16):
            W = pymupdf.get_text_length(txt, fontname='hebo', fontsize=fs)+14; H = fs+10
            best = None
            for y in range(14, int(pr.height-14-H), 3):
                for x in range(14, int(pr.width-14-W), 6):
                    c = pymupdf.Rect(x, y, x+W, y+H)
                    if any(c.intersects(b) for b in obs): continue
                    d = abs((x+W/2)-hc.x)*0.4 + abs((y+H/2)-hc.y)
                    if best is None or d < best[0]: best = (d, c)
            if best and best[0] < 260: break
        r = best[1] if best else pymupdf.Rect(pr.width-14-W, hit.y1+3, pr.width-14, hit.y1+3+H)
        page.draw_rect(hit+(-2,-2,2,2), color=(0.85,0,0), width=1.5)
        page.draw_rect(r, color=(0.85,0,0), fill=(1,1,1), width=2)
        page.insert_text((r.x0+7, r.y1-7), txt, fontname='hebo', fontsize=fs, color=(0.85,0,0))
        return pno+1, best is None
    return None, None
```

## Assemble and save
```python
w = pypdf.PdfWriter(clone_from=TEMPLATE)
w.update_page_form_field_values(w.pages[0], {"Text1":full, "Text2":DATE, "Text6":f"${price:,.2f}",
    "Text7":GC_DATE, "Text8":"N/A", "Text11":sow}, auto_regenerate=False)
w.set_need_appearances_writer(True)
w.append(stamped_pdf)   # then any unstamped add/revision emails
```
The "HelvBld not found" warnings are harmless.

**Numbering:**
- Continue from the existing `NN_*` folders in 03.1; never reuse a number.
- For new subs, use the budget CON # if it's filled in. Otherwise number them in budget line order (or Schedule D order).

**Folder:** `03_Subcontractors\03.1_Subcontracts_and_Agreements\NN_<Short Name>\`

**File name:** `<Job short name> Contract Request-<Short Name>_SUB<NN>_PBCC#<PBCC#>-$<price no cents>_<MM.DD.YY>.pdf`
Example: `<Job D> Contract Request-<Sub>_SUB09_PBCC#<job>-$400,000_09.24.26.pdf`

## Verify
- Re-read the fields from each output with pypdf, and check the page count.
- Render each stamped page to PNG (`get_pixmap(dpi=55)`) in Temp, then look at it with Desktop Commander `read_file`. Confirm the stamp is readable, isn't covering proposal text, and sits beside the right number.

## Report back (terse table)
One row per sub: #, sub, proposal file, proposal total → negotiated value, SOW, and the source of the price (Budget / Sched D / typed).

Then list:
- budget rows you skipped, and why
- mismatches between sources
- proposals that fail the J + L check
- white-out boxes or existing markups
- duplicate or misfiled quote files
- exclusions that conflict with the contract (MBE/WBE participation, bonds)

Offer to write the SUB #s into the budget's CON # column. Update the sub's row in the Notion Sub Scopes database (status "contract request sent", file path) when Notion is connected. Tell Mike to spot-check one PDF at full size.
