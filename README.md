# Antigravity Theme

[![CI Gates](https://github.com/Django9944/antigravity-theme/actions/workflows/ci.yml/badge.svg)](https://github.com/Django9944/antigravity-theme/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/Django9944/antigravity-theme?label=Release&color=1666aa)](https://github.com/Django9944/antigravity-theme/releases)
[![npm Version](https://img.shields.io/npm/v/%40django9944%2Fantigravity-theme?label=npm&color=cb3837)](https://www.npmjs.com/package/@django9944/antigravity-theme)
[![Live Preview Workbench](https://img.shields.io/badge/Live_Preview-3--Pane_Workbench-005697)](https://django9944.github.io/antigravity-theme/preview/)
[![Accessibility](https://img.shields.io/badge/Contrast-APCA_%2B_WCAG_2.1_Verified-00753f)](./tests/contrast.test.ts)
[![Color Space](https://img.shields.io/badge/Tokens-OKLCH_%2B_W3C_DTCG-6355a2)](./src/palettes/)
[![License: MIT](https://img.shields.io/badge/License-MIT-383f47.svg)](./LICENSE)

> **English** | [简体中文](./README.zh-CN.md) · **[Launch Live Interactive 3-Pane Preview Workbench ↗](https://django9944.github.io/antigravity-theme/preview/)**
>
> **[Vision](./VISION.md) · [Agents Guide](./AGENTS.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Code of Conduct](./CODE_OF_CONDUCT.md) · [Discussions](https://github.com/Django9944/antigravity-theme/discussions)**

**Antigravity Theme** (`@django9944/antigravity-theme`) is an **OKLCH Matte & Aurora Glass theme system** (**7 celestial families × Dark / Light = 14 variants + non-intrusive `Stock` reset**) paired with a **non-resigning macOS & Windows desktop installer** built exclusively for the **Antigravity 2.0 Agent Desktop App**. Install in one click: `_CodeSignature`, `Info.plist`, and the main executable stay untouched so normal app launch and macOS TCC permissions persist via the app's `designated requirement` (while full bundle `CodeResources` seal verification reflects the local `app.asar` patch until `--uninstall`; see [Code signature impact](./SECURITY.md#code-signature-impact)), switch themes live from the floating top-right capsule, or export deterministic W3C DTCG / CSS / Shiki / Mermaid design tokens.

> [!NOTE]
> **Scope Boundary**: Purpose-built exclusively for the **Antigravity 2.0 Agent Desktop App** (Left-hand Sidebar · Chat Canvas · Auxiliary Pane). It is not a code editor theme (excludes Antigravity IDE, VS Code, and other code editors).

<div align="center">
  <a href="https://django9944.github.io/antigravity-theme/preview/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./preview/hero-dark.svg" />
      <img src="./preview/hero-light.svg" alt="Antigravity Theme — 7 OKLCH Theme Families &amp; 3-Pane Desktop Preview" width="100%" />
    </picture>
  </a>
</div>

## Quick Start — Desktop App (macOS & Windows)

### 3-Step Desktop Onboarding

1. **Download**: Grab **`antigravity-theme-v0.5.15-macos.zip`** or **`antigravity-theme-v0.5.15-windows.zip`** from [GitHub Releases](https://github.com/Django9944/antigravity-theme/releases) and extract it.
2. **One-Click Install (Double-Click Launchers)**:

| Action | macOS (`Antigravity.app`) | Windows (`%LOCALAPPDATA%\Programs\Antigravity`) |
| :--- | :--- | :--- |
| **Install / Apply Theme** | Double-click `install.command` | Double-click `install.bat` |
| **Check for Updates** | Double-click `检查更新.command` | Double-click `检查更新.bat` |
| **Restore Original (`Stock`)** | Double-click `uninstall.command` | Double-click `uninstall.bat` |

3. **Switch Themes & Appearance Inside Antigravity**: Restart Antigravity (**Orbital** is enabled by default). Hover or click the **top-right floating theme capsule** to switch live across all 7 families, toggle **Follow System vs. Host Appearance** (`外观: 跟随系统` / `跟随宿主`), cycle **Glass Intensity** (`Default` / `Subtle` / `Solid` — automatically overridden by OS `prefers-reduced-transparency: reduce` with opaque surfaces), or select **`Stock`** to revert to the native un-themed UI without uninstalling. By default, Dark/Light mode follows Antigravity `Settings -> Appearance`.

### Advanced CLI & Auto-Heal Commands

For terminal power users, CI verification, or enabling silent auto-reapply after Antigravity host updates:

**macOS (`install.sh` — `Hook v4`)**

```bash
./install.sh --install                    # Backup stock app.asar, inject Hook v4, deploy current.{css,js} (defaults to notify mode)
./install.sh --doctor                     # Read-only ASAR compatibility, anchor & SHA-256 block integrity check
./install.sh --enable-auto-heal           # Switch to auto mode, build AntigravityThemeAutoHeal.app, register LaunchAgent
./install.sh --disable-auto-heal          # Switch back to notify mode & unload LaunchAgent (keeps Helper App & logs)
./install.sh --rebuild-auto-heal-helper   # Force rebuild and ad-hoc re-sign AntigravityThemeAutoHeal.app (changes CDHash)
./install.sh --update                     # Download latest release, verify SHA256SUMS.txt.sig, hot-patch if hook unchanged
./install.sh --uninstall                  # Byte-exact stock restore & remove LaunchAgent, Helper App, engine dir, and theme dir
```

**Windows (`install.ps1` — `Hook v4`)**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1                     # Install & deploy payloads
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Doctor             # Read-only ASAR diagnostic
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -EnableAutoHeal     # Register logon + 4-hour periodic auto-heal tasks
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -DisableAutoHeal    # Remove scheduled auto-heal tasks without uninstalling
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Update             # Verified self-update
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall          # Restore stock & cleanup tasks, engine dir, and theme dir
```

> [!TIP]
> **Preference Persistence**: Theme family, system dark/light follow (`followSystemColorScheme`), and glass intensity (`glassIntensity`) selected via the top-right floating capsule persist across host `localStorage` and `window.nativeStorage` through `--update` upgrades and host auto-heals, while CLI policies (`payload.policy` and `autoheal`) persist in `<themeDir>/prefs.json`.

### First-Run Notes

- **macOS Gatekeeper Quarantine**: Extracted release ZIPs carry `com.apple.quarantine`. Either Right-Click -> **Open** `install.command` on first launch, or clear quarantine on the extracted folder before running:

```bash
  xattr -dr com.apple.quarantine ./antigravity-theme-*-macos
```
- **macOS "App Management" Permission & Background Auto-Heal**: Modifying `/Applications/Antigravity.app` requires granting Terminal (or the launcher app) access under **System Settings -> Privacy & Security -> App Management**. macOS restricts background `LaunchAgent` processes from writing inside `/Applications/*.app`: if an Antigravity host upgrade resets `app.asar`, `--auto-heal` may log `PERMISSION_DENIED` rather than silently failing — double-click `install.command` or run `./install.sh --install` interactively to re-apply.
- **Windows Mark-of-the-Web (SmartScreen / Execution Policy)**: Before extracting `antigravity-theme-v<ver>-windows.zip`, right-click the ZIP -> **Properties** -> check **Unblock** -> **OK** (or run `Unblock-File .\antigravity-theme-v*-windows.zip` in PowerShell).

### Write Locations & Complete Removal

Antigravity Theme (`Hook v4`) writes only to the locations below and never modifies `Info.plist` or `_CodeSignature`:

| Artifact / Purpose | macOS Path | Windows Path |
| :--- | :--- | :--- |
| **Host Loader Entry (`app.asar`)** | `/Applications/Antigravity.app/Contents/Resources/app.asar` | `%LOCALAPPDATA%\Programs\Antigravity\resources\app.asar` |
| **Theme Runtime Payloads (`current.{css,js}`)** | `~/Library/Application Support/Antigravity/custom-theme/` | `%APPDATA%\Antigravity\custom-theme\` |
| **Stock Backup & Metadata (`app.asar.stock{,.json}`)** | `~/Library/Application Support/Antigravity/custom-theme-backup/` | `%APPDATA%\Antigravity\custom-theme-backup\` |
| **Stable Auto-Heal Engine (`engine/`)** | `~/Library/Application Support/antigravity-theme/engine/` | `%LOCALAPPDATA%\antigravity-theme\engine\` |
| **macOS Auto-Heal Helper App** | `~/Library/Application Support/antigravity-theme/AntigravityThemeAutoHeal.app` | — |
| **Auto-Heal Trigger** | `~/Library/LaunchAgents/com.django9944.antigravity-theme.autoheal-helper.plist` | Scheduled Tasks: `AntigravityTheme-AutoHeal` & `AntigravityTheme-AutoHeal-Periodic` |
| **Auto-Heal Logs & Alert State** | `~/Library/Application Support/Antigravity/{custom-theme-autoheal.log,autoheal-notify.state}` | `%APPDATA%\Antigravity\{custom-theme-autoheal.log,autoheal-notify.state}` |

Running `--uninstall` (macOS) or `-Uninstall` (Windows) strips the hook cleanly from the current `app.asar` (falling back to `app.asar.stock` only when `app.asar.stock.json` confirms the matching host version and SHA-256), deletes the `custom-theme/` payloads, removes the `engine/` copy, and unregisters/deletes both current and legacy LaunchAgents / Scheduled Tasks. To also wipe leftover backups and logs manually after uninstalling:

```bash
# macOS optional cleanup of backup & auto-heal logs
rm -rf ~/Library/Application\ Support/Antigravity/custom-theme-backup ~/Library/Application\ Support/Antigravity/custom-theme-autoheal.log ~/Library/Application\ Support/Antigravity/autoheal-notify.state ~/Library/Application\ Support/antigravity-theme
```

```powershell
# Windows optional cleanup of backup & auto-heal logs
Remove-Item -Recurse -Force "$env:APPDATA\Antigravity\custom-theme-backup", "$env:APPDATA\Antigravity\custom-theme-autoheal.log", "$env:APPDATA\Antigravity\autoheal-notify.state", "$env:LOCALAPPDATA\antigravity-theme" -ErrorAction SilentlyContinue
```

### Troubleshooting

- **Start with a read-only check**: Run `./install.sh --doctor` (macOS) or `install.ps1 -Doctor` (Windows) to inspect patch status, anchor match, integrity bounds, fuse state, auto-heal status, and recent auto-heal log lines without modifying files.
- **`PERMISSION_DENIED` / `Operation not permitted` (exit code `3`)**: Grant **App Management** permission in macOS System Settings, close Antigravity if it holds a file lock on Windows, or move Antigravity out of a read-only DMG mount into `/Applications`.
- **`ANCHOR_MISSING` (exit code `2`)**: A host Antigravity update changed the window bootstrap anchor. Run `--update` / `-Update` to pull an updated compatible theme release, or check [Releases](https://github.com/Django9944/antigravity-theme/releases).
- **`Fuse Integrity: Enabled (BLOCKED)`**: Upstream enabled Electron ASAR integrity validation fuse; the installer refuses to patch to avoid crashing the host app. Uninstall/wait for an upstream-compatible strategy.
- **Signature / checksum verification failed (exit code `4`)**: Do not apply partial/unverified downloads; re-download the matching platform ZIP, `SHA256SUMS.txt`, and `SHA256SUMS.txt.sig` from official [GitHub Releases](https://github.com/Django9944/antigravity-theme/releases) and verify manually per [`SECURITY.md`](./SECURITY.md#release-signing-keys).
- **ASAR hook protocol mismatch (`PROTOCOL_MISMATCH`, exit code `5`)**: The host `app.asar` contains a newer hook protocol (`proto > SUPPORTED_PROTOCOL`) than this installer supports. Upgrade/uninstall using a matching newer release; read-only `--doctor` / `inspect` continue reporting diagnostics fail-open.
- **Payload integrity blocked (`block` policy, exit code `6`)**: `current.css` or `current.js` failed SHA-256 verification against `<themeDir>/integrity.json` under `--payload-policy=block` (`-PayloadPolicy block`); the installer aborted and rolled back payloads before touching `app.asar`.

#### Auto-Heal Modes & macOS Helper App

Fresh installations default to **`notify` mode** (no unsolicited background LaunchAgent or Scheduled Task is registered). Users who previously opted in keep `auto` mode across upgrades and reinstalls.

| Mode (`Auto-Heal Mode`) | Meaning & Persistence | Trigger Timing | Trade-offs / Risk |
| :--- | :--- | :--- | :--- |
| **`notify`** | Persisted in `<themeDir>/prefs.json` (`autoheal.mode = "notify"`) after install | `--check-update` / `-CheckUpdate` and manual `--auto-heal` / `-AutoHeal` detect `CLEAN` or `PATCHED_LEGACY`, log `event=autoheal.pending`, and prompt to re-apply without modifying `app.asar`; `--doctor` displays status read-only | Lowest background footprint; requires running install manually after a host upgrade resets `app.asar` |
| **`notify (on-demand)`** | Effective fallback when no `prefs.json` `autoheal.mode` and no background trigger exist yet | Same explicit on-demand inspection path (`--check-update`, manual `--auto-heal`, read-only `--doctor`) | Zero background agents or tasks created until you opt in |
| **`auto`** | Persisted `autoheal.mode = "auto"` (or existing enabled LaunchAgent / Scheduled Task preserved across upgrade) | Background `LaunchAgent` (`WatchPaths` via `AntigravityThemeAutoHeal.app` on macOS) or Scheduled Task (Windows logon + 4h periodic) automatically re-injects when a host update overwrites `app.asar` | Modifies `app.asar` automatically in the background; fails cleanly (`PERMISSION_DENIED` exit `3`) if App Management permission is missing |
| **`notify (legacy-off)`** | Explicit opt-out via `--disable-auto-heal` / `-DisableAutoHeal` (`disabledByUser = true`) | Same read-only `--doctor` reporting and explicit pending log checks; preserves `custom-theme-autoheal.log` and `AntigravityThemeAutoHeal.app` | Keeps logs and macOS App Management CDHash intact so re-enabling later needs no re-authorization |

- **Switching modes**: Enable automatic background recovery with `./install.sh --enable-auto-heal` (`install.ps1 -EnableAutoHeal` on Windows); disable it while retaining logs and the macOS Helper App with `./install.sh --disable-auto-heal` (`install.ps1 -DisableAutoHeal`).
- **macOS `AntigravityThemeAutoHeal.app` App Management one-time authorization**:
  1. When `--enable-auto-heal` runs, macOS builds a minimal local bundle `~/Library/Application Support/antigravity-theme/AntigravityThemeAutoHeal.app` (using Xcode CLT `clang` or system `/usr/bin/osacompile`, ad-hoc signed with identifier `com.django9944.antigravity-theme.autoheal-helper`) — no prebuilt Mach-O binary is shipped in release ZIPs.
  2. Open **System Settings -> Privacy & Security -> App Management** and toggle on **AntigravityThemeAutoHeal.app** once.
  3. Upgrades and reinstalls reuse the existing `.app` without rebuilding so its CDHash and macOS permission stay intact; only `--rebuild-auto-heal-helper` forces a rebuild (requiring re-authorization), and `--auto-heal` refuses execution (exit `3`, `event=autoheal.unsafe_engine_dir`) unless the `engine/` directory has mode `0700` owned by you.

#### Python Fallback Engine (`core/asar_patcher.py`) Support Scope

- **macOS (`install.sh`)**: Automatically uses Node.js when available (system `node` or Antigravity's embedded Electron binary via `ELECTRON_RUN_AS_NODE=1`) and falls back to `python3` running `core/asar_patcher.py` for offline ASAR operations (`inspect`, `inject`, `strip`, `verify-patched`, `verify-clean`, `doctor`). Online self-update and Ed25519 signature verification (`--update`) always require Node.js (`core/updater.js`).
- **Windows (`install.ps1`)**: Uses Antigravity's embedded Node.js runtime or system `node`. `core/asar_patcher.py` is not bundled in the Windows release archive; cross-implementation parity checks skip cleanly when `python3` is not installed.

#### Installer & ASAR Engine Exit Codes

| Exit Code | Meaning | Typical Cause |
| :---: | :--- | :--- |
| `0` | Success | Operation (or read-only check) succeeded |
| `1` | General failure | Invalid CLI argument, missing required file, or write-lock timeout (`30s`) |
| `2` | Doctor check failed / Anchor missing | Host ASAR missing bootstrap anchor, Fuse integrity enabled, or invalid ASAR integrity bounds |
| `3` | Permission failure | macOS TCC `EPERM`, read-only DMG (`EROFS`), or file/ACL lock (`EACCES`) |
| `4` | Remote bundle verification failed | Ed25519 signature, `SHA256SUMS.txt`, or release allowlist validation error |
| `5` | Protocol mismatch | Write action (`inject`/`strip`) encountered `proto > SUPPORTED_PROTOCOL` |
| `6` | Local payload integrity failure | `block` policy detected tampered or missing payload against `integrity.json` before `app.asar` injection |

## Theme Families (7 Families × Dark / Light = 14 Variants + `Stock`)

| Family | Dark ID | Light ID | Primary Accent & Hue | Visual Character & Material |
| :--- | :--- | :--- | :--- | :--- |
| **Orbital** *(Flagship)* | `antigravity-dark` | `antigravity-light` | `OKLCH 255°` Cobalt | Slate/Cloud Matte Glass · Weightless Cobalt |
| **Prism** *(Spectral)* | `antigravity-prism-dark` | `antigravity-prism-light` | `256°` Spectral 4-Point Aurora | Deep Indigo Slate & Porcelain · Multi-point Aurora |
| **Zenith** *(Azure)* | `antigravity-zenith-dark` | `antigravity-zenith-light` | `236°` Cerulean & Sky Azure | Deep Ocean & Clear Azure Aurora Glass |
| **Lagoon** *(Teal)* | `antigravity-lagoon-dark` | `antigravity-lagoon-light` | `184°` Emerald & Mineral Teal | Deep Lagoon & Aqua Mineral Teal Glass |
| **Solar** *(Amber)* | `antigravity-solar-dark` | `antigravity-solar-light` | `42°` Obsidian & Horizon Amber | Solar Flare & Warm Horizon Amber Glass |
| **Nova** *(Crimson)* | `antigravity-nova-dark` | `antigravity-nova-light` | `16°` Burgundy & Blush Rose | Deep Burgundy & Rose Nova Aurora Glass |
| **Nebula** *(Violet)* | `antigravity-nebula-dark` | `antigravity-nebula-light` | `294°` Twilight Plum & Lavender | Twilight Indigo & Soft Lavender Nebula Glass |
| **Stock** *(Runtime only)* | `stock` | `stock` | Native Host | Non-intrusive strip in `current.js` restoring stock UI |

Try every variant, toggle Aurora mesh backdrops, inspect Settings modals, transparent Portal dropdowns, nested submenus, confirmation `alertdialog` overlays, and built-in browser split-pane mode, test `#FFFFFF` / `#000000` worst-case wallpapers, and verify `Reduced Transparency` live in the **[Interactive 3-Pane Preview Workbench ↗](https://django9944.github.io/antigravity-theme/preview/)**.

## Why Antigravity Theme? (Architecture & Safety Highlights)

- **Perceptual `OKLCH` + Quantitative `APCA`/`WCAG 2.1` Gates**: Every variant across all 14 palettes passes automated `APCA` (`L1 ≥ 75`, `L2 ≥ 60`, `L3 ≥ 45`) and `WCAG 2.1` checks against pure `#FFFFFF` / `#000000` worst-case backdrops, plus opaque `@media (prefers-reduced-transparency: reduce)` fallbacks.
- **Non-Resigning ASAR Header Injection (`core/asar-patcher.js`, `Hook v4`)**: Rebuilds the ASAR header JSON and per-file / 4 MB multi-block SHA-256 integrity hashes cleanly while leaving `Info.plist`, the main binary, and `_CodeSignature` untouched so normal launch and macOS Accessibility/Screen Recording TCC permissions stay intact via the app's `designated requirement`. Full bundle `CodeResources` seal verification fails while `app.asar` is patched (`--uninstall` restores clean verification).
- **Self-Healing & Smart Updater (`core/updater.js`)**: Verifies `SHA256SUMS.txt` before applying updates, performs zero-restart hot CSS/JS swaps when `hookVersion` is unchanged, heals stale stock backups, and restores `app.asar.stock` byte-for-byte on `--uninstall`.
- **Dual Upstream CI Watch**: `.github/workflows/upstream-sync.yml` tracks official Antigravity CSS variables weekly, while `.github/workflows/antigravity-watch.yml` tests real Electron `app.asar` compatibility daily.
- **Single-Pipeline Design Token Exports (`@django9944/antigravity-theme`)**: Compiles deterministic `theme.json` (W3C DTCG), `variables.css` (`--color-*` & `--agy-*`), `code-theme.json` (Shiki), `mermaid.json`, and `dist/runtime/current.{css,js}` from one TypeScript `SemanticIR` source.

### Code Signature & Affected Deployment Scenarios

Because patching `app.asar` modifies a sealed resource listed in `Contents/_CodeSignature/CodeResources` (see [`SECURITY.md#code-signature-impact`](./SECURITY.md#code-signature-impact)), do not deploy the desktop ASAR patcher in environments that strictly enforce full bundle seal verification:

| Deployment Scenario | Impact & Guidance |
| :--- | :--- |
| **MDM-managed enterprise devices** | Device compliance policies enforcing `codesign --verify --deep --strict` will flag the modified `app.asar`. |
| **Security & EDR software relying on signature verification** | Endpoint agents auditing full app-bundle `CodeResources` seals may quarantine or block the modified bundle. |
| **Secondary redistribution requiring notarization** | Apple notarization verifies the complete sealed bundle; modified `.app` bundles cannot be notarized or redistributed as-is. |

## Release Assets & NPM Package Exports

| Asset | Audience | Contents |
| :--- | :--- | :--- |
| `antigravity-theme-v<ver>.zip` | Design systems & token consumers | `dist/` (14 variants DTCG/CSS/Shiki/Mermaid + `runtime/`), `LICENSE`, `README*`, `CHANGELOG.md` |
| `antigravity-theme-v<ver>-macos.zip` | macOS desktop users | `install.sh`, `lib/*.sh`, `i18n/*.sh`, `*.command`, `manifest.json`, `engine-files.json`, `core/{package.json,asar-patcher.js,asar_patcher.py,hook-body.js,updater.js}`, `dist/runtime/` |
| `antigravity-theme-v<ver>-windows.zip` | Windows desktop users | `install.ps1`, `lib/*.ps1`, `i18n/*.ps1`, `*.bat`, `manifest.json`, `engine-files.json`, `core/{package.json,asar-patcher.js,hook-body.js,updater.js}`, `dist/runtime/` |
| `SHA256SUMS.txt` | All users & updater | Unified SHA-256 checksums covering all three release archives |
| `SHA256SUMS.txt.sig` | Anyone verifying a download | Ed25519 signature over the exact bytes of `SHA256SUMS.txt` (one line of base64) |

### Verifying a Download

Signed releases ship `SHA256SUMS.txt.sig`, and every ZIP and the npm tarball has a GitHub build provenance attestation. The public keys are listed in [`SECURITY.md`](./SECURITY.md#release-signing-keys) and in `releaseSigningKeys` of the repository's [`manifest.json`](./manifest.json). Take the key from the repository, not from the archive you are checking. Run these in the folder with the downloaded files:

```bash
# 1) Signature (Node.js 18+); replace <publicKey> with the base64 key from SECURITY.md
node -e 'const c=require("crypto"),f=require("fs");const k=c.createPublicKey({key:Buffer.from(process.argv[1],"base64"),format:"der",type:"spki"});const s=Buffer.from(f.readFileSync("SHA256SUMS.txt.sig","utf8").trim(),"base64");const ok=c.verify(null,f.readFileSync("SHA256SUMS.txt"),k,s);console.log(ok?"OK":"BAD");if(!ok)process.exitCode=1' '<publicKey>'

# 2) Checksums of the archives you downloaded
shasum -a 256 -c SHA256SUMS.txt --ignore-missing    # Linux: sha256sum -c SHA256SUMS.txt --ignore-missing

# 3) Build provenance (GitHub CLI)
gh attestation verify antigravity-theme-v<ver>-macos.zip --repo Django9944/antigravity-theme
```

OpenSSL 3 works too (macOS ships LibreSSL, which lacks Ed25519; use `brew install openssl@3`). Save the PEM key from `SECURITY.md` as `release-signing.pub.pem`, then run `base64 -d < SHA256SUMS.txt.sig > sig.bin && openssl pkeyutl -verify -pubin -inkey release-signing.pub.pem -rawin -in SHA256SUMS.txt -sigfile sig.bin`.

The self-updater enforces Ed25519 signature verification (`SHA256SUMS.txt.sig`) against locally installed `releaseSigningKeys`, `SHA256SUMS.txt` checksums, exact platform asset names, and file allowlists; see [`SECURITY.md`](./SECURITY.md#release-signing-keys) for key rotation and the one-time `0.2.x` bootstrap window.

- **NPM Package**: [`@django9944/antigravity-theme`](https://www.npmjs.com/package/@django9944/antigravity-theme) (`pnpm add @django9944/antigravity-theme`)
- **NPM Manifest Index**: [`dist/manifest.json`](./dist/manifest.json) (`@django9944/antigravity-theme/manifest.json`)
- **NPM Desktop Runtime Bundle**: `@django9944/antigravity-theme/runtime/current.css` · `@django9944/antigravity-theme/runtime/current.js`
- **NPM Per-Variant Tokens**: `@django9944/antigravity-theme/<variant-id>/{variables.css,theme.json,code-theme.json,mermaid.json}`

## Project Status & Local Development

- **Current Version**: `v0.5.15`
- **Distribution**: [GitHub Releases](https://github.com/Django9944/antigravity-theme/releases) (`ZIP` bundles + `SHA256SUMS.txt`) & [npm (`@django9944/antigravity-theme`)](https://www.npmjs.com/package/@django9944/antigravity-theme)
- **License**: [MIT License](./LICENSE)

### Known-Good Version Matrix

| Host Version | Theme Version | Minimum Direct-Upgrade Version | Verified Date | Source |
| :--- | :--- | :--- | :--- | :--- |
| `2.38.0` | `v0.5.0` | `v0.3.5` | `2026-12-07` | Real-host macOS + `antigravity-watch.yml` |
| `2.38.0` | `v0.4.0` | `v0.3.5` | `2026-12-07` | Real-host macOS + `antigravity-watch.yml` |
| `2.38.0` | `v0.3.5` | `v0.2.8` | `2026-12-06` | Real-host macOS + `antigravity-watch.yml` |
| `2.38.0` | `v0.3.4` | `v0.2.8` | `2026-12-04` | `antigravity-watch.yml` (PR #66) |

```bash
pnpm install
pnpm typecheck
pnpm build            # Compile 14 OKLCH variants + dist/runtime/current.{css,js}
pnpm lint             # Biome lint across src/, core/, scripts/, tests/ (zero-suppression delta)
pnpm audit:css        # Bidirectional host CSS selector audit (hit-rate & transparent Portal guard)
pnpm check:docs       # Verify code-signature & governance claim accuracy across docs
pnpm test             # Run DTCG/CSS schema, APCA/WCAG contrast, Shiki & script tests (Vitest)
pnpm test:asar        # Run standalone cross-platform ASAR, updater & sandbox tests
pnpm test:summary     # Emit dual-line Vitest + ASAR check counts
pnpm doctor           # Inspect local Antigravity.app ASAR compatibility
pnpm check:host-compat -- --json
pnpm pack:release     # Stage & verify standard, -macos.zip, -windows.zip + SHA256SUMS.txt
pnpm sync:readme      # Synchronize CHANGELOG.md history into README.md & README.zh-CN.md
pnpm preview          # Launch interactive 3-pane preview at http://127.0.0.1:4173/preview/
```

## Release History & Iteration Log

> Automatically synchronized from [`CHANGELOG.md`](./CHANGELOG.md) during each release (`pnpm sync:readme` / `pnpm ci:version`).

<!-- RELEASE_HISTORY:START -->

### [v0.5.15](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.15) (Latest Release)

- Automated patch release: build(deps-dev): bump the dev-dependencies group with 2 updates (#176) (`a3ceb84`)

### [v0.5.14](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.14)

- Automated patch release: fix(runtime): support localized and tiling maximized side-pane occlusion (#173) (`2e214eb`)

### [v0.5.13](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.13)

- Automated patch release: fix(autoheal): release write lock in finally block on Windows (#170) (`f7dd77c`)

### [v0.5.12](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.12)

- Automated patch release: chore(host): sync verifiedHostVersion to 2.43.0 (#164) (`116248a`)

### [v0.5.11](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.11)

- Automated patch release: fix(runtime): unify autoheal contracts, eliminate streaming rAF wakeups, and parallelize ASAR tests (#158) (`a6fbdd0`)

### [v0.5.10](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.10)

- Automated patch release: feat(runtime): add bilingual switcher i18n, platform alert commands, and migrate switcher styles to CSS (#156) (`1b9102a`)

### [v0.5.9](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.9)

- Automated patch release: chore(host): sync verifiedHostVersion to 2.41.3 (#146) (`241ec53`)

### [v0.5.8](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.8)

- Automated patch release: fix(runtime): move Windows/Linux fallback capsule to bottom-right and flip dropdown upward (#143) (`a51ce3b`)

### [v0.5.7](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.7)

- Automated patch release: refactor(runtime): deepen Token-First slimming in host-surfaces.css (#141) (`37efdf2`)

### [v0.5.6](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.6)

- Automated patch release: chore(host): sync verifiedHostVersion to 2.41.1 (#135) (`db1190d`)

### [v0.5.5](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.5)

- Automated patch release: feat(runtime): surface macOS auto-heal TCC alerts in theme switcher (#133) (`3696628`); refactor(core): split oversized runtime, palette, adapter, and test helper modules (#130) (`3c23076`)

### [v0.5.4](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.4)

- Automated patch release: refactor(runtime): fix 2.40.0 pane.maximize health, expand DOM fixtures, zero-warning lint, and polish doctor UX (#123) (`1664a4e`)

### [v0.5.3](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.3)

- Automated patch release: chore(host): sync verifiedHostVersion to 2.40.0 (#116) (`3386ce1`); fix(installer): guard missing Uninstall registry properties under StrictMode (#115) (`118b2d0`)

### [v0.5.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.2)

- Automated patch release: fix(installer): upgrade legacy 1.0.0 auto-heal helper app on reinstall (#110) (`0573ceb`)

### [v0.5.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.1)

- Automated patch release: perf(runtime): compress embedded host CSS with lossless dictionary (OPT-18) (#105) (`1bb1b6b`)

### [v0.5.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.0)

- f356dcf: feat(runtime): add OS color-scheme auto-follow and lightweight appearance preferences (OPT-15)

### [v0.4.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.4.2)

- Automated patch release: refactor(css): consolidate host dark overrides via Token-First variables (OPT-14) (#98) (`746bb7b`)

### [v0.4.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.4.1)

- Automated patch release: refactor(runtime): modularize engine-template into build-time modules (OPT-13) (#96) (`a61c684`)

### [v0.4.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.4.0)

- 36b6616: Phase 3 milestone release (`v0.4.0`): Hook v4 with payload SHA-256 integrity & write locks, L1/L2 selector health monitoring & graceful fallback, ASAR protocol versioning (`proto=4`) with JS/Python parity, modular macOS/Windows installers derived from `engine-files.json`, default `notify` auto-heal mode, and locally signed macOS `AntigravityThemeAutoHeal.app`.

### [v0.3.12](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.12)

- Automated patch release: feat(autoheal): default to notify mode and add macOS Helper App (#91) (`5c28c9a`)

### [v0.3.11](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.11)

- Automated patch release: feat(installer): modularize install scripts and derive manifests from engine-files.json (#89) (`3545b3e`)

### [v0.3.10](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.10)

- Automated patch release: feat(core): enforce ASAR protocol version and cross-engine parity (#87) (`d582ebd`)

### [v0.3.9](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.9)

- Automated patch release: feat(runtime): split selector registry, add health probe and L1/L2 degradation (#85) (`445af33`)

### [v0.3.8](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.8)

- Automated patch release: feat(core): upgrade to Hook v4 (proto=4) and add payload trust boundary (#83) (`235344e`)

### [v0.3.7](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.7)

- Automated patch release: test(asar): add negative corruption tests and dual-line test summary (#78) (`058e43b`)

### [v0.3.6](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.6)

- 99c2896: Allow transitional `engine-files.json`, single-level `lib/*.{sh,ps1}`, and `i18n/*.{sh,ps1}` files across all updater allowlist checkpoints (`assertStagingAllowlist`, `applyUpdate`, and `copyDirContents`) so `>= v0.3.5` installations can self-update cleanly to `v0.5.0`.

### [v0.3.5](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.5)

- 8d91671: Prevent floating portal rules from painting transparent Settings dropdown backdrops, overlays, and positioner wrappers opaque while keeping dropdown menus and submenus 100% opaque.

### [v0.3.4](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.4)

- Automated patch release: chore(host): sync verifiedHostVersion to 2.38.0 (#66) (`903f31c`)

### [v0.3.3](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.3)

- 734c512: Unify all floating menus, submenus, popovers, dropdowns, and confirmation modals to 100% opaque surfaces and restore visible hover/focus backgrounds on secondary modal buttons such as Cancel.

### [v0.3.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.2)

- 5e9382f: Prevent confirmation dialogs and nested Base UI submenus from bleeding background text through by excluding dialog popups from `[data-base-ui-portal]` popover rules and raising modal/popover surface opacity.

### [v0.3.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.1)

- ae706a6: Harden Windows `install.ps1`: enable `Set-StrictMode -Version Latest`, quote empty arguments as `""` in `Format-CmdArg`, decode OEM output for Windows system commands (`schtasks.exe`), relaunch using the current PowerShell host executable (`Get-CurrentPowerShellExe`), align the running-client close prompt default to `Y` with `install.sh`, unregister scheduled tasks before deleting theme/engine directories even if theme files are locked, and separate final-verify rollback execution from failure reporting.
- 6baf136: Skip full-document modal and maximize-button `querySelectorAll` scans in `structObs` during streaming frames unless added or removed nodes match modal or maximize-pane selectors, and merge the duplicate maximize-button queries into `syncMaximizeControls`.
- 5b36ce4: Replace the boolean runtime singleton guard with versioned `window.__antigravityThemeEngine` lifecycle management (`dispose()` via `AbortController`, observer disconnects, timer/DOM/guard cleanup, and `pagehide` listener) and consolidate repeated toolbar and modal DOM selectors.

### [v0.3.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.0)

- fc81f60: Upgrade desktop ASAR hook to `v3`: resolve theme payloads strictly from absolute `electron.app.getPath('userData')` and platform `HOME`/`APPDATA` paths instead of `process.resourcesPath`, stop writing `Resources/custom-theme` into the Antigravity application bundle, and clean up legacy bundle theme directories during install/uninstall so subsequent hot-updates require zero bundle write privileges.
- 9c79d30: Add English default CLI output with automatic Chinese (`zh*`) localization to `install.sh` and `install.ps1` (overridable via `AGT_LANG`), and ship English `check-update.command` / `check-update.bat` launchers alongside `检查更新.command` / `检查更新.bat`.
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

### [v0.2.8](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.8)

- 92f9937: Enforce Ed25519 release signature verification, exact platform asset matching, ZIP central-directory safety checks, manifest schema validation, and platform file allowlists in `core/updater.js` (fail closed on verification failure with exit code 4).

### [v0.2.7](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.7)

- baa06ad: GitHub releases now include `SHA256SUMS.txt.sig`, an Ed25519 signature over `SHA256SUMS.txt`, plus build provenance attestations for every ZIP and the npm tarball. The desktop `manifest.json` lists the public keys in `releaseSigningKeys`, and the README explains how to verify a download by hand. The updater does not require the signature yet.

### [v0.2.6](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.6)

- e9ab75a: Auto-heal now runs from a stable engine directory (`~/Library/Application Support/antigravity-theme/engine` on macOS, `%LOCALAPPDATA%\antigravity-theme\engine` on Windows) that every install refreshes, and existing LaunchAgents and scheduled tasks, including legacy ones, are repointed at it. This fixes macOS auto-heal failing silently with `Operation not permitted` and stale tasks restoring old theme files after a reinstall. Each run logs one timestamped result, a missing anchor is retried, and `--doctor` reports the auto-heal status.
- a2cda43: Uninstall no longer restores a stale `app.asar.stock` over an updated Antigravity host: it strips the hook from the current `app.asar`, uses the backup only when `app.asar.stock.json` confirms the same host version and SHA-256, and otherwise leaves `app.asar` untouched.

### [v0.2.5](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.5)

- Automated patch release: fix(scripts): normalize CHANGELOG preamble after changeset version (`d9df3ed`); test(scripts): add preview server security tests, parity gates, and align bilingual docs (`4c0005c`); perf(core): stream-parse ASAR headers, unify Windows backup path, and smooth auto-heal (`9791674`); fix(runtime): add WAI-ARIA menu keyboard nav, reduced-motion rules, and strict Stock scoping (`9dd3c65`); fix(installer): add Fuse guard to Python fallback, protect PS1 BOM, and unify check-update (`b127009`); fix(core): harden updater HTTPS redirect allowlist, payload caps, and staging tree checks (`a46698d`)

### [v0.2.4](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.4)

- Fix Aurora Mesh theme background disappearing when opening the built-in browser side panel (`data-has-browser-hole="true"`), sync `--shell` token with theme titlebar color, and fix `[data-testid="browser-omnibox-pill"]` specificity clash in Dark/Light modes.

### [v0.2.3](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.3)

- Automated patch release: perf(runtime): composite F16 voice animation and add F20 Windows periodic auto-heal (`73af415`); fix(runtime): capture proxied root style declarations in F9 xterm bridge (`54e7dc6`); perf(runtime): fast-path F9 property bridge and replace F6 wildcard selection (`e240f58`); chore(host): sync verifiedHostVersion to 2.36.0 (#11) (`223a440`)

### [v0.2.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.2)

- Automated patch release: fix(runtime): increase confirmation modal opacity and backdrop blur (`b9ad054`)

### [v0.2.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.1)

- **Desktop Runtime Polish & Performance**: Switched floating popups to pure-black shadows with theme-tinted frosted glass, unblocked overview panel and popup exit transitions, offloaded collapse blur, deduplicated the Hook v2 ASAR engine, and hardened installers.
- **Adaptive SVG Hero Previews & Governance Docs**: Added light/dark adaptive SVG hero previews (`preview/hero-{dark,light}.svg`), localized zh-CN release history sync, and aligned standalone repository governance docs.
- **Antigravity `2.35.2` Verification & Automated Release Pipeline**: Verified `app.asar` Hook v2 compatibility against Antigravity `2.35.2`, synced `verifiedHostVersion` & `.upstream-baseline.json`, and automated host-version PRs, upstream baseline sync PRs, and patch releases (`v0.2.x`).

### [v0.2.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.0)

- **7 Theme Families × Dark / Light (14 OKLCH Variants) + Stock Reset**: Expanded flagship `Orbital` (`antigravity-dark`, `antigravity-light`) with six celestial OKLCH families (`prism`, `zenith`, `lagoon`, `solar`, `nova`, `nebula` × Dark/Light), all passing APCA & WCAG 2.1 contrast gates plus non-intrusive `stock` restore.
- **Modular Semantic Desktop Runtime (`dist/runtime/current.{css,js}`)**: Added a SemanticIR-compiled desktop runtime featuring Aurora multi-layer mesh glass, floating top-right ghost switcher, dual media capsules, xterm ANSI bridge, and modal chrome polish.
- **Zero-Resign Cross-Platform ASAR Installer, Auto-Heal & Self-Updater**: Added `core/asar-patcher.js`, `core/updater.js`, macOS (`install.sh`, `*.command`, LaunchAgent auto-heal), and Windows (`install.ps1`, `*.bat`, Scheduled Task auto-heal) with SHA-256 integrity verification and byte-exact stock restore.
- **Upgraded 3-Pane Preview Workbench & 3-Archive Release Pipeline**: Added 7-family selector, Aurora mesh stage backdrop, and simulated ghost switcher to `preview/`; updated `pack-release.ts` to emit standard, `-macos.zip`, and `-windows.zip` with unified `SHA256SUMS.txt` plus daily `antigravity-watch.yml` CI monitoring.

### [v0.1.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.1.0)

- Initial OKLCH Design Token compiler and deterministic multi-format adapters (`theme.json`, `variables.css`, `code-theme.json`, `mermaid.json`).
- Option A (`ADR-006`) High-Opacity Matte Frosted Glass palettes: **Antigravity Dark (Orbital Slate Matte Glass)** and **Antigravity Light (Orbital Cloud Matte Glass)**.
- Interactive 3-pane Antigravity 2.0 Agent Desktop preview workbench (`preview/`).
- Automated schema, host CSS coverage, worst-case glass contrast (`APCA` + `WCAG 2.1`), L5 ring/border, DOM-stacked Diff, and Shiki Tier-1 code-fence regression test suite.

<!-- RELEASE_HISTORY:END -->

## Governance, Security & Community

| Topic | Entrypoint |
| :--- | :--- |
| Vision & Scope Guardrails (`What We Will Not Merge`) | [`VISION.md`](./VISION.md) |
| AI Agent Collaboration & Architecture Rules | [`AGENTS.md`](./AGENTS.md) |
| Contributing Guidelines & Human Ownership Policy | [`CONTRIBUTING.md`](./CONTRIBUTING.md) |
| Security Model, ASAR Trust Boundaries & Vulnerability Reporting | [`SECURITY.md`](./SECURITY.md) |
| Active Maintainers & Handover Checklist | [`MAINTAINERS.md`](./MAINTAINERS.md) |
| Community Code of Conduct | [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) |
| Third-Party Open-Source Notices | [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) |

## License

- Copyright (c) 2026 Django9944 and Antigravity Theme Contributors ([MIT License](./LICENSE) · [Third-Party Notices](./THIRD_PARTY_NOTICES.md)).
- **Disclaimer**: This is an independent, non-commercial open-source community theme project not affiliated with Google or Antigravity. Desktop ASAR patching modifies only local Electron UI resource metadata cleanly (`_CodeSignature` untouched) and includes full reversible uninstall & stock backup recovery.
