# Changelog

All notable changes to `@django9944/antigravity-theme` will be documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/) and is managed with [Changesets](https://github.com/changesets/changesets).

## 0.5.15

### Patch Changes

- Automated patch release: build(deps-dev): bump the dev-dependencies group with 2 updates (#176) (`a3ceb84`)

## 0.5.14

### Patch Changes

- Automated patch release: fix(runtime): support localized and tiling maximized side-pane occlusion (#173) (`2e214eb`)

## 0.5.13

### Patch Changes

- Automated patch release: fix(autoheal): release write lock in finally block on Windows (#170) (`f7dd77c`)

## 0.5.12

### Patch Changes

- Automated patch release: chore(host): sync verifiedHostVersion to 2.43.0 (#164) (`116248a`)

## 0.5.11

### Patch Changes

- Automated patch release: fix(runtime): unify autoheal contracts, eliminate streaming rAF wakeups, and parallelize ASAR tests (#158) (`a6fbdd0`)

## 0.5.10

### Patch Changes

- Automated patch release: feat(runtime): add bilingual switcher i18n, platform alert commands, and migrate switcher styles to CSS (#156) (`1b9102a`)

## 0.5.9

### Patch Changes

- Automated patch release: chore(host): sync verifiedHostVersion to 2.41.3 (#146) (`241ec53`)

## 0.5.8

### Patch Changes

- Automated patch release: fix(runtime): move Windows/Linux fallback capsule to bottom-right and flip dropdown upward (#143) (`a51ce3b`)

## 0.5.7

### Patch Changes

- Automated patch release: refactor(runtime): deepen Token-First slimming in host-surfaces.css (#141) (`37efdf2`)

## 0.5.6

### Patch Changes

- Automated patch release: chore(host): sync verifiedHostVersion to 2.41.1 (#135) (`db1190d`)

## 0.5.5

### Patch Changes

- Automated patch release: feat(runtime): surface macOS auto-heal TCC alerts in theme switcher (#133) (`3696628`); refactor(core): split oversized runtime, palette, adapter, and test helper modules (#130) (`3c23076`)

## 0.5.4

### Patch Changes

- Automated patch release: refactor(runtime): fix 2.40.0 pane.maximize health, expand DOM fixtures, zero-warning lint, and polish doctor UX (#123) (`1664a4e`)

## 0.5.3

### Patch Changes

- Automated patch release: chore(host): sync verifiedHostVersion to 2.40.0 (#116) (`3386ce1`); fix(installer): guard missing Uninstall registry properties under StrictMode (#115) (`118b2d0`)

## 0.5.2

### Patch Changes

- Automated patch release: fix(installer): upgrade legacy 1.0.0 auto-heal helper app on reinstall (#110) (`0573ceb`)

## 0.5.1

### Patch Changes

- Automated patch release: perf(runtime): compress embedded host CSS with lossless dictionary (OPT-18) (#105) (`1bb1b6b`)

## 0.5.0

### Minor Changes

- f356dcf: feat(runtime): add OS color-scheme auto-follow and lightweight appearance preferences (OPT-15)

## 0.4.2

### Patch Changes

- Automated patch release: refactor(css): consolidate host dark overrides via Token-First variables (OPT-14) (#98) (`746bb7b`)

## 0.4.1

### Patch Changes

- Automated patch release: refactor(runtime): modularize engine-template into build-time modules (OPT-13) (#96) (`a61c684`)

## 0.4.0

### Minor Changes

- 36b6616: Phase 3 milestone release (`v0.4.0`): Hook v4 with payload SHA-256 integrity & write locks, L1/L2 selector health monitoring & graceful fallback, ASAR protocol versioning (`proto=4`) with JS/Python parity, modular macOS/Windows installers derived from `engine-files.json`, default `notify` auto-heal mode, and locally signed macOS `AntigravityThemeAutoHeal.app`.

## 0.3.12

### Patch Changes

- Automated patch release: feat(autoheal): default to notify mode and add macOS Helper App (#91) (`5c28c9a`)

## 0.3.11

### Patch Changes

- Automated patch release: feat(installer): modularize install scripts and derive manifests from engine-files.json (#89) (`3545b3e`)

## 0.3.10

### Patch Changes

- Automated patch release: feat(core): enforce ASAR protocol version and cross-engine parity (#87) (`d582ebd`)

## 0.3.9

### Patch Changes

- Automated patch release: feat(runtime): split selector registry, add health probe and L1/L2 degradation (#85) (`445af33`)

## 0.3.8

### Patch Changes

- Automated patch release: feat(core): upgrade to Hook v4 (proto=4) and add payload trust boundary (#83) (`235344e`)

## 0.3.7

### Patch Changes

- Automated patch release: test(asar): add negative corruption tests and dual-line test summary (#78) (`058e43b`)

## 0.3.6

### Patch Changes

- 99c2896: Allow transitional `engine-files.json`, single-level `lib/*.{sh,ps1}`, and `i18n/*.{sh,ps1}` files across all updater allowlist checkpoints (`assertStagingAllowlist`, `applyUpdate`, and `copyDirContents`) so `>= v0.3.5` installations can self-update cleanly to `v0.5.0`.

## 0.3.5

### Patch Changes

- 8d91671: Prevent floating portal rules from painting transparent Settings dropdown backdrops, overlays, and positioner wrappers opaque while keeping dropdown menus and submenus 100% opaque.

## 0.3.4

### Patch Changes

- Automated patch release: chore(host): sync verifiedHostVersion to 2.38.0 (#66) (`903f31c`)

## 0.3.3

### Patch Changes

- 734c512: Unify all floating menus, submenus, popovers, dropdowns, and confirmation modals to 100% opaque surfaces and restore visible hover/focus backgrounds on secondary modal buttons such as Cancel.

## 0.3.2

### Patch Changes

- 5e9382f: Prevent confirmation dialogs and nested Base UI submenus from bleeding background text through by excluding dialog popups from `[data-base-ui-portal]` popover rules and raising modal/popover surface opacity.

## 0.3.1

### Patch Changes

- ae706a6: Harden Windows `install.ps1`: enable `Set-StrictMode -Version Latest`, quote empty arguments as `""` in `Format-CmdArg`, decode OEM output for Windows system commands (`schtasks.exe`), relaunch using the current PowerShell host executable (`Get-CurrentPowerShellExe`), align the running-client close prompt default to `Y` with `install.sh`, unregister scheduled tasks before deleting theme/engine directories even if theme files are locked, and separate final-verify rollback execution from failure reporting.
- 6baf136: Skip full-document modal and maximize-button `querySelectorAll` scans in `structObs` during streaming frames unless added or removed nodes match modal or maximize-pane selectors, and merge the duplicate maximize-button queries into `syncMaximizeControls`.
- 5b36ce4: Replace the boolean runtime singleton guard with versioned `window.__antigravityThemeEngine` lifecycle management (`dispose()` via `AbortController`, observer disconnects, timer/DOM/guard cleanup, and `pagehide` listener) and consolidate repeated toolbar and modal DOM selectors.

## 0.3.0

### Minor Changes

- fc81f60: Upgrade desktop ASAR hook to `v3`: resolve theme payloads strictly from absolute `electron.app.getPath('userData')` and platform `HOME`/`APPDATA` paths instead of `process.resourcesPath`, stop writing `Resources/custom-theme` into the Antigravity application bundle, and clean up legacy bundle theme directories during install/uninstall so subsequent hot-updates require zero bundle write privileges.
- 9c79d30: Add English default CLI output with automatic Chinese (`zh*`) localization to `install.sh` and `install.ps1` (overridable via `AGT_LANG`), and ship English `check-update.command` / `check-update.bat` launchers alongside `检查更新.command` / `检查更新.bat`.

### Patch Changes

- 136a4f6: Write stock ASAR backups atomically with hash verification and metadata backfill, fsync rebuilt ASAR archives before closing, and report truthful rollback results without rolling back an unmodified `app.asar`.
- f63a9a9: Classify `install.sh` bundle write failures into `EPERM`, `EROFS`, and `EACCES` (exiting with code `3`) with actionable macOS App Management (`系统设置 → 隐私与安全性 → App 管理`), read-only volume/SIP, and `sudo` guidance instead of prompting with a generic error.
- 9df21a2: Require explicit `AGT_NODE_OK` token and a 10-second timeout during installer JS runtime probes, probe runtimes only in engine modes, parse `core/updater.js --format env` in a single invocation, and report `RunAsNode` fuse state in `doctor`.
- 2124ee2: Make hot updates transactional in `core/updater.js` (`applyUpdate` stages and verifies all target files before swapping them, commits `manifest.json` strictly last, and rolls back swapped files in reverse order on failure) and check target write permissions prior to downloading updates in `install.sh` and `install.ps1`.
- 5826d71: Register Windows auto-heal scheduled tasks using `Register-ScheduledTask` with interactive current-user logon + 4-hour triggers, battery execution settings, a 10-minute execution limit, and `conhost.exe --headless` support on Windows 11 22H2+, migrating prior `schtasks` definitions cleanly.
- ee7fdd8: Populate host base/dark stylesheets lazily on first activation, deduplicate constant tokens across variants, and compact embedded CSS in `current.js`.
- 19d424a: Route all frosted-glass `backdrop-filter` declarations through custom properties cleared under `prefers-reduced-transparency: reduce`, including the theme switcher dropdown.
- 6ba5bff: Revalidate cached, fetched, and DOM-stored release URLs against `https://github.com/<owner>/<repo>/releases...` before rendering or opening the update banner, falling back to the repository's `/releases/latest` page.
- 60a9e1f: Leave native titlebar, theme color, and modal chrome untouched while in Stock mode, restore once on Stock switch, and add `oklch()` / `lab()` support to runtime color parsing.
- eaa5d2c: Restore a visible `:focus-visible` ring on the titlebar theme switcher button and menu items, and include the update banner as a keyboard-reachable `menuitem` in the dropdown menu.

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
