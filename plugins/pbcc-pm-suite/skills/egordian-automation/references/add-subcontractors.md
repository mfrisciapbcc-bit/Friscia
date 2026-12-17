# Add subcontractors to an eGordian job order

Adds each sub to the job order's **Subcontractors** component so the sub breakdown and M/WBE participation are tracked against the price proposal. Who gets the work and at what number is decided in procurement-subcontractor-mgmt (including buyout); this procedure only enters it. The local eGordian MCP doesn't cover subcontractors — use Claude in Chrome.

## Inputs

- Job order # and title (e.g. <job order no.> – CFD <Job A> Equal Access Phase II).
- Per sub: company name, duties (e.g. "Concrete, Earthwork"), estimated amount.
- Look first in the Notion Sub Scopes DB, the sub-contract request, or the bid tab in `01_Estimating_and_Pricing`. Ask for anything still missing in one message.
- Mike does **not** supply certifications — look them up (Step 1).

## Tooling

Claude in Chrome: load `tabs_context_mcp, tabs_create_mcp, navigate, read_page, find, form_input, computer, get_page_text` in one ToolSearch. Mike is already logged into eGordian. Prefer `read_page`/`find` + `form_input` over coordinates; screenshot only to confirm state.

## Step 1 — MBE/WBE status for each sub

1. **Memory first.** Check the job's /areas/ file and anything about subs for a certification Mike has already stated. Use it if present.
2. **Otherwise, the Cook County certification directory:** open `https://cookcounty.diversitycompliance.com/Default.asp?XID=7421` in a new tab → **Vendor Certification** (certified vendor search).
   - Search by a short, distinctive part of the company name; try variants ("Inc", "LLC") if nothing hits.
   - Read certification type (MBE, WBE, both, DBE, etc.), status (must be active/current) and expiration date.
3. **Classify:**
   - Active MBE → "MBE Subcontractor"
   - Active WBE → "WBE Subcontractor"
   - Both → the one Mike is counting toward the goal; if unclear, ask once, batched with any other questions.
   - Not found or expired → no certification. Flag it; never guess.
4. Show Mike the cert table (`Sub | Cert | Status / Exp | Source: memory or Cook County`) before entering, unless every result is unambiguous.

## Step 2 — Enter in eGordian

1. Open the job order: find its tab in the eGordian tab bar, or Home → search the work order #. Confirm Work Order # and Title on Job Order Details.
2. Read the current list (Job Order Components → Subcontractors). Skip any sub already loaded — nothing gets entered twice.
3. For each sub:
   a. Job Order Components → Subcontractors → **[Add New]**. A "New Subcontractor" tab opens with a company search.
   b. Leave the search field set to Company. Clear the box, type a distinctive part of the name, click **Search** — results don't refresh until Search is clicked.
   c. Click the matching company row. Never pick "City of Chicago – AIS – Paul Borg Const." or "Paul Borg Construction" (that's PBCC). No match → stop and report it; don't create a company.
   d. Subcontractor Details:
      - **Certifications:** choose the Step 1 cert from Select Certifications; blank for non-certified subs.
      - **Duties:** the trade description.
      - **Estimated Amount:** plain number (e.g. 175000). Contract Amount fills automatically.
   e. Click **Save** (top right). Confirm the "Changes Saved" toast and that Undistributed Amount dropped by the sub's amount.
4. Return to the job order tab and repeat.

## Verify and report

- Re-read the job order's Subcontractors list: every sub exactly once, correct amount and cert.
- Report table: `Sub | Cert (source) | Duties | Amount`, plus total subcontracted, remaining Undistributed Amount, and MBE % and WBE % of the proposal.
- Flag: certs not found or expired, certs expiring within 60 days, total subs exceeding the proposal, and M/WBE participation short of the contract goals (see PBCC constants (construction-pm-master)).
- Close leftover "New Subcontractor" tabs.
- If Notion is connected, update the job's Sub Scopes entries with the cert and entered amount.
