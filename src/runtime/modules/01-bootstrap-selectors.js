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
export const isL2Enabled = (id) => rt.engineMode !== 'fallback' && (rt.engineMode === 'full' || !id || matchedIds.has(id));
export const computeHealthMode = (m, t) =>
    !t || t <= 0 ? 'fallback' : m * 10 >= t * 7 ? 'full' : m * 10 >= t * 4 ? 'degraded' : 'fallback';
