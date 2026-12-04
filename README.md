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
| | Drawings | Drawing log by sheet with revisions, issue sets and superseded sheets. Click a sheet to open the PDF: zoom, pan, previous/next sheet, and markups (pen, highlighter, line, arrow, box, ellipse, revision cloud, text and numbered comment pins) that everyone on the team sees. Upload a whole set at once; sheet numbers are read from the file names and title blocks for you to check |
| Field | Daily log | Weather, weather delays, manpower by company (workers and man-hours), work performed, deliveries, visitors and inspections, safety, delays |
| | Punch list | Items by location and responsible trade, from Open through Ready for Review to Closed |
| | Observations | Safety, quality and housekeeping observations |
| | Photos | Pre-construction, progress and final photos, grouped by day, with area and caption. Phone camera upload; pictures are shrunk before upload and dated from the camera |
| Financials | Budget | Original budget by PBCC cost code, rolled up with approved and pending change orders, commitments, amount invoiced, % complete (typed, or invoiced ÷ revised budget) and projected cost, plus projected margin |
| | Commitments | Subcontracts and POs: original value, approved sub change orders, revised value, % billed, retainage held |
| | Change orders | Prime and commitment change orders with line items, markup, schedule impact, and links to RFIs and subcontracts |

An **assistant** (team mode, optional) answers questions about any project in plain English and makes changes when asked, showing each change for approval first. It cannot delete anything. Setup is in [DEPLOY.md](DEPLOY.md#turn-on-the-assistant).

Every tool also has:

- Search and quick filters (Open, Overdue, In my court, Closed)
- Sortable columns, and a phone card layout
- CSV export
- Comments with an automatic activity history (who created the item, every status change)
- File attachments (drag and drop)
- Print view

## Two ways to run it

- **Team mode** (shared database, sign-in, live updates): connect it to a free Supabase project and host it on Netlify. **[DEPLOY.md](DEPLOY.md) walks through it step by step, in about 20 minutes and with no coding.** Admins bring people in from the Team page, either with one invite link anyone on the team can use to sign up with any email, or one email at a time. Nobody else can see anything.
- **Single-user mode** (no setup): with no database configured, the app saves to the browser and opens with four demo projects. **Settings** lets you switch users to see the app the way an architect or sub would.

## Running it

Requires Node 20+.

```bash
npm install
```

```bash
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173). Without a `.env.local` file it runs in single-user mode with four demo projects. Every demo date is relative to today, so the overdue items and the schedule always look current. To run team mode locally, copy `.env.example` to `.env.local` and fill in your Supabase values.

```bash
npm run build
```

`npm run build` writes a static site to `dist/` that can be hosted anywhere; `netlify.toml` is already set up. `npm run build:preview` produces a variant that runs inside a sandboxed preview frame. `npm run build:teamtest` builds team mode against an in-browser fake of Supabase (`tests/fake-supabase.ts`) for automated tests.

## How it's built

- React 18, TypeScript, Vite, Tailwind CSS 4, React Router 7, Supabase (Postgres, auth, storage, realtime)
- **Tools are defined as data.** `src/lib/tools.ts` describes each tool's fields, statuses, ball-in-court rule, due-date field and list columns. The list, form and detail pages are generic, so a new tool (for example Inspections or Transmittals) is mostly one new definition.
- **One store, two backends.** Every read and write goes through `src/lib/store.tsx`. In team mode it updates the screen immediately and then saves through `src/lib/backend.ts`. Live changes from teammates stream back in. Comments and edits are merged on the server, so two people working on the same RFI don't overwrite each other. Item numbers are assigned by the database, so they never collide. In single-user mode the store saves to `localStorage`, and attachments go to IndexedDB.
- **Database rules** live in `supabase/schema.sql`. Each table stores app objects as JSON, so new fields need no migration. Row-level security limits every table and the attachment bucket to emails on the team list.

## Roadmap

Phase 2 makes it multi-user, which a real team needs:

1. **Per-project permissions and outside users**: give subs and architects access to just their RFIs and submittals
2. **Email notifications**: when the ball moves into someone's court, and daily digests of overdue items
3. **PDF output**: RFI and submittal transmittals, meeting minutes, daily reports and change order packages on your letterhead
4. **Links from drawings and photos**: RFI pins on sheets, and photos linked to daily logs, punch items and observations
5. **Pay applications**: AIA G702/G703 from the commitments' schedules of values
6. **Integrations**: Dropbox or SharePoint document sync, and Outlook for distribution
