# data.js schema for scripts/build_daily_report.js

One `reports[]` entry per log date. Build with `DATA=./data.js PHOTOS=./photos OUT=./out node ${CLAUDE_PLUGIN_ROOT}/skills/pbcc-daily-report/scripts/build_daily_report.js` (or copy the script into the scratch dir). Layout: US Letter, navy PBCC title block, 4-col header table, sections 1–7 on page 1 for typical days, sign-off line, 2-up photo log on a new page, footer "Page X of Y | Confidential — Paul Borg Construction Company".

```js
module.exports = {
  project: {
    short: 'EC-49', filePrefix: '<Job A>', name: 'CIP – Fire Engine Company 49 Building Upgrades',
    address: '4401 S. Ashland Ave., Chicago, IL', workOrder: '<job order no.>  ·  PBCC Job <job>',
    owner: 'City of Chicago 2FM — <2FM PM>, Project Manager', contract: '<JOC contract> · <PO number>',
    superintendent: '<superintendent>', pm: '<PM name>',
  },
  reports: [{
    no: '006', file: '09.10.26', dateShort: '09/10/2026', dateLong: 'Thursday, September 10, 2026',
    wx: { cond: 'Clear', am: 'Not recorded', pm: '80°F', impact: 'None.', flag: false,
          note: 'Temperatures as recorded on the superintendent’s field log.' },
    crew: [ ['M. Cannon Roofing', 'Roofing', 10, 'Tear-off of the last section…'], ['CAP Mechanical', 'Plumbing', 2, 'Working on new roof drains.'] ],
    work: [ ['Roof tear-off — ', 'M. Cannon Roofing removing… (Photos 2–3).'] ],   // [bold lead, text]
    materials: 'Roll-off dumpsters (2).',
    equipment: 'Power roof cutter, … (observed in photos).',
    safety: [ ['Safety Incidents', 'None reported. No site security issues.'], ['Project Visited By', '<superintendent> (PBCC Superintendent)'],
              ['Site Safety Observed', '…'], ['Instructions Received', 'None.'], ['Inspections / Testing', 'None.'] ],
    delays: [ { text: 'None recorded.' } ],          // weather day: [{text:'WEATHER DAY — Rain.', bold:true},{text:'…'}], wx.flag:true
    next: [ ['Friday 9/11 — ', '…'] ],
    photos: [ { f: 'd0910-001.jpg', c: 'Roof — …' } ],   // [] if none
    noPhotoText: 'No photographs were submitted with the field log for this date.',
  }],
};
```
