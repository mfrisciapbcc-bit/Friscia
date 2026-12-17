# Output formats — JOC estimating deliverables

All deliverables to Mike are Excel (tables), Word or PDF (narrative). Never Markdown files. Save to `/<PM name>/2FM/<job folder>/01_Estimating_and_Pricing/` (takeoffs → `01.3_Material_Takeoffs`). Name files `<PBCC#>-<Job>_<Doc>_R<n>_<YYYY-MM-DD>` (e.g. `<job>-EC99_FS99_CTC_Takeoff_R2_2026-08-27.xlsx`).

## Part A — proposal table (2FM-facing)

| CTC 12-Digit Code | CTC Description | UOM | Install Qty | Demo Qty | Base Unit $ | Modifiers Applied (±$/unit) | Adj. Unit $ | Ext. $ (×factor) | Reason for Inclusion | Key Assumptions / Notes |
|---|---|---|---|---|---|---|---|---|---|---|

- **Modifiers Applied:** each applied modifier by short name with ±$ (e.g. "Qty >128–320 +0.18; Level 5 +0.55"); "—" if base only.
- **Adj. Unit $** = base + Σ modifiers. **Ext. $** = Qty × Adj. Unit $ × factor; blank when qty is open.
- **Reason for Inclusion:** specific drawing sheet, spec section, RFI or sub-proposal reference.
- Assumptions phrased neutrally ("Quantity per A-101", "Insulation per TGG 23 07 13 minimum thickness").

**Summary Note** (after the table): line count, grand total (post-factor), exclusions from total (open quantities, NPP pending), NPP candidates, field-verify items, open NEED INFO count.

## Part B — internal companion (never transmit)

Opens with `=== INTERNAL — PBCC ONLY — DO NOT TRANSMIT TO 2FM/OWNER ===`. Per row, adds: verification status (VERIFIED-TXT / VERIFIED-LIVE / VERIFIED-MAP / SUFFIX VERIFY), modifier classification with NEED INFO questions, suffix-verify flags, sub-quote comparison, pricing strategy notes, near-match rationale. Then: NPP search trails, targets vs. sub basis (e.g. factored total ≥ target % of sub basis), value-gap closers, factor commentary, all of Mike's notes.

In a workbook this is a separate tab named `INTERNAL - DO NOT SEND` (or a separate file) — never on the transmittal sheet.

## HANDOFF (to egordian-automation)

CSV, or an xlsx sheet named `HANDOFF`, with exactly these columns:

```
code,description,uom,install_qty,demo_qty,modifiers,notes
```

- `code` — full 12-digit code with suffix, e.g. `26 43 13 00-0009`.
- `modifiers` — semicolon-separated exact catalog modifier descriptions to tick, including mandatory bracket deducts, e.g. `For >128 To 320, Add;For ASTM C840 Level 5 High Quality Finish, Add`. Empty if none.
- `notes` — entry instructions only: User Note text (drawing sheets), "SUFFIX VERIFY against live card before entry", "SET FACTOR 1.0000" for NPP/reimbursables, "ALT-<name>" tags for alternates. Never internal strategy.
- One row per code. Demo-only rows: `install_qty` = 0. Removal tasks put their quantity in `install_qty`.
- Add `category1` (`NN - Trade`, matching the proposal's tabs) and `expected_line_total` columns when known — the automation verifies against them.

## Takeoff workbook standards

- One banded tab per division; freeze panes on the header row.
- Column G extension: `=IF(OR(D="",F=""),"",D*F)`.
- Summary sheet pricing-check block: pre-factor extended total · factor <factor> · after-factor proposal value · target · surplus · % over target (target block goes on the internal tab when it reflects strategy).
- No Division 01 general conditions or sub mobilization rows.
- No $0 lookup/placeholder rows at delivery.
- **Formula audit before delivery:** recalc, then verify every subtotal range explicitly — openpyxl `insert_rows` silently shifts/breaks ranges. Parse with `data_only=True` for values.

## Gap & Risk Report (Mode 2, contractor side)

1. Headline: total $ at risk / opportunity and % of proposal value.
2. Missing scope items (code, qty, $).
3. Questionable items — audit risk (line, pattern, $).
4. Missing or incorrect modifiers, incl. brackets ($ each).
5. Quantity concerns ($ each).
6. Factor / NPP issues.
7. Recommended actions — additions list; any deletions/qty changes listed separately as "needs Mike's authorization" with $ deltas.

## Owner-side review memo (transmittable)

- Header: JO #, proposal name/revision, reviewer, date.
- Opening line: total dollars at risk and % of proposal value.
- Findings table: `# | Line / Code | Finding | Pattern (double-billing, labor substitution, NPP w/ prepriced equivalent, bracket, suffix drift, unsupported scope) | $ at risk | Recommended correction`.
- Close with recommended actions in priority order. Every finding carries a number — a finding without a number is a footnote.

## DSOW structure

1. Header — JO #, project, address, proposal revision, date.
2. Scope narrative by CSI division — what, where, and per which sheets/spec sections; mirrors the line items.
3. Clarifications and assumptions — including every TGG "as directed" option selected and why (cite the anchoring sheet).
4. Conditional items — what triggers inclusion and when it becomes a deduct.
5. Field-verify items.
6. Exclusions.
7. Alternates (separately tagged, e.g. ALT-ICE MACHINE).

## Word / PDF styling

Build Word files with the `docx` Node.js library (standalone `build_doc.js`), or python-docx when Node isn't available. House style: navy table headers, alternating gray rows, amber callout boxes for flags, navy-underlined section headings. Verify by converting to PDF with `soffice` and rendering pages with `pdftoppm` before delivering.
