# eGordian UI quirks and the coordinate method (last resort)

This replaces the old egordian-ui-playbook. Use the local MCP or the DOM method first; come here only when both are unavailable, or for one-off fixes (factor dropdown, modifier pass, authorized deletes).

## Claude in Chrome setup

- Load the core tools in ONE ToolSearch: `tabs_context_mcp, navigate, computer, read_page, find, form_input, browser_batch, javascript_tool, tabs_create_mcp`.
- Known browsers: work laptop Chrome (device `62d7d4b8`), work PC Chrome (`7c3cf8ce`), work laptop Edge. The local eGordian MCP drives its own shared Edge window.
- Tab IDs shift between sessions — reconnect with `tabs_context_mcp` every session.
- Prefer `read_page` / `find` + `form_input` over coordinates wherever a control can be addressed; screenshot only to confirm state.
- If the page doesn't match what's described here (eGordian changed, different proposal type), locate controls with `find` + `read_page` by natural-language description and tell Mike what changed in the wrap-up.

## Validated per-line cycle (one browser_batch per line)

1. Triple-click the **Search CSI Number** box, type the exact code, wait ~2–3 s.
2. Click the **task card** that appears just under the search row (single-match codes land reliably).
3. The draft edit row appears at the top with **Install Qty defaulted to 1** — triple-click it and type the real quantity. **Do not use Ctrl+A** — in Builder View it types the letter "a". If triple-click doesn't select, use Ctrl+Home then Delete.
4. Type Demo Qty if applicable; click **User Note** (x≈870) and type the note; click **Category 1** and type `NN - Trade`. Leave Category 2 blank.
5. Click the **floppy Save icon** at the far right of the edit row — hit it precisely; a near-miss only blurs a field.
6. Wait ~2 s, end with a screenshot: row read-only, Factor auto-filled, Line Total computed, Grand Total up by the expected amount.

**Low-confidence codes — two batches.** Batch A: triple-click search, type code, wait 3 s, screenshot to verify card description and price. Batch B: click card, set qty, note, Category 1, save, wait 2 s.

**Grouping.** Groups of ~5 lines max, screenshot + Grand Total check after each. After ~6 saves the page scrolls and the next keystrokes hit the wrong committed row.

**Native two-pass alternative** (only if the one-cycle flow breaks): click card → Save to drop qty-1 shells for a batch, then return and fill each line, matching rows by CSI code via `read_page` (rows re-sort, positions move). Slower.

## Quirks and click targets

| Quirk | Handling |
|---|---|
| Ctrl+A types "a" in Builder View | Triple-click, or Ctrl+Home + Delete, or type into an empty field |
| User Note column (x≈870) | Reliable click target — opens the textarea |
| Item Note column (x≈849) | Avoid — triggers page jumps |
| Tab after typing a note | Throws a "Category 2 save error" — cosmetic; the text persists and saves |
| Save icon | Far right of the edit row; precise hit required |
| Delete a line | Confirmation dialog needs an explicit "Yes" at ≈(641, 408). Only for lines Mike authorized |
| Rows re-sort | Committed rows jump into CSI order — fine when each line is complete before the next |
| Full suffix finds no card | Enter the section-level code (e.g. `08 13 13`) to open the dropdown; pick by live description; unresolved after ~5 s → log and move on |
| Task Drill Down | Avoid — token-heavy |
| Reimbursable / NPP factor | Defaults to <factor> — open the row detail, set the Factor dropdown to 1.0000, save, verify line total |
| Modifiers | Not on the draft row. Use the "(X out of N modifiers applied.)" link under the committed line; tick the checkbox first, then set quantity (≤ parent) — required for the elevated-install modifier on rectangular duct |
| Stray zero-qty modifiers | Unticking via script may not persist; if price is right, leave and note as cosmetic |
| 100-row display cap | DataTables recipe in dom-contract.md |
| Coordinates | Captured on Mike's laptop; if window size differs, re-screenshot and recalibrate before clicking |

## Failure escalation

When automation fails and a quick reconnect doesn't fix it, stop automating — no extended reconnection attempts. Hand Mike structured batch tables (code · install qty · demo qty · User Note · Category 1 · expected line total) to key himself, and reconcile from his screenshots or an `egordian_export_report` / grid export.
