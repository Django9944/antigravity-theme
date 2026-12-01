---
"@django9944/antigravity-theme": patch
---

Make hot updates transactional in `core/updater.js` (`applyUpdate` stages and verifies all target files before swapping them, commits `manifest.json` strictly last, and rolls back swapped files in reverse order on failure) and check target write permissions prior to downloading updates in `install.sh` and `install.ps1`.
