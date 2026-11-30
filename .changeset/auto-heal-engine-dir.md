---
"@django9944/antigravity-theme": patch
---

Auto-heal now runs from a stable engine directory (`~/Library/Application Support/antigravity-theme/engine` on macOS, `%LOCALAPPDATA%\antigravity-theme\engine` on Windows) that every install refreshes, and existing LaunchAgents and scheduled tasks, including legacy ones, are repointed at it. This fixes macOS auto-heal failing silently with `Operation not permitted` and stale tasks restoring old theme files after a reinstall. Each run logs one timestamped result, a missing anchor is retried, and `--doctor` reports the auto-heal status.
