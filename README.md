# Groundwork

A construction project management web app for general contractors, modeled on the tools a PM and superintendent use every day: RFIs, submittals, change orders, daily logs, punch lists, meetings, schedule, drawings, commitments and budget.

"Groundwork" is a working name. Change it in `src/config.ts`.

## What's in it

| Area | Tool | What it does |
| --- | --- | --- |
| Company | Portfolio | Every project with progress against time used, open RFIs and submittals, overdue counts, and what's in your court across all jobs |
| | Company directory | Companies (owner, design team, subs, suppliers) and their people, with MBE/WBE certifications |
| Project | Project home | Work complete vs. contract time, KPIs, items in your court, overdue items, a two-week look-ahead (activities, meetings, submittal order-by dates), recent activity |
| | Directory | Who is on this project, grouped by company |
| Project management | RFIs | Numbered RFIs with ball in court, due dates, cost and schedule impact, a response thread with an official answer (posting one moves the RFI to Answered), linked change orders |
| | Submittals | Spec section, type, revision, review status, responsible sub, lead time, required-on-site date and a calculated **order-by** date |
| | Meetings | OAC, coordination and safety meetings with attendees and an agenda / action-item table |
| | Schedule | Activities with % complete shown as a Gantt chart with a today line, late bars in red, and a 3-week look-ahead |
| | Drawings | Drawing log by sheet with revisions, issue sets and superseded sheets |
| Field | Daily log | Weather, weather delays, manpower by company (workers and man-hours), work performed, deliveries, visitors and inspections, safety, delays |
| | Punch list | Items by location and responsible trade, from Open through Ready for Review to Closed |
| | Observations | Safety, quality and housekeeping observations |
| Financials | Budget | Original budget by cost code, rolled up with approved and pending change orders, commitments and projected cost, plus projected margin |
| | Commitments | Subcontracts and POs: original value, approved sub change orders, revised value, % billed, retainage held |
| | Change orders | Prime and commitment change orders with line items, markup, schedule impact, and links to RFIs and subcontracts |

Every tool also has:

- Search and quick filters (Open, Overdue, In my court, Closed)
- Sortable columns, and a phone card layout
- CSV export
- Comments with an automatic activity history (who created the item, every status change)
- File attachments (drag and drop)
- Print view

Switch users in **Settings** to see the app the way an architect or sub would. Their ball-in-court items change.

## Running it

Requires Node 20+.

```bash
npm install
```

```bash
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173). The app opens with four demo projects. Every demo date is relative to today, so the overdue items and the schedule always look current. **Settings → Clear all data** starts you with a blank slate.

```bash
npm run build
```

`npm run build` writes a static site to `dist/` that can be hosted anywhere (Netlify, Vercel, S3, GitHub Pages). `npm run build:preview` produces a variant that runs inside a sandboxed preview frame.

## How it's built

- React 18, TypeScript, Vite, Tailwind CSS 4, React Router 7
- **Tools are defined as data.** `src/lib/tools.ts` describes each tool's fields, statuses, ball-in-court rule, due-date field and list columns. The list, form and detail pages are generic, so a new tool (for example Inspections or Transmittals) is mostly one new definition.
- **Storage is local for now.** Data is saved in the browser (`localStorage`), and attachments are saved in IndexedDB. Use **Settings → Export backup** to save a JSON copy or move data to another machine. All reads and writes go through `src/lib/store.tsx`, and that is the one layer to swap when a server is added.

## Roadmap

Phase 2 makes it multi-user, which a real team needs:

1. **Backend and logins**: Postgres (for example Supabase) with user accounts and per-project permissions, replacing the browser store
2. **Email notifications**: when the ball moves into someone's court, and daily digests of overdue items
3. **PDF output**: RFI and submittal transmittals, meeting minutes, daily reports and change order packages on your letterhead
4. **Drawings viewer**: sheet PDFs with markups and RFI pins
5. **Photos**: tagged by location and linked to daily logs, punch items and observations
6. **Pay applications**: AIA G702/G703 from the commitments' schedules of values
7. **Integrations**: Dropbox or SharePoint document sync, and Outlook for distribution
