---
"@django9944/antigravity-theme": patch
---

Replace the boolean runtime singleton guard with versioned `window.__antigravityThemeEngine` lifecycle management (`dispose()` via `AbortController`, observer disconnects, timer/DOM/guard cleanup, and `pagehide` listener) and consolidate repeated toolbar and modal DOM selectors.
