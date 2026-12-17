# Safety Program

Safety is a legal duty and a credibility asset with 2FM and CFD. Keep the program simple enough that supers actually run it. Daily toolbox talks, walks, and incident reports are in field-documents.md; this file builds the program they run. Use PBCC constants (construction-pm-master). Save to `05_Field_and_Safety/05.1_Site_Safety_Plan_and_JSAs/`.

## Metrics (define once, report monthly)
- TRIR = (recordable injuries × 200,000) ÷ hours worked
- DART = (days away/restricted/transfer cases × 200,000) ÷ hours worked
- EMR from the insurer
- Leading indicators: toolbox talks held vs. planned; inspections completed; hazards corrected within 24 h; near-miss reports; sub orientation %; JHA coverage of high-risk tasks

## 1. Site-Specific Safety Plan (SSSP) — Word; iPhone-readable one-page summary + full plan
Capture: project description and scope; known hazards (asbestos/lead survey results, confined spaces, energized equipment, occupied areas); site access and staging constraints; emergency contacts.

Sections:
1. Project overview and scope
2. Roles and competent persons
3. Hazard identification and risk assessment (table: Hazard | Risk Level | Control Measure)
4. Emergency action plan — evacuation routes, muster point, emergency contacts table (nearest trauma center/hospital, fire, police, owner emergency contact); CFD coordination for fire stations
5. Site logistics and public protection; site-specific rules (PPE, visitor policy, restricted areas)
6. High-risk activities list with JHAs (§2)
7. Subcontractor safety requirements
8. Chemical / hazardous material handling (CDPH notification for asbestos/lead in Chicago)
9. Training and orientation
10. Inspections and reporting; daily safety responsibilities (superintendent sign-off)
11. Incident procedure
12. Drug/alcohol and PPE policy references
13. **Stop-work authority** — stated explicitly
14. Signature block: Superintendent | Safety Officer | Project Manager

## 2. JHA / AHA library (pre-built for Mike's scopes)
- Asbestos/lead abatement interface
- Crane picks (RTU ~2,000 lb class, boilers)
- Scissor/aerial lifts
- Hot work
- Electrical shutdown/LOTO and temporary generator
- Roof work and fall protection
- Confined spaces (pump rooms, pits)
- Silica (masonry/concrete)
- Paving and heavy equipment near live apparatus bays
- Working in occupied facilities

Each JHA: task steps → hazards → controls → PPE → competent person → permits required.

## 3. Sub safety prequalification
Score: EMR (<1.0), TRIR/DART vs. BLS industry rates, written program, OSHA 30 for supervisors, citation history, training records. Feeds procurement-subcontractor-mgmt.

## 4. Shutdown / critical lift plan review checklist
- **Lift:** weight certs, rigging, ground conditions, swing radius, crane certs, public exclusion zone.
- **Shutdown:** notifications (2FM, facility, CFD), sequence, temporary power, re-energization verification.

## 5. Monthly safety dashboard
Hours, recordables, TRIR/DART YTD, leading indicators, open corrective actions by sub — one table for <owner>/2FM. pm-operating-system's Month-end pulls it.

## 6. Incident program response
Beyond the field incident report:
- Preserve evidence
- OSHA reporting thresholds: fatality within 8 hours; inpatient hospitalization, amputation, or eye loss within 24 hours
- Insurer notice
- Root cause (5-why)
- Corrective action
- Lessons-learned entry (pm-operating-system)

## Guardrails
- Never dilute a safety directive in a tone rewrite (leadership-stakeholder-mgmt tone pass included).
- Cite OSHA 1926 subparts where used; say "verify" if unsure.
- Stop-work authority is explicit in every plan.
