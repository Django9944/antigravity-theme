---
"@django9944/antigravity-theme": patch
---

Skip full-document modal and maximize-button `querySelectorAll` scans in `structObs` during streaming frames unless added or removed nodes match modal or maximize-pane selectors, and merge the duplicate maximize-button queries into `syncMaximizeControls`.
