---
"@django9944/antigravity-theme": patch
---

Harden Windows `install.ps1`: enable `Set-StrictMode -Version Latest`, quote empty arguments as `""` in `Format-CmdArg`, decode OEM output for Windows system commands (`schtasks.exe`), relaunch using the current PowerShell host executable (`Get-CurrentPowerShellExe`), align the running-client close prompt default to `Y` with `install.sh`, unregister scheduled tasks before deleting theme/engine directories even if theme files are locked, and separate final-verify rollback execution from failure reporting.
