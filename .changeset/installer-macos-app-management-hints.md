---
"@django9944/antigravity-theme": patch
---

Classify `install.sh` bundle write failures into `EPERM`, `EROFS`, and `EACCES` (exiting with code `3`) with actionable macOS App Management (`系统设置 → 隐私与安全性 → App 管理`), read-only volume/SIP, and `sudo` guidance instead of prompting with a generic error.
