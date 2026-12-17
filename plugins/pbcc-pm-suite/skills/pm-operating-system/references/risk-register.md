# Risk Register — job and portfolio risk management

A living register per job is cheaper than a claim. CII's front-end-planning research shows scope definition and team alignment are the biggest controllable drivers of cost and schedule outcomes [moderate]; FMI's stressed-project review found unsettled changes, owner factors, and QA/QC gaps are the recurring signatures [moderate]. This operationalizes both for small, fast, sub-heavy JOC work. Use PBCC constants (construction-pm-master).

Storage: one Excel register per job — `/<PM name>/2FM/<job folder>/00_Project_Admin/<JOB>_Risk_Register.xlsx` (keep a dated history tab for monthly movement). Never Markdown.

## Register format (ALWAYS this template)
| ID | Risk (cause → event → effect) | Category | P (1–5) | I (1–5) | Score (P×I) | Trigger / early warning | Response (avoid / mitigate / transfer / accept) | Owner | Due | Status |

**Categories:** Owner/approval · Design/scope · Sub/supplier · Schedule/long-lead · Site/existing conditions (abatement, structure, utilities) · Safety · Compliance (MBE/WBE, certified payroll) · Financial (NPP rejection, factor margin, payment timing) · Weather/seasonal (Chicago; KMDW data via construction-scheduling).

**Impact anchors:** 5 = LDs likely or margin wiped · 4 = >$50K or >2 weeks · 3 = $10–50K or 1–2 weeks · 2 = <$10K or <1 week · 1 = nuisance.

Score colors: 15–25 red · 8–14 amber · 1–7 green.

## 1. Seed register (new job / DSOW)
Read the DSOW, drawings summary, proposal review memo (dollars at risk), sub list, and schedule. Generate 10–20 risks across the categories. Always consider the JOC standards:
- NPP rejection
- 2FM review delay
- Funding hold
- Design-team direction changes
- Abatement sub availability
- Existing-conditions surprises in renovation
- Long-lead equipment (boilers, RTUs/MAUs, generators, switchgear, fire pumps)
- Certified-payroll lapses
- LD exposure window (contract completion vs. funding expiration)
- City inspection scheduling on the critical path
Add any trigger recorded in the lessons-learned log for the same domain tags.

## 2. LD / margin exposure calc
Pull completion date and float from construction-scheduling; LD rate from the Job Order. Compute exposure bands (days late × daily rate) and compare to open PCO dollars and NPP at risk. Report: "Exposure if slip = X days: $Y; recovery cost: $Z; recommendation." Internal only.

## 3. Monthly risk review (OAC + <owner>) — called by Month-end
Top 5 risks per job with movement since last month (↑ ↓ →), triggers hit, responses due. Two tables: one OAC-facing (neutral wording, no margin) and one internal (with margin numbers).

## 4. Portfolio heat map — called by Run my week and Month-end
All jobs × categories, colored by max score. Call out systemic risks that span jobs (e.g., abatement capacity across <Job A> and <Job A>; long-lead equipment landing in the same months on several jobs).

## 5. Hold / owner-delay risk
On any hold (e.g., <Job C> hold of 9/2/26): standby cost categories, restart risks (sub availability, price escalation, permit expiry), and decision points. Feeds construction-contracts-claims (hold notice) and construction-finance (cash projection).

## 6. Contingency logic
JOC proposals carry no contingency line; "contingency" lives in NPP accuracy and modifier capture. Recommend where the estimate must be tight vs. where scope language should protect PBCC — route wording to joc-egordian-estimating and construction-contracts-claims.

## Guardrails
- Every risk has an owner and a trigger — a register without triggers is a list.
- Owner-facing versions exclude margin and strategy.
- Mark probabilities as judgment unless data-backed.
- End with: next action, owner, due date.
