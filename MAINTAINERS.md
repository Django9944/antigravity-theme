# Maintainers

This document defines the active maintainers, operational responsibilities, and handover checklist required for sustainable project governance and the `v1.0.0` maturity gate (see [`VISION.md`](./VISION.md#v100-maturity-gates)).

## Active Maintainers

| Handle | Role | Scope | Status |
| :--- | :--- | :--- | :--- |
| `@Django9944` | Creator & Lead Maintainer | Core architecture, releases, security, CI/CD, host compatibility | Active |

*Looking for a second active maintainer (`v1.0.0` maturity gate). Contributors with sustained PR reviews and verified local desktop smoke runs are invited to open a Discussion.*

## Maintainer Responsibilities

| Area | Primary Activities | Required Access / Artifacts |
| :--- | :--- | :--- |
| **Release & Supply Chain** | Review Changeset release PRs, sign/verify `SHA256SUMS.txt.sig`, approve `production-release` deployments, audit npm OIDC provenance | GitHub `production-release` reviewer, Ed25519 `RELEASE_SIGNING_KEY` |
| **Upstream Host Compatibility** | Triage `antigravity-watch.yml` & `upstream-sync.yml` PRs, verify `app.asar` anchors and selector health on real macOS/Windows hosts | Local Antigravity 2.x desktop install, `CONTRIBUTING.md` 7-surface checklist |
| **Security & Incident Response** | Respond to private GitHub Security Advisories within 48h, issue fixes within 7d SLA, manage key rotation in `src/release-signing-keys.ts` | GitHub Security Advisories admin, offline backup of signing key |
| **CI Governance & Issue Triage** | Enforce `ci.yml` / `pr-title.yml` / `check-doc-claims` gates, triage `--doctor` bug reports, maintain bilingual `README*.md` & `VISION.md` | GitHub Triage / Write role, Node 22 + pnpm 10.x toolchain |

## Maintainer Handover Checklist

Before onboarding or transferring primary duties to a second maintainer, complete and verify all items below:

- [ ] **GitHub & Protected Environment Access**: Grant Write/Maintain access and add the incoming maintainer as a required reviewer on the `production-release` environment.
- [ ] **Ed25519 Release Signing Key Continuity**: Verify key rotation runbook (`src/release-signing-keys.ts`, `SECURITY.md`) and confirm offline backup / recovery procedure for `RELEASE_SIGNING_KEY`.
- [ ] **npm OIDC Trusted Publisher Verification**: Confirm `@django9944/antigravity-theme` npm Trusted Publisher configuration stays bound strictly to `.github/workflows/release.yml` on `production-release`.
- [ ] **Automation Token Rotation (`AUTO_PR_TOKEN`)**: Document scope (`contents:write`, `pull_requests:write`, single repository), expiration schedule, and rotation steps for bot PRs (`antigravity-watch.yml`, `release.yml`).
- [ ] **Real-Host 7-Surface Visual & Installer Drill**: Walk through `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm test:asar`, macOS/Windows `--doctor`, and the 7-surface real-host smoke checklist in [`CONTRIBUTING.md`](./CONTRIBUTING.md).
- [ ] **Emergency Override & Rollback Drill**: Verify `--uninstall` byte-exact stock restoration and the documented `release.yml` rollback / key-revocation procedure.
