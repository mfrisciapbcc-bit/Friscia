# Bluebeam MCP and drawing-comparison techniques

## Bluebeam MCP (local, drives Revu on Mike's PC)

Deferred tools under remote-devices → Bluebeam. Load what you need in one ToolSearch. Most used: `open_file`, `get_page_count`, `get_page_information`, `search`, `save_as_text`, `add_markup`, `list_markups_in_pdf`, `get_markup_state` / `set_markup_state`, `set_markup_property`, `delete_markup`, `stamp`, `set_page_scale`, `create_bookmarks`, `export_custom_columns`.

### Conventions (learned on <Job D>, Jul 2026)

1. **Active-tab rule.** Every call acts only on the ACTIVE tab in Revu. Ask Mike to click the target document's tab, then confirm with `get_page_count` (does it match the expected sheet count?) before writing anything.
2. **Key/value arrays.** In `add_markup`, `properties` and `shape` must be arrays of `{key, value}` pairs — not plain objects (plain objects fail with an opaque error, even though the schema reads like an object).
3. **All values are strings** — `"0.3"`, `"true"`, `"100 200 150 40"` — never numbers or booleans.
4. **Coordinates.** `rect` = `"x y width height"` in standard PDF points, origin **bottom-left**, `y` = the rectangle's bottom edge. From pymupdf (top-down) on a letter page: `y_bottom = 792 − fitz_y1`. For other sheet sizes use the page height from `get_page_information` instead of 792. On rotated sheets, place one markup and check it visually before batching.
5. **Effective highlight:** `Square` + `colorfill` + `opacityfill "0.3"` + `highlight "true"`, with the note in the `comment` property.
6. **Color code for review markups:** red = change/delete · yellow = verify quantity · orange = question.

Example (confirm the color value format on the first markup — read one back with `get_markup_state` if unsure):

```json
{
  "transactionText": "Proposal review highlights",
  "markups": [{
    "pageNumber": 12,
    "properties": [
      {"key": "type", "value": "Square"},
      {"key": "colorfill", "value": "#FFFF00"},
      {"key": "opacityfill", "value": "0.3"},
      {"key": "highlight", "value": "true"},
      {"key": "comment", "value": "Line 255 – verify FP feeder LF"}
    ],
    "shape": [{"key": "rect", "value": "100 200 150 40"}]
  }]
}
```

### Scope presence check

Use `search` (or the PDF's extracted text) across the whole set for scope keywords and synonyms, and report hit count + sheets. <Job D>: "vault" appeared once, in a boilerplate C-0.00 survey note about existing structures; zero hits on any E-sheet for vault, handhole, pull box, duct bank, manhole or ComEd — so the vault's basis was Bid RFI #2, not the design.

## 2FM owner-review PDFs

eGordian "Proposal Review Owner Changes" PDFs have **no annotations** — owner comments are flattened text. Each record has a status letter (A / D / M) at the left margin (x ≈ 40) and an "Owners Notes:" block. Parse with pymupdf sorted text:

```python
import fitz
recs, cur = [], None
for page in fitz.open(path):
    for x0, y0, x1, y1, txt, *_ in page.get_text("blocks", sort=True):
        t = txt.strip()
        if x0 < 50 and t in ("A", "D", "M"):
            cur = {"status": t, "page": page.number + 1, "text": ""}
            recs.append(cur)
        elif cur:
            cur["text"] += t + "\n"
for r in recs:
    body, _, note = r["text"].partition("Owners Notes:")
    r["line"], r["owner_note"] = body.strip(), note.strip()
```

Check the first few records against the PDF visually and adjust the x threshold if the layout shifts. Output an Excel table (line · code · status · owner note · response · $ impact) and, if wanted, mark the drawings with the color code above.

## Drawing-set comparison ("what changed")

1. **Text level — reliable.** Extract each page's text (`pdftotext -layout -f N -l N`, or pymupdf `get_text`), normalize whitespace, MD5-hash per page. Different hashes = changed text; diff those pages to list the actual changes. Match pages by sheet number from the title block, not by page index, when the sets have different sheet counts.
2. **Pixel level — two stages.**
   - Render both sets at **40 DPI** (`pdftoppm -r 40 -jpeg`) and diff to flag candidate pages only.
   - Re-render the candidates at **110 DPI** and count pixels whose difference exceeds **40** (deltas ≤ 40 are rasterization noise). Report changed regions as bounding boxes per sheet.
3. **Annotation layers.** Markups live in `/Annots` and are invisible to text and pixel comparison. Inspect with `pikepdf`: per page, compare annotation count, `/Subtype` and `/Contents`.

```python
from PIL import Image
import numpy as np
a = np.asarray(Image.open(old_png).convert("L"), dtype=np.int16)
b = np.asarray(Image.open(new_png).convert("L"), dtype=np.int16)
mask = np.abs(a - b) > 40            # ignore rasterization noise
ys, xs = np.nonzero(mask)
changed = int(mask.sum())
bbox = (xs.min(), ys.min(), xs.max(), ys.max()) if changed else None
```

```python
import pikepdf
pdf = pikepdf.open(path)
for i, pg in enumerate(pdf.pages, 1):
    annots = pg.obj.get("/Annots") or []
    print(i, len(annots), [str(a.get("/Subtype")) for a in annots])
```

Sizes must match before diffing — crop or pad if two sets were plotted at different sheet sizes.

## Authoring markups with pymupdf (bulk legend boxes, highlights)

- **Rotated sheets.** In the 4130 bid set, civil, electrical, plumbing and FP pages carry `rotation=270`. Map annotation rects through `page.derotation_matrix` and pass `rotate=page.rotation` on FreeText, or the text renders sideways. Check every discipline's rotation before batching.
- **Search a pristine copy.** `page.search_for` also matches text inside FreeText annotations you've already added — run keyword searches on an unannotated copy, then write markups to the working copy.
- Markups written this way are real PDF annotations, editable in Revu.

### Proposal-line markup set

Maps a submitted proposal back onto the drawings so Mike or 2FM can see what each line covers:
1. Pull the proposal's category → line-number ranges (e.g. Demo 12–22, Concrete 23–55, … Elec 410–542).
2. On each main plan sheet, add a yellow legend box listing the line ranges for that sheet's disciplines.
3. Add keyword-anchored highlights for major scope (generator, RTU, fire pump, duct bank…) using the pristine-copy search.
4. Name it `<Job>_Bid Drawings_PROPOSAL LINE MARKUP_<date>.pdf` and save to `/<PM name>/2FM/<job folder>/02_Design_and_Engineering/02.1_Drawings/` in Dropbox (not OneDrive).
