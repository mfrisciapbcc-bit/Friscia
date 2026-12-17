# MS Project Deliverables via MPXJ (MSPDI XML)

Mike schedules in Microsoft Project. Native `.mpp` cannot be written outside MS Project itself, so the deliverable is **MSPDI XML (`.xml`)** that Mike imports and saves as `.mpp`. Always pair it with an Excel activity table as a backup.

## Rules
- Generate with **MPXJ** — `pip install mpxj` (pulls JPype1; needs a Java runtime). Build a `ProjectFile` through the API and write with `UniversalProjectWriter(FileFormat.MSPDI)`. **Never hand-write MSPDI XML.**
- Use the **`org.mpxj`** namespace. `net.sf.mpxj` is the old package name and fails on current releases.
- Classpath: `import mpxj` adds the bundled jars from the package's `lib/` folder before the JVM starts. If classes don't resolve, add every jar in `<site-packages>/mpxj/lib/` with `jpype.addClassPath()` before `jpype.startJVM()` — the JVM can't take new classpath entries after it starts.
- **Keep the format of the previous revision** — same area/zone breakout, phase structure, activity naming, and IDs. If Mike wants less detail, cut subtask detail inside that structure; don't restructure. (<Job B>: R4 area breakout. <Job A> Rev 4: 74 tasks / 9 phases. <Job D> Rev 2: ~105 activities, two-phase closeout.)
- File name: `{ProjectNo}_Schedule_RevN_{YYYY-MM-DD}.xml` (+ `.xlsx`), saved to `04_Scheduling/`.

## Build pattern (tested with mpxj 16.10)
```python
import jpype, mpxj            # mpxj puts its jars on the classpath
jpype.startJVM()
from org.mpxj import ProjectFile, Duration, TimeUnit, RelationType, Relation
from org.mpxj.writer import UniversalProjectWriter, FileFormat
from org.mpxj.reader import UniversalProjectReader
from org.mpxj.cpm import MicrosoftScheduler
from java.time import LocalDateTime

pf = ProjectFile()
cal = pf.addDefaultBaseCalendar()                    # Mon–Fri, 8h days
props = pf.getProjectProperties()
props.setDefaultCalendar(cal)
props.setStartDate(LocalDateTime.of(2026, 10, 5, 8, 0))

phase = pf.addTask(); phase.setName("Phase 1 — Underground")
a = phase.addTask(); a.setName("Mobilize"); a.setDuration(Duration.getInstance(3, TimeUnit.DAYS))
b = phase.addTask(); b.setName("Trench drains"); b.setDuration(Duration.getInstance(10, TimeUnit.DAYS))
b.addPredecessor(Relation.Builder().predecessorTask(a).type(RelationType.FINISH_START))
m = phase.addTask(); m.setName("Trench drains + conduit complete"); m.setDuration(Duration.getInstance(0, TimeUnit.DAYS)); m.setMilestone(True)
m.addPredecessor(Relation.Builder().predecessorTask(b).type(RelationType.FINISH_START))

# Populate Start/Finish on every task and roll up summaries before writing
for t in pf.getTasks():
    if not t.hasChildTasks():
        t.setActualDuration(Duration.getInstance(0, TimeUnit.DAYS))
        t.setRemainingDuration(t.getDuration())
MicrosoftScheduler().schedule(pf, props.getStartDate())

UniversalProjectWriter(FileFormat.MSPDI).write(pf, "out.xml")

# Round-trip check: every task should show its duration and dates
for t in UniversalProjectReader().read("out.xml").getTasks():
    print(t.getID(), t.getName(), t.getDuration(), t.getStart(), t.getFinish())
```
Method names can shift between MPXJ releases — if one fails, check the installed version's API before rewriting the approach.

## Mike's import path
1. MS Project → **File → Open** → change the file type to **XML Format** → select the file.
2. Choose **"As a new project."**
3. Check durations, dates, and the critical path, then **Save As `.mpp`**.

Include these three steps in the hand-off message.

## Known issue — zero-duration tasks on import (check every time)
On <Job D> (Sept 2026), tasks showed **zero duration** when the XML was opened in Project even though the MPXJ output looked correct. Root cause was not confirmed. Before delivering any XML, check in this order:
1. **Round-trip read** the XML with `UniversalProjectReader` — every leaf task shows its intended duration; summary tasks show rolled-up durations, not 0d.
2. **Dates populated** — every task has Start and Finish. Writing only durations leaves tasks unscheduled and summaries at 0d; run `MicrosoftScheduler` as in the build pattern.
3. **Calendar** — a default base calendar exists and is set as the project calendar; tasks reference it (no orphan calendar IDs).
4. **Task mode** — tasks are auto-scheduled (`<Manual>0</Manual>` in the XML).
5. **Duration units** — durations created in `TimeUnit.DAYS`; the XML shows hour-based ISO values (e.g., `PT80H0M0S` for 10 days at 480 minutes/day) and `MinutesPerDay` = 480 in the header.
6. **Milestones** — only intentional milestones are 0d.

If the problem persists after these checks, deliver the Excel activity table (ID, Name, Duration, Predecessors, Start, Finish, Trade, Area/Zone) for import with Project's Excel import wizard, and tell Mike which check failed.
