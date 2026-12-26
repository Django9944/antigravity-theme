import { onDispose, removeDomByIds, rt } from './01-bootstrap-selectors.js';
import {
    activeThemeId,
    BASE_CSS,
    currentThemeKey,
    DARK_DELTA_CSS,
    getTheme,
    isDarkMode,
    isEffectiveDark,
    LEGACY_STYLE_ID,
    STYLE_BASE_ID,
    STYLE_DARK_ID,
    STYLE_VARS_ID,
    saveThemePref,
    themeVarsCssFor
} from './03a-theme-prefs.js';
import { parseCssColor, readCssVarHex, toHex } from './03b-color-and-xterm.js';
import { resetModalChromeState, restoreModalChrome } from './05a-modal-chrome-core.js';
import { clearAuxPaneMaximizedMark, syncAuxPaneState, syncModalChrome } from './05b-modal-chrome-sync.js';
import { updateSelectorUI } from './06-switcher-ui.js';

let lastSyncedSurfaceColor = null;
let titleBarGuardUnwritable = false;

export function setAttrIfChanged(el, name, value) {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

export function removeAttrIfPresent(el, name) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
}

function setPropIfChanged(el, prop, value) {
    if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
}

function removePropIfPresent(el, prop) {
    if (el.style.getPropertyValue(prop)) el.style.removeProperty(prop);
}

export function ensureThemeAttributes(themeId) {
    try {
        const root = document.documentElement;
        if (!themeId || themeId === 'stock') {
            removePropIfPresent(root, '--antigravity-active-theme-id');
            removeAttrIfPresent(root, 'data-ag-custom-theme');
            removeAttrIfPresent(root, 'data-ag-theme-id');
            removeAttrIfPresent(root, 'data-ag-color-scheme');
            removeAttrIfPresent(root, 'data-antigravity-theme');
            removeAttrIfPresent(root, 'data-ag-glass');
        } else {
            const theme = getTheme(themeId);
            const darkNow = isEffectiveDark();
            const variantId = darkNow ? theme.variantIdDark || themeId : theme.variantIdLight || themeId;
            setPropIfChanged(root, '--antigravity-active-theme-id', themeId);
            setAttrIfChanged(root, 'data-ag-custom-theme', 'true');
            setAttrIfChanged(root, 'data-ag-theme-id', themeId);
            setAttrIfChanged(root, 'data-ag-color-scheme', darkNow ? 'dark' : 'light');
            setAttrIfChanged(root, 'data-antigravity-theme', variantId);
            if (rt.glassIntensity === 'subtle' || rt.glassIntensity === 'solid') {
                setAttrIfChanged(root, 'data-ag-glass', rt.glassIntensity);
            } else {
                removeAttrIfPresent(root, 'data-ag-glass');
            }
        }
    } catch (_e) {}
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

export function syncThemeStyleSheets(theme, dark) {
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

export function applyTheme(themeId, persistNative) {
    const theme = getTheme(themeId);
    const wasCustomTheme = rt.lastActiveId !== null && rt.lastActiveId !== 'stock';
    saveThemePref(theme.id, persistNative);

    rt.lastActiveId = theme.id;
    rt.lastEffectiveDark = isEffectiveDark();
    rt.lastIsDark = isDarkMode();

    syncThemeStyleSheets(theme, rt.lastEffectiveDark);
    ensureThemeAttributes(theme.id);

    if (theme.id === 'stock') {
        resetModalChromeState();
        if (wasCustomTheme) {
            enforceTitleBarColor(true);
        }
        rt.lastAppliedOverlay = null;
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

export function titleBarBaseColors() {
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

export function compositeOverBase(overlayColor, baseColor) {
    const c = parseCssColor(overlayColor);
    if (!c) return null;
    if (c[3] >= 0.95) return toHex(c[0], c[1], c[2]);
    if (c[3] < 0.05) return null;
    const base = parseCssColor(baseColor);
    if (!base) return null;
    const a = c[3];
    return toHex(c[0] * a + base[0] * (1 - a), c[1] * a + base[1] * (1 - a), c[2] * a + base[2] * (1 - a));
}

export function safeSetTitleBarOverlay(overlay, forceSurfaceSync = false) {
    try {
        window.electronNative?.setTitleBarOverlay?.(overlay);
    } catch (_e) {}
    try {
        const rawColor = overlay?.color;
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
    } catch (_e) {}
}

export function enforceTitleBarColor(force = false) {
    const base = titleBarBaseColors();
    if (
        !force &&
        rt.lastAppliedOverlay &&
        rt.lastAppliedOverlay.color === base.color &&
        rt.lastAppliedOverlay.symbolColor === base.symbolColor &&
        rt.lastAppliedOverlay.height === 30
    ) {
        return;
    }
    rt.lastAppliedOverlay = { color: base.color, symbolColor: base.symbolColor, height: 30 };
    safeSetTitleBarOverlay(rt.lastAppliedOverlay, force);
}

export function installTitleBarOverlayGuard() {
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
                wcv.setThemeColor = (hex, ...rest) => {
                    if (rt.modalChromeActive && rt.activeModalOverlay?.color) {
                        return origSetThemeColor(rt.activeModalOverlay.color, ...rest);
                    }
                    if (
                        activeThemeId() !== 'stock' &&
                        rt.lastAppliedOverlay &&
                        rt.lastAppliedOverlay.color &&
                        (!hex || hex === 'transparent')
                    ) {
                        return origSetThemeColor(rt.lastAppliedOverlay.color, ...rest);
                    }
                    return origSetThemeColor(hex, ...rest);
                };
                wcv.__antigravitySurfaceColorGuardInstalled = true;
            }
        }
    } catch (_e) {}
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
        native.setTitleBarOverlay = (...args) => {
            if (rt.modalChromeActive && rt.activeModalOverlay) {
                return original(rt.activeModalOverlay);
            }
            return original(...args);
        };
        native.__antigravityTitleBarGuardInstalled = true;
        return true;
    } catch (_e) {
        titleBarGuardUnwritable = true;
        return false;
    }
}

onDispose(() => {
    try {
        if (rt.modalChromeActive) restoreModalChrome();
        else resetModalChromeState();
    } catch (_e) {}
    ensureThemeAttributes('stock');
    clearAuxPaneMaximizedMark();
    removeAttrIfPresent(document.documentElement, 'data-aux-pane-maximized');
    removeDomByIds([STYLE_VARS_ID, STYLE_BASE_ID, STYLE_DARK_ID, LEGACY_STYLE_ID]);
    try {
        const native = window.electronNative;
        if (native?.__antigravityOriginalSetTitleBarOverlay) {
            native.setTitleBarOverlay = native.__antigravityOriginalSetTitleBarOverlay;
            delete native.__antigravityTitleBarGuardInstalled;
            delete native.__antigravityOriginalSetTitleBarOverlay;
        }
        const wcv = native?.wcvBrowser;
        if (wcv?.__antigravityOriginalSetThemeColor) {
            wcv.setThemeColor = wcv.__antigravityOriginalSetThemeColor;
            delete wcv.__antigravitySurfaceColorGuardInstalled;
            delete wcv.__antigravityOriginalSetThemeColor;
        }
    } catch (_e) {}
});
