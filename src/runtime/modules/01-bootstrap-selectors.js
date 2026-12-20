export const GLASS_INTENSITIES = ['default', 'subtle', 'solid'];

export function normalizeAppearancePrefs(raw, fallback) {
    const base = fallback || { followSystemColorScheme: false, glassIntensity: 'default' };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    let hasValid = false;
    let follow = Boolean(base.followSystemColorScheme);
    let glass = GLASS_INTENSITIES.includes(base.glassIntensity) ? base.glassIntensity : 'default';
    if ('followSystemColorScheme' in raw) {
        if (typeof raw.followSystemColorScheme !== 'boolean') return null;
        follow = raw.followSystemColorScheme;
        hasValid = true;
    }
    if ('glassIntensity' in raw) {
        if (typeof raw.glassIntensity !== 'string' || !GLASS_INTENSITIES.includes(raw.glassIntensity)) return null;
        glass = raw.glassIntensity;
        hasValid = true;
    }
    return hasValid ? { followSystemColorScheme: follow, glassIntensity: glass } : null;
}

export const rt = {
    themePackVersion: '',
    disposed: false,
    engineMode: 'full',
    healthSnap: null,
    fallbackLogged: false,
    lastAppliedOverlay: null,
    lastIsDark: null,
    lastEffectiveDark: null,
    lastActiveId: null,
    modalChromeActive: false,
    activeModalOverlay: null,
    modalCloseIntentUntil: 0,
    auxPaneResizingUntil: 0,
    lastToolbarNodes: [],
    followSystemColorScheme: false,
    glassIntensity: 'default'
};

export const engineController = typeof AbortController === 'function' ? new AbortController() : null;
export const listenerSignal = engineController ? engineController.signal : undefined;

export function listen(target, type, handler, capture) {
    if (!target || typeof target.addEventListener !== 'function') return;
    const opts = listenerSignal ? (capture ? { capture: true, signal: listenerSignal } : { signal: listenerSignal }) : Boolean(capture);
    target.addEventListener(type, handler, opts);
}

const disposeHooks = [];

export function onDispose(fn) {
    if (typeof fn === 'function') disposeHooks.push(fn);
}

export function runDisposeHooks() {
    for (let i = disposeHooks.length - 1; i >= 0; i--) {
        try {
            disposeHooks[i]();
        } catch (_e) {}
    }
}

export function removeDomByIds(ids) {
    try {
        for (const id of ids) {
            const node = document.getElementById(id);
            if (node?.parentNode) node.parentNode.removeChild(node);
        }
    } catch (_e) {}
}

export const REGISTRY_VERSION = 2;
const _hs = (id, selector, kind, fragile) => Object.freeze({ id, selector, kind, fragile: !!fragile });
export const HOST_SELECTORS = Object.freeze([
    _hs('pane.toolbar', '[data-testid="pane-titlebar-toolbar"]', 'static'),
    _hs('pane.maximize', '[data-testid="toggle-maximize-pane"]', 'on-demand'),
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
export const HOST_MAP = Object.fromEntries(HOST_SELECTORS.map((e) => [e.id, e.selector]));

export const SELF_SELECTORS = Object.freeze({
    selector: '#antigravity-theme-selector',
    btn: '#antigravity-theme-btn',
    dropdown: '#antigravity-theme-dropdown',
    item: '.antigravity-theme-item',
    itemText: '.antigravity-theme-item-text',
    swatchBase: '.ag-swatch-base',
    swatchAccent: '.ag-swatch-accent',
    updateBanner: '#antigravity-theme-update-banner',
    autoHealBanner: '#antigravity-theme-autoheal-banner',
    autoHealDetail: '#antigravity-theme-autoheal-detail',
    followSystemBtn: '#antigravity-theme-follow-system',
    glassBtn: '#antigravity-theme-glass-mode'
});
export const ARIA_PRIMITIVES = Object.freeze({
    dialog: '[role="dialog"]',
    button: 'button, [role="button"]',
    ariaHidden: '[aria-hidden="true"]',
    xterm: '.xterm'
});

export const PANE_TOOLBAR_SELECTOR = HOST_MAP['pane.toolbar'];
export const TOGGLE_MAXIMIZE_SELECTOR = HOST_MAP['pane.maximize'];
export const MEDIA_MODAL_SELECTOR = HOST_MAP['media.modal'];
export const MERMAID_VIEWPORT_SELECTOR = HOST_MAP['mermaid.viewport'];
export const SETTINGS_DIALOG_SELECTOR = HOST_MAP['settings.dialog'];
export const SETTINGS_WRAP_SELECTOR = HOST_MAP['settings.wrap'];
export const MERMAID_BACKDROP_SELECTOR = HOST_MAP['mermaid.backdrop'];
export const MODAL_SELECTOR = [MEDIA_MODAL_SELECTOR, MERMAID_VIEWPORT_SELECTOR, SETTINGS_DIALOG_SELECTOR].join(', ');

export const matchedIds = new Set();

export function isMacPlatform() {
    try {
        const uaDataPlat = navigator?.userAgentData?.platform || '';
        const plat = navigator?.platform || '';
        const ua = navigator?.userAgent || '';
        return /\bmac/i.test(uaDataPlat) || /\bmac/i.test(plat) || /macintosh|mac os x/i.test(ua);
    } catch (_e) {
        return false;
    }
}

export function isZhLocale() {
    try {
        const raw = (navigator?.language || navigator?.languages?.[0] || '').toLowerCase();
        return raw.startsWith('zh');
    } catch (_e) {
        return true;
    }
}

const ZH_TEXT = Object.freeze({
    prefsAria: '外观偏好',
    ahPermBanner: (isMac) => (isMac ? '自动自愈受限（需授予 App 管理权限）· 查看指引' : '自动自愈受限（安装目录写权限不足）· 查看指引'),
    ahAnchorBanner: '宿主更新导致锚点变更 · 查看指引',
    themeTitle: (label) => `主题: ${label}`,
    switchThemeAria: (label) => `切换主题 (${label})`,
    modeHint: (dark, followSys) => `${dark ? '深色外观' : '浅色外观'} · ${followSys ? '跟随系统' : '跟随宿主'}`,
    followBtn: (followSys) => (followSys ? '外观: 跟随系统' : '外观: 跟随宿主'),
    glassBtn: (mode) => {
        const labels = { default: '标准', subtle: '柔和', solid: '纯色' };
        return `毛玻璃: ${labels[mode] || labels.default}`;
    },
    updateBanner: (tag) => `发现新版本 ${tag} · 点击查看`,
    updateTitle: (cur, tag) => `当前 ${cur} -> 最新 ${tag}（可运行检查更新脚本一键升级）`,
    updateBtnSuffix: (tag) => ` · 有新版本 ${tag}`,
    ahPermDetail: (isMac) =>
        isMac
            ? '系统设置 → 隐私与安全性 → App 管理 → 允许 AntigravityThemeAutoHeal，或运行 ./install.sh --doctor 检查'
            : '请以当前用户检查安装目录写权限，或运行 .\\install.ps1 -Doctor 诊断',
    ahAnchorDetail: (host, isMac) => {
        const prefix = host ? `Antigravity ${host}：` : '';
        return isMac
            ? `${prefix}请运行 ./install.sh --update 或 ./install.sh --doctor 检查兼容性`
            : `${prefix}请运行 .\\install.ps1 -Update 或 .\\install.ps1 -Doctor 检查兼容性`;
    }
});

const EN_TEXT = Object.freeze({
    prefsAria: 'Appearance preferences',
    ahPermBanner: (isMac) =>
        isMac
            ? 'Auto-heal restricted (App Management permission needed) · Guide'
            : 'Auto-heal restricted (install directory write permission needed) · Guide',
    ahAnchorBanner: 'Host update changed anchor · Guide',
    themeTitle: (label) => `Theme: ${label}`,
    switchThemeAria: (label) => `Switch theme (${label})`,
    modeHint: (dark, followSys) => `${dark ? 'Dark' : 'Light'} · ${followSys ? 'System' : 'Host'}`,
    followBtn: (followSys) => (followSys ? 'Mode: System' : 'Mode: Host'),
    glassBtn: (mode) => {
        const labels = { default: 'Default', subtle: 'Subtle', solid: 'Solid' };
        return `Glass: ${labels[mode] || labels.default}`;
    },
    updateBanner: (tag) => `New version ${tag} · View`,
    updateTitle: (cur, tag) => `Current ${cur} -> Latest ${tag} (run check-update script to upgrade)`,
    updateBtnSuffix: (tag) => ` · Update ${tag}`,
    ahPermDetail: (isMac) =>
        isMac
            ? 'System Settings → Privacy & Security → App Management → allow AntigravityThemeAutoHeal, or run ./install.sh --doctor'
            : 'Check write permissions for the install directory, or run .\\install.ps1 -Doctor',
    ahAnchorDetail: (host, isMac) => {
        const prefix = host ? `Antigravity ${host}: ` : '';
        return isMac
            ? `${prefix}Run ./install.sh --update or ./install.sh --doctor to check compatibility`
            : `${prefix}Run .\\install.ps1 -Update or .\\install.ps1 -Doctor to check compatibility`;
    }
});

export function uiText() {
    return isZhLocale() ? ZH_TEXT : EN_TEXT;
}
export const isL2Enabled = (id) => rt.engineMode !== 'fallback' && (rt.engineMode === 'full' || !id || matchedIds.has(id));
export const computeHealthMode = (m, t) =>
    !t || t <= 0 ? 'fallback' : m * 10 >= t * 7 ? 'full' : m * 10 >= t * 4 ? 'degraded' : 'fallback';
