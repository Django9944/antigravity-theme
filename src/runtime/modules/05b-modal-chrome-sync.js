import { ARIA_PRIMITIVES, isL2Enabled, listen, MODAL_SELECTOR, rt, TOGGLE_MAXIMIZE_SELECTOR } from './01-bootstrap-selectors.js';
import { activeThemeId, getTheme, isDarkMode, isEffectiveDark } from './03a-theme-prefs.js';
import {
    enforceTitleBarColor,
    ensureThemeAttributes,
    removeAttrIfPresent,
    setAttrIfChanged,
    syncThemeStyleSheets
} from './04-theme-styles-and-titlebar.js';
import {
    applyModalChrome,
    clearModalCloseIntent,
    collectVisibleModals,
    isModalDismissedNode,
    restoreModalChrome,
    scheduleModalCloseIntent,
    startModalChromePulse,
    stopModalChromePulse
} from './05a-modal-chrome-core.js';
import { updateSelectorUI } from './06-switcher-ui.js';

const MODAL_CLOSE_GRACE_MS = 450;
let modalDismissListenersInstalled = false;
let auxPaneListenersInstalled = false;

function beginModalDismiss() {
    if (!rt.modalChromeActive) return;
    const snapshot = collectVisibleModals();
    scheduleModalCloseIntent(snapshot.any, MODAL_CLOSE_GRACE_MS, syncModalChrome);
}

function isModalDismissTarget(target) {
    if (target?.nodeType !== 1) return false;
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
            const target = e.target?.closest ? e.target.closest(TOGGLE_MAXIMIZE_SELECTOR) : null;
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
    if (performance.now() < rt.modalCloseIntentUntil) {
        if (!modals.any) {
            clearModalCloseIntent();
            stopModalChromePulse();
            restoreModalChrome();
            return;
        }
        if (isModalDismissedNode(modals.any)) return;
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
    } catch (_e) {}
}
