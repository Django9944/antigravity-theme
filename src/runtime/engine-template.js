// Antigravity Theme — Compiled Runtime Engine
// Copyright (c) 2026 Django9944, licensed under the MIT License.
// 自动注入顶栏主题胶囊切换器 + 下拉菜单选择（深浅自适应交由 Antigravity 宿主原生控制）
(() => {
    'use strict';
    const THEME_PACK_VERSION = __THEME_PACK_VERSION__;
    const existingEngine = window.__antigravityThemeEngine;
    if (existingEngine && existingEngine.version === THEME_PACK_VERSION) return;
    if (existingEngine && typeof existingEngine.dispose === 'function') {
        try {
            existingEngine.dispose();
        } catch (e) {}
    } else if (!existingEngine && window.__antigravityThemeEngineLoaded) {
        return;
    }
    window.__antigravityThemeEngineLoaded = true;

    let disposed = false;
    const engineController = typeof AbortController === 'function' ? new AbortController() : null;
    const listenerSignal = engineController ? engineController.signal : undefined;
    function listen(target, type, handler, capture) {
        if (!target || typeof target.addEventListener !== 'function') return;
        const opts = listenerSignal ? (capture ? { capture: true, signal: listenerSignal } : { signal: listenerSignal }) : Boolean(capture);
        target.addEventListener(type, handler, opts);
    }

    const REGISTRY_VERSION = 2;
    const _hs = (id, selector, kind, fragile) => Object.freeze({ id, selector, kind, fragile: !!fragile });
    const HOST_SELECTORS = Object.freeze([
        _hs('pane.toolbar', '[data-testid="pane-titlebar-toolbar"]', 'static'),
        _hs('pane.maximize', '[data-testid="toggle-maximize-pane"]', 'static'),
        _hs('media.modal', '[data-testid="media-modal"]', 'on-demand'),
        _hs('mermaid.viewport', '[data-testid="mermaid-lightbox-viewport"]', 'on-demand'),
        _hs(
            'settings.dialog',
            '.settings-modal-backdrop, [role="dialog"].settings-modal-container, [role="dialog"][aria-label="Settings"]',
            'on-demand'
        ),
        _hs('settings.wrap', 'div:has(> [role="dialog"][aria-label="Settings"])', 'on-demand'),
        _hs('mermaid.backdrop', 'div[class*="animate-backdropFadeIn"]:has(~ * [data-testid="mermaid-lightbox-viewport"])', 'on-demand', 1)
    ]);
    const HOST_MAP = Object.fromEntries(HOST_SELECTORS.map((e) => [e.id, e.selector]));

    const SELF_SELECTORS = Object.freeze({
        selector: '#antigravity-theme-selector',
        btn: '#antigravity-theme-btn',
        dropdown: '#antigravity-theme-dropdown',
        item: '.antigravity-theme-item',
        itemText: '.antigravity-theme-item-text',
        swatchBase: '.ag-swatch-base',
        swatchAccent: '.ag-swatch-accent',
        updateBanner: '#antigravity-theme-update-banner'
    });
    const ARIA_PRIMITIVES = Object.freeze({
        dialog: '[role="dialog"]',
        button: 'button, [role="button"]',
        ariaHidden: '[aria-hidden="true"]',
        xterm: '.xterm'
    });

    const PANE_TOOLBAR_SELECTOR = HOST_MAP['pane.toolbar'];
    const TOGGLE_MAXIMIZE_SELECTOR = HOST_MAP['pane.maximize'];
    const MEDIA_MODAL_SELECTOR = HOST_MAP['media.modal'];
    const MERMAID_VIEWPORT_SELECTOR = HOST_MAP['mermaid.viewport'];
    const SETTINGS_DIALOG_SELECTOR = HOST_MAP['settings.dialog'];
    const SETTINGS_WRAP_SELECTOR = HOST_MAP['settings.wrap'];
    const MERMAID_BACKDROP_SELECTOR = HOST_MAP['mermaid.backdrop'];

    let engineMode = 'full';
    let healthSnap = null;
    const matchedIds = new Set();
    let fallbackLogged = false;
    const isL2Enabled = (id) => engineMode !== 'fallback' && (engineMode === 'full' || !id || matchedIds.has(id));
    const computeHealthMode = (m, t) => (!t || t <= 0 ? 'fallback' : m * 10 >= t * 7 ? 'full' : m * 10 >= t * 4 ? 'degraded' : 'fallback');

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

    function resolveTrustedReleaseUrl(rawUrl) {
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

    function renderUpdateBadgeUI() {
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
                banner.title = `当前 ${THEME_PACK_VERSION} -> 最新 ${latestUpdateInfo.tag}（可运行检查更新脚本一键升级）`;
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
            localVersion: THEME_PACK_VERSION,
            failed: true,
            hasUpdate: false
        };
        latestUpdateInfo = info;
        try {
            localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(info));
        } catch (e) {}
    }

    function checkThemeUpdateOnce() {
        if (window.__antigravityThemeUpdateChecked) return;
        window.__antigravityThemeUpdateChecked = true;
        try {
            if (localStorage.getItem(UPDATE_DISABLE_KEY) === '1') return;
            const raw = localStorage.getItem(UPDATE_CACHE_KEY);
            if (raw) {
                const cached = JSON.parse(raw);
                const ttl = cached && cached.failed ? UPDATE_FAIL_TTL_MS : UPDATE_CHECK_TTL_MS;
                if (cached && cached.checkedAt && Date.now() - cached.checkedAt < ttl && cached.localVersion === THEME_PACK_VERSION) {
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
                    localVersion: THEME_PACK_VERSION,
                    tag,
                    url,
                    hasUpdate: isRemoteNewer(tag, THEME_PACK_VERSION)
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

    const BASE_CSS = __BASE_CSS__;
    const DARK_DELTA_CSS = __DARK_DELTA_CSS__;
    const SHARED_TOKENS = __SHARED_TOKENS_JSON__;
    const TOKEN_KEYS = __TOKEN_KEYS_JSON__;
    const PRIMARY_TOKEN_IDX = TOKEN_KEYS.indexOf('--primary');
    const THEMES = __THEMES_JSON__;
    const STYLE_VARS_ID = 'antigravity-theme-vars';
    const STYLE_BASE_ID = 'antigravity-theme-base';
    const STYLE_DARK_ID = 'antigravity-theme-dark';
    const LEGACY_STYLE_ID = 'antigravity-active-theme';

    // 为 SVG icon 中的 id / url(#...) 注入作用域后缀，防止顶栏按钮与下拉菜单产生重复 SVG id
    function renderThemeIcon(iconSvg, scope) {
        if (!iconSvg) return '';
        return iconSvg.replace(/id="(ag-svg-[^"]+)"/g, `id="$1-${scope}"`).replace(/url\(#(ag-svg-[^)]+)\)/g, `url(#$1-${scope})`);
    }

    // 宿主外壳类名契约（铁律）：深浅模式全权交由 Antigravity 原生控制（Settings -> Appearance 调节）。
    function isEffectiveDark() {
        return isDarkMode();
    }

    function themeVarsCssFor(theme, dark) {
        if (!theme || theme.id === 'stock') return '';
        const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
        const cacheKey = useDark ? '_varsDark' : '_varsLight';
        if (theme[cacheKey] !== undefined) return theme[cacheKey];
        const vals = useDark ? theme.td : theme.t;
        let vars = '';
        const modeShared = useDark ? SHARED_TOKENS.dark || {} : SHARED_TOKENS.light || {};
        for (const [k, v] of Object.entries(SHARED_TOKENS.all || {})) {
            if (v) vars += k + ':' + v + ';';
        }
        for (const [k, v] of Object.entries(modeShared)) {
            if (v) vars += k + ':' + v + ';';
        }
        if (Array.isArray(vals)) {
            for (let i = 0; i < TOKEN_KEYS.length; i++) {
                const v = vals[i];
                if (v) vars += TOKEN_KEYS[i] + ':' + v + ';';
            }
        } else {
            const tok = useDark ? theme.tokensDark : theme.tokens;
            if (!tok) return '';
            for (const [k, v] of Object.entries(tok)) {
                vars += `${k}:${v};`;
            }
        }
        const css = vars ? `:root{${vars}}` : '';
        theme[cacheKey] = css;
        return css;
    }

    function currentThemeKey(theme, dark) {
        if (!theme || theme.id === 'stock') return 'stock';
        const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
        return `${theme.id}:${useDark ? 'dark' : 'light'}`;
    }

    function themeNameFor(theme, isDark) {
        if (!theme) return '';
        const dark = isDark === undefined ? isEffectiveDark() : isDark;
        return dark && theme.nameDark ? theme.nameDark : theme.name;
    }

    let userInteractionEpoch = 0;
    let nativeWriteQueue = Promise.resolve();

    function queueNativeUpdate(patch) {
        if (!(window.nativeStorage && typeof window.nativeStorage.updateItems === 'function')) return;
        nativeWriteQueue = nativeWriteQueue
            .then(() => {
                return Promise.resolve(window.nativeStorage.updateItems(patch)).catch(() => {});
            })
            .catch(() => {});
    }

    let lastAppliedOverlay = null;
    let lastIsDark = null;
    let lastEffectiveDark = null;
    let lastActiveId = null;
    let modalChromeActive = false;
    let modalChromeThemeId = null;
    let modalChromeDark = null;
    let activeModalOverlay = null;
    let titleBarGuardUnwritable = false;

    const THEME_PREF_KEY = 'custom-theme-id';

    function saveThemePref(themeId, persistNative) {
        try {
            localStorage.setItem('antigravity_selected_theme', themeId);
        } catch (e) {}
        if (persistNative === false) return;
        userInteractionEpoch++;
        queueNativeUpdate({ [THEME_PREF_KEY]: themeId });
    }

    const LEGACY_THEME_ID_MAP = {
        gemini: 'prism',
        sky: 'zenith',
        cyan: 'lagoon',
        orange: 'solar',
        red: 'nova',
        purple: 'nebula'
    };

    function normalizeThemeId(rawId) {
        if (!rawId) return '';
        return LEGACY_THEME_ID_MAP[rawId] || rawId;
    }

    function activeThemeId() {
        return lastActiveId || getActiveThemeId();
    }

    function reconcileAllPrefs() {
        try {
            if (!(window.nativeStorage && typeof window.nativeStorage.getItems === 'function')) return;
            const startEpoch = userInteractionEpoch;
            Promise.resolve(window.nativeStorage.getItems())
                .then((items) => {
                    if (userInteractionEpoch !== startEpoch || !items) return;
                    const savedTheme = normalizeThemeId(items[THEME_PREF_KEY]);
                    let targetTheme = activeThemeId();
                    let themeChanged = false;
                    if (savedTheme && savedTheme !== lastActiveId && THEMES.some((t) => t.id === savedTheme)) {
                        targetTheme = savedTheme;
                        themeChanged = true;
                    }
                    if (themeChanged) {
                        applyTheme(targetTheme, false);
                    }
                })
                .catch(() => {});
        } catch (e) {}
    }

    const MODAL_PULSE_MS = 120;
    const MODAL_PULSE_STEP = 16;
    const MODAL_CLOSE_GRACE_MS = 450;
    let modalChromePulseTimer = null;
    let modalChromePulseEnd = 0;
    let modalChromePulseSession = false;
    let modalChromeCloseIntentUntil = 0;
    let modalChromeCloseIntentTimer = null;
    let modalChromeDismissedNode = null;
    let modalDismissListenersInstalled = false;

    function isDarkMode() {
        try {
            const hasD = (el) => el && ['dark', 'theme-dark', 'dark-theme'].some((c) => el.classList.contains(c));
            return Boolean(hasD(document.body) || hasD(document.documentElement));
        } catch (e) {
            return false;
        }
    }

    function actualSurfaceIsDark() {
        const candidates = [];
        const toolbar = isL2Enabled('pane.toolbar') ? document.querySelector(PANE_TOOLBAR_SELECTOR) : null;
        if (toolbar) candidates.push(toolbar);
        if (document.body) candidates.push(document.body);
        candidates.push(document.documentElement);
        for (const el of candidates) {
            if (!el) continue;
            const c = parseCssColor(getComputedStyle(el).backgroundColor);
            if (!c || c[3] < 0.2) continue;
            const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
            return lum < 0.55;
        }
        return null;
    }

    function resolveSelectorDark(activeId) {
        if (activeId === 'stock') {
            const sampled = actualSurfaceIsDark();
            if (sampled !== null) return sampled;
            return isDarkMode();
        }
        return isEffectiveDark();
    }

    function getActiveThemeId() {
        try {
            const stored = normalizeThemeId(localStorage.getItem('antigravity_selected_theme'));
            if (stored && THEMES.some((t) => t.id === stored)) return stored;
            return 'orbital';
        } catch (e) {
            return 'orbital';
        }
    }

    function getTheme(id) {
        return THEMES.find((t) => t.id === id) || THEMES[0];
    }

    function linearToSrgbByte(c) {
        const clamped = Math.max(0, Math.min(1, c));
        const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
        return Math.round(srgb * 255);
    }

    function parseCssAlpha(raw) {
        if (raw === undefined || raw === 'none') return 1;
        return raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    }

    // 把任意 CSS 颜色解析为 [r,g,b,a]，支持 3/4/6/8 位 Hex、rgb/rgba、color(srgb r g b / a)、oklch()、lab()
    function parseCssColor(str) {
        if (!str || str === 'none' || str === 'transparent') return null;
        const text = String(str).trim();
        let m = text.match(/^#([0-9a-fA-F]{3,8})$/);
        if (m) {
            let h = m[1];
            if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
            else if (h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
            if (h.length === 6) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
            if (h.length === 8)
                return [
                    parseInt(h.slice(0, 2), 16),
                    parseInt(h.slice(2, 4), 16),
                    parseInt(h.slice(4, 6), 16),
                    parseInt(h.slice(6, 8), 16) / 255
                ];
        }
        m = text.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s\/]+([\d.]+%?))?\s*\)/);
        if (m) {
            return [+m[1], +m[2], +m[3], parseCssAlpha(m[4])];
        }
        m = text.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?/);
        if (m) {
            return [Math.round(+m[1] * 255), Math.round(+m[2] * 255), Math.round(+m[3] * 255), parseCssAlpha(m[4])];
        }
        m = text.match(/^oklch\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i);
        if (m) {
            const L = m[1] === 'none' ? 0 : m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
            const C = m[2] === 'none' ? 0 : m[2].endsWith('%') ? parseFloat(m[2]) * 0.004 : parseFloat(m[2]);
            let hDeg = 0;
            if (m[3] !== 'none') {
                if (m[3].endsWith('rad')) hDeg = (parseFloat(m[3]) * 180) / Math.PI;
                else if (m[3].endsWith('grad')) hDeg = parseFloat(m[3]) * 0.9;
                else if (m[3].endsWith('turn')) hDeg = parseFloat(m[3]) * 360;
                else hDeg = parseFloat(m[3]);
            }
            if (Number.isFinite(L) && Number.isFinite(C) && Number.isFinite(hDeg)) {
                const hRad = (hDeg * Math.PI) / 180;
                const okA = C * Math.cos(hRad);
                const okB = C * Math.sin(hRad);
                const l_ = L + 0.3963377774 * okA + 0.2158037573 * okB;
                const m_ = L - 0.1055613458 * okA - 0.0638541728 * okB;
                const s_ = L - 0.0894841775 * okA - 1.291485548 * okB;
                const l3 = l_ * l_ * l_;
                const m3 = m_ * m_ * m_;
                const s3 = s_ * s_ * s_;
                const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
                const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
                const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
                return [linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin), parseCssAlpha(m[4])];
            }
        }
        m = text.match(/^lab\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i);
        if (m) {
            const L = m[1] === 'none' ? 0 : parseFloat(m[1]);
            const a = m[2] === 'none' ? 0 : m[2].endsWith('%') ? parseFloat(m[2]) * 1.25 : parseFloat(m[2]);
            const b = m[3] === 'none' ? 0 : m[3].endsWith('%') ? parseFloat(m[3]) * 1.25 : parseFloat(m[3]);
            if (Number.isFinite(L) && Number.isFinite(a) && Number.isFinite(b)) {
                const kappa = 24389 / 27;
                const epsilon = 216 / 24389;
                const fy = (L + 16) / 116;
                const fx = a / 500 + fy;
                const fz = fy - b / 200;
                const xr = Math.pow(fx, 3) > epsilon ? Math.pow(fx, 3) : (116 * fx - 16) / kappa;
                const yr = L > kappa * epsilon ? Math.pow((L + 16) / 116, 3) : L / kappa;
                const zr = Math.pow(fz, 3) > epsilon ? Math.pow(fz, 3) : (116 * fz - 16) / kappa;
                const X50 = xr * 0.9642956764295677;
                const Y50 = yr;
                const Z50 = zr * 0.8251046025104602;
                const X65 = 0.9554734527042182 * X50 - 0.0230985368742614 * Y50 + 0.0632593086610217 * Z50;
                const Y65 = -0.0283697069632081 * X50 + 1.0099954580058226 * Y50 + 0.021041398966943 * Z50;
                const Z65 = 0.0123140016883199 * X50 - 0.0205076964334779 * Y50 + 1.3303659366080753 * Z50;
                const rLin = 3.2409699419045213 * X65 - 1.5373831775700935 * Y65 - 0.4986107602930033 * Z65;
                const gLin = -0.9692436362808798 * X65 + 1.8759675015077206 * Y65 + 0.0415550574071756 * Z65;
                const bLin = 0.0556300796969936 * X65 - 0.2039769588889766 * Y65 + 1.0569715142428786 * Z65;
                return [linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin), parseCssAlpha(m[4])];
            }
        }
        return null;
    }

    function toHex(r, g, b) {
        return (
            '#' +
            [r, g, b]
                .map((v) =>
                    Math.max(0, Math.min(255, Math.round(v)))
                        .toString(16)
                        .padStart(2, '0')
                        .toUpperCase()
                )
                .join('')
        );
    }

    function contrastColor(hex) {
        const c = parseCssColor(hex);
        if (!c) return '#1B2A4A';
        const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
        return lum > 0.55 ? '#1B2A4A' : '#FFFFFF';
    }

    // 终端（xterm）浅色基底定向桥接
    try {
        const origGetPropertyValue = CSSStyleDeclaration.prototype.getPropertyValue;
        const rootDeclarations = new WeakSet();
        let capturingRootDecl = false;

        CSSStyleDeclaration.prototype.getPropertyValue = function (prop) {
            if (prop !== '--background') {
                return origGetPropertyValue.call(this, prop);
            }
            if (capturingRootDecl) {
                try {
                    rootDeclarations.add(this);
                } catch (e) {}
                return '';
            }
            const val = origGetPropertyValue.call(this, prop);
            if (val && val.trim() === 'transparent' && activeThemeId() !== 'stock') {
                let isRoot = false;
                try {
                    isRoot = this === document.documentElement.style || rootDeclarations.has(this);
                } catch (e) {}
                if (isRoot) {
                    const termBg = origGetPropertyValue.call(this, '--terminal-bg').trim();
                    if (termBg) return termBg;
                }
            }
            return val;
        };

        const registerRootDeclaration = (decl) => {
            if (!decl) return;
            try {
                rootDeclarations.add(decl);
                capturingRootDecl = true;
                decl.getPropertyValue('--background');
            } catch (e) {
            } finally {
                capturingRootDecl = false;
            }
        };

        try {
            if (document.documentElement) {
                registerRootDeclaration(document.documentElement.style);
                if (typeof window.getComputedStyle === 'function') {
                    const origGetComputedStyle = window.getComputedStyle;
                    registerRootDeclaration(origGetComputedStyle.call(window, document.documentElement));
                    window.getComputedStyle = function (el, pseudo) {
                        const decl = origGetComputedStyle.call(window, el, pseudo);
                        try {
                            if (el === document.documentElement && !pseudo) registerRootDeclaration(decl);
                        } catch (e) {}
                        return decl;
                    };
                }
            }
        } catch (e) {}
    } catch (e) {}

    // 复用持久隐蔽探测节点，替代每次向 body 插拔 div
    let cssVarProbeEl = null;
    function getCssVarProbe() {
        if (cssVarProbeEl && cssVarProbeEl.isConnected) return cssVarProbeEl;
        const host = document.body || document.documentElement;
        if (!host) return null;
        if (!cssVarProbeEl) {
            cssVarProbeEl = document.createElement('div');
            cssVarProbeEl.setAttribute('aria-hidden', 'true');
            cssVarProbeEl.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;visibility:hidden;pointer-events:none;';
        }
        host.appendChild(cssVarProbeEl);
        return cssVarProbeEl;
    }

    function readCssVarHex(varName, fallback) {
        try {
            const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
            if (!raw || raw === 'transparent' || raw === 'inherit' || raw === 'initial' || raw === 'unset') return fallback;

            if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
                return '#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3];
            }
            if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;

            const direct = parseCssColor(raw);
            if (direct) {
                return direct[3] < 0.95 ? fallback : toHex(direct[0], direct[1], direct[2]);
            }

            const probe = getCssVarProbe();
            if (!probe) return fallback;
            probe.style.color = raw;
            const computed = getComputedStyle(probe).color;
            const c = parseCssColor(computed);
            if (!c || c[3] < 0.95) return fallback;
            return toHex(c[0], c[1], c[2]);
        } catch (e) {}
        return fallback;
    }

    function setAttrIfChanged(el, name, value) {
        if (el.getAttribute(name) !== value) el.setAttribute(name, value);
    }

    function removeAttrIfPresent(el, name) {
        if (el.hasAttribute(name)) el.removeAttribute(name);
    }

    function setPropIfChanged(el, prop, value) {
        if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
    }

    function removePropIfPresent(el, prop) {
        if (el.style.getPropertyValue(prop)) el.style.removeProperty(prop);
    }

    function ensureThemeAttributes(themeId) {
        try {
            const root = document.documentElement;
            if (!themeId || themeId === 'stock') {
                removePropIfPresent(root, '--antigravity-active-theme-id');
                removeAttrIfPresent(root, 'data-ag-custom-theme');
                removeAttrIfPresent(root, 'data-ag-theme-id');
                removeAttrIfPresent(root, 'data-ag-color-scheme');
                removeAttrIfPresent(root, 'data-antigravity-theme');
            } else {
                const theme = getTheme(themeId);
                const darkNow = isEffectiveDark();
                const variantId = darkNow ? theme.variantIdDark || themeId : theme.variantIdLight || themeId;
                setPropIfChanged(root, '--antigravity-active-theme-id', themeId);
                setAttrIfChanged(root, 'data-ag-custom-theme', 'true');
                setAttrIfChanged(root, 'data-ag-theme-id', themeId);
                setAttrIfChanged(root, 'data-ag-color-scheme', darkNow ? 'dark' : 'light');
                setAttrIfChanged(root, 'data-antigravity-theme', variantId);
            }
        } catch (e) {}
    }

    function setStyleDisabled(el, disabled) {
        if (!el) return;
        const targetMedia = disabled ? 'not all' : 'all';
        if (el.media !== targetMedia) el.media = targetMedia;
        if (el.disabled !== disabled) el.disabled = disabled;
    }

    function ensureThemeStyleLayers(needBase, needDark) {
        const container = document.head || document.documentElement;
        if (!container) return null;
        const legacyEl = document.getElementById(LEGACY_STYLE_ID);
        if (legacyEl) legacyEl.remove();

        let varsEl = document.getElementById(STYLE_VARS_ID);
        let baseEl = document.getElementById(STYLE_BASE_ID);
        let darkEl = document.getElementById(STYLE_DARK_ID);
        let recreated = false;

        if (!varsEl) {
            varsEl = document.createElement('style');
            varsEl.id = STYLE_VARS_ID;
            container.appendChild(varsEl);
            recreated = true;
        }
        if (!baseEl) {
            baseEl = document.createElement('style');
            baseEl.id = STYLE_BASE_ID;
            if (needBase) baseEl.textContent = BASE_CSS;
            container.appendChild(baseEl);
            recreated = true;
        } else if (needBase && !baseEl.textContent) {
            baseEl.textContent = BASE_CSS;
            recreated = true;
        }
        if (!darkEl) {
            darkEl = document.createElement('style');
            darkEl.id = STYLE_DARK_ID;
            if (needDark) darkEl.textContent = DARK_DELTA_CSS;
            container.appendChild(darkEl);
            recreated = true;
        } else if (needDark && !darkEl.textContent) {
            darkEl.textContent = DARK_DELTA_CSS;
            recreated = true;
        }

        if (varsEl.nextElementSibling !== baseEl) {
            varsEl.after(baseEl);
        }
        if (baseEl.nextElementSibling !== darkEl) {
            baseEl.after(darkEl);
        }

        return { varsEl, baseEl, darkEl, recreated };
    }

    function syncThemeStyleSheets(theme, dark) {
        const isStock = !theme || theme.id === 'stock';
        const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
        const layers = ensureThemeStyleLayers(!isStock, !isStock && useDark);
        if (!layers) return false;
        const { varsEl, baseEl, darkEl, recreated } = layers;
        const desiredKey = currentThemeKey(theme, useDark);

        if (recreated || varsEl.dataset.themeKey !== desiredKey) {
            const nextVars = isStock ? '' : themeVarsCssFor(theme, useDark);
            if (varsEl.textContent !== nextVars) {
                varsEl.textContent = nextVars;
            }
            varsEl.dataset.themeKey = desiredKey;
        }
        setStyleDisabled(varsEl, isStock);
        setStyleDisabled(baseEl, isStock);
        setStyleDisabled(darkEl, isStock || !useDark);
        return recreated;
    }

    function applyTheme(themeId, persistNative) {
        const theme = getTheme(themeId);
        const wasCustomTheme = lastActiveId !== null && lastActiveId !== 'stock';
        saveThemePref(theme.id, persistNative);

        lastActiveId = theme.id;
        lastEffectiveDark = isEffectiveDark();
        lastIsDark = isDarkMode();

        syncThemeStyleSheets(theme, lastEffectiveDark);
        ensureThemeAttributes(theme.id);

        if (theme.id === 'stock') {
            clearModalCloseIntent();
            stopModalChromePulse();
            modalChromeActive = false;
            modalChromeThemeId = null;
            modalChromeDark = null;
            activeModalOverlay = null;
            if (wasCustomTheme) {
                enforceTitleBarColor(true);
            }
            lastAppliedOverlay = null;
            lastSyncedSurfaceColor = null;
            updateSelectorUI(theme.id);
            syncAuxPaneState();
            return;
        }

        enforceTitleBarColor(true);
        updateSelectorUI(theme.id);
        syncModalChrome();
        syncAuxPaneState();
    }

    function titleBarBaseColors() {
        const activeId = activeThemeId();
        if (activeId === 'stock') {
            const isDark = isDarkMode();
            return {
                color: readCssVarHex('--sidebar', isDark ? '#161616' : '#FAFAFA'),
                symbolColor: readCssVarHex('--foreground', isDark ? '#CCCCCC' : '#101010')
            };
        }
        const theme = getTheme(activeId);
        const darkNow = isEffectiveDark();
        return {
            color: darkNow && theme.titlebarColorDark ? theme.titlebarColorDark : theme.titlebarColor || '#F3F3F3',
            symbolColor: darkNow && theme.symbolColorDark ? theme.symbolColorDark : theme.symbolColor || '#1B2A4A'
        };
    }

    function compositeOverBase(overlayColor, baseColor) {
        const c = parseCssColor(overlayColor);
        if (!c) return null;
        if (c[3] >= 0.95) return toHex(c[0], c[1], c[2]);
        if (c[3] < 0.05) return null;
        const base = parseCssColor(baseColor);
        if (!base) return null;
        const a = c[3];
        return toHex(c[0] * a + base[0] * (1 - a), c[1] * a + base[1] * (1 - a), c[2] * a + base[2] * (1 - a));
    }

    let lastSyncedSurfaceColor = null;

    function safeSetTitleBarOverlay(overlay, forceSurfaceSync = false) {
        try {
            window.electronNative?.setTitleBarOverlay?.(overlay);
        } catch (e) {}
        try {
            const rawColor = overlay && overlay.color;
            if (rawColor) {
                let hex = rawColor;
                if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
                    const parsed = parseCssColor(rawColor);
                    if (parsed) hex = toHex(parsed[0], parsed[1], parsed[2]);
                }
                if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
                    const normalized = hex.toUpperCase();
                    if (forceSurfaceSync || normalized !== lastSyncedSurfaceColor) {
                        lastSyncedSurfaceColor = normalized;
                        window.electronNative?.wcvBrowser?.setThemeColor?.(normalized);
                    }
                }
            }
        } catch (e) {}
    }

    function enforceTitleBarColor(force = false) {
        const base = titleBarBaseColors();
        if (
            !force &&
            lastAppliedOverlay &&
            lastAppliedOverlay.color === base.color &&
            lastAppliedOverlay.symbolColor === base.symbolColor &&
            lastAppliedOverlay.height === 30
        ) {
            return;
        }
        lastAppliedOverlay = { color: base.color, symbolColor: base.symbolColor, height: 30 };
        safeSetTitleBarOverlay(lastAppliedOverlay, force);
    }

    const MODAL_SELECTOR = [MEDIA_MODAL_SELECTOR, MERMAID_VIEWPORT_SELECTOR, SETTINGS_DIALOG_SELECTOR].join(', ');

    function installTitleBarOverlayGuard() {
        const native = window.electronNative;
        if (!native) return false;
        try {
            const wcv = native.wcvBrowser;
            if (
                wcv &&
                typeof wcv.setThemeColor === 'function' &&
                !wcv.__antigravitySurfaceColorGuardInstalled &&
                !Object.isFrozen(wcv) &&
                !Object.isSealed(wcv)
            ) {
                const wcvDesc = Object.getOwnPropertyDescriptor(wcv, 'setThemeColor');
                if (!wcvDesc || wcvDesc.writable || wcvDesc.set) {
                    const origSetThemeColor = wcv.setThemeColor.bind(wcv);
                    wcv.__antigravityOriginalSetThemeColor = origSetThemeColor;
                    wcv.setThemeColor = function (hex, ...rest) {
                        if (modalChromeActive && activeModalOverlay && activeModalOverlay.color) {
                            return origSetThemeColor(activeModalOverlay.color, ...rest);
                        }
                        if (
                            activeThemeId() !== 'stock' &&
                            lastAppliedOverlay &&
                            lastAppliedOverlay.color &&
                            (!hex || hex === 'transparent')
                        ) {
                            return origSetThemeColor(lastAppliedOverlay.color, ...rest);
                        }
                        return origSetThemeColor(hex, ...rest);
                    };
                    wcv.__antigravitySurfaceColorGuardInstalled = true;
                }
            }
        } catch (e) {}
        if (titleBarGuardUnwritable) return false;
        if (typeof native.setTitleBarOverlay !== 'function') return false;
        if (native.__antigravityTitleBarGuardInstalled) return true;
        if (Object.isFrozen(native) || Object.isSealed(native)) {
            titleBarGuardUnwritable = true;
            return false;
        }
        const desc = Object.getOwnPropertyDescriptor(native, 'setTitleBarOverlay');
        if (desc && !desc.writable && !desc.set) {
            titleBarGuardUnwritable = true;
            return false;
        }
        const original = native.setTitleBarOverlay.bind(native);
        try {
            native.__antigravityOriginalSetTitleBarOverlay = original;
            native.setTitleBarOverlay = function (...args) {
                if (modalChromeActive && activeModalOverlay) {
                    return original(activeModalOverlay);
                }
                return original(...args);
            };
            native.__antigravityTitleBarGuardInstalled = true;
            return true;
        } catch (e) {
            titleBarGuardUnwritable = true;
            return false;
        }
    }

    function isVisibleNode(el) {
        if (!el || !el.isConnected) return false;
        try {
            if (el.offsetWidth <= 1 && el.offsetHeight <= 1) return false;
            const cs = getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0;
        } catch (e) {
            return true;
        }
    }

    function visibleModal(selector) {
        let nodes;
        try {
            nodes = document.querySelectorAll(selector);
        } catch (e) {
            return null;
        }
        for (const el of nodes) {
            if (isVisibleNode(el)) return el;
        }
        return null;
    }

    function collectVisibleModals() {
        const state = { any: null, media: null, mermaid: null, settingsBackdrop: null, settingsDialog: null };
        let nodes;
        try {
            nodes = document.querySelectorAll(MODAL_SELECTOR);
        } catch (e) {
            return state;
        }
        for (const el of nodes) {
            if (!isVisibleNode(el)) continue;
            if (!state.any) state.any = el;
            if (!state.media && el.matches(MEDIA_MODAL_SELECTOR)) state.media = el;
            if (!state.mermaid && el.matches(MERMAID_VIEWPORT_SELECTOR)) state.mermaid = el;
            if (!state.settingsBackdrop && el.classList.contains('settings-modal-backdrop')) state.settingsBackdrop = el;
            else if (!state.settingsDialog && el.matches(SETTINGS_DIALOG_SELECTOR)) state.settingsDialog = el;
        }
        return state;
    }

    function coversViewport(el) {
        if (!el) return false;
        try {
            const rect = el.getBoundingClientRect();
            return rect.width >= innerWidth * 0.9 && rect.height >= innerHeight * 0.9;
        } catch (e) {
            return false;
        }
    }

    function applyModalChrome(force, modalState) {
        const activeId = activeThemeId();
        const snapshot = modalState || collectVisibleModals();
        const mediaModal = snapshot.media;
        const mermaidViewport = snapshot.mermaid;
        const settingsBackdrop = snapshot.settingsBackdrop;
        const settingsDialog = snapshot.settingsDialog;
        if (!mediaModal && !mermaidViewport && !settingsBackdrop && !settingsDialog) return;

        const darkNow = isEffectiveDark();
        if (modalChromeActive && modalChromeThemeId === activeId && modalChromeDark === darkNow && !force) return;

        const baseColors = titleBarBaseColors();
        let rawColor = null;

        if (mediaModal) {
            rawColor = getComputedStyle(mediaModal).backgroundColor;
        } else if (mermaidViewport) {
            const backdrop = document.querySelector(MERMAID_BACKDROP_SELECTOR);
            if (backdrop) rawColor = getComputedStyle(backdrop).backgroundColor;
        } else {
            let settingsWrap = null;
            if (!settingsBackdrop && settingsDialog) {
                settingsWrap = visibleModal(SETTINGS_WRAP_SELECTOR);
                if (settingsWrap && !coversViewport(settingsWrap)) settingsWrap = null;
            }
            let layer = settingsBackdrop || settingsWrap;
            let layerBg = layer ? parseCssColor(getComputedStyle(layer).backgroundColor) : null;
            if ((!layer || !layerBg || layerBg[3] < 0.05) && settingsDialog) {
                let node = settingsDialog.parentElement;
                while (node && node !== document.body) {
                    const c = parseCssColor(getComputedStyle(node).backgroundColor);
                    if (c && c[3] > 0.05 && coversViewport(node)) {
                        layer = node;
                        layerBg = c;
                        break;
                    }
                    node = node.parentElement;
                }
            }
            if (!layer || !layerBg || layerBg[3] < 0.05) {
                const rect = settingsDialog ? settingsDialog.getBoundingClientRect() : null;
                const dialogFullscreen = !!rect && rect.width >= innerWidth * 0.9 && rect.height >= innerHeight * 0.9;
                layer = dialogFullscreen ? settingsDialog : null;
            }
            rawColor = layer ? getComputedStyle(layer).backgroundColor : null;
        }

        let color = compositeOverBase(rawColor, baseColors.color);

        if (!color && (mediaModal || mermaidViewport)) {
            const varColor = readCssVarHex('--media-modal-bg', isDarkMode() ? '#18181B' : '#E4E4E7');
            color = compositeOverBase(varColor, baseColors.color);
        }

        if (!color) {
            let base = parseCssColor(baseColors.color);
            if (!base && document.body) {
                base = parseCssColor(getComputedStyle(document.body).backgroundColor);
            }
            if (!base || base[3] < 0.05) {
                base = parseCssColor(getComputedStyle(document.documentElement).backgroundColor);
            }
            if (!base) return;
            let r = base[0],
                g = base[1],
                b = base[2];
            const layers = [];
            const portals = document.body ? document.body.children : [];
            for (const el of portals) {
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
                if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
                const c = parseCssColor(cs.backgroundColor);
                if (!c || c[3] <= 0.01) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width < innerWidth * 0.9 || rect.height < innerHeight * 0.9) continue;
                layers.push({ z: parseInt(cs.zIndex, 10) || 0, c });
            }
            layers.sort((m, n) => m.z - n.z);
            for (const { c } of layers) {
                const a = c[3];
                r = c[0] * a + r * (1 - a);
                g = c[1] * a + g * (1 - a);
                b = c[2] * a + b * (1 - a);
            }
            color = toHex(r, g, b);
        }

        modalChromeActive = true;
        modalChromeThemeId = activeId;
        modalChromeDark = darkNow;

        const overlay = { color: color, symbolColor: contrastColor(color), height: 30 };
        activeModalOverlay = overlay;
        lastAppliedOverlay = overlay;
        safeSetTitleBarOverlay(overlay);
    }

    function restoreModalChrome() {
        if (!modalChromeActive) {
            activeModalOverlay = null;
            return;
        }
        modalChromeActive = false;
        modalChromeThemeId = null;
        modalChromeDark = null;
        activeModalOverlay = null;

        const baseColors = titleBarBaseColors();
        lastAppliedOverlay = { color: baseColors.color, symbolColor: baseColors.symbolColor, height: 30 };
        safeSetTitleBarOverlay(lastAppliedOverlay, true);
    }

    function stopModalChromePulse() {
        if (modalChromePulseTimer !== null) {
            clearTimeout(modalChromePulseTimer);
            modalChromePulseTimer = null;
        }
        modalChromePulseEnd = 0;
        modalChromePulseSession = false;
    }

    function startModalChromePulse() {
        if (modalChromePulseSession) return;
        modalChromePulseSession = true;
        modalChromePulseEnd = performance.now() + MODAL_PULSE_MS;
        const tick = () => {
            modalChromePulseTimer = null;
            if (!modalChromeActive) return;
            if (performance.now() < modalChromeCloseIntentUntil) return;
            if (performance.now() > modalChromePulseEnd) return;
            const still = collectVisibleModals();
            if (!still.any) {
                stopModalChromePulse();
                restoreModalChrome();
                return;
            }
            applyModalChrome(true, still);
            if (performance.now() < modalChromePulseEnd) {
                modalChromePulseTimer = setTimeout(tick, MODAL_PULSE_STEP);
            }
        };
        modalChromePulseTimer = setTimeout(tick, MODAL_PULSE_STEP);
    }

    function clearModalCloseIntent() {
        modalChromeCloseIntentUntil = 0;
        modalChromeDismissedNode = null;
        if (modalChromeCloseIntentTimer !== null) {
            clearTimeout(modalChromeCloseIntentTimer);
            modalChromeCloseIntentTimer = null;
        }
    }

    function beginModalDismiss() {
        if (!modalChromeActive) return;
        const snapshot = collectVisibleModals();
        modalChromeDismissedNode = snapshot.any;
        modalChromeCloseIntentUntil = performance.now() + MODAL_CLOSE_GRACE_MS;
        stopModalChromePulse();
        restoreModalChrome();
        if (modalChromeCloseIntentTimer !== null) clearTimeout(modalChromeCloseIntentTimer);
        modalChromeCloseIntentTimer = setTimeout(() => {
            modalChromeCloseIntentTimer = null;
            modalChromeCloseIntentUntil = 0;
            modalChromeDismissedNode = null;
            if (collectVisibleModals().any) syncModalChrome();
        }, MODAL_CLOSE_GRACE_MS);
    }

    function isModalDismissTarget(target) {
        if (!target || target.nodeType !== 1) return false;
        const modal = target.closest(MODAL_SELECTOR);
        if (!modal) return false;
        if (target === modal) return true;
        if (modal.classList.contains('settings-modal-backdrop') && !target.closest(ARIA_PRIMITIVES.dialog)) return true;
        const control = target.closest(ARIA_PRIMITIVES.button);
        if (!control || !modal.contains(control)) return false;
        const label = ((control.getAttribute('aria-label') || '') + ' ' + (control.getAttribute('title') || '')).toLowerCase();
        const testid = (control.getAttribute('data-testid') || '').toLowerCase();
        return testid.indexOf('close') >= 0 || /(^|[\s_-])(close|dismiss)([\s_-]|$)/.test(label) || label.indexOf('关闭') >= 0;
    }

    function installModalDismissListeners() {
        if (modalDismissListenersInstalled) return;
        modalDismissListenersInstalled = true;
        listen(
            document,
            'keydown',
            (e) => {
                if (e.key !== 'Escape' || !modalChromeActive) return;
                beginModalDismiss();
            },
            true
        );
        listen(
            document,
            'click',
            (e) => {
                if (!modalChromeActive || !isModalDismissTarget(e.target)) return;
                beginModalDismiss();
            },
            true
        );
    }

    let auxPaneResizingUntil = 0;

    function syncModalChrome() {
        if (activeThemeId() === 'stock' || engineMode === 'fallback') {
            clearModalCloseIntent();
            stopModalChromePulse();
            if (modalChromeActive) restoreModalChrome();
            return;
        }
        const modals = collectVisibleModals();
        if (performance.now() < modalChromeCloseIntentUntil) {
            if (!modals.any) {
                clearModalCloseIntent();
                stopModalChromePulse();
                restoreModalChrome();
                return;
            }
            if (modals.any === modalChromeDismissedNode) return;
            clearModalCloseIntent();
        }
        if (modals.any) {
            applyModalChrome(false, modals);
            startModalChromePulse();
        } else {
            clearModalCloseIntent();
            stopModalChromePulse();
            restoreModalChrome();
        }
    }

    function syncThemeState() {
        const activeId = activeThemeId();
        const currentDark = isDarkMode();
        const currentEffectiveDark = isEffectiveDark();
        if (currentDark === lastIsDark && currentEffectiveDark === lastEffectiveDark) return;
        lastIsDark = currentDark;
        const effectiveChanged = currentEffectiveDark !== lastEffectiveDark;
        lastEffectiveDark = currentEffectiveDark;

        if (effectiveChanged) {
            ensureThemeAttributes(activeId);
            syncThemeStyleSheets(getTheme(activeId), currentEffectiveDark);
            if (activeId !== 'stock') {
                enforceTitleBarColor(true);
                syncModalChrome();
            }
        }
        updateSelectorUI(activeId);
    }

    function syncAuxPaneState(btnsInput) {
        try {
            const root = document.documentElement;
            if (!root.hasAttribute('data-ag-custom-theme') || !isL2Enabled('pane.maximize')) {
                removeAttrIfPresent(root, 'data-aux-pane-maximized');
                return;
            }
            const btns = btnsInput || document.querySelectorAll(TOGGLE_MAXIMIZE_SELECTOR);
            let maximized = false;
            for (const btn of btns) {
                if (btn.getAttribute('aria-label') === 'Restore Pane') {
                    maximized = true;
                    break;
                }
            }
            if (maximized) setAttrIfChanged(root, 'data-aux-pane-maximized', 'true');
            else removeAttrIfPresent(root, 'data-aux-pane-maximized');
        } catch (e) {}
    }

    listen(
        document,
        'click',
        (e) => {
            if (activeThemeId() === 'stock') return;
            const target = e.target && e.target.closest ? e.target.closest(TOGGLE_MAXIMIZE_SELECTOR) : null;
            if (target) {
                auxPaneResizingUntil = performance.now() + 350;
                setTimeout(() => {
                    if (!disposed) syncAuxPaneState();
                }, 50);
                setTimeout(() => {
                    if (!disposed) syncAuxPaneState();
                }, 200);
                setTimeout(() => {
                    if (!disposed) syncAuxPaneState();
                }, 360);
            }
        },
        true
    );

    function themePreviewSwatches(t, isDark) {
        if (!t || t.id === 'stock') {
            return isDark ? { base: '#18181b', accent: '#6b7280' } : { base: '#f4f4f5', accent: '#6b7280' };
        }
        let rawAccent = '';
        const vals = isDark && t.td ? t.td : t.t;
        if (Array.isArray(vals) && PRIMARY_TOKEN_IDX >= 0) {
            rawAccent = vals[PRIMARY_TOKEN_IDX] || '';
        } else {
            const rawTokens = isDark && t.tokensDark ? t.tokensDark : t.tokens || {};
            rawAccent = rawTokens['--primary'] || '';
        }
        const accent =
            String(rawAccent)
                .replace(/\s*!important\s*$/i, '')
                .trim() || (isDark ? '#86C1FF' : '#005697');
        const base = (isDark ? t.titlebarColorDark : t.titlebarColor) || (isDark ? '#10151c' : '#ecf1f5');
        return { base, accent };
    }

    function updateSelectorUI(activeId) {
        const theme = getTheme(activeId);
        const isDarkTheme = resolveSelectorDark(activeId);
        const effectiveDark = isEffectiveDark();
        const iconEl = document.getElementById('antigravity-theme-icon');
        const btn = document.getElementById('antigravity-theme-btn');
        const dropdown = document.getElementById('antigravity-theme-dropdown');
        const labelText = themeNameFor(theme, effectiveDark);
        const swatchRing = isDarkTheme ? 'rgba(255, 255, 255, 0.24)' : 'rgba(15, 23, 42, 0.16)';

        if (iconEl) iconEl.innerHTML = renderThemeIcon(theme.icon, 'btn');

        if (btn) {
            btn.dataset.themeMode = isDarkTheme ? 'dark' : 'light';
            btn.style.color = isDarkTheme ? '#F3F4F6' : '#374151';
            btn.title = `主题: ${labelText}`;
            btn.setAttribute('aria-label', `切换主题 (${labelText})`);
        }

        if (dropdown) {
            if (activeId !== 'stock') {
                const fallbackBg = isDarkTheme ? 'rgba(18, 24, 34, 1)' : 'rgba(248, 251, 255, 1)';
                const fallbackBorder = isDarkTheme ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.10)';
                const fallbackShadow = isDarkTheme
                    ? '0 14px 36px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.38)'
                    : '0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.08)';
                dropdown.style.background = `var(--ag-surface-popover, ${fallbackBg})`;
                dropdown.style.borderColor = `var(--ag-popover-border, ${fallbackBorder})`;
                dropdown.style.boxShadow = `var(--ag-shadow-popover, ${fallbackShadow})`;
            } else if (isDarkTheme) {
                dropdown.style.background = 'rgba(24, 24, 27, 1)';
                dropdown.style.borderColor = 'rgba(255, 255, 255, 0.12)';
                dropdown.style.boxShadow = '0 14px 36px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.38)';
            } else {
                dropdown.style.background = 'rgba(255, 255, 255, 1)';
                dropdown.style.borderColor = 'rgba(0, 0, 0, 0.08)';
                dropdown.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06)';
            }
        }

        document.querySelectorAll(SELF_SELECTORS.item).forEach((el) => {
            const tid = el.dataset.themeId;
            const isCurrent = tid === activeId;
            const t = getTheme(tid);
            el.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
            el.setAttribute('tabindex', isCurrent ? '0' : '-1');
            el.style.color = isDarkTheme ? '#F3F4F6' : '#1B2A4A';
            el.style.background = isCurrent ? (isDarkTheme ? 'rgba(66, 133, 244, 0.25)' : 'rgba(66, 133, 244, 0.12)') : 'transparent';
            el.style.fontWeight = isCurrent ? '600' : 'normal';
            const nameSpan = el.querySelector(SELF_SELECTORS.itemText);
            if (nameSpan && t) {
                nameSpan.textContent = themeNameFor(t, effectiveDark);
            }
            if (t) {
                const swatch = themePreviewSwatches(t, effectiveDark);
                const baseDot = el.querySelector(SELF_SELECTORS.swatchBase);
                const accentDot = el.querySelector(SELF_SELECTORS.swatchAccent);
                if (baseDot) {
                    baseDot.style.background = swatch.base;
                    baseDot.style.borderColor = swatchRing;
                }
                if (accentDot) {
                    accentDot.style.background = swatch.accent;
                    accentDot.style.borderColor = swatchRing;
                }
            }
        });

        const modeHint = document.getElementById('antigravity-theme-mode-hint');
        if (modeHint) {
            modeHint.textContent = effectiveDark ? '深色外观 · 跟随宿主' : '浅色外观 · 跟随宿主';
            modeHint.style.borderTopColor = isDarkTheme ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
            modeHint.style.color = isDarkTheme ? 'rgba(243, 244, 246, 0.56)' : 'rgba(27, 42, 74, 0.54)';
        }
    }

    let lastToolbarNodes = [];

    function sameElementList(a, b) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }

    function findActiveToolbar(toolbarsInput) {
        const toolbars = toolbarsInput || Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
        if (!toolbars.length) return null;
        const measured = [];
        for (const el of toolbars) {
            try {
                if (el.closest(ARIA_PRIMITIVES.ariaHidden)) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    measured.push({ el, rect });
                }
            } catch (e) {}
        }
        if (measured.length === 1) return measured[0].el;
        if (measured.length > 1) {
            measured.sort((a, b) => {
                if (Math.abs(a.rect.top - b.rect.top) > 12) return a.rect.top - b.rect.top;
                return b.rect.right - a.rect.right;
            });
            return measured[0].el;
        }
        return toolbars[0] || null;
    }

    function ensureSelectorMounted(forceLayoutCheck = false) {
        const toolbars = engineMode === 'fallback' ? [] : Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
        const activeTb = findActiveToolbar(toolbars);
        const needFallback = engineMode === 'fallback' || (!activeTb && engineMode === 'degraded');
        const existing = document.getElementById('antigravity-theme-selector');
        if (needFallback) {
            lastToolbarNodes = [];
            if (
                existing?.isConnected &&
                existing.parentNode === document.body &&
                existing.getAttribute('data-ag-fallback-capsule') === 'true'
            ) {
                return;
            }
            mountThemeSelector([], true);
            return;
        }
        if (!toolbars.length) {
            lastToolbarNodes = [];
            return;
        }
        const listChanged = !sameElementList(toolbars, lastToolbarNodes);
        if (!forceLayoutCheck && !listChanged && existing?.isConnected && existing.getAttribute('data-ag-fallback-capsule') !== 'true') {
            const parentTb = existing.closest(PANE_TOOLBAR_SELECTOR);
            if (parentTb && !parentTb.closest(ARIA_PRIMITIVES.ariaHidden)) return;
        }
        lastToolbarNodes = toolbars;
        mountThemeSelector(toolbars, false);
    }

    function resolveToolbarMountTarget(toolbar) {
        if (!toolbar) return null;
        try {
            for (const child of toolbar.children) {
                if (child.tagName !== 'DIV') continue;
                const inlineStyle = child.getAttribute('style') || '';
                const appRegion = child.style && (child.style.webkitAppRegion || child.style.appRegion);
                if (appRegion === 'no-drag' || /app-region\s*:\s*no-drag/i.test(inlineStyle) || child.classList.contains('flex')) {
                    return child;
                }
            }
        } catch (e) {}
        return toolbar;
    }

    function applyNoDragStyle(el) {
        if (!el || !el.style) return;
        try {
            el.style.setProperty('-webkit-app-region', 'no-drag', 'important');
            el.style.setProperty('app-region', 'no-drag', 'important');
        } catch (e) {}
    }

    function getDropdownMenuItems(dropdown) {
        if (!dropdown) return [];
        const items = Array.from(dropdown.querySelectorAll(SELF_SELECTORS.item));
        const banner = dropdown.querySelector(SELF_SELECTORS.updateBanner);
        if (banner && banner.style.display !== 'none') {
            items.push(banner);
        }
        return items;
    }

    function focusDropdownItem(dropdown, targetIndex) {
        if (!dropdown) return;
        const items = getDropdownMenuItems(dropdown);
        if (!items.length) return;
        const safeIdx = ((targetIndex % items.length) + items.length) % items.length;
        items.forEach((el, idx) => {
            el.setAttribute('tabindex', idx === safeIdx ? '0' : '-1');
        });
        const target = items[safeIdx];
        if (target && typeof target.focus === 'function') target.focus();
    }

    function setDropdownOpenState(dropdown, open, btn, opts) {
        if (!dropdown) return;
        const targetBtn = btn || document.getElementById('antigravity-theme-btn');
        if (open) {
            if (targetBtn) {
                const rect = targetBtn.getBoundingClientRect();
                const ddWidth = Math.max(Math.round(rect.width), 168);
                const rightAnchor = rect.right || rect.left + rect.width;
                const maxLeft = Math.max(8, (window.innerWidth || 1200) - ddWidth - 8);
                const left = Math.max(8, Math.min(Math.round(rightAnchor - ddWidth), maxLeft));
                dropdown.style.top = `${Math.round(rect.bottom + 6)}px`;
                dropdown.style.left = `${left}px`;
                dropdown.style.right = 'auto';
                dropdown.style.width = `${ddWidth}px`;
                dropdown.style.minWidth = 'unset';
                dropdown.style.boxSizing = 'border-box';
                targetBtn.setAttribute('aria-expanded', 'true');
            }
            dropdown.style.display = 'block';
            dropdown.setAttribute('data-browser-occluder', 'true');
            if (opts && opts.focusActive) {
                const items = getDropdownMenuItems(dropdown);
                let idx = items.findIndex((el) => el.dataset.themeId === activeThemeId());
                if (opts.focusEdge === 'first') idx = 0;
                else if (opts.focusEdge === 'last') idx = items.length - 1;
                if (idx < 0) idx = 0;
                focusDropdownItem(dropdown, idx);
            }
        } else {
            if (targetBtn) targetBtn.setAttribute('aria-expanded', 'false');
            dropdown.style.display = 'none';
            dropdown.removeAttribute('data-browser-occluder');
            if (opts && opts.restoreFocus && targetBtn && typeof targetBtn.focus === 'function') {
                targetBtn.focus();
            }
        }
    }

    let themeMenuListenersInstalled = false;
    function mountThemeSelector(toolbarsInput, asFallback = false) {
        const toolbars = asFallback ? [] : toolbarsInput || Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
        lastToolbarNodes = toolbars;
        const toolbar = asFallback ? null : findActiveToolbar(toolbars);
        const mountTarget = asFallback ? document.body : resolveToolbarMountTarget(toolbar);
        if (!document.body || (!asFallback && (!toolbar || !mountTarget))) return;

        const existing = document.getElementById('antigravity-theme-selector');
        if (existing) {
            const isExistingFallback = existing.getAttribute('data-ag-fallback-capsule') === 'true';
            if (
                (asFallback && isExistingFallback && existing.parentNode === document.body) ||
                (!asFallback && !isExistingFallback && mountTarget.contains(existing))
            ) {
                return;
            }
            existing.remove();
        }

        const currentId = activeThemeId();
        const currentTheme = getTheme(currentId);

        const container = document.createElement('div');
        container.id = 'antigravity-theme-selector';
        if (asFallback) {
            container.setAttribute('data-ag-fallback-capsule', 'true');
            container.style.cssText =
                'position:fixed;top:10px;right:14px;display:inline-flex;align-items:center;user-select:none;pointer-events:auto;z-index:2147483640;padding:2px;border-radius:8px;background:rgba(24,24,27,0.92);border:1px solid rgba(255,255,255,0.16);';
        } else {
            container.style.cssText =
                'position:relative;display:inline-flex;align-items:center;margin-right:2px;flex:0 0 auto;user-select:none;pointer-events:auto;z-index:10000;';
        }
        applyNoDragStyle(container);

        const initialLabel = themeNameFor(currentTheme, isEffectiveDark());
        const btn = document.createElement('button');
        btn.id = 'antigravity-theme-btn';
        btn.setAttribute('type', 'button');
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-controls', 'antigravity-theme-dropdown');
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-label', `切换主题 (${initialLabel})`);
        btn.title = `主题: ${initialLabel}`;
        btn.style.cssText = `position:relative;display:inline-flex;align-items:center;justify-content:center;height:26px;width:26px;min-width:26px;max-width:26px;padding:0;color:#374151;background:transparent;border:1px solid transparent;border-radius:6px;box-shadow:none;cursor:pointer;transition:opacity 0.15s ease,filter 0.15s ease,background-color 0.15s ease;font-family:inherit;line-height:1;flex:0 0 auto;user-select:none;pointer-events:auto;`;
        applyNoDragStyle(btn);

        btn.innerHTML = `<span id="antigravity-theme-icon" style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex-shrink:0;line-height:1">${renderThemeIcon(currentTheme.icon, 'btn')}</span><span id="antigravity-theme-update-dot" style="display:none;position:absolute;top:3px;right:3px;width:6px;height:6px;border-radius:50%;background:#3B82F6;box-shadow:0 0 0 1.5px rgba(255,255,255,.85);pointer-events:none"></span>`;

        let dropdown = document.getElementById('antigravity-theme-dropdown');
        if (!dropdown) {
            dropdown = document.createElement('div');
            dropdown.id = 'antigravity-theme-dropdown';
            document.body.appendChild(dropdown);
        }
        dropdown.setAttribute('role', 'menu');
        dropdown.setAttribute('aria-labelledby', 'antigravity-theme-btn');

        dropdown.style.cssText = `display:none;position:fixed;background: rgba(255, 255, 255, 1);backdrop-filter:var(--ag-blur-2xl);-webkit-backdrop-filter:var(--ag-blur-2xl);border:1px solid rgba(0,0,0,.08);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12),0 2px 6px rgba(0,0,0,.06);padding:4px;box-sizing:border-box;max-height:310px;overflow-y:auto;scrollbar-width:thin;pointer-events:auto;z-index:9999999;`;
        dropdown.removeAttribute('data-browser-occluder');
        applyNoDragStyle(dropdown);
        dropdown.innerHTML = '';

        THEMES.forEach((t) => {
            const isCurrent = t.id === currentId;
            const item = document.createElement('div');
            item.className = 'antigravity-theme-item';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
            item.setAttribute('tabindex', isCurrent ? '0' : '-1');
            item.dataset.themeId = t.id;
            item.style.cssText = `display:flex;align-items:center;justify-content:flex-start;padding:6px 8px;border-radius:6px;font-size:12px;cursor:pointer;color:#1B2A4A;transition:background-color .12s ease,color .12s ease;margin-bottom:2px;font-weight:${isCurrent ? '600' : 'normal'};background:${isCurrent ? 'rgba(66,133,244,.12)' : 'transparent'};box-sizing:border-box;pointer-events:auto`;
            applyNoDragStyle(item);
            const effectiveDark = isEffectiveDark();
            const initialDark = resolveSelectorDark(currentId);
            const swatch = themePreviewSwatches(t, effectiveDark);
            const swatchRing = initialDark ? 'rgba(255,255,255,.24)' : 'rgba(15,23,42,.16)';
            item.innerHTML = `<span style="display:inline-flex;align-items:center;gap:7px;width:100%;min-width:0"><span style="display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;flex-shrink:0;line-height:1">${renderThemeIcon(t.icon, 'dd-' + t.id)}</span><span class="antigravity-theme-item-text" style="font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0">${themeNameFor(t, effectiveDark)}</span><span class="antigravity-theme-item-swatch" style="display:inline-flex;align-items:center;flex-shrink:0;margin-left:6px"><span class="ag-swatch-base" style="width:10px;height:10px;border-radius:50%;background:${swatch.base};border:1px solid ${swatchRing};box-sizing:border-box"></span><span class="ag-swatch-accent" style="width:10px;height:10px;border-radius:50%;background:${swatch.accent};border:1px solid ${swatchRing};margin-left:-3px;box-sizing:border-box"></span></span></span>`;

            item.onmouseenter = () => {
                if (item.dataset.themeId !== activeThemeId()) {
                    const isDarkTheme = resolveSelectorDark(activeThemeId());
                    item.style.background = isDarkTheme ? 'rgba(255, 255, 255, 0.08)' : 'rgba(66, 133, 244, 0.08)';
                }
            };
            item.onmouseleave = () => {
                const isNow = item.dataset.themeId === activeThemeId();
                const isDarkTheme = resolveSelectorDark(activeThemeId());
                item.style.background = isNow ? (isDarkTheme ? 'rgba(66, 133, 244, 0.25)' : 'rgba(66, 133, 244, 0.12)') : 'transparent';
            };
            item.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                applyTheme(t.id);
                setDropdownOpenState(dropdown, false, btn);
            };
            dropdown.appendChild(item);
        });

        const modeHintDark = resolveSelectorDark(currentId);
        const modeHint = document.createElement('div');
        modeHint.id = 'antigravity-theme-mode-hint';
        modeHint.style.cssText = `margin-top:4px;padding:5px 8px 2px;border-top:1px solid ${modeHintDark ? 'rgba(255,255,255,.08)' : 'rgba(15,23,42,.08)'};font-size:10.5px;line-height:1.3;color:${modeHintDark ? 'rgba(243,244,246,.56)' : 'rgba(27,42,74,.54)'};text-align:center;user-select:none;pointer-events:none`;
        modeHint.textContent = isEffectiveDark() ? '深色外观 · 跟随宿主' : '浅色外观 · 跟随宿主';
        dropdown.appendChild(modeHint);

        const updateBanner = document.createElement('div');
        updateBanner.id = 'antigravity-theme-update-banner';
        updateBanner.setAttribute('role', 'menuitem');
        updateBanner.setAttribute('tabindex', '-1');
        updateBanner.style.cssText = `display:none;align-items:center;justify-content:center;margin-top:4px;padding:5px 8px;border-radius:6px;font-size:11px;font-weight:600;line-height:1.25;color:${modeHintDark ? '#93C5FD' : '#1D4ED8'};background:${modeHintDark ? 'rgba(59,130,246,.16)' : 'rgba(59,130,246,.10)'};cursor:pointer;user-select:none;pointer-events:auto;transition:background-color .15s ease`;
        applyNoDragStyle(updateBanner);
        function openUpdateBanner(restoreFocus) {
            const targetUrl = resolveTrustedReleaseUrl(updateBanner.dataset.releaseUrl);
            try {
                window.open(targetUrl, '_blank', 'noopener,noreferrer');
            } catch (err) {}
            setDropdownOpenState(dropdown, false, btn, restoreFocus ? { restoreFocus: true } : undefined);
        }
        updateBanner.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            openUpdateBanner(false);
        };
        dropdown.appendChild(updateBanner);

        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isOpen = dropdown.style.display === 'block';
            setDropdownOpenState(dropdown, !isOpen, btn, !isOpen ? { focusActive: true } : undefined);
        };

        btn.onkeydown = (e) => {
            if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                setDropdownOpenState(dropdown, true, btn, { focusActive: true });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                setDropdownOpenState(dropdown, true, btn, { focusActive: true, focusEdge: 'last' });
            }
        };

        dropdown.onkeydown = (e) => {
            const items = getDropdownMenuItems(dropdown);
            if (!items.length) return;
            const curIdx = items.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                focusDropdownItem(dropdown, curIdx >= 0 ? curIdx + 1 : 0);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                focusDropdownItem(dropdown, curIdx >= 0 ? curIdx - 1 : items.length - 1);
            } else if (e.key === 'Home') {
                e.preventDefault();
                focusDropdownItem(dropdown, 0);
            } else if (e.key === 'End') {
                e.preventDefault();
                focusDropdownItem(dropdown, items.length - 1);
            } else if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                const focusedItem = items[curIdx >= 0 ? curIdx : 0];
                if (focusedItem && focusedItem.id === 'antigravity-theme-update-banner') {
                    openUpdateBanner(true);
                    return;
                }
                if (focusedItem && focusedItem.dataset.themeId) {
                    applyTheme(focusedItem.dataset.themeId);
                }
                setDropdownOpenState(dropdown, false, btn, { restoreFocus: true });
            } else if (e.key === 'Tab') {
                setDropdownOpenState(dropdown, false, btn);
            }
        };

        if (!themeMenuListenersInstalled) {
            themeMenuListenersInstalled = true;
            listen(document, 'click', (e) => {
                const dd = document.getElementById('antigravity-theme-dropdown');
                const b = document.getElementById('antigravity-theme-btn');
                if (dd && b && !b.contains(e.target) && !dd.contains(e.target)) {
                    setDropdownOpenState(dd, false, b);
                }
            });

            listen(document, 'keydown', (e) => {
                if (e.key === 'Escape') {
                    const dd = document.getElementById('antigravity-theme-dropdown');
                    if (dd && dd.style.display === 'block') {
                        setDropdownOpenState(dd, false, document.getElementById('antigravity-theme-btn'), { restoreFocus: true });
                    }
                }
            });

            let resizeAnchorQueued = false;
            listen(window, 'resize', () => {
                const dd = document.getElementById('antigravity-theme-dropdown');
                if (dd) setDropdownOpenState(dd, false);
                if (!resizeAnchorQueued) {
                    resizeAnchorQueued = true;
                    scheduleFrame(() => {
                        resizeAnchorQueued = false;
                        if (!disposed) ensureSelectorMounted(true);
                    });
                }
            });
        }

        container.appendChild(btn);
        if (asFallback) {
            document.body.appendChild(container);
        } else {
            mountTarget.insertBefore(container, mountTarget.firstChild);
        }
        updateSelectorUI(currentId);
        renderUpdateBadgeUI();
        checkThemeUpdateOnce();
        if (currentId !== 'stock') {
            enforceTitleBarColor(true);
        }
    }

    const scheduleFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);

    function isInsideXterm(node) {
        const el = node && (node.nodeType === 1 ? node : node.parentElement);
        return Boolean(el && el.closest && el.closest(ARIA_PRIMITIVES.xterm));
    }

    const cloneHealth = (h) => (h ? { ...h, staticMissing: h.staticMissing.slice(), ondemandMissing: h.ondemandMissing.slice() } : null);

    function probeHealth() {
        let entries = HOST_SELECTORS;
        try {
            const c = window.__AGT_TEST_HOST_SELECTORS__;
            if (Array.isArray(c) && c.length) entries = c;
        } catch (e) {}
        let st = 0;
        let sm = 0;
        const staticMissing = [];
        const ondemandMissing = [];
        matchedIds.clear();
        for (const e of entries) {
            if (!e || !e.id || !e.selector) continue;
            const isS = e.kind === 'static';
            if (isS) st++;
            let hit = false;
            try {
                hit = Boolean(document.querySelector(e.selector));
            } catch (_e) {}
            if (hit) {
                matchedIds.add(e.id);
                if (isS) sm++;
            } else (isS ? staticMissing : ondemandMissing).push(e.id);
        }
        const mode = computeHealthMode(sm, st);
        engineMode = mode;
        const snap = {
            schema: 1,
            themeVersion: String(THEME_PACK_VERSION || '').replace(/^v/i, ''),
            registryVersion: REGISTRY_VERSION,
            total: entries.length,
            staticTotal: st,
            staticMatched: sm,
            staticRatio: st > 0 ? Math.round((sm / st) * 100) / 100 : 0,
            staticMissing,
            ondemandMissing,
            mode,
            measuredAt: new Date().toISOString()
        };
        healthSnap = snap;
        try {
            if (window.__antigravityThemeEngine) window.__antigravityThemeEngine.health = cloneHealth(snap);
        } catch (e) {}
        if (mode === 'fallback' && !fallbackLogged) {
            fallbackLogged = true;
            try {
                console.warn('event=engine.fallback reason=selector-ratio');
            } catch (e) {}
        }
        return snap;
    }

    function setTheme(id) {
        if (disposed || typeof id !== 'string') return false;
        const norm = normalizeThemeId(id.trim());
        if (!THEMES.some((t) => t.id === norm)) return false;
        applyTheme(norm, true);
        return true;
    }

    let hDone = false;
    let hClosed = false;
    let hFrames = false;
    let hPollT = null;
    let hCompT = null;
    let hHardT = null;
    let hRes = null;
    const hProm = new Promise((r) => {
        hRes = r;
    });

    function resolveH(val) {
        if (hDone) return;
        hDone = hClosed = true;
        if (hPollT !== null) clearTimeout(hPollT);
        if (hCompT !== null) clearTimeout(hCompT);
        if (hHardT !== null) clearTimeout(hHardT);
        hPollT = hCompT = hHardT = null;
        if (hRes) {
            const fn = hRes;
            hRes = null;
            fn(val);
        }
    }

    function endHealth() {
        if (hDone) return;
        try {
            probeHealth();
        } catch (e) {}
        try {
            ensureSelectorMounted(true);
            syncMaximizeControls(activeThemeId() !== 'stock');
            if (engineMode === 'fallback' && modalChromeActive) restoreModalChrome();
        } catch (e) {}
        resolveH(cloneHealth(healthSnap));
    }

    function armFrames() {
        if (hDone || hClosed || hFrames || disposed) return;
        hFrames = true;
        scheduleFrame(() => {
            if (!hDone && !hClosed && !disposed)
                scheduleFrame(() => {
                    if (!disposed) endHealth();
                });
        });
    }

    function pollHealth() {
        if (hDone || hClosed || disposed) return;
        hPollT = setTimeout(() => {
            hPollT = null;
            if (hDone || hClosed || disposed) return;
            const prev = engineMode;
            try {
                probeHealth();
            } catch (e) {}
            if (engineMode !== prev || !document.getElementById('antigravity-theme-selector')) ensureSelectorMounted(true);
            if (matchedIds.has('pane.toolbar')) armFrames();
            if (!hDone && !hClosed) pollHealth();
        }, 500);
    }

    installTitleBarOverlayGuard();
    installModalDismissListeners();

    try {
        probeHealth();
    } catch (e) {}
    applyTheme(getActiveThemeId(), false);
    reconcileAllPrefs();

    let schemeQueryRef = null;
    let onSchemeChangeRef = null;
    try {
        schemeQueryRef = window.matchMedia('(prefers-color-scheme: dark)');
        onSchemeChangeRef = () => {
            syncThemeState();
        };
        if (schemeQueryRef.addEventListener) {
            if (listenerSignal) schemeQueryRef.addEventListener('change', onSchemeChangeRef, { signal: listenerSignal });
            else schemeQueryRef.addEventListener('change', onSchemeChangeRef);
        } else if (schemeQueryRef.addListener) {
            schemeQueryRef.addListener(onSchemeChangeRef);
        }
    } catch (e) {}

    ensureSelectorMounted(true);
    if (activeThemeId() !== 'stock') syncModalChrome();

    let bodySchemeObserved = false;
    const schemeObs = new MutationObserver(() => {
        syncThemeState();
    });
    schemeObs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class']
    });

    function ensureBodySchemeObserved() {
        if (!bodySchemeObserved && document.body) {
            bodySchemeObserved = true;
            schemeObs.observe(document.body, {
                attributes: true,
                attributeFilter: ['class']
            });
        }
    }
    ensureBodySchemeObserved();

    const observedMaximizeBtns = new WeakSet();
    const maximizeObs = new MutationObserver(() => {
        if (activeThemeId() !== 'stock') syncAuxPaneState();
    });
    function attachMaximizeBtnObservers(btnsInput) {
        const btns = btnsInput || document.querySelectorAll(TOGGLE_MAXIMIZE_SELECTOR);
        for (const btn of btns) {
            if (observedMaximizeBtns.has(btn)) continue;
            observedMaximizeBtns.add(btn);
            maximizeObs.observe(btn, {
                attributes: true,
                attributeFilter: ['aria-label']
            });
        }
    }
    function syncMaximizeControls(syncAux) {
        if (!isL2Enabled('pane.maximize')) {
            removeAttrIfPresent(document.documentElement, 'data-aux-pane-maximized');
            return;
        }
        const btns = document.querySelectorAll(TOGGLE_MAXIMIZE_SELECTOR);
        if (syncAux) syncAuxPaneState(btns);
        else removeAttrIfPresent(document.documentElement, 'data-aux-pane-maximized');
        attachMaximizeBtnObservers(btns);
    }
    syncMaximizeControls(activeThemeId() !== 'stock');

    function nodeMatchesOrContains(node, selector) {
        if (!node || node.nodeType !== 1) return false;
        try {
            if (node.matches && node.matches(selector)) return true;
            return Boolean(node.querySelector && node.querySelector(selector));
        } catch (e) {
            return false;
        }
    }

    function mutationTouchesSelector(record, selector) {
        for (const n of record.addedNodes) {
            if (nodeMatchesOrContains(n, selector)) return true;
        }
        for (const n of record.removedNodes) {
            if (nodeMatchesOrContains(n, selector)) return true;
        }
        return false;
    }

    let structRafQueued = false;
    let pendingModalMutation = false;
    let pendingMaximizeMutation = false;
    const structObs = new MutationObserver((records) => {
        let hasRelevantMutation = false;
        const canL2 = engineMode !== 'fallback';
        for (const r of records) {
            if (!r.addedNodes.length && !r.removedNodes.length) continue;
            if (isInsideXterm(r.target)) continue;
            hasRelevantMutation = true;
            if (canL2 && !pendingModalMutation && mutationTouchesSelector(r, MODAL_SELECTOR)) {
                pendingModalMutation = true;
            }
            if (canL2 && !pendingMaximizeMutation && mutationTouchesSelector(r, TOGGLE_MAXIMIZE_SELECTOR)) {
                matchedIds.add('pane.maximize');
                pendingMaximizeMutation = true;
            }
        }
        if (!hasRelevantMutation || structRafQueued) return;
        structRafQueued = true;
        scheduleFrame(() => {
            structRafQueued = false;
            if (disposed) return;
            ensureBodySchemeObserved();
            ensureSelectorMounted(false);
            if (engineMode === 'fallback') {
                pendingModalMutation = pendingMaximizeMutation = false;
                return;
            }
            const customActive = activeThemeId() !== 'stock';
            if (pendingModalMutation && customActive && performance.now() >= auxPaneResizingUntil) {
                pendingModalMutation = false;
                syncModalChrome();
            } else if (!customActive) {
                pendingModalMutation = false;
            }
            if (pendingMaximizeMutation) {
                pendingMaximizeMutation = false;
                syncMaximizeControls(customActive);
            }
        });
    });
    structObs.observe(document.documentElement, {
        childList: true,
        subtree: true
    });

    const SELF_HEAL_INTERVAL_MS = 4000;
    function selfHealTick() {
        try {
            if (disposed || document.hidden || !document.body) return;
            ensureBodySchemeObserved();
            installTitleBarOverlayGuard();
            const activeId = activeThemeId();
            const theme = getTheme(activeId);
            ensureThemeAttributes(activeId);
            syncMaximizeControls(activeId !== 'stock');
            const recreated = syncThemeStyleSheets(theme, isEffectiveDark());
            if (recreated && activeId !== 'stock') {
                enforceTitleBarColor(true);
            }
            ensureSelectorMounted(false);
        } catch (e) {}
    }
    const selfHealTimerId = setInterval(selfHealTick, SELF_HEAL_INTERVAL_MS);

    function dispose() {
        if (disposed) return;
        disposed = true;
        try {
            if (engineController) engineController.abort();
        } catch (e) {}
        try {
            if (schemeQueryRef && onSchemeChangeRef) {
                if (!listenerSignal && schemeQueryRef.removeEventListener) {
                    schemeQueryRef.removeEventListener('change', onSchemeChangeRef);
                } else if (schemeQueryRef.removeListener) {
                    schemeQueryRef.removeListener(onSchemeChangeRef);
                }
            }
        } catch (e) {}
        clearInterval(selfHealTimerId);
        resolveH(undefined);
        stopModalChromePulse();
        clearModalCloseIntent();
        schemeObs.disconnect();
        structObs.disconnect();
        maximizeObs.disconnect();
        try {
            const removeById = (id) => {
                const node = document.getElementById(id);
                if (node && node.parentNode) node.parentNode.removeChild(node);
            };
            removeById('antigravity-theme-selector');
            removeById('antigravity-theme-dropdown');
            removeById(STYLE_VARS_ID);
            removeById(STYLE_BASE_ID);
            removeById(STYLE_DARK_ID);
            removeById(LEGACY_STYLE_ID);
        } catch (e) {}
        try {
            const native = window.electronNative;
            if (native && native.__antigravityOriginalSetTitleBarOverlay) {
                native.setTitleBarOverlay = native.__antigravityOriginalSetTitleBarOverlay;
                delete native.__antigravityTitleBarGuardInstalled;
                delete native.__antigravityOriginalSetTitleBarOverlay;
            }
            const wcv = native && native.wcvBrowser;
            if (wcv && wcv.__antigravityOriginalSetThemeColor) {
                wcv.setThemeColor = wcv.__antigravityOriginalSetThemeColor;
                delete wcv.__antigravitySurfaceColorGuardInstalled;
                delete wcv.__antigravityOriginalSetThemeColor;
            }
        } catch (e) {}
        if (window.__antigravityThemeEngine && window.__antigravityThemeEngine.version === THEME_PACK_VERSION) {
            delete window.__antigravityThemeEngine;
        }
        delete window.__antigravityThemeEngineLoaded;
    }

    window.__antigravityThemeEngine = {
        version: THEME_PACK_VERSION,
        dispose,
        setTheme,
        health: cloneHealth(healthSnap),
        selectors: HOST_SELECTORS,
        classifyMode: computeHealthMode
    };

    listen(document, 'visibilitychange', () => {
        if (!document.hidden) selfHealTick();
    });
    listen(window, 'pagehide', dispose);

    if (matchedIds.has('pane.toolbar')) armFrames();
    const armComp = () => {
        if (!hDone && !hClosed && hCompT === null)
            hCompT = setTimeout(() => {
                hCompT = null;
                endHealth();
            }, 3000);
    };
    if (document.readyState === 'complete') armComp();
    else listen(window, 'load', armComp);
    hHardT = setTimeout(() => {
        hHardT = null;
        endHealth();
    }, 8000);
    pollHealth();

    return hProm;
})();
