---
"@django9944/antigravity-theme": minor
---

Upgrade desktop ASAR hook to `v3`: resolve theme payloads strictly from absolute `electron.app.getPath('userData')` and platform `HOME`/`APPDATA` paths instead of `process.resourcesPath`, stop writing `Resources/custom-theme` into the Antigravity application bundle, and clean up legacy bundle theme directories during install/uninstall so subsequent hot-updates require zero bundle write privileges.
