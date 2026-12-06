---
"@django9944/antigravity-theme": patch
---

Allow transitional `engine-files.json`, single-level `lib/*.{sh,ps1}`, and `i18n/*.{sh,ps1}` files across all updater allowlist checkpoints (`assertStagingAllowlist`, `applyUpdate`, and `copyDirContents`) so `>= v0.3.5` installations can self-update cleanly to `v0.5.0`.
