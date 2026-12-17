"""
eGordian Connector — local MCP server for Claude Desktop

Thin, stable wrapper. All behavior lives in egordian_impl.py, which is
hot-reloaded whenever it changes — fixes land without restarting Claude.
The Edge window is shared (local debug port 9333) and survives restarts.
You log in yourself; the connector never sees credentials. No delete tool.
"""
import asyncio
import importlib
import sys
from pathlib import Path
from typing import Optional

from mcp.server.fastmcp import FastMCP, Image
from pydantic import BaseModel, Field

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
IMPL_FILE = HERE / "egordian_impl.py"

mcp = FastMCP("egordian")
_lock = asyncio.Lock()
_impl = None
_impl_mtime = None


class _State:
    pw = None
    browser = None
    page = None


ST = _State()


def impl():
    global _impl, _impl_mtime
    m = IMPL_FILE.stat().st_mtime
    if _impl is None:
        import egordian_impl
        _impl = egordian_impl
    elif m != _impl_mtime:
        _impl = importlib.reload(_impl)
    _impl_mtime = m
    return _impl


class LineItem(BaseModel):
    ctc_code: str = Field(..., description="Exact CSI/CTC code, e.g. '26 05 19 16-0593'")
    install_qty: Optional[float] = Field(None, description="Install quantity")
    demo_qty: Optional[float] = Field(None, description="Demo quantity — only if the task has a Demo Price")
    user_note: Optional[str] = Field(None, description="User Note text")
    category1: Optional[str] = Field(None, description="Category 1, e.g. '26-Electrical'. Category 2 is never touched.")


@mcp.tool()
async def egordian_open_browser(url: Optional[str] = None) -> dict:
    """Open (or attach to) the shared eGordian Edge window. If a login page shows, the USER
    logs in by hand — never enter credentials. Optional: an Estimate URL
    (https://apps.egordian.com/Estimate.aspx?tab=...)."""
    async with _lock:
        return await impl().t_open_browser(ST, url)


@mcp.tool()
async def egordian_status() -> dict:
    """Is the browser up and logged in; which Job Order / estimate / Grand Total is open."""
    async with _lock:
        return await impl().t_status(ST)


@mcp.tool()
async def egordian_get_estimate() -> dict:
    """Read the open estimate: header, Grand Total, and ALL line items (every page) with CSI,
    description, UOM, install/demo qty and unit prices, factor, line total, note, Category 1/2,
    modifiers, line id."""
    async with _lock:
        return await impl().t_get_estimate(ST)


@mcp.tool()
async def egordian_search_line_items(query: str) -> dict:
    """Filter ALL line items of the open estimate by text across CSI, description, user note,
    and categories (case-insensitive)."""
    async with _lock:
        return await impl().t_search(ST, query)


@mcp.tool()
async def egordian_lookup_ctc(codes: list[str]) -> dict:
    """SAFE PROBE — look up CTC codes via the Search CSI box: UOM, description, install price,
    demo price, catalog note. Adds nothing."""
    async with _lock:
        return await impl().t_lookup(ST, codes)


@mcp.tool()
async def egordian_add_line_items(expected_job_order: str, items: list[LineItem],
                                  dry_run: bool = False, stop_on_error: bool = True) -> dict:
    """Add CTC line items to the OPEN estimate. Refuses unless the page's Job Order # equals
    expected_job_order. Per line: exact-match search -> draft row -> Install Qty, Demo Qty,
    User Note, Category 1 -> Save -> read back the new line from the grid data.
    Category 2 untouched; modifiers not applied (reported if the task has them).
    dry_run=True only verifies codes. Returns results + exceptions."""
    async with _lock:
        return await impl().t_add(ST, expected_job_order, [i.model_dump() for i in items], dry_run, stop_on_error)


@mcp.tool()
async def egordian_export_report(fmt: str = "both", out_dir: Optional[str] = None) -> dict:
    """Export ALL line items of the open estimate to Excel and/or PDF ('xlsx'|'pdf'|'both'),
    with Category 1 subtotals. out_dir defaults to the connector's exports folder."""
    async with _lock:
        return await impl().t_export(ST, fmt, out_dir)


@mcp.tool()
async def egordian_screenshot() -> Image:
    """Screenshot of the current eGordian page."""
    async with _lock:
        return Image(data=await impl().t_screenshot(ST), format="png")


@mcp.tool()
async def egordian_inspect(area: str = "add_row") -> dict:
    """Calibration helper: DOM for 'add_row', 'card', 'grid', or 'dialogs'."""
    async with _lock:
        return await impl().t_inspect(ST, area)


if __name__ == "__main__":
    mcp.run()
