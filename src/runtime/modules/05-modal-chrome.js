import {
    ARIA_PRIMITIVES,
    isL2Enabled,
    listen,
    MEDIA_MODAL_SELECTOR,
    MERMAID_BACKDROP_SELECTOR,
    MERMAID_VIEWPORT_SELECTOR,
    MODAL_SELECTOR,
    onDispose,
    rt,
    SETTINGS_DIALOG_SELECTOR,
    SETTINGS_WRAP_SELECTOR,
    TOGGLE_MAXIMIZE_SELECTOR
} from './01-bootstrap-selectors.js';
import {
    activeThemeId,
    contrastColor,
    getTheme,
    isDarkMode,
    isEffectiveDark,
    parseCssColor,
    readCssVarHex,
    toHex
} from './03-theme-prefs-and-color.js';
import {
    compositeOverBase,
    enforceTitleBarColor,
    ensureThemeAttributes,
    removeAttrIfPresent,
    safeSetTitleBarOverlay,
    setAttrIfChanged,
    syncThemeStyleSheets,
    titleBarBaseColors
} from './04-theme-styles-and-titlebar.js';
import { updateSelectorUI } from './06-switcher-ui.js';

const MODAL_PULSE_MS = 120;
const MODAL_PULSE_STEP = 16;
const MODAL_CLOSE_GRACE_MS = 450;
let modalChromeThemeId = null;
let modalChromeDark = null;
let modalChromePulseTimer = null;
let modalChromePulseEnd = 0;
let modalChromePulseSession = false;
let modalChromeCloseIntentUntil = 0;
let modalChromeCloseIntentTimer = null;
let modalChromeDismissedNode = null;
let modalDismissListenersInstalled = false;
let auxPaneListenersInstalled = false;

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
    if (rt.modalChromeActive && modalChromeThemeId === activeId && modalChromeDark === darkNow && !force) return;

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
        let r = base[0];
        let g = base[1];
        let b = base[2];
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

    rt.modalChromeActive = true;
    modalChromeThemeId = activeId;
    modalChromeDark = darkNow;

    const overlay = { color: color, symbolColor: contrastColor(color), height: 30 };
    rt.activeModalOverlay = overlay;
    rt.lastAppliedOverlay = overlay;
    safeSetTitleBarOverlay(overlay);
}

export function restoreModalChrome() {
    if (!rt.modalChromeActive) {
        rt.activeModalOverlay = null;
        return;
    }
    rt.modalChromeActive = false;
    modalChromeThemeId = null;
    modalChromeDark = null;
    rt.activeModalOverlay = null;

    const baseColors = titleBarBaseColors();
    rt.lastAppliedOverlay = { color: baseColors.color, symbolColor: baseColors.symbolColor, height: 30 };
    safeSetTitleBarOverlay(rt.lastAppliedOverlay, true);
}

export function stopModalChromePulse() {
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
        if (!rt.modalChromeActive) return;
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

export function clearModalCloseIntent() {
    modalChromeCloseIntentUntil = 0;
    modalChromeDismissedNode = null;
    if (modalChromeCloseIntentTimer !== null) {
        clearTimeout(modalChromeCloseIntentTimer);
        modalChromeCloseIntentTimer = null;
    }
}

export function resetModalChromeState() {
    clearModalCloseIntent();
    stopModalChromePulse();
    rt.modalChromeActive = false;
    modalChromeThemeId = null;
    modalChromeDark = null;
    rt.activeModalOverlay = null;
}

function beginModalDismiss() {
    if (!rt.modalChromeActive) return;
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
    const label = `${control.getAttribute('aria-label') || ''} ${control.getAttribute('title') || ''}`.toLowerCase();
    const testid = (control.getAttribute('data-testid') || '').toLowerCase();
    return testid.indexOf('close') >= 0 || /(^|[\s_-])(close|dismiss)([\s_-]|$)/.test(label) || label.indexOf('关闭') >= 0;
}

export function installModalDismissListeners() {
    if (modalDismissListenersInstalled) return;
    modalDismissListenersInstalled = true;
    listen(
        document,
        'keydown',
        (e) => {
            if (e.key !== 'Escape' || !rt.modalChromeActive) return;
            beginModalDismiss();
        },
        true
    );
    listen(
        document,
        'click',
        (e) => {
            if (!rt.modalChromeActive || !isModalDismissTarget(e.target)) return;
            beginModalDismiss();
        },
        true
    );
}

export function installAuxPaneListeners() {
    if (auxPaneListenersInstalled) return;
    auxPaneListenersInstalled = true;
    listen(
        document,
        'click',
        (e) => {
            if (activeThemeId() === 'stock') return;
            const target = e.target && e.target.closest ? e.target.closest(TOGGLE_MAXIMIZE_SELECTOR) : null;
            if (target) {
                rt.auxPaneResizingUntil = performance.now() + 350;
                setTimeout(() => {
                    if (!rt.disposed) syncAuxPaneState();
                }, 50);
                setTimeout(() => {
                    if (!rt.disposed) syncAuxPaneState();
                }, 200);
                setTimeout(() => {
                    if (!rt.disposed) syncAuxPaneState();
                }, 360);
            }
        },
        true
    );
}

export function syncModalChrome() {
    if (activeThemeId() === 'stock' || rt.engineMode === 'fallback') {
        clearModalCloseIntent();
        stopModalChromePulse();
        if (rt.modalChromeActive) restoreModalChrome();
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

export function syncThemeState() {
    const activeId = activeThemeId();
    const currentDark = isDarkMode();
    const currentEffectiveDark = isEffectiveDark();
    if (currentDark === rt.lastIsDark && currentEffectiveDark === rt.lastEffectiveDark) return;
    rt.lastIsDark = currentDark;
    const effectiveChanged = currentEffectiveDark !== rt.lastEffectiveDark;
    rt.lastEffectiveDark = currentEffectiveDark;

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

export function syncAuxPaneState(btnsInput) {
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

onDispose(() => {
    stopModalChromePulse();
    clearModalCloseIntent();
});
