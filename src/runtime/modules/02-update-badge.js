import { isMacPlatform, listenerSignal, onDispose, rt, uiText } from './01-bootstrap-selectors.js';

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
    } catch (_e) {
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

export function getAutoHealAlert() {
    try {
        const raw = window.__antigravityThemeAutoHealAlert;
        if (!raw || typeof raw !== 'object') return null;
        if (raw.code !== 'PERMISSION_DENIED' && raw.code !== 'ANCHOR_MISSING') return null;
        const host = typeof raw.host === 'string' && raw.host.trim() ? raw.host.trim().slice(0, 64) : '';
        return { code: raw.code, host };
    } catch (_e) {
        return null;
    }
}

export function renderAutoHealAlertUI() {
    const ahAlert = getAutoHealAlert();
    const hasUpdate = Boolean(latestUpdateInfo?.hasUpdate && latestUpdateInfo.tag);
    const dot = document.getElementById('antigravity-theme-update-dot');
    if (dot) {
        if (hasUpdate) {
            dot.style.display = 'block';
            dot.style.background = '#3B82F6';
        } else if (ahAlert) {
            dot.style.display = 'block';
            dot.style.background = '#F59E0B';
        } else {
            dot.style.display = 'none';
        }
    }

    const banner = document.getElementById('antigravity-theme-autoheal-banner');
    const detail = document.getElementById('antigravity-theme-autoheal-detail');
    if (!banner) return;
    if (!ahAlert) {
        banner.style.display = 'none';
        banner.setAttribute('aria-expanded', 'false');
        if (detail) detail.style.display = 'none';
        return;
    }

    const t = uiText();
    const isPerm = ahAlert.code === 'PERMISSION_DENIED';
    const isMac = isMacPlatform();
    banner.style.display = 'flex';
    banner.textContent = isPerm ? t.ahPermBanner(isMac) : t.ahAnchorBanner;

    if (detail) {
        detail.textContent = isPerm ? t.ahPermDetail(isMac) : t.ahAnchorDetail(ahAlert.host, isMac);
    }
}

export function renderUpdateBadgeUI() {
    const t = uiText();
    const banner = document.getElementById('antigravity-theme-update-banner');
    const btn = document.getElementById('antigravity-theme-btn');
    const hasUpdate = Boolean(latestUpdateInfo?.hasUpdate && latestUpdateInfo.tag);
    if (banner) {
        if (hasUpdate) {
            banner.style.display = 'flex';
            banner.textContent = t.updateBanner(latestUpdateInfo.tag);
            banner.title = t.updateTitle(rt.themePackVersion, latestUpdateInfo.tag);
            banner.dataset.releaseUrl = resolveTrustedReleaseUrl(latestUpdateInfo.url);
        } else {
            banner.style.display = 'none';
        }
    }
    if (btn && hasUpdate && !btn.title.includes(latestUpdateInfo.tag)) {
        btn.title = `${btn.title}${t.updateBtnSuffix(latestUpdateInfo.tag)}`;
    }
    renderAutoHealAlertUI();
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
    } catch (_e) {}
}

export function checkThemeUpdateOnce() {
    if (window.__antigravityThemeUpdateChecked) return;
    window.__antigravityThemeUpdateChecked = true;
    try {
        if (localStorage.getItem(UPDATE_DISABLE_KEY) === '1') return;
        const raw = localStorage.getItem(UPDATE_CACHE_KEY);
        if (raw) {
            const cached = JSON.parse(raw);
            const ttl = cached?.failed ? UPDATE_FAIL_TTL_MS : UPDATE_CHECK_TTL_MS;
            if (cached?.checkedAt && Date.now() - cached.checkedAt < ttl && cached.localVersion === rt.themePackVersion) {
                cached.url = resolveTrustedReleaseUrl(cached.url);
                latestUpdateInfo = cached;
                renderUpdateBadgeUI();
                return;
            }
        }
    } catch (_e) {}

    if (typeof fetch !== 'function') return;
    /** @type {RequestInit} */
    const fetchOpts = {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store'
    };
    if (listenerSignal) fetchOpts.signal = listenerSignal;
    fetch(`https://api.github.com/repos/${THEME_PACK_REPO}/releases/latest`, fetchOpts)
        .then((res) => {
            if (rt.disposed) return null;
            return res?.ok ? res.json() : null;
        })
        .then((data) => {
            if (rt.disposed) return;
            if (!data?.tag_name) {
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
            } catch (_e) {}
            renderUpdateBadgeUI();
        })
        .catch(() => {
            if (rt.disposed) return;
            persistFailedUpdateCheck();
        });
}

onDispose(() => {
    latestUpdateInfo = null;
    try {
        delete window.__antigravityThemeUpdateChecked;
    } catch (_e) {
        window.__antigravityThemeUpdateChecked = false;
    }
});
