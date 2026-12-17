# PBCC PM Suite v2.0

Consolidates <PM name>'s 24 standalone Claude skills into one plugin (14 skills). Start point for all work: **construction-pm-master** (router).

| Skill | Replaces |
|---|---|
| construction-pm-master | construction-pm-master (router v1), desktop-commander-pbcc |
| pm-operating-system | pm-operating-system, lessons-learned, construction-risk-management |
| construction-apm | construction-apm, project-kickoff |
| construction-superintendent | construction-superintendent, quality-management, safety-program |
| construction-scheduling | construction-scheduling, lean-productivity |
| construction-estimating | construction-estimating, bim-vdc-technology |
| joc-egordian-estimating | joc-egordian-estimating |
| egordian-automation | egordian-ctc-entry, egordian-add-subcontractors |
| procurement-subcontractor-mgmt | procurement-subcontractor-mgmt, sub-contract-request |
| construction-finance | construction-finance, construction-accounting |
| construction-contracts-claims | construction-contracts-claims |
| leadership-stakeholder-mgmt | leadership-stakeholder-mgmt, warm-tone-rewrite |
| pbcc-daily-report | pbcc-daily-report |

After installing, turn off the old standalone versions of these skills so each request routes to one copy.

External pieces this suite uses: Microsoft 365, Dropbox and Notion connectors; local MCPs on <work PC> (egordian, Bluebeam, PDF Tools, Desktop Commander); the Outlook draft helper `<local path>`.
