# eGordian connector

A local MCP server for Claude Desktop on Windows that drives a shared Microsoft Edge window logged in to eGordian. Tools: status, open browser, inspect, screenshot, get estimate, look up CTC codes, search and add line items, export report. There is no delete tool.

- You sign in to eGordian yourself in the Edge window; the connector never sees credentials.
- Behavior lives in `egordian_impl.py` and hot-reloads, so fixes land without restarting Claude.
- Requires Python 3, Microsoft Edge, and an eGordian account.

## Install

Run `install.ps1` from this folder in PowerShell. It installs the Python packages (`mcp`, `playwright`, `openpyxl`, `reportlab`) and adds an `egordian` entry to `%APPDATA%\Claude\claude_desktop_config.json` (the old file is backed up first). Then fully quit and reopen Claude Desktop.

The selectors were calibrated against the live site in October 2026 and may need adjusting if eGordian changes its pages (`selectors.json`, `egordian_impl.py`).
