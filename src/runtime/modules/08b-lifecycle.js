import {
    computeHealthMode,
    engineController,
    HOST_SELECTORS,
    isL2Enabled,
    listen,
    listenerSignal,
    MODAL_SELECTOR,
    matchedIds,
    PANE_TOOLBAR_SELECTOR,
    rt,
    runDisposeHooks,
    TOGGLE_MAXIMIZE_SELECTOR
} from './01-bootstrap-selectors.js';
import { activeThemeId, getActiveThemeId, getTheme, isEffectiveDark, loadAppearancePrefs, reconcileAllPrefs } from './03a-theme-prefs.js';
import { installXtermBackgroundBridge } from './03b-color-and-xterm.js';
import {
    applyTheme,
    enforceTitleBarColor,
    ensureThemeAttributes,
    installTitleBarOverlayGuard,
    removeAttrIfPresent,
    syncThemeStyleSheets
} from './04-theme-styles-and-titlebar.js';
import { restoreModalChrome } from './05a-modal-chrome-core.js';
import {
    installAuxPaneListeners,
    installModalDismissListeners,
    syncAuxPaneState,
    syncModalChrome,
    syncThemeState
} from './05b-modal-chrome-sync.js';
import { ensureSelectorMounted } from './06-switcher-ui.js';
import { scheduleFrame } from './07-switcher-mount.js';
import {
    cloneHealth,
    getAppearance,
    isInsideXterm,
    mutationTouchesSelector,
    probeHealth,
    setAppearance,
    setTheme
} from './08a-health-probe.js';

export function startEngineLifecycle() {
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
        } catch (_e) {}
        try {
            ensureSelectorMounted(true);
            syncMaximizeControls(activeThemeId() !== 'stock');
            if (rt.engineMode === 'fallback' && rt.modalChromeActive) restoreModalChrome();
        } catch (_e) {}
        resolveH(cloneHealth(rt.healthSnap));
    }

    function armFrames() {
        if (hDone || hClosed || hFrames || rt.disposed) return;
        hFrames = true;
        scheduleFrame(() => {
            if (!hDone && !hClosed && !rt.disposed)
                scheduleFrame(() => {
                    if (!rt.disposed) endHealth();
                });
        });
    }

    function pollHealth() {
        if (hDone || hClosed || rt.disposed) return;
        hPollT = setTimeout(() => {
            hPollT = null;
            if (hDone || hClosed || rt.disposed) return;
            const prev = rt.engineMode;
            try {
                probeHealth();
            } catch (_e) {}
            if (rt.engineMode !== prev || !document.getElementById('antigravity-theme-selector')) ensureSelectorMounted(true);
            if (matchedIds.has('pane.toolbar')) armFrames();
            if (!hDone && !hClosed) pollHealth();
        }, 500);
    }

    installXtermBackgroundBridge();
    installTitleBarOverlayGuard();
    installModalDismissListeners();
    installAuxPaneListeners();

    try {
        probeHealth();
    } catch (_e) {}
    loadAppearancePrefs();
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
    } catch (_e) {}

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
                attributeFilter: ['aria-label', 'title', 'aria-pressed', 'data-state', 'data-maximized'],
                childList: true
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

    let structRafQueued = false;
    let pendingToolbarMutation = false;
    let pendingModalMutation = false;
    let pendingMaximizeMutation = false;
    let cachedSelectorEl = document.getElementById('antigravity-theme-selector');

    function isSelectorHealthy() {
        if (!cachedSelectorEl?.isConnected) {
            cachedSelectorEl = document.getElementById('antigravity-theme-selector');
        }
        return Boolean(cachedSelectorEl?.isConnected && cachedSelectorEl.getAttribute('data-ag-fallback-capsule') !== 'true');
    }

    function recordHasElementNode(record) {
        for (const n of record.addedNodes) {
            if (n?.nodeType === 1) return true;
        }
        for (const n of record.removedNodes) {
            if (n?.nodeType === 1) return true;
        }
        return false;
    }

    const structObs = new MutationObserver((records) => {
        const canL2 = rt.engineMode !== 'fallback';
        if (!pendingToolbarMutation && !isSelectorHealthy()) {
            pendingToolbarMutation = true;
        }
        for (const r of records) {
            if (!recordHasElementNode(r)) continue;
            if (isInsideXterm(r.target)) continue;
            if (!pendingToolbarMutation && mutationTouchesSelector(r, PANE_TOOLBAR_SELECTOR)) {
                pendingToolbarMutation = true;
            }
            if (canL2 && !pendingModalMutation && mutationTouchesSelector(r, MODAL_SELECTOR)) {
                pendingModalMutation = true;
            }
            if (canL2 && !pendingMaximizeMutation && mutationTouchesSelector(r, TOGGLE_MAXIMIZE_SELECTOR)) {
                matchedIds.add('pane.maximize');
                pendingMaximizeMutation = true;
            }
            if (pendingToolbarMutation && (!canL2 || (pendingModalMutation && pendingMaximizeMutation))) {
                break;
            }
        }
        const needBodyObs = !bodySchemeObserved && Boolean(document.body);
        if ((!needBodyObs && !pendingToolbarMutation && !pendingModalMutation && !pendingMaximizeMutation) || structRafQueued) {
            return;
        }
        structRafQueued = true;
        scheduleFrame(() => {
            structRafQueued = false;
            if (rt.disposed) return;
            ensureBodySchemeObserved();
            if (pendingToolbarMutation || !isSelectorHealthy()) {
                pendingToolbarMutation = false;
                ensureSelectorMounted(false);
            }
            if (rt.engineMode === 'fallback') {
                pendingModalMutation = pendingMaximizeMutation = false;
                return;
            }
            const customActive = activeThemeId() !== 'stock';
            if (pendingModalMutation && customActive && performance.now() >= rt.auxPaneResizingUntil) {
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
            if (rt.disposed || document.hidden || !document.body) return;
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
        } catch (_e) {}
    }
    const selfHealTimerId = setInterval(selfHealTick, SELF_HEAL_INTERVAL_MS);

    function dispose() {
        if (rt.disposed) return;
        rt.disposed = true;
        try {
            if (engineController) engineController.abort();
        } catch (_e) {}
        try {
            if (schemeQueryRef && onSchemeChangeRef) {
                if (schemeQueryRef.removeEventListener) {
                    schemeQueryRef.removeEventListener('change', onSchemeChangeRef);
                } else if (schemeQueryRef.removeListener) {
                    schemeQueryRef.removeListener(onSchemeChangeRef);
                }
            }
        } catch (_e) {}
        clearInterval(selfHealTimerId);
        resolveH(undefined);
        schemeObs.disconnect();
        structObs.disconnect();
        maximizeObs.disconnect();
        runDisposeHooks();
        if (window.__antigravityThemeEngine && window.__antigravityThemeEngine.version === rt.themePackVersion) {
            delete window.__antigravityThemeEngine;
        }
        delete window.__antigravityThemeEngineLoaded;
    }

    window.__antigravityThemeEngine = {
        version: rt.themePackVersion,
        dispose,
        setTheme,
        getAppearance,
        setAppearance,
        health: cloneHealth(rt.healthSnap),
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
}
