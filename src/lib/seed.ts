import type { AppData, Comment, Company, Contact, Project, ToolRecord } from './types';
import { addDays, todayISO } from './format';
import { TOOL_MAP, nounLower } from './tools';

/**
 * Demo data: four fictional municipal renovation jobs. Every date is relative
 * to today so the demo always looks current (overdue items stay overdue,
 * the schedule straddles today, etc.).
 */
export function buildSeedData(): AppData {
  const T = todayISO();
  const d = (n: number) => addDays(T, n);
  const ts = (n: number, hour = 10) => {
    const x = new Date(`${d(n)}T00:00:00`);
    x.setHours(hour, 15);
    return x.toISOString();
  };

  /* ---------- companies ---------- */
  const co = (id: string, name: string, type: Company['type'], trade: string, certifications = '', phone = ''): Company => ({
    id,
    name,
    type,
    trade,
    phone: phone || `(312) 555-0${String(100 + Math.abs(hash(id)) % 900).padStart(3, '0')}`,
    email: `office@${name.toLowerCase().replace(/[^a-z]+/g, '').slice(0, 18)}.example`,
    address: 'Chicago, IL',
    certifications,
    notes: '',
  });

  const companies: Company[] = [
    co('co_gc', 'Lakeview Builders Inc.', 'General Contractor', 'General Contractor'),
    co('co_owner', 'City Facilities Department', 'Owner', 'Owner'),
    co('co_arch', 'Studio North Architects', 'Architect', 'Architecture'),
    co('co_mep', 'Lakeshore MEP Engineers', 'Engineer', 'MEP Engineering'),
    co('co_struct', 'Kinzie Structural Group', 'Engineer', 'Structural Engineering'),
    co('co_demo', 'Halsted Demolition & Abatement', 'Subcontractor', 'Demolition / Abatement', 'MBE, DBE'),
    co('co_mech', 'Midwest Mechanical Inc.', 'Subcontractor', 'HVAC', 'MBE'),
    co('co_elec', 'Brightline Electric Co.', 'Subcontractor', 'Electrical', 'WBE'),
    co('co_dry', 'Precision Drywall & Acoustics', 'Subcontractor', 'Drywall / ACT'),
    co('co_plumb', 'Prairie Plumbing Co.', 'Subcontractor', 'Plumbing', 'MBE'),
    co('co_fp', 'Allied Fire Protection', 'Subcontractor', 'Fire Protection'),
    co('co_roof', 'Summit Roofing Systems', 'Subcontractor', 'Roofing', 'WBE'),
    co('co_glass', 'ClearView Glass & Glazing', 'Subcontractor', 'Glazing'),
    co('co_door', 'Metro Door & Hardware', 'Supplier', 'Doors, Frames & Hardware'),
    co('co_paint', 'Fineline Painting', 'Subcontractor', 'Painting', 'WBE'),
    co('co_steel', 'Ironbridge Steel Fabricators', 'Subcontractor', 'Structural / Misc. Steel'),
    co('co_rental', 'North Branch Site Rentals', 'Supplier', 'Dumpsters, fencing & barricades'),
  ];

  /* ---------- projects ---------- */
  const P1 = 'p_library';
  const P2 = 'p_firehouse';
  const P3 = 'p_roof';
  const P4 = 'p_fieldhouse';
  const ALL = [P1, P2, P3, P4];

  const projects: Project[] = [
    {
      id: P1,
      number: '1024',
      name: 'Northside Branch Library Renovation',
      address: '2150 W Foster Ave',
      city: 'Chicago',
      state: 'IL',
      owner: 'City Facilities Department',
      stage: 'Course of Construction',
      contractValue: 3985000,
      startDate: d(-120),
      endDate: d(150),
      description: 'Interior renovation of a two-story branch library: new MEP systems, ADA restrooms, window replacement, finishes, and north parapet repair.',
      projectManagerId: 'ct_pm',
      superintendentId: 'ct_super',
      createdAt: ts(-130),
    },
    {
      id: P2,
      number: '1031',
      name: 'Fire Station 14 Apparatus Bay Upgrade',
      address: '818 W Archer Ave',
      city: 'Chicago',
      state: 'IL',
      owner: 'City Facilities Department',
      stage: 'Course of Construction',
      contractValue: 1940000,
      startDate: d(-45),
      endDate: d(210),
      description: 'Apparatus bay slab replacement, trench drains, exhaust capture system, overhead doors and bunk room refresh in an occupied station.',
      projectManagerId: 'ct_pm',
      superintendentId: 'ct_super2',
      createdAt: ts(-60),
    },
    {
      id: P3,
      number: '1037',
      name: 'Westlake Community Center Roof Replacement',
      address: '4020 W Fullerton Ave',
      city: 'Chicago',
      state: 'IL',
      owner: 'City Facilities Department',
      stage: 'Pre-Construction',
      contractValue: 760000,
      startDate: d(30),
      endDate: d(120),
      description: 'Full tear-off and replacement of 22,000 SF low-slope roof with tapered insulation, new drains and rooftop unit curbs.',
      projectManagerId: 'ct_pm',
      superintendentId: 'ct_super',
      createdAt: ts(-20),
    },
    {
      id: P4,
      number: '1012',
      name: 'Harbor Park Fieldhouse Restrooms',
      address: '1600 E 71st St',
      city: 'Chicago',
      state: 'IL',
      owner: 'City Facilities Department',
      stage: 'Closeout',
      contractValue: 585000,
      startDate: d(-260),
      endDate: d(-10),
      description: 'Gut renovation of public restrooms to full ADA compliance with new plumbing fixtures, finishes and ventilation.',
      projectManagerId: 'ct_pm',
      superintendentId: 'ct_super2',
      createdAt: ts(-280),
    },
  ];

  /* ---------- contacts ---------- */
  const ct = (id: string, companyId: string, name: string, title: string, projectIds: string[]): Contact => ({
    id,
    companyId,
    name,
    title,
    email: `${name.toLowerCase().replace(/[^a-z ]/g, '').split(' ').join('.')}@${companies.find((c) => c.id === companyId)!.email.split('@')[1]}`,
    phone: `(312) 555-0${String(100 + Math.abs(hash(id)) % 900).padStart(3, '0')}`,
    projectIds,
  });

  const contacts: Contact[] = [
    ct('ct_pm', 'co_gc', 'Alex Rivera', 'Project Manager', ALL),
    ct('ct_super', 'co_gc', 'Sam Kowalski', 'Superintendent', [P1, P3]),
    ct('ct_super2', 'co_gc', 'Bill Novak', 'Superintendent', [P2, P4]),
    ct('ct_pe', 'co_gc', 'Jordan Lee', 'Project Engineer', [P1, P2, P3]),
    ct('ct_owner', 'co_owner', 'Chris Okafor', "Owner's Representative", ALL),
    ct('ct_owner2', 'co_owner', 'Renee Walsh', 'Project Director', [P1, P2]),
    ct('ct_arch', 'co_arch', 'Dana Whitfield', 'Project Architect', [P1, P3, P4]),
    ct('ct_arch2', 'co_arch', 'Marcus Bell', 'Construction Administrator', [P1, P2]),
    ct('ct_mep', 'co_mep', 'Priya Nair', 'MEP Engineer of Record', [P1, P2, P4]),
    ct('ct_struct', 'co_struct', 'Ethan Cho', 'Structural Engineer', [P1, P2]),
    ct('ct_demo', 'co_demo', 'DeShawn Miller', 'Project Manager', [P1, P2]),
    ct('ct_mech', 'co_mech', 'Tom Brennan', 'Project Manager', [P1, P2, P4]),
    ct('ct_elec', 'co_elec', 'Maria Santos', 'Project Manager', [P1, P2, P4]),
    ct('ct_dry', 'co_dry', "Kevin O'Neil", 'Foreman', [P1, P4]),
    ct('ct_plumb', 'co_plumb', 'Luis Ortega', 'Project Manager', [P1, P2, P4]),
    ct('ct_fp', 'co_fp', 'Grace Kim', 'Project Manager', [P1, P2]),
    ct('ct_roof', 'co_roof', 'Ray Dunn', 'Estimator / PM', [P3]),
    ct('ct_glass', 'co_glass', 'Nina Petrova', 'Project Manager', [P1]),
    ct('ct_door', 'co_door', 'Omar Haddad', 'Hardware Consultant', [P1, P4]),
    ct('ct_paint', 'co_paint', 'Hannah Price', 'Owner', [P1, P4]),
    ct('ct_steel', 'co_steel', 'Victor Ruiz', 'Project Manager', [P1, P2]),
  ];

  /* ---------- records ---------- */
  const records: Record<string, ToolRecord[]> = {};
  const counters: Record<string, number> = {};
  const add = (tool: string, projectId: string, fields: Record<string, unknown>, opts: { created?: number; by?: string; comments?: Comment[] } = {}) => {
    const def = TOOL_MAP[tool]!;
    const key = `${tool}:${projectId}`;
    counters[key] = (counters[key] ?? 0) + 1;
    const created = ts(opts.created ?? -30);
    const r: ToolRecord = {
      id: `${tool}_${projectId}_${counters[key]}`,
      projectId,
      number: `${def.numberPrefix}${String(counters[key]).padStart(def.numberPad, '0')}`,
      createdAt: created,
      updatedAt: created,
      createdById: opts.by ?? 'ct_pm',
      comments: [{ id: `ev_${tool}_${projectId}_${counters[key]}`, authorId: opts.by ?? 'ct_pm', date: created, text: `Created ${nounLower(def.singular)}`, kind: 'event' }, ...(opts.comments ?? [])],
      attachments: [],
      ...fields,
    };
    (records[tool] ??= []).push(r);
    return r;
  };
  const tag = (r: ToolRecord) => `@@${r.id}@@`;
  let cid = 0;
  const cm = (authorId: string, daysAgo: number, text: string, kind: Comment['kind'] = 'comment'): Comment => ({ id: `cm${++cid}`, authorId, date: ts(-daysAgo, 9 + (cid % 7)), text, kind });

  /* RFIs — library */
  const rfi = (p: string, f: Record<string, unknown>, created: number, comments: Comment[] = []) =>
    add('rfis', p, { priority: 'Normal', rfiManagerId: 'ct_pm', receivedFromId: 'ct_super', costImpact: 'TBD', scheduleImpact: 'TBD', dateInitiated: d(created), ...f }, { created, comments });

  rfi(P1, { subject: 'Confirm demolition limits at existing circulation desk', question: 'Drawing D-101 shows the circulation desk to remain, but A-101 shows new millwork in the same location. Please confirm the existing desk is to be removed.', status: 'Closed', assigneeId: 'ct_arch', dueDate: d(-98), dateClosed: d(-100), specSection: '02 41 19', drawingRef: 'D-101 / A-101', costImpact: 'No', scheduleImpact: 'No' }, -105, [
    cm('ct_arch', 100, 'Existing desk is to be removed in its entirety. A-101 governs. Salvage the brass book-return slot to the owner.', 'official'),
  ]);
  rfi(P1, { subject: 'Floor finish transition at children’s area', question: 'Finish plan calls for LVT to meet carpet tile at the children’s area with no transition specified. Please provide the transition detail.', status: 'Answered', assigneeId: 'ct_arch', dueDate: d(-12), specSection: '09 65 19', drawingRef: 'A-601', location: 'Level 1 – Children’s area', costImpact: 'No', scheduleImpact: 'No' }, -21, [
    cm('ct_arch', 13, 'Provide flush aluminum transition strip, Schluter RENO-T or equal, satin anodized. See SK-04 attached to the response.', 'official'),
    cm('ct_pm', 12, 'Received. Forwarding to Precision Drywall and the flooring installer.'),
  ]);
  const rfiParapet = rfi(P1, { subject: 'Deteriorated masonry at north parapet', question: 'After removing the coping at the north parapet, the top four courses of brick are loose and the backup CMU is cracked along approximately 55 LF. Please provide a repair detail.', suggestedAnswer: 'Remove and rebuild top four courses with matching brick, new through-wall flashing and stainless anchors at 16" o.c.', status: 'Answered', assigneeId: 'ct_struct', dueDate: d(-6), specSection: '04 01 20', drawingRef: 'A-201, S-501', location: 'Roof – north parapet', priority: 'High', costImpact: 'Yes', costImpactAmount: 18500, scheduleImpact: 'Yes', scheduleImpactDays: 4 }, -16, [
    cm('ct_struct', 8, 'Rebuild as proposed. Add #4 vertical reinforcing grouted at 32" o.c. in the CMU backup. Detail SSK-2 attached.', 'official'),
    cm('ct_pm', 7, 'Pricing to follow under a PCO.'),
  ]);
  const rfiDuct = rfi(P1, { subject: 'Existing beam conflicts with new supply duct at grid C/4', question: 'Field verification shows the existing W12 beam at grid C/4 is 7" lower than shown on S-101. The 24x14 supply main on M-201 cannot pass below the beam and maintain the 9\'-0" ceiling. Please advise.', suggestedAnswer: 'Split main into two 18x10 ducts passing either side of the column, or lower ceiling locally to 8\'-6".', status: 'Open', assigneeId: 'ct_mep', dueDate: d(-3), specSection: '23 31 13', drawingRef: 'M-201, S-101', location: 'Level 2 – grid C/4', priority: 'High', costImpact: 'Yes', costImpactAmount: 9200, scheduleImpact: 'Yes', scheduleImpactDays: 3 }, -9, [
    cm('ct_mech', 8, 'Holding fabrication of this run until direction is received.'),
    cm('ct_pm', 2, 'Priya – following up. This is now holding the Level 2 ceiling grid. Can we get direction by Thursday?'),
  ]);
  rfi(P1, { subject: 'Ceiling height conflict in meeting room 112', question: 'RCP shows 9\'-6" ACT in room 112 but the new VAV box and sprinkler main leave 8\'-10" clear. Can the ceiling drop to 8\'-8"?', status: 'Open', assigneeId: 'ct_arch', dueDate: d(2), specSection: '09 51 13', drawingRef: 'A-401', location: 'Room 112', costImpact: 'No', scheduleImpact: 'TBD' }, -5);
  rfi(P1, { subject: 'Roof drain sizing at new roof area', question: 'P-301 shows 3" roof drains at the new roof area but calculations in the spec appendix indicate 4". Please confirm size.', status: 'Open', assigneeId: 'ct_mep', dueDate: d(-1), specSection: '22 14 26', drawingRef: 'P-301', location: 'Roof', costImpact: 'TBD', scheduleImpact: 'No' }, -8);
  rfi(P1, { subject: 'ADA clearance at service desk', question: 'The accessible portion of the service desk shown on A-501 detail 6 provides 27" knee clearance; 2010 ADA requires 27" minimum at 8" depth and 9" toe clearance. Please confirm the millwork shop drawings may be adjusted to provide 30" for margin.', status: 'Open', assigneeId: 'ct_arch', dueDate: d(6), specSection: '06 41 16', drawingRef: 'A-501', location: 'Level 1 – service desk', costImpact: 'No', scheduleImpact: 'No' }, -2);
  rfi(P1, { subject: 'Fire alarm device spacing in stack area', question: 'Draft – verifying whether the new 7\'-6" shelving requires additional smoke detection per NFPA 72 17.7.3.2.', status: 'Draft', assigneeId: 'ct_mep', dueDate: d(9), specSection: '28 31 00', drawingRef: 'FA-101', location: 'Level 1 – stacks' }, -1);
  rfi(P1, { subject: 'Substitution request: LVT product', question: 'Specified LVT has a 14-week lead time. Request approval to substitute an equal product with a 4-week lead time. Product data attached.', status: 'Closed', assigneeId: 'ct_arch', dueDate: d(-60), dateClosed: d(-58), specSection: '09 65 19', costImpact: 'No', scheduleImpact: 'No' }, -70, [
    cm('ct_arch', 59, 'Substitution accepted. Color selection to match original basis of design.', 'official'),
  ]);
  rfi(P1, { subject: 'Electrical panel LP-2 location', question: 'LP-2 is shown on a wall scheduled for demolition in D-102. Please confirm the new location.', status: 'Closed', assigneeId: 'ct_mep', dueDate: d(-80), dateClosed: d(-82), specSection: '26 24 16', drawingRef: 'E-201', costImpact: 'No', scheduleImpact: 'No' }, -88, [
    cm('ct_mep', 83, 'Relocate LP-2 to the north wall of electrical room 108. Revised E-201 to follow in Bulletin 2.', 'official'),
  ]);

  /* RFIs — firehouse */
  rfi(P2, { subject: 'Trench drain grate load rating', question: 'Specified grate is Load Class C. Apparatus weights exceed 60,000 lb. Please confirm Class E is acceptable.', status: 'Open', assigneeId: 'ct_mep', dueDate: d(3), specSection: '33 46 00', drawingRef: 'P-102', location: 'Apparatus bay', costImpact: 'Yes', costImpactAmount: 6400, scheduleImpact: 'No', receivedFromId: 'ct_super2' }, -4);
  rfi(P2, { subject: 'Existing slab thickness differs from survey', question: 'Cores show 10" slab in bay 2 vs. 8" shown. Confirm saw-cut and removal approach and haul quantity.', status: 'Answered', assigneeId: 'ct_struct', dueDate: d(-5), specSection: '03 30 00', drawingRef: 'S-101', location: 'Bay 2', costImpact: 'Yes', costImpactAmount: 11800, scheduleImpact: 'Yes', scheduleImpactDays: 2, receivedFromId: 'ct_super2' }, -14, [
    cm('ct_struct', 6, 'Proceed with full-depth removal. Additional haul is a change; submit pricing.', 'official'),
  ]);
  const rfiExhaust = rfi(P2, { subject: 'Exhaust capture rail mounting at existing joists', question: 'Bar joists in bay 1 are spaced 6\'-0" o.c.; the exhaust rail manufacturer requires 4\'-0" max support. Provide supplemental framing detail.', status: 'Open', assigneeId: 'ct_struct', dueDate: d(-2), specSection: '23 35 00', drawingRef: 'M-101', location: 'Bay 1', costImpact: 'TBD', scheduleImpact: 'TBD', receivedFromId: 'ct_super2' }, -7);

  /* RFIs — roof (pre-con) */
  rfi(P3, { subject: 'Existing roof deck condition unknown', question: 'No test cuts were provided. Please confirm unit price for deck replacement will be used if deteriorated deck is found.', status: 'Open', assigneeId: 'ct_arch', dueDate: d(5), specSection: '07 01 50', drawingRef: 'A-101', costImpact: 'TBD', scheduleImpact: 'TBD' }, -3);
  rfi(P3, { subject: 'RTU curb heights', question: 'Tapered insulation increases roof thickness up to 6" at the high points. Confirm existing RTU curbs are to be raised.', status: 'Draft', assigneeId: 'ct_arch', dueDate: d(8), specSection: '07 72 00', drawingRef: 'M-101' }, -1);

  /* RFIs — fieldhouse (closeout) */
  rfi(P4, { subject: 'Partition color selection', question: 'Please provide toilet partition color selection.', status: 'Closed', assigneeId: 'ct_arch', dueDate: d(-150), dateClosed: d(-152), specSection: '10 21 13', costImpact: 'No', scheduleImpact: 'No' }, -160, [cm('ct_arch', 152, 'Color: Slate Gray, per finish legend rev. 1.', 'official')]);
  rfi(P4, { subject: 'Floor drain location at shower', question: 'Shower floor drain conflicts with existing footing. Can drain shift 8" east?', status: 'Closed', assigneeId: 'ct_mep', dueDate: d(-120), dateClosed: d(-121), specSection: '22 13 19', costImpact: 'No', scheduleImpact: 'No' }, -125, [cm('ct_mep', 121, 'Yes, shift 8" east. Maintain slope to drain.', 'official')]);

  /* Submittals */
  const sub = (p: string, f: Record<string, unknown>, created: number) =>
    add('submittals', p, { revision: 0, submittalManagerId: 'ct_pe', approverId: 'ct_arch', ...f }, { created, by: 'ct_pe' });

  sub(P1, { specSection: '08 11 13', title: 'Hollow metal doors and frames', type: 'Shop Drawings', status: 'Approved as Noted', responsibleCompanyId: 'co_door', receivedDate: d(-40), submitDate: d(-38), dueDate: d(-24), returnedDate: d(-26), requiredOnSite: d(28), leadTimeDays: 42 }, -42);
  sub(P1, { specSection: '08 71 00', title: 'Door hardware schedule', type: 'Shop Drawings', status: 'Under Review', responsibleCompanyId: 'co_door', receivedDate: d(-18), submitDate: d(-16), dueDate: d(-2), requiredOnSite: d(48), leadTimeDays: 56 }, -19);
  sub(P1, { specSection: '09 65 19', title: 'Luxury vinyl tile – product data and samples', type: 'Samples', status: 'Approved', responsibleCompanyId: 'co_dry', approverId: 'ct_arch', receivedDate: d(-55), submitDate: d(-54), dueDate: d(-40), returnedDate: d(-44), requiredOnSite: d(55), leadTimeDays: 28 }, -56);
  sub(P1, { specSection: '23 31 13', title: 'Metal ductwork – Level 2 shop drawings', type: 'Shop Drawings', revision: 1, status: 'Revise & Resubmit', responsibleCompanyId: 'co_mech', approverId: 'ct_mep', receivedDate: d(-20), submitDate: d(-19), dueDate: d(-5), returnedDate: d(-6), requiredOnSite: d(14), leadTimeDays: 10 }, -21);
  sub(P1, { specSection: '23 81 26', title: 'Split-system air conditioners', type: 'Product Data', status: 'Under Review', responsibleCompanyId: 'co_mech', approverId: 'ct_mep', receivedDate: d(-6), submitDate: d(-5), dueDate: d(5), requiredOnSite: d(60), leadTimeDays: 49 }, -7);
  sub(P1, { specSection: '26 24 16', title: 'Panelboards', type: 'Product Data', status: 'Approved', responsibleCompanyId: 'co_elec', approverId: 'ct_mep', receivedDate: d(-70), submitDate: d(-69), dueDate: d(-55), returnedDate: d(-57), requiredOnSite: d(-10), leadTimeDays: 42 }, -71);
  sub(P1, { specSection: '26 51 00', title: 'Interior lighting fixtures', type: 'Product Data', status: 'Pending from Sub', responsibleCompanyId: 'co_elec', approverId: 'ct_mep', dueDate: d(4), requiredOnSite: d(35), leadTimeDays: 42 }, -10);
  sub(P1, { specSection: '09 51 13', title: 'Acoustical ceiling panels and grid', type: 'Product Data', status: 'Under Review', responsibleCompanyId: 'co_dry', receivedDate: d(-9), submitDate: d(-8), dueDate: d(3), requiredOnSite: d(18), leadTimeDays: 21 }, -10);
  sub(P1, { specSection: '28 31 00', title: 'Fire alarm system – shop drawings and battery calcs', type: 'Shop Drawings', status: 'Pending from Sub', responsibleCompanyId: 'co_elec', approverId: 'ct_mep', dueDate: d(12), requiredOnSite: d(70), leadTimeDays: 21 }, -12);
  sub(P1, { specSection: '08 80 00', title: 'Glazing and storefront', type: 'Shop Drawings', status: 'Approved', responsibleCompanyId: 'co_glass', receivedDate: d(-80), submitDate: d(-79), dueDate: d(-65), returnedDate: d(-66), requiredOnSite: d(-6), leadTimeDays: 56 }, -81);
  sub(P1, { specSection: '07 92 00', title: 'Joint sealants', type: 'Product Data', status: 'Draft', responsibleCompanyId: 'co_glass', requiredOnSite: d(40), leadTimeDays: 7 }, -2);
  sub(P1, { specSection: '22 42 00', title: 'Plumbing fixtures', type: 'Product Data', status: 'Approved as Noted', responsibleCompanyId: 'co_plumb', approverId: 'ct_mep', receivedDate: d(-35), submitDate: d(-34), dueDate: d(-20), returnedDate: d(-22), requiredOnSite: d(45), leadTimeDays: 35 }, -36);
  sub(P2, { specSection: '08 36 13', title: 'Sectional overhead doors', type: 'Shop Drawings', status: 'Under Review', responsibleCompanyId: 'co_door', approverId: 'ct_arch2', receivedDate: d(-10), submitDate: d(-9), dueDate: d(4), requiredOnSite: d(70), leadTimeDays: 63 }, -11);
  sub(P2, { specSection: '23 35 00', title: 'Vehicle exhaust capture system', type: 'Product Data', status: 'Pending from Sub', responsibleCompanyId: 'co_mech', approverId: 'ct_mep', dueDate: d(-1), requiredOnSite: d(50), leadTimeDays: 56 }, -15);
  sub(P2, { specSection: '03 30 00', title: 'Concrete mix design – apparatus slab', type: 'Calculations', status: 'Approved', responsibleCompanyId: 'co_demo', approverId: 'ct_struct', receivedDate: d(-25), submitDate: d(-24), dueDate: d(-14), returnedDate: d(-17), requiredOnSite: d(12), leadTimeDays: 3 }, -26);
  sub(P3, { specSection: '07 54 23', title: 'TPO membrane roofing system', type: 'Product Data', status: 'Pending from Sub', responsibleCompanyId: 'co_roof', dueDate: d(14), requiredOnSite: d(35), leadTimeDays: 21 }, -4);
  sub(P3, { specSection: '07 22 00', title: 'Tapered insulation layout', type: 'Shop Drawings', status: 'Draft', responsibleCompanyId: 'co_roof', requiredOnSite: d(35), leadTimeDays: 14 }, -2);
  sub(P4, { specSection: '22 42 00', title: 'Plumbing fixtures and carriers', type: 'Product Data', status: 'Approved', responsibleCompanyId: 'co_plumb', approverId: 'ct_mep', receivedDate: d(-220), submitDate: d(-219), dueDate: d(-205), returnedDate: d(-207), leadTimeDays: 35 }, -222);
  sub(P4, { specSection: '01 78 23', title: 'Operation & maintenance manuals', type: 'O&M Manual', status: 'Under Review', responsibleCompanyId: 'co_plumb', approverId: 'ct_arch', receivedDate: d(-8), submitDate: d(-7), dueDate: d(-1) }, -9);
  sub(P4, { specSection: '01 78 36', title: 'Warranties – all trades', type: 'Warranty', status: 'Pending from Sub', responsibleCompanyId: 'co_mech', approverId: 'ct_arch', dueDate: d(7) }, -9);

  /* Commitments */
  const sc = (p: string, f: Record<string, unknown>, created: number) =>
    add('commitments', p, { contractType: 'Subcontract', retainagePct: 10, ...f }, { created });

  sc(P1, { title: 'Selective demolition and abatement', companyId: 'co_demo', costCode: '2050-01 Demolition', status: 'Complete', originalValue: 186000, billedToDate: 186000, executedDate: d(-125), startDate: d(-110), completionDate: d(-75), scopeOfWork: 'Selective interior demolition per D-series drawings, ACM floor tile and mastic abatement, haul and disposal.', inclusions: 'Air monitoring, permits, dumpsters', exclusions: 'Unforeseen ACM beyond survey quantities' }, -126);
  const scMech = sc(P1, { title: 'HVAC – furnish and install', companyId: 'co_mech', costCode: '15500-01 HVAC', status: 'Executed', originalValue: 742000, billedToDate: 296800, executedDate: d(-118), startDate: d(-70), completionDate: d(80), scopeOfWork: 'Complete HVAC per M-series including split systems, VAV boxes, ductwork, controls, testing and balancing.', inclusions: 'TAB, controls, startup, 1-year warranty', exclusions: 'Structural supports beyond Unistrut, roofing patch' }, -119);
  const scElec = sc(P1, { title: 'Electrical and fire alarm', companyId: 'co_elec', costCode: '16000-01 Electrical', status: 'Executed', originalValue: 618500, billedToDate: 247400, executedDate: d(-117), startDate: d(-70), completionDate: d(100), scopeOfWork: 'Complete electrical per E-series and fire alarm per FA-series.', inclusions: 'Temporary power, fire alarm programming, testing', exclusions: 'ComEd fees' }, -118);
  sc(P1, { title: 'Framing, drywall and acoustical ceilings', companyId: 'co_dry', costCode: '9250-01 Drywall / Taping', status: 'Executed', originalValue: 412000, billedToDate: 98000, executedDate: d(-100), startDate: d(-45), completionDate: d(70), scopeOfWork: 'Metal stud framing, gypsum board, ACT and grid, and LVT flooring.' }, -101);
  sc(P1, { title: 'Plumbing', companyId: 'co_plumb', costCode: '15400-01 Plumbing', status: 'Executed', originalValue: 298000, billedToDate: 134100, executedDate: d(-116), startDate: d(-70), completionDate: d(90) }, -117);
  sc(P1, { title: 'Fire sprinkler modifications', companyId: 'co_fp', costCode: '15300-01 Sprinkler', status: 'Executed', originalValue: 96500, billedToDate: 28950, executedDate: d(-90), startDate: d(-40), completionDate: d(60) }, -91);
  sc(P1, { title: 'Glazing and storefront replacement', companyId: 'co_glass', costCode: '8800-01 Glazing', status: 'Executed', originalValue: 131200, billedToDate: 52480, executedDate: d(-95), startDate: d(-5), completionDate: d(25) }, -96);
  sc(P1, { title: 'Doors, frames and hardware – PO', companyId: 'co_door', contractType: 'Purchase Order', costCode: '810-02 Metal Doors & Frames', status: 'Out for Signature', originalValue: 88400, billedToDate: 0, retainagePct: 0 }, -6);
  sc(P1, { title: 'Painting and wall coverings', companyId: 'co_paint', costCode: '9900-01 Paint & Wallcover', status: 'Draft', originalValue: 74800, billedToDate: 0 }, -3);
  // Bought without a budget line, so the Budget page has an unbudgeted cost code to show.
  sc(P1, { title: 'Sidewalk canopy and barricade rental – PO', companyId: 'co_rental', contractType: 'Purchase Order', costCode: '153-05 Barricades', status: 'Executed', originalValue: 6800, billedToDate: 3400, retainagePct: 0, executedDate: d(-112), startDate: d(-110), completionDate: d(20), scopeOfWork: 'Sidewalk canopy, jersey barricades and pedestrian signage at the Foster Ave entrance for the duration of exterior work.' }, -113);
  sc(P2, { title: 'Slab demolition and concrete', companyId: 'co_demo', costCode: '3300-01 Concrete / Cast-in-Place', status: 'Executed', originalValue: 312000, billedToDate: 93600, executedDate: d(-50), startDate: d(-30), completionDate: d(40) }, -52);
  sc(P2, { title: 'Exhaust capture system and HVAC', companyId: 'co_mech', costCode: '15500-01 HVAC', status: 'Executed', originalValue: 268000, billedToDate: 26800, executedDate: d(-48), startDate: d(20), completionDate: d(120) }, -49);
  sc(P2, { title: 'Electrical', companyId: 'co_elec', costCode: '16000-01 Electrical', status: 'Out for Signature', originalValue: 174500, billedToDate: 0 }, -10);
  sc(P4, { title: 'Plumbing', companyId: 'co_plumb', costCode: '15400-01 Plumbing', status: 'Complete', originalValue: 168000, billedToDate: 168000, executedDate: d(-255), startDate: d(-230), completionDate: d(-30) }, -256);
  sc(P4, { title: 'Ventilation', companyId: 'co_mech', costCode: '15500-01 HVAC', status: 'Executed', originalValue: 62400, billedToDate: 59280, executedDate: d(-250), startDate: d(-200), completionDate: d(-20) }, -251);

  /* Change orders */
  const pco = (p: string, f: Record<string, unknown>, created: number) =>
    add('changeOrders', p, { contract: 'Prime Contract', markupPct: 10, scheduleImpactDays: 0, ...f }, { created });

  const pcoParapet = pco(P1, { title: 'Rebuild deteriorated north parapet masonry', reason: 'Unforeseen Condition', status: 'Submitted', rfiId: rfiParapet.id, dateSubmitted: d(-5), dueDate: d(5), scheduleImpactDays: 4, description: `Remove and rebuild top four courses of brick and reinforce CMU backup per ${tag(rfiParapet)} response and SSK-2.`, lineItems: [
    { costCode: '4200-01 Masonry', description: 'Rebuild brick and CMU backup, grouted #4 verticals', qty: 220, unit: 'SF', unitCost: 62 },
    { costCode: '2050-01 Demolition', description: 'Remove loose masonry and debris', qty: 1, unit: 'LS', unitCost: 2800 },
    { costCode: '103-05 General Conditions', description: 'Additional scaffold rental, 3 weeks', qty: 3, unit: 'WK', unitCost: 650 },
  ] }, -6);
  pco(P1, { title: 'Owner-requested data drops in study rooms', reason: 'Owner Request', status: 'Approved', dateSubmitted: d(-40), dateApproved: d(-28), description: 'Add two data drops per study room (12 rooms) per owner email.', lineItems: [
    { costCode: '16000-01 Electrical', description: 'Cat6 data drop, box, ring and pull string', qty: 24, unit: 'EA', unitCost: 385 },
  ] }, -42);
  pco(P1, { title: 'Reroute supply duct around beam at grid C/4', reason: 'Design Error / Omission', status: 'Pending Pricing', rfiId: rfiDuct.id, dueDate: d(10), scheduleImpactDays: 3, description: `Pending ${tag(rfiDuct)} response. Placeholder for duct reroute and possible ceiling revisions.`, lineItems: [
    { costCode: '15500-01 HVAC', description: 'Reroute 24x14 main as two 18x10 ducts (ROM)', qty: 1, unit: 'LS', unitCost: 8400 },
  ] }, -8);
  pco(P1, { title: 'Upgrade LVT to owner-selected product', reason: 'Owner Request', status: 'Approved', dateSubmitted: d(-62), dateApproved: d(-50), description: 'Owner selected a premium LVT collection.', lineItems: [
    { costCode: '9650-01 Resilient Flooring', description: 'Material upgrade', qty: 4200, unit: 'SF', unitCost: 1.85 },
  ] }, -64);
  pco(P1, { title: 'Credit: delete exterior bike rack', reason: 'Value Engineering', status: 'Approved', dateSubmitted: d(-75), dateApproved: d(-66), description: 'Owner to furnish bike racks under separate contract.', lineItems: [
    { costCode: '103-05 General Conditions', description: 'Delete bike rack and footings', qty: -1, unit: 'LS', unitCost: 6400 },
  ] }, -76);
  pco(P1, { title: 'Brightline – study room data drops', contract: 'Commitment', commitmentId: scElec.id, reason: 'Owner Request', status: 'Approved', markupPct: 0, dateSubmitted: d(-38), dateApproved: d(-27), lineItems: [
    { costCode: '16000-01 Electrical', description: 'Data drops per owner request', qty: 24, unit: 'EA', unitCost: 320 },
  ] }, -39);
  pco(P1, { title: 'Midwest Mechanical – duct reroute at C/4', contract: 'Commitment', commitmentId: scMech.id, reason: 'Design Error / Omission', status: 'Pending Pricing', markupPct: 0, rfiId: rfiDuct.id, dueDate: d(7), lineItems: [
    { costCode: '15500-01 HVAC', description: 'ROM pending RFI response', qty: 1, unit: 'LS', unitCost: 7600 },
  ] }, -7);
  pco(P2, { title: 'Additional slab removal – 10" slab in bay 2', reason: 'Unforeseen Condition', status: 'Submitted', dateSubmitted: d(-3), dueDate: d(11), scheduleImpactDays: 2, lineItems: [
    { costCode: '3300-01 Concrete / Cast-in-Place', description: 'Additional saw-cut, breakout and haul (2" over 1,850 SF)', qty: 11.4, unit: 'CY', unitCost: 840 },
  ] }, -4);
  pco(P4, { title: 'Additional ADA grab bars at family restroom', reason: 'Code Requirement', status: 'Approved', dateSubmitted: d(-120), dateApproved: d(-110), lineItems: [
    { costCode: '1080-02 Toilet Accessories', description: 'Grab bars with blocking', qty: 4, unit: 'EA', unitCost: 410 },
  ] }, -122);

  /*
    Budget — laid out like the company budget sheet: subcontractors, general conditions, then
    projected profit, adding up to the contract amount. Cost codes are the company's own
    ("CODE-DIST Description") and match the commitments and change-order lines above, so
    everything rolls up on the Budget page. Subs bill through their commitments; general
    conditions costs are logged as invoices on the budget line.
  */
  type Inv = [daysAgo: number, invoiceNo: string, amount: number, note?: string];
  interface Line {
    code: string;
    amount: number;
    co?: string;
    /** A typed % complete; left out, the page works it out from what has been invoiced. */
    pct?: number;
    inv?: Inv[];
    notes?: string;
  }
  const budget = (p: string, lines: Line[]) =>
    lines.forEach((l) =>
      add(
        'budget',
        p,
        {
          costCode: l.code,
          companyId: l.co ?? '',
          originalBudget: l.amount,
          percentComplete: l.pct ?? '',
          invoices: (l.inv ?? []).map(([ago, invoiceNo, amount, note = '']) => ({ date: d(-ago), invoiceNo, amount, note })),
          notes: l.notes ?? '',
        },
        { created: -120 },
      ),
    );

  budget(P1, [
    { code: '2050-01 Demolition', amount: 195000, co: 'co_demo' },
    { code: '4200-01 Masonry', amount: 64000 },
    { code: '8800-01 Glazing', amount: 138000, co: 'co_glass' },
    { code: '9250-01 Drywall / Taping', amount: 428000, co: 'co_dry', pct: 30, notes: 'Level 1 board is hung and taped. Billing is running behind the work in place, so the % is typed.' },
    { code: '9650-01 Resilient Flooring', amount: 118000 },
    { code: '9900-01 Paint & Wallcover', amount: 82000, co: 'co_paint' },
    { code: '10500-01 Millwork', amount: 156000 },
    { code: '15300-01 Sprinkler', amount: 102000, co: 'co_fp' },
    { code: '15400-01 Plumbing', amount: 305000, co: 'co_plumb' },
    { code: '15500-01 HVAC', amount: 760000, co: 'co_mech' },
    { code: '16000-01 Electrical', amount: 640000, co: 'co_elec' },
    { code: '60-05 Bonds', amount: 38000, inv: [[118, 'SB-20417', 37850, 'Performance and payment bond premium']], pct: 100 },
    {
      code: '103-05 General Conditions',
      amount: 124000,
      inv: [
        [92, '1024-GC-01', 11840, 'Trailer, toilets and floor protection, month 1'],
        [61, '1024-GC-02', 12460, 'Month 2'],
        [31, '1024-GC-03', 12110, 'Month 3'],
        [4, '1024-GC-04', 13275, 'Month 4, with winter enclosure at the north entrance'],
      ],
    },
    { code: '106-05 Permits', amount: 28000, inv: [[124, 'BP-100482177', 26450, 'Building permit fee']], pct: 100 },
    {
      code: '151-05 Temporary Utilities',
      amount: 36000,
      inv: [
        [88, 'TU-0931', 2310, 'Temporary power, month 1'],
        [58, 'TU-1004', 2480, 'Temporary power, month 2'],
        [28, 'TU-1102', 3145, 'Temporary power and heat, month 3'],
      ],
    },
    {
      code: '156-02 Dumpsters',
      amount: 14000,
      co: 'co_rental',
      inv: [
        [108, 'D-48811', 1950, '30 yd pull, demolition'],
        [101, 'D-48902', 1950, '30 yd pull, demolition'],
        [94, 'D-49015', 1950, '30 yd pull, demolition'],
        [80, 'D-49377', 1950, '30 yd pull'],
        [52, 'D-50160', 1975, '20 yd pull'],
        [33, 'D-50644', 1975, '20 yd pull'],
        [17, 'D-51002', 1975, '20 yd pull, drywall scrap'],
        [5, 'D-51290', 1975, '20 yd pull, drywall scrap'],
      ],
      notes: 'More pulls than estimated during demolition. Recover from the demolition sub or carry in contingency.',
    },
    { code: '171-05 Final Cleaning', amount: 18000 },
    {
      code: '300-10 Carpentry',
      amount: 48000,
      inv: [
        [60, 'PR-1024-02', 9840, 'Own crew: blocking and temporary partitions'],
        [30, 'PR-1024-03', 7260, 'Own crew: door frames and backing'],
      ],
    },
    {
      code: '500-05 Superintendent',
      amount: 168000,
      pct: 45,
      inv: [
        [90, 'PR-1024-01', 18650, 'Month 1'],
        [60, 'PR-1024-02', 18650, 'Month 2'],
        [30, 'PR-1024-03', 18650, 'Month 3'],
        [2, 'PR-1024-04', 18650, 'Month 4'],
      ],
    },
    {
      code: '550-05 PM',
      amount: 112000,
      inv: [
        [90, 'PR-1024-01', 11200, 'Month 1'],
        [60, 'PR-1024-02', 11200, 'Month 2'],
        [30, 'PR-1024-03', 11200, 'Month 3'],
        [2, 'PR-1024-04', 11200, 'Month 4'],
      ],
    },
    { code: '810-02 Metal Doors & Frames', amount: 92000, co: 'co_door' },
    { code: '95000-05 Projected Profit', amount: 319000, notes: 'Projected profit 8.0% of the contract amount.' },
  ]);
  budget(P2, [
    { code: '2050-01 Demolition', amount: 42000 },
    { code: '3300-01 Concrete / Cast-in-Place', amount: 336000, co: 'co_demo', inv: [[21, 'RM-77140', 4860, 'Ready-mix for the bay 1 infill, bought direct']] },
    { code: '5120-01 Structural Steel', amount: 96000, co: 'co_steel' },
    { code: '8300-01 Overhead Doors', amount: 248000, co: 'co_door' },
    { code: '9250-01 Drywall / Taping', amount: 64000 },
    { code: '9650-01 Resilient Flooring', amount: 38000 },
    { code: '9900-01 Paint & Wallcover', amount: 36000 },
    { code: '15400-01 Plumbing', amount: 148000, co: 'co_plumb', inv: [[12, 'PP-2291', 21400, 'Trench drain bodies and underslab piping, progress billing 1']] },
    { code: '15500-01 HVAC', amount: 290000, co: 'co_mech' },
    { code: '16000-01 Electrical', amount: 182000, co: 'co_elec' },
    { code: '60-05 Bonds', amount: 19000, inv: [[44, 'SB-20588', 18940, 'Performance and payment bond premium']], pct: 100 },
    {
      code: '103-05 General Conditions',
      amount: 88000,
      inv: [
        [30, '1031-GC-01', 9620, 'Month 1'],
        [3, '1031-GC-02', 8870, 'Month 2'],
      ],
    },
    { code: '106-05 Permits', amount: 14000, inv: [[47, 'BP-100497302', 12180, 'Building permit fee']], pct: 100 },
    {
      code: '156-02 Dumpsters',
      amount: 12000,
      co: 'co_rental',
      inv: [
        [26, 'D-50811', 2150, 'Concrete pull, bay 1'],
        [19, 'D-50930', 2150, 'Concrete pull, bay 1'],
        [9, 'D-51188', 2150, 'Concrete pull, bay 2'],
      ],
    },
    {
      code: '500-05 Superintendent',
      amount: 142000,
      inv: [
        [30, 'PR-1031-01', 17100, 'Month 1'],
        [2, 'PR-1031-02', 17100, 'Month 2'],
      ],
    },
    {
      code: '550-05 PM',
      amount: 74000,
      inv: [
        [30, 'PR-1031-01', 8900, 'Month 1'],
        [2, 'PR-1031-02', 8900, 'Month 2'],
      ],
    },
    { code: '95000-05 Projected Profit', amount: 111000, notes: 'Projected profit 5.7% of the contract amount.' },
  ]);
  budget(P3, [
    { code: '7200-01 Insulation & Fireproofing', amount: 68000, co: 'co_roof' },
    { code: '7500-01 Roofing', amount: 512000, co: 'co_roof' },
    { code: '15500-01 HVAC', amount: 24000, co: 'co_mech' },
    { code: '60-05 Bonds', amount: 7600, inv: [[12, 'SB-20701', 7600, 'Performance and payment bond premium']] },
    { code: '103-05 General Conditions', amount: 22000 },
    { code: '106-05 Permits', amount: 6500 },
    { code: '156-02 Dumpsters', amount: 9000, co: 'co_rental' },
    { code: '500-05 Superintendent', amount: 36000 },
    { code: '550-05 PM', amount: 18000, inv: [[6, 'PR-1037-01', 2700, 'Pre-construction: submittals and buyout']] },
    { code: '95000-05 Projected Profit', amount: 56900, notes: 'Projected profit 7.5% of the contract amount.' },
  ]);
  budget(P4, [
    {
      code: '9250-01 Drywall / Taping',
      amount: 41000,
      co: 'co_dry',
      inv: [
        [190, 'PD-3381', 22500, 'Framing and board'],
        [120, 'PD-3470', 17300, 'Taping and ceilings'],
      ],
    },
    {
      code: '9300-01 Tile / Ceramic / Quarry / Marble',
      amount: 88000,
      pct: 100,
      inv: [
        [150, 'T-1187', 44000, 'Floor tile'],
        [95, 'T-1240', 42400, 'Wall tile, final billing'],
      ],
      notes: 'Complete. Came in under budget.',
    },
    { code: '9900-01 Paint & Wallcover', amount: 18500, co: 'co_paint', inv: [[70, 'FP-0912', 17900, 'Painting complete']] },
    { code: '15400-01 Plumbing', amount: 172000, co: 'co_plumb' },
    { code: '15500-01 HVAC', amount: 64000, co: 'co_mech' },
    {
      code: '16000-01 Electrical',
      amount: 38000,
      co: 'co_elec',
      inv: [
        [160, 'BE-7719', 19000, 'Rough-in'],
        [60, 'BE-7986', 17450, 'Devices, fixtures and final'],
      ],
    },
    {
      code: '103-05 General Conditions',
      amount: 24000,
      inv: [
        [200, '1012-GC-01', 7900, 'Months 1 to 3'],
        [110, '1012-GC-02', 8200, 'Months 4 to 6'],
        [25, '1012-GC-03', 6950, 'Months 7 to 9'],
      ],
    },
    { code: '171-05 Final Cleaning', amount: 4500, inv: [[18, 'CL-2206', 4850, 'Final clean, two visits']] },
    {
      code: '500-05 Superintendent',
      amount: 46000,
      pct: 95,
      inv: [
        [200, 'PR-1012-01', 15300, 'Months 1 to 3'],
        [110, 'PR-1012-02', 15300, 'Months 4 to 6'],
        [25, 'PR-1012-03', 13800, 'Months 7 to 9'],
      ],
    },
    {
      code: '550-05 PM',
      amount: 21000,
      inv: [
        [200, 'PR-1012-01', 7000, 'Months 1 to 3'],
        [110, 'PR-1012-02', 7000, 'Months 4 to 6'],
        [25, 'PR-1012-03', 6300, 'Months 7 to 9'],
      ],
    },
    { code: '1080-02 Toilet Accessories', amount: 34000, co: 'co_door', inv: [[85, 'MD-5521', 35150, 'Accessories and grab bars, with the added family restroom bars']] },
    { code: '95000-05 Projected Profit', amount: 34000, notes: 'Projected profit 5.8% of the contract amount.' },
  ]);

  /* Schedule */
  const act = (p: string, name: string, s: number, e: number, pct: number, extra: Record<string, unknown> = {}) =>
    add('schedule', p, { name, startDate: d(s), endDate: d(e), percentComplete: pct, status: pct >= 100 ? 'Complete' : pct > 0 ? 'In Progress' : 'Not Started', milestone: s === e, ...extra }, { created: -125 });

  act(P1, 'Notice to proceed', -120, -120, 100, { phase: 'Milestones' });
  act(P1, 'Mobilization and site protection', -118, -110, 100, { phase: 'General' });
  act(P1, 'Selective demolition and abatement', -110, -75, 100, { phase: 'Demolition', responsibleCompanyId: 'co_demo' });
  act(P1, 'MEP rough-in – Level 1', -70, -20, 100, { phase: 'Level 1', responsibleCompanyId: 'co_mech' });
  act(P1, 'North parapet masonry repair', -20, -2, 85, { phase: 'Exterior', predecessors: 'A003' });
  act(P1, 'Framing and drywall – Level 1', -45, 12, 70, { phase: 'Level 1', responsibleCompanyId: 'co_dry', predecessors: 'A004' });
  act(P1, 'MEP rough-in – Level 2', -40, 5, 80, { phase: 'Level 2', responsibleCompanyId: 'co_mech' });
  act(P1, 'Window and storefront replacement', -5, 25, 15, { phase: 'Exterior', responsibleCompanyId: 'co_glass' });
  act(P1, 'Framing and drywall – Level 2', -10, 30, 20, { phase: 'Level 2', responsibleCompanyId: 'co_dry', predecessors: 'A007' });
  act(P1, 'Ceilings and finishes', 15, 70, 0, { phase: 'Finishes', responsibleCompanyId: 'co_dry', predecessors: 'A006, A009' });
  act(P1, 'HVAC equipment set and startup', 40, 75, 0, { phase: 'MEP', responsibleCompanyId: 'co_mech' });
  act(P1, 'Flooring', 55, 85, 0, { phase: 'Finishes', responsibleCompanyId: 'co_dry', predecessors: 'A010' });
  act(P1, 'Fire alarm and life-safety testing', 80, 100, 0, { phase: 'MEP', responsibleCompanyId: 'co_elec' });
  act(P1, 'Punch list and owner training', 100, 130, 0, { phase: 'Closeout' });
  act(P1, 'Substantial completion', 130, 130, 0, { phase: 'Milestones' });
  act(P1, 'Final completion and closeout', 130, 150, 0, { phase: 'Closeout' });

  act(P2, 'Notice to proceed', -45, -45, 100, { phase: 'Milestones' });
  act(P2, 'Bay 1 & 2 slab demolition', -30, -8, 100, { phase: 'Phase 1', responsibleCompanyId: 'co_demo' });
  act(P2, 'Trench drains and underslab plumbing', -8, 10, 35, { phase: 'Phase 1', responsibleCompanyId: 'co_plumb' });
  act(P2, 'Pour apparatus slab – bays 1 & 2', 10, 24, 0, { phase: 'Phase 1', responsibleCompanyId: 'co_demo' });
  act(P2, 'Exhaust capture system install', 20, 80, 0, { phase: 'Phase 2', responsibleCompanyId: 'co_mech' });
  act(P2, 'Overhead doors', 70, 95, 0, { phase: 'Phase 2', responsibleCompanyId: 'co_door' });
  act(P2, 'Bunk room renovation', 90, 170, 0, { phase: 'Phase 3' });
  act(P2, 'Substantial completion', 195, 195, 0, { phase: 'Milestones' });

  act(P3, 'Submittals and procurement', -5, 25, 10, { phase: 'Pre-construction' });
  act(P3, 'Mobilize and tear-off – area A', 30, 45, 0, { phase: 'Roof', responsibleCompanyId: 'co_roof' });
  act(P3, 'Install insulation and membrane – area A', 40, 70, 0, { phase: 'Roof', responsibleCompanyId: 'co_roof' });
  act(P3, 'Tear-off and install – area B', 65, 105, 0, { phase: 'Roof', responsibleCompanyId: 'co_roof' });
  act(P3, 'Substantial completion', 110, 110, 0, { phase: 'Milestones' });

  act(P4, 'Restroom renovation', -230, -40, 100, { phase: 'Construction' });
  act(P4, 'Substantial completion', -30, -30, 100, { phase: 'Milestones' });
  act(P4, 'Punch list', -30, 5, 70, { phase: 'Closeout' });
  act(P4, 'Closeout documents', -20, 20, 40, { phase: 'Closeout' });

  /* Daily logs (library — last 6 workdays) */
  const workdays: number[] = [];
  for (let i = 0; workdays.length < 6 && i < 14; i++) {
    const dt = new Date(`${d(-i)}T00:00:00`);
    if (dt.getDay() !== 0 && dt.getDay() !== 6) workdays.push(-i);
  }
  const weather = [
    ['Partly Cloudy', 41, 30, false],
    ['Overcast', 38, 29, false],
    ['Snow', 31, 22, true],
    ['Clear', 36, 24, false],
    ['Windy', 44, 33, false],
    ['Rain', 47, 39, false],
  ] as const;
  workdays.forEach((off, i) => {
    const [cond, hi, lo, delay] = weather[i % weather.length]!;
    add(
      'dailyLogs',
      P1,
      {
        logDate: d(off),
        status: i === 0 ? 'Draft' : 'Complete',
        weatherConditions: cond,
        tempHigh: hi,
        tempLow: lo,
        weatherDelay: delay,
        manpower: [
          { companyId: 'co_gc', workers: 3, hours: 8, location: 'Supervision, layout, cleanup' },
          { companyId: 'co_mech', workers: 6 - (i % 2), hours: 8, location: 'Level 2 ductwork' },
          { companyId: 'co_elec', workers: 5, hours: 8, location: 'Level 2 branch circuits' },
          { companyId: 'co_dry', workers: delay ? 4 : 8, hours: 8, location: 'Level 1 hanging and taping' },
          ...(i % 2 === 0 ? [{ companyId: 'co_plumb', workers: 3, hours: 8, location: 'Restroom carriers' }] : []),
          ...(i < 3 ? [{ companyId: 'co_glass', workers: 4, hours: 8, location: 'North elevation windows' }] : []),
        ],
        workPerformed: [
          'Hung and taped board on Level 1 east wing; started second coat in rooms 104–106.',
          `Mechanical continued Level 2 supply mains between grids A and C. Run at C/4 on hold pending ${tag(rfiDuct)}.`,
          'Electrical pulled branch circuits for Level 2 lighting; terminated panel LP-2.',
        ][i % 3],
        deliveries: i % 2 === 0 ? '2 pallets 5/8" Type X board (L&W). 14 window units (ClearView).' : 'Ductwork fittings, Level 2 package.',
        equipment: 'Scissor lift (2), material hoist, 20 yd dumpster',
        visitors: i === 1 ? 'Chris Okafor (owner) – progress walk. City electrical inspector – Level 1 rough-in passed.' : i === 3 ? 'Dana Whitfield (architect) – site observation.' : '',
        safety: i === 2 ? 'Toolbox talk: cold stress and slip hazards. Salted entrances.' : 'No incidents. Daily housekeeping completed.',
        delays: delay ? 'Snow delayed exterior window install; crews reassigned to interior.' : i === 0 ? `Level 2 ceiling grid layout waiting on ${tag(rfiDuct)}.` : '',
      },
      { created: off, by: 'ct_super' },
    );
  });
  add('dailyLogs', P2, {
    logDate: d(workdays[0]!), status: 'Draft', weatherConditions: 'Partly Cloudy', tempHigh: 41, tempLow: 30, weatherDelay: false,
    manpower: [
      { companyId: 'co_gc', workers: 2, hours: 8, location: 'Supervision' },
      { companyId: 'co_plumb', workers: 4, hours: 8, location: 'Trench drain, bay 1' },
    ],
    workPerformed: 'Set trench drain bodies in bay 1. Apparatus relocated to bay 3 per station captain.',
    safety: 'Barricades maintained around open trench. Coordinated apparatus movements with station.',
  }, { created: workdays[0], by: 'ct_super2' });

  /* Punch list */
  const punch = (p: string, f: Record<string, unknown>, created: number) => add('punch', p, { punchManagerId: 'ct_super', priority: 'Medium', ...f }, { created, by: 'ct_super' });
  punch(P1, { title: 'Touch up drywall at door frame', location: 'Room 104', status: 'Work Required', responsibleCompanyId: 'co_dry', assigneeId: 'ct_dry', dueDate: d(3) }, -3);
  punch(P1, { title: 'Missing escutcheon at sprinkler head', location: 'Corridor 101', status: 'Open', responsibleCompanyId: 'co_fp', assigneeId: 'ct_fp', dueDate: d(-1), priority: 'Low' }, -6);
  punch(P1, { title: 'Outlet cover plate cracked', location: 'Room 106', status: 'Ready for Review', responsibleCompanyId: 'co_elec', assigneeId: 'ct_elec', dueDate: d(2) }, -4);
  punch(P1, { title: 'Re-hang out-of-plumb door at staff toilet', location: 'Room 109', status: 'Open', responsibleCompanyId: 'co_door', assigneeId: 'ct_door', dueDate: d(6), priority: 'High' }, -1);
  punch(P4, { title: 'Grout haze on wall tile', location: "Women's restroom", status: 'Closed', responsibleCompanyId: 'co_dry', assigneeId: 'ct_dry', dueDate: d(-12) }, -28);
  punch(P4, { title: 'Adjust flush valve – stall 3', location: "Men's restroom", status: 'Ready for Review', responsibleCompanyId: 'co_plumb', assigneeId: 'ct_plumb', dueDate: d(-2), punchManagerId: 'ct_super2' }, -14);
  punch(P4, { title: 'Exhaust fan noisy', location: 'Family restroom', status: 'Work Required', responsibleCompanyId: 'co_mech', assigneeId: 'ct_mech', dueDate: d(-4), punchManagerId: 'ct_super2', priority: 'High' }, -14);
  punch(P4, { title: 'Paint touch-up at partitions', location: "Men's restroom", status: 'Open', responsibleCompanyId: 'co_paint', assigneeId: 'ct_paint', dueDate: d(4), punchManagerId: 'ct_super2', priority: 'Low' }, -9);
  punch(P4, { title: 'Install missing coat hook', location: 'Stall 2', status: 'Closed', responsibleCompanyId: 'co_dry', assigneeId: 'ct_dry', dueDate: d(-18), punchManagerId: 'ct_super2', priority: 'Low' }, -28);

  /* Observations */
  const obs = (p: string, f: Record<string, unknown>, created: number) => add('observations', p, { priority: 'Medium', ...f }, { created, by: 'ct_super' });
  obs(P1, { title: 'Unprotected floor opening at stair 2', type: 'Safety', status: 'Closed', priority: 'Urgent', location: 'Level 2 – stair 2', responsibleCompanyId: 'co_gc', assigneeId: 'ct_super', dueDate: d(-9), description: 'Plywood cover not secured or labeled. Secured and marked "HOLE – DO NOT REMOVE" same day.' }, -10);
  obs(P1, { title: 'Extension cords run through doorway without protection', type: 'Safety', status: 'Initiated', priority: 'High', location: 'Level 2 corridor', responsibleCompanyId: 'co_elec', assigneeId: 'ct_elec', dueDate: d(-1) }, -2);
  obs(P1, { title: 'Screw spacing exceeds 12" o.c. at shaft wall', type: 'Quality', status: 'Ready for Review', location: 'Shaft 3', responsibleCompanyId: 'co_dry', assigneeId: 'ct_dry', dueDate: d(1) }, -3);
  obs(P1, { title: 'Debris accumulation at loading dock', type: 'Housekeeping', status: 'Initiated', priority: 'Low', location: 'Loading dock', responsibleCompanyId: 'co_mech', assigneeId: 'ct_mech', dueDate: d(1) }, -1);
  obs(P2, { title: 'Open trench not barricaded during shift change', type: 'Safety', status: 'Initiated', priority: 'Urgent', location: 'Bay 1', responsibleCompanyId: 'co_plumb', assigneeId: 'ct_plumb', dueDate: d(0) }, -1);

  /* Meetings */
  const mtg = (p: string, f: Record<string, unknown>, created: number) => add('meetings', p, { meetingType: 'OAC', startTime: '10:00', location: 'Site trailer / Teams', ...f }, { created });
  mtg(P1, { title: 'OAC meeting #8', meetingDate: d(-14), status: 'Distributed', attendeeIds: ['ct_pm', 'ct_super', 'ct_owner', 'ct_owner2', 'ct_arch', 'ct_mep'], items: [
    { topic: 'Window delivery confirmed; install starts after parapet repair', ownerId: 'ct_glass', dueDate: '', status: 'Info' },
    { topic: 'Owner to confirm data drop count in study rooms', ownerId: 'ct_owner', dueDate: d(-10), status: 'Closed' },
    { topic: 'Architect to issue LVT transition detail', ownerId: 'ct_arch', dueDate: d(-10), status: 'Closed' },
  ], notes: 'Project is tracking to the baseline schedule. No safety incidents.', nextMeeting: d(-7) }, -15);
  mtg(P1, { title: 'OAC meeting #9', meetingDate: d(-7), status: 'Minutes Draft', attendeeIds: ['ct_pm', 'ct_super', 'ct_pe', 'ct_owner', 'ct_arch', 'ct_mep', 'ct_struct'], items: [
    { topic: `${tag(rfiDuct)} duct/beam conflict – engineer to respond; holding Level 2 ceiling`, ownerId: 'ct_mep', dueDate: d(-3), status: 'Open' },
    { topic: `${tag(pcoParapet)} parapet pricing to owner`, ownerId: 'ct_pm', dueDate: d(-4), status: 'Closed' },
    { topic: 'Door hardware submittal review – long lead, needs return this week', ownerId: 'ct_arch', dueDate: d(-2), status: 'Open' },
    { topic: `Owner to approve ${tag(pcoParapet)} parapet repair`, ownerId: 'ct_owner2', dueDate: d(4), status: 'Open' },
    { topic: 'Update 3-week look-ahead for window install sequence', ownerId: 'ct_super', dueDate: d(1), status: 'Open' },
  ], notes: 'Parapet repair adds about 4 days to the exterior sequence; interior work unaffected.', nextMeeting: d(7) }, -8);
  mtg(P1, { title: 'OAC meeting #10', meetingDate: d(7), status: 'Scheduled', attendeeIds: ['ct_pm', 'ct_super', 'ct_owner', 'ct_owner2', 'ct_arch', 'ct_mep'], items: [
    { topic: 'Review open RFIs and submittals', ownerId: 'ct_pm', dueDate: '', status: 'Open' },
    { topic: 'Change order status', ownerId: 'ct_pm', dueDate: '', status: 'Open' },
    { topic: 'Three-week look-ahead', ownerId: 'ct_super', dueDate: '', status: 'Open' },
  ] }, -1);
  mtg(P1, { title: 'Subcontractor coordination #12', meetingType: 'Subcontractor Coordination', meetingDate: d(-2), startTime: '07:00', location: 'Site trailer', status: 'Distributed', attendeeIds: ['ct_super', 'ct_mech', 'ct_elec', 'ct_dry', 'ct_plumb', 'ct_fp'], items: [
    { topic: 'Level 1 ceiling close-in inspection Friday – all trades complete above-ceiling work', ownerId: 'ct_super', dueDate: d(3), status: 'Open' },
    { topic: 'Sprinkler escutcheons missing in corridor 101', ownerId: 'ct_fp', dueDate: d(1), status: 'Open' },
  ] }, -2);
  mtg(P2, { title: 'OAC meeting #3', meetingDate: d(-6), status: 'Distributed', attendeeIds: ['ct_pm', 'ct_super2', 'ct_owner', 'ct_arch2', 'ct_struct'], items: [
    { topic: `Engineer to provide exhaust rail support detail (${tag(rfiExhaust)})`, ownerId: 'ct_struct', dueDate: d(-2), status: 'Open' },
    { topic: 'Station captain to confirm apparatus relocation plan for phase 2', ownerId: 'ct_owner', dueDate: d(5), status: 'Open' },
  ] }, -7);

  /* Drawings */
  const dwg = (p: string, sheetNumber: string, title: string, discipline: string, revision: string, issue: number, status = 'Current', setName = 'Issued for Construction') =>
    add('drawings', p, { sheetNumber, title, discipline, revision, issueDate: d(issue), status, setName }, { created: issue, by: 'ct_pe' });
  dwg(P1, 'G-001', 'Cover sheet and drawing index', 'General', '0', -130);
  dwg(P1, 'D-101', 'Level 1 demolition plan', 'Architectural', '0', -130);
  dwg(P1, 'A-101', 'Level 1 floor plan', 'Architectural', '1', -130, 'Superseded');
  dwg(P1, 'A-101', 'Level 1 floor plan', 'Architectural', '2', -45, 'Current', 'Bulletin 2');
  dwg(P1, 'A-102', 'Level 2 floor plan', 'Architectural', '1', -45, 'Current', 'Bulletin 2');
  dwg(P1, 'A-201', 'Exterior elevations', 'Architectural', '0', -130);
  dwg(P1, 'A-401', 'Reflected ceiling plans', 'Architectural', '0', -130);
  dwg(P1, 'A-501', 'Millwork details', 'Architectural', '0', -130);
  dwg(P1, 'A-601', 'Door and finish schedules', 'Architectural', '1', -45, 'Current', 'Bulletin 2');
  dwg(P1, 'S-101', 'Framing plans', 'Structural', '0', -130);
  dwg(P1, 'S-501', 'Structural details', 'Structural', '0', -130);
  dwg(P1, 'M-101', 'Level 1 HVAC plan', 'Mechanical', '0', -130);
  dwg(P1, 'M-201', 'Level 2 HVAC plan', 'Mechanical', '0', -130);
  dwg(P1, 'P-101', 'Plumbing plans', 'Plumbing', '0', -130);
  dwg(P1, 'P-301', 'Roof drainage plan', 'Plumbing', '0', -130);
  dwg(P1, 'E-101', 'Lighting plans', 'Electrical', '0', -130);
  dwg(P1, 'E-201', 'Power plans', 'Electrical', '1', -80, 'Current', 'Bulletin 1');
  dwg(P1, 'FA-101', 'Fire alarm plans', 'Electrical', '0', -130);
  dwg(P2, 'A-101', 'Apparatus bay plan', 'Architectural', '0', -50);
  dwg(P2, 'S-101', 'Slab and trench plan', 'Structural', '0', -50);
  dwg(P2, 'M-101', 'Exhaust capture plan', 'Mechanical', '0', -50);
  dwg(P2, 'P-102', 'Trench drain details', 'Plumbing', '0', -50);
  dwg(P3, 'A-101', 'Roof plan', 'Architectural', '0', -20, 'Current', 'Bid Set');
  dwg(P3, 'A-501', 'Roof details', 'Architectural', '0', -20, 'Current', 'Bid Set');

  renumberChronologically(records);

  return {
    version: 1,
    settings: { currentUserId: 'ct_pm', companyName: 'Lakeview Builders Inc.' },
    projects,
    companies,
    contacts,
    records,
  };
}

/** Number each tool's records in creation order, then resolve @@id@@ references in text. */
function renumberChronologically(records: Record<string, ToolRecord[]>) {
  const numbers = new Map<string, string>();
  for (const [tool, list] of Object.entries(records)) {
    const def = TOOL_MAP[tool]!;
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const counters: Record<string, number> = {};
    for (const r of list) {
      counters[r.projectId] = (counters[r.projectId] ?? 0) + 1;
      r.number = `${def.numberPrefix}${String(counters[r.projectId]).padStart(def.numberPad, '0')}`;
      numbers.set(r.id, r.number);
    }
  }
  const resolve = (v: unknown): unknown => {
    if (typeof v === 'string') return v.replace(/@@([^@]+)@@/g, (_, id: string) => numbers.get(id) ?? '');
    if (Array.isArray(v)) return v.map(resolve);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
    return v;
  };
  for (const list of Object.values(records)) {
    for (const r of list) {
      for (const k of Object.keys(r)) if (k !== 'id' && k !== 'projectId') r[k] = resolve(r[k]);
    }
  }
}

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}
