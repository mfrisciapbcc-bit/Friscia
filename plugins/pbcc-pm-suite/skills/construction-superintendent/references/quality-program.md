# Quality Program (QA/QC, ITPs, commissioning)

Program-level quality for PBCC renovation jobs: this designs the plan; field QC inspections and punch lists (field-documents.md) execute it. Rework and QA/QC gaps show up on 30% of stressed projects (FMI) [moderate] and cost ~4 hours a week of professional time (FMI/Autodesk) [moderate]. On 2FM work, quality also means passing City inspections on the first attempt — a failed inspection costs schedule float the job usually doesn't have. Use PBCC constants (construction-pm-master) and construction-scheduling's 2FM inspection lead times.

Save plans, ITPs, and commissioning documents to `05_Field_and_Safety/05.6_Testing_and_Inspections_ITP/`; QA/QC plan and NCR log to `05.7_Quality_Control_Logs/`.

## 1. Job QA/QC plan (Word, 3–5 pages)
Sections:
- Scope and standards (DSOW, specs, TGG Technical Specifications, codes)
- Roles — Mike = Accountable; super = Responsible; subs = Responsible for self-inspection
- Submittal and mock-up requirements
- Inspection & test plan summary
- Nonconformance process
- Documentation (photos, checklists, test reports)
- Closeout quality deliverables (O&M, warranties, as-builts, commissioning reports)

## 2. Inspection & Test Plan (ITP) per trade
Table: Activity → Reference spec/code → Inspection type (visual / measure / test) → Hold point (H) / Witness (W) / Review (R) → Who inspects (PBCC / sub / 2FM / City / AHJ) → Acceptance criteria → Record.

Pre-build ITPs for:
- Abatement clearance
- Structural (deferred engineering)
- Rough-ins (plumbing / electrical / HVAC)
- Hydronic piping pressure test
- Boiler / unit heater startup
- RTU set and startup
- Generator / ATS test
- Controls point-to-point
- Fire alarm
- ADA clearances and fixtures
- Paving (base course density, pavement thickness)
- Facade / masonry

## 3. Inspection sequence
From ITP + schedule: list City/2FM inspections in order, each with lead time and the activity that cannot proceed until it passes. Push the dates to construction-scheduling as schedule activities (never footnotes).

## 4. Commissioning plan (mechanical/electrical upgrades)
- Pre-functional checklists
- Functional tests
- TAB (test, adjust, balance)
- Controls verification
- Owner training
- Turnover documentation
Align with IIT-style commissioning content and manufacturer startup requirements. Assign design-team witness roles (e.g., Oxford Engineering / the A/E of record) where the design team must sign off. Execution is recorded in the Commissioning & Testing Log (field-documents.md).

## 5. Nonconformance / rework log
Columns: NCR # · Item · Cause · Correction · Cost · Schedule impact · Responsible party · Backcharge candidate (Y/N → construction-finance) · Prevention note (→ pm-operating-system lessons learned).

## 6. Code / sustainability check
- Chicago Energy Transformation Code / IECC items the scope touches (equipment efficiency, lighting controls)
- ADA — 2010 Standards and Illinois Accessibility Code for equal-access projects (e.g., <Job A> Equal Access)
- LEED only if 2FM requires it

## Guardrails
- Acceptance criteria cite the spec/code section or say "verify."
- Hold points are non-negotiable in the field; the plan says who can release them.
- End with: next action, owner, due date.
