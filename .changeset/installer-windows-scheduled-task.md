---
"@django9944/antigravity-theme": patch
---

Register Windows auto-heal scheduled tasks using `Register-ScheduledTask` with interactive current-user logon + 4-hour triggers, battery execution settings, a 10-minute execution limit, and `conhost.exe --headless` support on Windows 11 22H2+, migrating prior `schtasks` definitions cleanly.
