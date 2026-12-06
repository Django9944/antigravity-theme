import { rt } from './01-bootstrap-selectors.js';

const THEME_PACK_REPO = __THEME_PACK_REPO__;
const DEFAULT_RELEASE_URL = `https://github.com/${THEME_PACK_REPO}/releases/latest`;
const UPDATE_CACHE_KEY = 'ag_custom_theme_update_cache_v1';
const UPDATE_DISABLE_KEY = 'ag_custom_theme_disable_update_check';
const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
const UPDATE_FAIL_TTL_MS = 60 * 60 * 1000;
let latestUpdateInfo = null;

function isTrustedReleaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
    try {
        const parsed = new URL(rawUrl);
        const prefix = `/${THEME_PACK_REPO}/releases`;
        return (
            parsed.protocol === 'https:' &&
            parsed.hostname === 'github.com' &&
            !parsed.username &&
            !parsed.password &&
            (parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`))
        );
    } catch (e) {
        return false;
    }
}

export function resolveTrustedReleaseUrl(rawUrl) {
    return isTrustedReleaseUrl(rawUrl) ? String(rawUrl) : DEFAULT_RELEASE_URL;
}

function parseThemeSemver(tag) {
    const clean = String(tag || '')
        .trim()
        .replace(/^[vV]/, '')
        .split('-')[0];
    const parts = clean.split('.').map((n) => parseInt(n, 10));
    if (!parts.length || parts.some((n) => Number.isNaN(n))) return null;
    while (parts.length < 3) parts.push(0);
    return parts.slice(0, 3);
}

function isRemoteNewer(remoteTag, localTag) {
    const r = parseThemeSemver(remoteTag);
    const l = parseThemeSemver(localTag);
    if (!r || !l) return false;
    for (let i = 0; i < 3; i++) {
        if (r[i] > l[i]) return true;
        if (r[i] < l[i]) return false;
    }
    return false;
}

export function renderUpdateBadgeUI() {
    const dot = document.getElementById('antigravity-theme-update-dot');
    const banner = document.getElementById('antigravity-theme-update-banner');
    const btn = document.getElementById('antigravity-theme-btn');
    const hasUpdate = Boolean(latestUpdateInfo && latestUpdateInfo.hasUpdate && latestUpdateInfo.tag);
    if (dot) {
        dot.style.display = hasUpdate ? 'block' : 'none';
    }
    if (banner) {
        if (hasUpdate) {
            banner.style.display = 'flex';
            banner.textContent = `发现新版本 ${latestUpdateInfo.tag} · 点击查看`;
            banner.title = `当前 ${rt.themePackVersion} -> 最新 ${latestUpdateInfo.tag}（可运行检查更新脚本一键升级）`;
            banner.dataset.releaseUrl = resolveTrustedReleaseUrl(latestUpdateInfo.url);
        } else {
            banner.style.display = 'none';
        }
    }
    if (btn && hasUpdate && !btn.title.includes(latestUpdateInfo.tag)) {
        btn.title = `${btn.title} · 有新版本 ${latestUpdateInfo.tag}`;
    }
}

function persistFailedUpdateCheck() {
    const info = {
        checkedAt: Date.now(),
        localVersion: rt.themePackVersion,
        failed: true,
        hasUpdate: false
    };
    latestUpdateInfo = info;
    try {
        localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(info));
    } catch (e) {}
}

export function checkThemeUpdateOnce() {
    if (window.__antigravityThemeUpdateChecked) return;
    window.__antigravityThemeUpdateChecked = true;
    try {
        if (localStorage.getItem(UPDATE_DISABLE_KEY) === '1') return;
        const raw = localStorage.getItem(UPDATE_CACHE_KEY);
        if (raw) {
            const cached = JSON.parse(raw);
            const ttl = cached && cached.failed ? UPDATE_FAIL_TTL_MS : UPDATE_CHECK_TTL_MS;
            if (cached && cached.checkedAt && Date.now() - cached.checkedAt < ttl && cached.localVersion === rt.themePackVersion) {
                cached.url = resolveTrustedReleaseUrl(cached.url);
                latestUpdateInfo = cached;
                renderUpdateBadgeUI();
                return;
            }
        }
    } catch (e) {}

    if (typeof fetch !== 'function') return;
    fetch(`https://api.github.com/repos/${THEME_PACK_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store'
    })
        .then((res) => (res && res.ok ? res.json() : null))
        .then((data) => {
            if (!data || !data.tag_name) {
                persistFailedUpdateCheck();
                return;
            }
            const tag = String(data.tag_name);
            const url = resolveTrustedReleaseUrl(data.html_url);
            const info = {
                checkedAt: Date.now(),
                localVersion: rt.themePackVersion,
                tag,
                url,
                hasUpdate: isRemoteNewer(tag, rt.themePackVersion)
            };
            latestUpdateInfo = info;
            try {
                localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(info));
            } catch (e) {}
            renderUpdateBadgeUI();
        })
        .catch(() => {
            persistFailedUpdateCheck();
        });
}
