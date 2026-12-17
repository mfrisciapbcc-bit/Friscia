"""
eGordian connector implementation (hot-reloaded by server.py when this file changes).
Calibrated live against apps.egordian.com Estimate Builder, 10/6/2026.

Key facts:
- Line grid = jQuery DataTable #DetailTable, server-side paging; row JSON has
  CSINumber, Description, UOM, QtyInstall, QtyDemo, LineTotal, FactorValue, UserNote,
  Category1/2, InstallPrice, DemoPrice, mod counts, ID.
- Add flow: #txtCSISearch -> jQuery UI autocomplete li -> draft row #trAddVals
  (td0 Cancel colspan=2; td4 install input, td5 demo input, td8 note, td9 cat1, td10 cat2, td11 save)
  -> span.sprite-Save -> row commits; Cancel = #btnResetLISearch.
"""
import asyncio
import datetime as dt
import json
import os
import re
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
CFG_PATH = HERE / "selectors.json"
PROFILE_DIR = HERE / "edge-profile"
LOG_PATH = HERE / "connector.log"
EXPORT_DIR = Path(os.environ.get("EGORDIAN_EXPORT_DIR", str(HERE / "exports")))
CDP_PORT = int(os.environ.get("EGORDIAN_CDP_PORT", "9333"))


def cfg() -> dict:
    return json.loads(CFG_PATH.read_text(encoding="utf-8"))


def log(msg: str) -> None:
    with LOG_PATH.open("a", encoding="utf-8") as f:
        f.write(f"{dt.datetime.now():%Y-%m-%d %H:%M:%S}  {msg}\n")


def num(s: Any) -> Optional[float]:
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return float(s)
    t = str(s).replace("$", "").replace(",", "").strip()
    try:
        return float(t) if t not in ("", "-") else None
    except ValueError:
        return None


def norm_code(c: str) -> str:
    return re.sub(r"\s+", " ", c.strip())


# ------------------------------------------------------------ browser
def _edge_path() -> str:
    for p in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
              r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"):
        if os.path.exists(p):
            return p
    return "msedge"


async def get_page(st):
    """st = mutable state object from server.py (pw, browser, page)."""
    if st.page is not None and not st.page.is_closed() and st.browser is not None and st.browser.is_connected():
        return st.page
    from playwright.async_api import async_playwright
    if st.pw is None:
        st.pw = await async_playwright().start()
    endpoint = f"http://127.0.0.1:{CDP_PORT}"
    try:
        st.browser = await st.pw.chromium.connect_over_cdp(endpoint, timeout=3000)
    except Exception:
        import subprocess
        PROFILE_DIR.mkdir(exist_ok=True)
        subprocess.Popen([_edge_path(), f"--remote-debugging-port={CDP_PORT}", "--remote-debugging-address=127.0.0.1",
                          f"--user-data-dir={PROFILE_DIR}", "--no-first-run", "--no-default-browser-check",
                          "--start-maximized", cfg()["base_url"]],
                         creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))
        st.browser, last = None, None
        for _ in range(40):
            await asyncio.sleep(0.5)
            try:
                st.browser = await st.pw.chromium.connect_over_cdp(endpoint, timeout=2000)
                break
            except Exception as e:
                last = e
        if st.browser is None:
            raise RuntimeError(f"Could not start/attach the eGordian Edge window. Close any old connector Edge window and retry. ({last})")
    ctx = st.browser.contexts[0] if st.browser.contexts else await st.browser.new_context()
    pages = [p for p in ctx.pages if not p.is_closed()]
    for want in ("Estimate.aspx", "egordian.com"):
        for p in pages:
            if want in (p.url or ""):
                st.page = p
                return p
    st.page = pages[0] if pages else await ctx.new_page()
    if "egordian.com" not in (st.page.url or ""):
        await st.page.goto(cfg()["base_url"], wait_until="domcontentloaded")
    return st.page


# ------------------------------------------------------------ reading
async def header(p) -> dict:
    c = cfg()["header_regex"]
    text = await p.evaluate("() => document.body ? document.body.innerText : ''")
    out = {}
    for k, rx in c.items():
        m = re.search(rx, text, re.I)
        out[k] = m.group(1).strip() if m else None
    out["grand_total"] = num(out.get("grand_total"))
    out["url"] = p.url
    out["on_estimate_builder"] = "Estimate.aspx" in p.url
    out["looks_logged_out"] = bool(re.search(r"\b(sign in|log in|password)\b", text, re.I)) and not out["job_order"]
    return out


ALL_ROWS_JS = r"""
async () => {
  const $t = jQuery('#DetailTable');
  if (!$t.length || !jQuery.fn.dataTable.isDataTable($t[0])) return {error: 'Estimate Details grid not found (open the Estimate Details tab).'};
  const dt = $t.DataTable();
  const info0 = dt.page.info();
  const redraw = (len) => new Promise((res) => {
    const to = setTimeout(() => res(false), 20000);
    $t.one('draw.dt', () => { clearTimeout(to); res(true); });
    dt.page.len(len).draw(false);
  });
  let expanded = false;
  if (info0.recordsDisplay > (info0.end - info0.start)) { expanded = await redraw(Math.max(1000, info0.recordsTotal + 50)); }
  const rows = dt.rows().data().toArray();
  const info1 = dt.page.info();
  if (expanded) await redraw(info0.length);
  const filter = (jQuery('#txtFilter').text() || '').trim();
  return {rows, recordsTotal: info1.recordsTotal, recordsDisplay: info1.recordsDisplay, filter};
}
"""


def map_row(d: dict) -> dict:
    return {
        "csi": d.get("CSINumber"), "description": (d.get("Description") or "").strip(), "uom": d.get("UOM"),
        "install_qty": num(d.get("QtyInstall")), "demo_qty": num(d.get("QtyDemo")),
        "install_price": num(d.get("InstallPrice")), "demo_price": num(d.get("DemoPrice")),
        "factor": num(d.get("FactorValue")), "line_total": num(d.get("LineTotal")),
        "modifier_total": num(d.get("AppliedModTotal")) or 0.0,
        "extended_total": round((num(d.get("LineTotal")) or 0) + (num(d.get("AppliedModTotal")) or 0), 2),
        "user_note": d.get("UserNote") or "", "category1": d.get("Category1") or "", "category2": d.get("Category2") or "",
        "modifiers": f"{d.get('AppliedModCount', 0)} of {d.get('TotalModCount', 0)} applied" if d.get("HasModifiers") else "",
        "ctc": d.get("CtcName"), "last_updated": d.get("LastUpdated"), "line_id": d.get("ID"),
    }


async def all_rows(p) -> dict:
    r = await p.evaluate(ALL_ROWS_JS)
    if r.get("error"):
        return r
    rows = [map_row(d) for d in r["rows"]]
    out = {"rows": rows, "records_total": r["recordsTotal"], "records_display": r["recordsDisplay"]}
    if r.get("filter"):
        out["warning"] = f"A grid search filter is applied ('{r['filter']}'); only matching lines are included."
    if len(rows) < r["recordsDisplay"]:
        out["warning"] = f"Read {len(rows)} of {r['recordsDisplay']} lines — grid did not fully expand."
    return out


# ------------------------------------------------------------ add-row mechanics
CARD_SEL = "ul.ui-autocomplete:visible li.ui-menu-item"


def parse_card(text: str) -> dict:
    t = re.sub(r"\s+", " ", text).strip()

    def grab(label):
        m = re.search(label + r"\s*:\s*\$?\s*([\d,]+\.\d{2})", t, re.I)
        return num(m.group(1)) if m else None

    uom = re.search(r"UOM\s*:\s*(\S+)", t)
    desc = re.search(r"Desc\s*:\s*(.*?)\s*(Demo Price\s*:|Note\s*:|$)", t)
    note = re.search(r"Note\s*:\s*(.*)$", t)
    dp = grab(r"Demo\s*Price")
    return {"uom": uom.group(1) if uom else None, "description": desc.group(1).strip() if desc else None,
            "install_price": grab(r"Install\s*Price"), "demo_price": dp, "supports_demo": bool(dp and dp > 0),
            "catalog_note": (note.group(1).strip() if note else "") or None}


async def cancel_draft(p):
    btn = p.locator("#btnResetLISearch")
    try:
        if await btn.count() and await btn.first.is_visible():
            await btn.first.click()
            await asyncio.sleep(0.6)
    except Exception:
        pass


async def clear_search(p):
    box = p.locator("#txtCSISearch")
    if await box.count():
        await box.fill("")
    await p.keyboard.press("Escape")


async def find_card(p, code: str):
    """Type code into Search CSI; return (locator, card_dict) for the exact-match li, or (None, None)."""
    box = p.locator("#txtCSISearch")
    if not await box.count():
        raise RuntimeError("Search CSI Number box not found — open the estimate's Estimate Details tab.")
    await box.click()
    await box.fill("")
    await box.type(code, delay=25)
    for _ in range(int(cfg()["timeouts_ms"]["card"] / 300)):
        await asyncio.sleep(0.3)
        items = p.locator(CARD_SEL)
        n = await items.count()
        for i in range(n):
            txt = await items.nth(i).inner_text()
            m = re.search(r"CSI Number\s*:\s*([\d ]+-\d+)", txt)
            if m and norm_code(m.group(1)) == code:
                return items.nth(i), {"ctc_code": code, **parse_card(txt)}
    return None, None


async def dialog_text(p) -> Optional[str]:
    return await p.evaluate("""() => { const d = [...document.querySelectorAll('.ui-dialog')].filter(x => x.offsetParent);
        return d.length ? d.map(x => x.innerText.replace(/\\s+/g,' ').trim()).join(' | ').slice(0, 500) : null; }""")


# ------------------------------------------------------------ tool bodies
async def t_open_browser(st, url):
    p = await get_page(st)
    if url:
        if "egordian.com" not in url:
            return {"ok": False, "error": "Only egordian.com URLs are allowed."}
        await p.goto(url, wait_until="domcontentloaded")
    await p.bring_to_front()
    await asyncio.sleep(1)
    h = await header(p)
    return {"ok": True, "message": "Log in by hand in the Edge window, then open the estimate." if h["looks_logged_out"] else "Ready.", **h}


async def t_status(st):
    return await header(await get_page(st))


async def t_get_estimate(st):
    p = await get_page(st)
    h = await header(p)
    g = await all_rows(p)
    if g.get("error"):
        return {**h, "error": g["error"]}
    rows = g["rows"]
    ext = round(sum(r["extended_total"] for r in rows), 2)
    return {**h, "line_count": len(rows), "sum_of_line_totals": round(sum(r["line_total"] or 0 for r in rows), 2),
            "sum_incl_modifiers": ext, "reconciles_to_grand_total": h["grand_total"] is not None and abs(ext - h["grand_total"]) <= 1.00,  # per-line rounding drift
            "warning": g.get("warning"), "line_items": rows}


async def t_search(st, query):
    p = await get_page(st)
    g = await all_rows(p)
    if g.get("error"):
        return g
    q = query.lower()
    hits = [r for r in g["rows"] if any(q in str(r.get(k) or "").lower()
                                        for k in ("csi", "description", "user_note", "category1", "category2"))]
    return {"query": query, "matches": len(hits), "line_items": hits}


async def t_lookup(st, codes):
    p = await get_page(st)
    gt0 = (await header(p))["grand_total"]
    out = []
    for c in codes:
        code = norm_code(c)
        _, card = await find_card(p, code)
        out.append(card or {"ctc_code": code, "found": False})
        if card:
            card["found"] = True
        await clear_search(p)
        await asyncio.sleep(0.3)
    return {"results": out, "grand_total_unchanged": (await header(p))["grand_total"] == gt0}


async def _fill(loc, value):
    await loc.click(timeout=5000)
    await loc.fill(str(value))
    await loc.press("Tab")


async def t_add(st, expected_job_order, items, dry_run=False, stop_on_error=True):
    p = await get_page(st)
    h = await header(p)
    if not h["job_order"]:
        return {"ok": False, "error": "No Job Order # on the page. Open the estimate first."}
    if h["job_order"].strip().upper() != expected_job_order.strip().upper():
        return {"ok": False, "error": f"Job Order mismatch: page shows {h['job_order']}, you asked for {expected_job_order}. Nothing entered."}
    c = cfg()
    results, exceptions = [], []
    start_total = h["grand_total"]
    log(f"ADD start JO={h['job_order']} n={len(items)} dry_run={dry_run}")
    await cancel_draft(p)

    for it in items:
        it = it if isinstance(it, dict) else it.model_dump()
        code = norm_code(it["ctc_code"])
        rec = {"ctc_code": code, "install_qty": it.get("install_qty"), "demo_qty": it.get("demo_qty"),
               "user_note": it.get("user_note"), "category1": it.get("category1")}
        try:
            # snapshot BEFORE searching: reading all rows redraws the grid and closes the autocomplete menu
            before = None if dry_run else {r["line_id"] for r in (await all_rows(p)).get("rows", [])}
            gt_before = (await header(p))["grand_total"]
            li, card = await find_card(p, code)
            if not li:
                raise RuntimeError("No exact catalog match for this code (task card never appeared)")
            rec["uom"], rec["description"] = card["uom"], card["description"]
            if it.get("demo_qty") and not card["supports_demo"]:
                raise RuntimeError("Demo qty given but this task has no Demo Price")
            if dry_run:
                rec.update(status="would add", card=card)
                await clear_search(p)
                results.append(rec)
                continue

            await li.click(timeout=8000)
            row = p.locator("#trAddVals")
            await row.wait_for(state="visible", timeout=6000)
            shown = norm_code(await p.locator("#spnCSI").inner_text())
            if shown != code:
                raise RuntimeError(f"Draft row shows {shown}, expected {code}")
            tds = row.locator(":scope > td")
            await _fill(tds.nth(4).locator("input"), it.get("install_qty") if it.get("install_qty") is not None else 1)
            if it.get("demo_qty"):
                await _fill(tds.nth(5).locator("input"), it["demo_qty"])
            if it.get("user_note"):
                await _fill(tds.nth(8).locator("textarea"), it["user_note"])
            if it.get("category1"):
                await _fill(tds.nth(9).locator("textarea"), it["category1"])
            await row.locator(".sprite-Save").click()

            committed = False
            for _ in range(int(c["timeouts_ms"]["save"] / 400)):
                await asyncio.sleep(0.4)
                if not await row.is_visible():
                    committed = True
                    break
            if not committed:
                d = await dialog_text(p)
                await cancel_draft(p)
                raise RuntimeError("Save did not commit" + (f" — eGordian says: {d}" if d else "") + "; draft cancelled")

            await asyncio.sleep(c["timeouts_ms"]["settle"] / 1000)
            g = await all_rows(p)
            new = [r for r in g.get("rows", []) if r["line_id"] not in before and r["csi"] == code]
            gt_after = (await header(p))["grand_total"]
            rb = new[0] if new else None
            rec.update(status="entered", line_id=rb and rb["line_id"], line_total=rb and rb["extended_total"],
                       factor=rb and rb["factor"],
                       grand_total_delta=round(gt_after - gt_before, 2) if gt_after is not None and gt_before is not None else None)
            problems = []
            if not rb:
                problems.append("new line not found on read-back")
            else:
                if it.get("install_qty") is not None and rb["install_qty"] != float(it["install_qty"]):
                    problems.append(f"install qty reads {rb['install_qty']}")
                if it.get("demo_qty") and rb["demo_qty"] != float(it["demo_qty"]):
                    problems.append(f"demo qty reads {rb['demo_qty']}")
                if it.get("user_note") and rb["user_note"].strip() != it["user_note"].strip():
                    problems.append(f"note reads '{rb['user_note']}'")
                if it.get("category1") and rb["category1"].strip() != it["category1"].strip():
                    problems.append(f"category1 reads '{rb['category1']}'")
                if rb["modifiers"]:
                    rec["modifiers"] = rb["modifiers"]
            if problems:
                rec.update(status="entered — check", readback_issues=problems)
            log(f"ADD {code} -> {rec['status']} id={rec.get('line_id')} GT {gt_before}->{gt_after}")
            results.append(rec)
        except Exception as e:
            rec.update(status="NOT entered", reason=str(e).splitlines()[0][:300])
            exceptions.append(rec)
            log(f"ADD {code} FAILED: {str(e)[:1500]}")
            try:
                await p.screenshot(path=str(HERE / "last_failure.png"))
            except Exception:
                pass
            await cancel_draft(p)
            try:
                await clear_search(p)
            except Exception:
                pass
            if stop_on_error and not dry_run:
                break

    end_total = (await header(p))["grand_total"]
    return {"ok": not exceptions, "job_order": h["job_order"], "requested": len(items),
            "entered": sum(1 for r in results if r["status"].startswith("entered")),
            "grand_total_start": start_total, "grand_total_end": end_total,
            "results": results, "exceptions": exceptions,
            "stopped_early": bool(exceptions) and stop_on_error and not dry_run}


async def t_export(st, fmt="both", out_dir=None):
    p = await get_page(st)
    h = await header(p)
    g = await all_rows(p)
    if g.get("error"):
        return {"ok": False, **g}
    rows = g["rows"]
    if not rows:
        return {"ok": False, "error": "No line items found.", **h}
    od = Path(out_dir) if out_dir else EXPORT_DIR
    od.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M")
    base = re.sub(r"[^\w.-]+", "_", f"{h['job_order'] or 'estimate'}_{stamp}")
    cols = [("csi", "CSI Number", 18), ("description", "Description", 48), ("uom", "UOM", 6),
            ("install_qty", "Install Qty", 11), ("install_price", "Install Price", 12), ("demo_qty", "Demo Qty", 10),
            ("demo_price", "Demo Price", 11), ("factor", "Factor", 8), ("line_total", "Line Total", 14),
            ("modifier_total", "Modifiers $", 12), ("extended_total", "Total w/ Mods", 14),
            ("user_note", "User Note", 36), ("category1", "Category 1", 18), ("category2", "Category 2", 14),
            ("modifiers", "Modifiers", 14)]
    keys = [k for k, _, _ in cols]
    subt: dict = {}
    for r in rows:
        k = r.get("category1") or "(blank)"
        subt[k] = subt.get(k, 0) + (r.get("extended_total") or 0)
    files = []
    if fmt in ("xlsx", "both"):
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.utils import get_column_letter
        wb = Workbook()
        ws = wb.active
        ws.title = "Line Items"
        ws.append([f"Job Order #: {h['job_order']}", f"Estimate: {h['estimate_name']}", f"Exported {dt.datetime.now():%m/%d/%Y %I:%M %p}"])
        ws.append(["eGordian Grand Total", h["grand_total"]])
        ws["B2"].number_format = '"$"#,##0.00'
        ws.append([])
        ws.append([c[1] for c in cols])
        hr = ws.max_row
        for cell in ws[hr]:
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="1F3864")
        first = hr + 1
        for r in rows:
            ws.append([r.get(k) for k in keys])
        last = ws.max_row
        lt = get_column_letter(keys.index("extended_total") + 1)
        ws.append([])
        ws.append([None] * (keys.index("extended_total") - 1) + ["Total incl. modifiers", f"=SUM({lt}{first}:{lt}{last})"])
        for i, (_, _, w) in enumerate(cols, 1):
            ws.column_dimensions[get_column_letter(i)].width = w
        money = {keys.index(k) for k in ("install_price", "demo_price", "line_total", "modifier_total", "extended_total")}
        for row in ws.iter_rows(min_row=first, max_row=ws.max_row):
            for j, cell in enumerate(row):
                cell.alignment = Alignment(vertical="top", wrap_text=True)
                if j in money:
                    cell.number_format = '"$"#,##0.00'
        ws.freeze_panes = ws.cell(first, 1)
        ws.auto_filter.ref = f"A{hr}:{get_column_letter(len(cols))}{last}"
        s = wb.create_sheet("By Category 1")
        s.append(["Category 1", "Total"])
        for k, v in sorted(subt.items()):
            s.append([k, round(v, 2)])
            s.cell(s.max_row, 2).number_format = '"$"#,##0.00'
        s.append(["TOTAL", f"=SUM(B2:B{s.max_row})"])
        s.cell(s.max_row, 2).number_format = '"$"#,##0.00'
        s.column_dimensions["A"].width = 28
        s.column_dimensions["B"].width = 16
        fp = od / f"{base}.xlsx"
        wb.save(fp)
        files.append(str(fp))
    if fmt in ("pdf", "both"):
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import landscape, letter
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
        ss = getSampleStyleSheet()
        sm = ss["BodyText"].clone("sm", fontSize=7, leading=8.5)
        fp = od / f"{base}.pdf"
        doc = SimpleDocTemplate(str(fp), pagesize=landscape(letter), leftMargin=24, rightMargin=24, topMargin=24, bottomMargin=24)
        money_f = lambda v: f"${v:,.2f}" if isinstance(v, (int, float)) else ""
        story = [Paragraph(f"<b>{h['job_order'] or ''}</b> — {h['estimate_name'] or ''}", ss["Title"]),
                 Paragraph(f"eGordian Grand Total: {money_f(h['grand_total'])} &nbsp;&nbsp; Lines: {len(rows)} &nbsp;&nbsp; Exported {dt.datetime.now():%m/%d/%Y %I:%M %p}", ss["Normal"]),
                 Spacer(1, 8)]
        pk = ["csi", "description", "uom", "install_qty", "demo_qty", "factor", "extended_total", "user_note", "category1"]
        names = dict((k, n) for k, n, _ in cols)
        data = [[names[k] for k in pk]]
        for r in rows:
            data.append([Paragraph(str(r.get(k) or ""), sm) if k in ("description", "user_note") else
                         (money_f(r.get(k)) if k == "extended_total" else ("" if r.get(k) in (None, "") else str(r.get(k)))) for k in pk])
        t = Table(data, colWidths=[70, 230, 30, 45, 42, 38, 62, 160, 70], repeatRows=1)
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F3864")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                               ("FONTSIZE", (0, 0), (-1, -1), 7), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("GRID", (0, 0), (-1, -1), 0.25, colors.grey), ("ALIGN", (3, 1), (6, -1), "RIGHT"),
                               ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F2F2F2")])]))
        story += [t, Spacer(1, 10), Paragraph("<b>By Category 1</b>", ss["Heading3"])]
        stt = Table([["Category 1", "Total"]] + [[k, money_f(v)] for k, v in sorted(subt.items())] + [["TOTAL", money_f(sum(subt.values()))]], colWidths=[180, 90])
        stt.setStyle(TableStyle([("FONTSIZE", (0, 0), (-1, -1), 8), ("GRID", (0, 0), (-1, -1), 0.25, colors.grey),
                                 ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#D9E1F2")), ("ALIGN", (1, 1), (1, -1), "RIGHT")]))
        story.append(stt)
        doc.build(story)
        files.append(str(fp))
    return {"ok": True, "files": files, "line_count": len(rows), "grand_total": h["grand_total"],
            "total_incl_modifiers": round(sum(subt.values()), 2),
            "reconciles_to_grand_total": h["grand_total"] is not None and abs(sum(subt.values()) - h["grand_total"]) <= 1.00,  # per-line rounding drift
            "warning": g.get("warning"),
            "by_category1": {k: round(v, 2) for k, v in sorted(subt.items())}}


async def t_screenshot(st):
    p = await get_page(st)
    return await p.screenshot(type="png")


async def t_inspect(st, area):
    p = await get_page(st)
    js = r"""(area) => {
      const trim = el => el ? el.outerHTML.replace(/\s+/g,' ').replace(/ style="[^"]*"/g,'').slice(0, 6000) : null;
      if (area === 'add_row') return {add: trim(document.querySelector('#trAddNew')), draft: trim(document.querySelector('#trAddVals'))};
      if (area === 'card') return {menu: [...document.querySelectorAll('ul.ui-autocomplete')].filter(u => u.offsetParent).map(trim)};
      if (area === 'grid') { const dt = jQuery('#DetailTable').DataTable(); return {info: dt.page.info(), first_row_data: dt.rows().data()[0], first_tr: trim(document.querySelector('#DetailTable tbody tr'))}; }
      return {dialogs: [...document.querySelectorAll('.ui-dialog')].filter(x => x.offsetParent).map(trim)};
    }"""
    return await p.evaluate(js, area)
