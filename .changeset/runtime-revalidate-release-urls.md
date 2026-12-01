---
"@django9944/antigravity-theme": patch
---

Revalidate cached, fetched, and DOM-stored release URLs against `https://github.com/<owner>/<repo>/releases...` before rendering or opening the update banner, falling back to the repository's `/releases/latest` page.
