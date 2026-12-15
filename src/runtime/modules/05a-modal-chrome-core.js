import {
    MEDIA_MODAL_SELECTOR,
    MERMAID_BACKDROP_SELECTOR,
    MERMAID_VIEWPORT_SELECTOR,
    MODAL_SELECTOR,
    onDispose,
    rt,
    SETTINGS_DIALOG_SELECTOR,
    SETTINGS_WRAP_SELECTOR
} from './01-bootstrap-selectors.js';
import { activeThemeId, isDarkMode, isEffectiveDark } from './03a-theme-prefs.js';
import { contrastColor, parseCssColor, readCssVarHex, toHex } from './03b-color-and-xterm.js';
import { compositeOverBase, safeSetTitleBarOverlay, titleBarBaseColors } from './04-theme-styles-and-titlebar.js';

const MODAL_PULSE_MS = 120;
const MODAL_PULSE_STEP = 16;
let modalChromeThemeId = null;
let modalChromeDark = null;
let modalChromePulseTimer = null;
let modalChromePulseEnd = 0;
let modalChromePulseSession = false;
let modalChromeCloseIntentTimer = null;
let modalChromeDismissedNode = null;

function isVisibleNode(el) {
    if (!el?.isConnected) return false;
    try {
        if (el.offsetWidth <= 1 && el.offsetHeight <= 1) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0;
    } catch (_e) {
        return true;
    }
}

function visibleModal(selector) {
    let nodes;
    try {
        nodes = document.querySelectorAll(selector);
    } catch (_e) {
        return null;
    }
    for (const el of nodes) {
        if (isVisibleNode(el)) return el;
    }
    return null;
}

export function collectVisibleModals() {
    const state = { any: null, media: null, mermaid: null, settingsBackdrop: null, settingsDialog: null };
    let nodes;
    try {
        nodes = document.querySelectorAll(MODAL_SELECTOR);
    } catch (_e) {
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
    } catch (_e) {
        return false;
    }
}

function resolveModalBackdropRawColor(snapshot, baseColors) {
    if (snapshot.media) {
        return getComputedStyle(snapshot.media).backgroundColor;
    }
    if (snapshot.mermaid) {
        const backdrop = document.querySelector(MERMAID_BACKDROP_SELECTOR);
        return backdrop ? getComputedStyle(backdrop).backgroundColor : null;
    }
    const { settingsBackdrop, settingsDialog } = snapshot;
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
    if (layer) return getComputedStyle(layer).backgroundColor;
    if (!baseColors) return null;
    return null;
}

function compositeBodyPortalFallback(baseColor) {
    let base = parseCssColor(baseColor);
    if (!base && document.body) {
        base = parseCssColor(getComputedStyle(document.body).backgroundColor);
    }
    if (!base || base[3] < 0.05) {
        base = parseCssColor(getComputedStyle(document.documentElement).backgroundColor);
    }
    if (!base) return null;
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
    return toHex(r, g, b);
}

export function applyModalChrome(force, modalState) {
    const activeId = activeThemeId();
    const snapshot = modalState || collectVisibleModals();
    if (!snapshot.media && !snapshot.mermaid && !snapshot.settingsBackdrop && !snapshot.settingsDialog) return;

    const darkNow = isEffectiveDark();
    if (rt.modalChromeActive && modalChromeThemeId === activeId && modalChromeDark === darkNow && !force) return;

    const baseColors = titleBarBaseColors();
    const rawColor = resolveModalBackdropRawColor(snapshot, baseColors);
    let color = compositeOverBase(rawColor, baseColors.color);

    if (!color && (snapshot.media || snapshot.mermaid)) {
        const varColor = readCssVarHex('--media-modal-bg', isDarkMode() ? '#18181B' : '#E4E4E7');
        color = compositeOverBase(varColor, baseColors.color);
    }

    if (!color) {
        color = compositeBodyPortalFallback(baseColors.color);
        if (!color) return;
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

export function startModalChromePulse() {
    if (modalChromePulseSession) return;
    modalChromePulseSession = true;
    modalChromePulseEnd = performance.now() + MODAL_PULSE_MS;
    const tick = () => {
        modalChromePulseTimer = null;
        if (!rt.modalChromeActive) return;
        if (performance.now() < rt.modalCloseIntentUntil) return;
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
    rt.modalCloseIntentUntil = 0;
    modalChromeDismissedNode = null;
    if (modalChromeCloseIntentTimer !== null) {
        clearTimeout(modalChromeCloseIntentTimer);
        modalChromeCloseIntentTimer = null;
    }
}

export function scheduleModalCloseIntent(dismissedNode, graceMs, onGraceEnd) {
    modalChromeDismissedNode = dismissedNode;
    rt.modalCloseIntentUntil = performance.now() + graceMs;
    stopModalChromePulse();
    restoreModalChrome();
    if (modalChromeCloseIntentTimer !== null) clearTimeout(modalChromeCloseIntentTimer);
    modalChromeCloseIntentTimer = setTimeout(() => {
        modalChromeCloseIntentTimer = null;
        rt.modalCloseIntentUntil = 0;
        modalChromeDismissedNode = null;
        if (collectVisibleModals().any && typeof onGraceEnd === 'function') onGraceEnd();
    }, graceMs);
}

export function isModalDismissedNode(node) {
    return node === modalChromeDismissedNode;
}

export function resetModalChromeState() {
    clearModalCloseIntent();
    stopModalChromePulse();
    rt.modalChromeActive = false;
    modalChromeThemeId = null;
    modalChromeDark = null;
    rt.activeModalOverlay = null;
}

onDispose(() => {
    stopModalChromePulse();
    clearModalCloseIntent();
});
