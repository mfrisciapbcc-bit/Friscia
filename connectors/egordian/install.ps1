# eGordian Connector installer — run once from this folder in PowerShell
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
python -m pip install --upgrade "mcp<2" playwright openpyxl reportlab
# Uses your installed Microsoft Edge; no browser download needed.
$cfgPath = Join-Path $env:APPDATA "Claude\claude_desktop_config.json"
if (Test-Path $cfgPath) { Copy-Item $cfgPath "$cfgPath.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"; $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json } else { $cfg = [pscustomobject]@{} }
if (-not $cfg.PSObject.Properties["mcpServers"]) { $cfg | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{}) }
$py = (Get-Command python).Source
$entry = [pscustomobject]@{ command = $py; args = @((Join-Path $here "server.py")) }
$cfg.mcpServers | Add-Member -NotePropertyName egordian -NotePropertyValue $entry -Force
[IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 20), (New-Object System.Text.UTF8Encoding $false))
Write-Host "Installed. Fully quit Claude Desktop (tray icon > Quit) and reopen it."
