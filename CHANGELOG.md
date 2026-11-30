# Changelog

All notable changes to `@django9944/antigravity-theme` will be documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/) and is managed with [Changesets](https://github.com/changesets/changesets).

## 0.2.8

### Patch Changes

- 92f9937: Enforce Ed25519 release signature verification, exact platform asset matching, ZIP central-directory safety checks, manifest schema validation, and platform file allowlists in `core/updater.js` (fail closed on verification failure with exit code 4).

## 0.2.7

### Patch Changes

- baa06ad: GitHub releases now include `SHA256SUMS.txt.sig`, an Ed25519 signature over `SHA256SUMS.txt`, plus build provenance attestations for every ZIP and the npm tarball. The desktop `manifest.json` lists the public keys in `releaseSigningKeys`, and the README explains how to verify a download by hand. The updater does not require the signature yet.

## 0.2.6

### Patch Changes

- e9ab75a: Auto-heal now runs from a stable engine directory (`~/Library/Application Support/antigravity-theme/engine` on macOS, `%LOCALAPPDATA%\antigravity-theme\engine` on Windows) that every install refreshes, and existing LaunchAgents and scheduled tasks, including legacy ones, are repointed at it. This fixes macOS auto-heal failing silently with `Operation not permitted` and stale tasks restoring old theme files after a reinstall. Each run logs one timestamped result, a missing anchor is retried, and `--doctor` reports the auto-heal status.
- a2cda43: Uninstall no longer restores a stale `app.asar.stock` over an updated Antigravity host: it strips the hook from the current `app.asar`, uses the backup only when `app.asar.stock.json` confirms the same host version and SHA-256, and otherwise leaves `app.asar` untouched.

## 0.2.5

### Patch Changes

- Automated patch release: fix(scripts): normalize CHANGELOG preamble after changeset version (`d9df3ed`); test(scripts): add preview server security tests, parity gates, and align bilingual docs (`4c0005c`); perf(core): stream-parse ASAR headers, unify Windows backup path, and smooth auto-heal (`9791674`); fix(runtime): add WAI-ARIA menu keyboard nav, reduced-motion rules, and strict Stock scoping (`9dd3c65`); fix(installer): add Fuse guard to Python fallback, protect PS1 BOM, and unify check-update (`b127009`); fix(core): harden updater HTTPS redirect allowlist, payload caps, and staging tree checks (`a46698d`)

## 0.2.4

### Patch Changes

- Fix Aurora Mesh theme background disappearing when opening the built-in browser side panel (`data-has-browser-hole="true"`), sync `--shell` token with theme titlebar color, and fix `[data-testid="browser-omnibox-pill"]` specificity clash in Dark/Light modes.

## 0.2.3

### Patch Changes

- Automated patch release: perf(runtime): composite F16 voice animation and add F20 Windows periodic auto-heal (`73af415`); fix(runtime): capture proxied root style declarations in F9 xterm bridge (`54e7dc6`); perf(runtime): fast-path F9 property bridge and replace F6 wildcard selection (`e240f58`); chore(host): sync verifiedHostVersion to 2.36.0 (#11) (`223a440`)

## 0.2.2

### Patch Changes

- Automated patch release: fix(runtime): increase confirmation modal opacity and backdrop blur (`b9ad054`)

## 0.2.1

### Patch Changes

- **Desktop Runtime Polish & Performance**: Switched floating popups to pure-black shadows with theme-tinted frosted glass, unblocked overview panel and popup exit transitions, offloaded collapse blur, deduplicated the Hook v2 ASAR engine, and hardened installers.
- **Adaptive SVG Hero Previews & Governance Docs**: Added light/dark adaptive SVG hero previews (`preview/hero-{dark,light}.svg`), localized zh-CN release history sync, and aligned standalone repository governance docs.
- **Antigravity `2.35.2` Verification & Automated Release Pipeline**: Verified `app.asar` Hook v2 compatibility against Antigravity `2.35.2`, synced `verifiedHostVersion` & `.upstream-baseline.json`, and automated host-version PRs, upstream baseline sync PRs, and patch releases (`v0.2.x`).

## 0.2.0

### Minor Changes

- **7 Theme Families × Dark / Light (14 OKLCH Variants) + Stock Reset**: Expanded flagship `Orbital` (`antigravity-dark`, `antigravity-light`) with six celestial OKLCH families (`prism`, `zenith`, `lagoon`, `solar`, `nova`, `nebula` × Dark/Light), all passing APCA & WCAG 2.1 contrast gates plus non-intrusive `stock` restore.
- **Modular Semantic Desktop Runtime (`dist/runtime/current.{css,js}`)**: Added a SemanticIR-compiled desktop runtime featuring Aurora multi-layer mesh glass, floating top-right ghost switcher, dual media capsules, xterm ANSI bridge, and modal chrome polish.
- **Zero-Resign Cross-Platform ASAR Installer, Auto-Heal & Self-Updater**: Added `core/asar-patcher.js`, `core/updater.js`, macOS (`install.sh`, `*.command`, LaunchAgent auto-heal), and Windows (`install.ps1`, `*.bat`, Scheduled Task auto-heal) with SHA-256 integrity verification and byte-exact stock restore.
- **Upgraded 3-Pane Preview Workbench & 3-Archive Release Pipeline**: Added 7-family selector, Aurora mesh stage backdrop, and simulated ghost switcher to `preview/`; updated `pack-release.ts` to emit standard, `-macos.zip`, and `-windows.zip` with unified `SHA256SUMS.txt` plus daily `antigravity-watch.yml` CI monitoring.

## 0.1.0

### Minor Changes

- Initial OKLCH Design Token compiler and deterministic multi-format adapters (`theme.json`, `variables.css`, `code-theme.json`, `mermaid.json`).
- Option A (`ADR-006`) High-Opacity Matte Frosted Glass palettes: **Antigravity Dark (Orbital Slate Matte Glass)** and **Antigravity Light (Orbital Cloud Matte Glass)**.
- Interactive 3-pane Antigravity 2.0 Agent Desktop preview workbench (`preview/`).
- Automated schema, host CSS coverage, worst-case glass contrast (`APCA` + `WCAG 2.1`), L5 ring/border, DOM-stacked Diff, and Shiki Tier-1 code-fence regression test suite.
