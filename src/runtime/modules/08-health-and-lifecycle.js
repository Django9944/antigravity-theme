import {
    ARIA_PRIMITIVES,
    computeHealthMode,
    engineController,
    HOST_SELECTORS,
    isL2Enabled,
    listen,
    listenerSignal,
    matchedIds,
    MODAL_SELECTOR,
    normalizeAppearancePrefs,
    REGISTRY_VERSION,
    rt,
    runDisposeHooks,
    TOGGLE_MAXIMIZE_SELECTOR
} from './01-bootstrap-selectors.js';
import {
    activeThemeId,
    getActiveThemeId,
    getTheme,
    installXtermBackgroundBridge,
    isEffectiveDark,
    loadAppearancePrefs,
    normalizeThemeId,
    reconcileAllPrefs,
    saveAppearancePrefs,
    THEMES
} from './03-theme-prefs-and-color.js';
import {
    applyTheme,
    enforceTitleBarColor,
    ensureThemeAttributes,
    installTitleBarOverlayGuard,
    removeAttrIfPresent,
    syncThemeStyleSheets
} from './04-theme-styles-and-titlebar.js';
import {
    installAuxPaneListeners,
    installModalDismissListeners,
    restoreModalChrome,
    syncAuxPaneState,
    syncModalChrome,
    syncThemeState
} from './05-modal-chrome.js';
import { ensureSelectorMounted, updateSelectorUI } from './06-switcher-ui.js';
import { scheduleFrame } from './07-switcher-mount.js';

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
    rt.engineMode = mode;
    const snap = {
        schema: 1,
        themeVersion: String(rt.themePackVersion || '').replace(/^v/i, ''),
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
    rt.healthSnap = snap;
    try {
        if (window.__antigravityThemeEngine) window.__antigravityThemeEngine.health = cloneHealth(snap);
    } catch (e) {}
    if (mode === 'fallback' && !rt.fallbackLogged) {
        rt.fallbackLogged = true;
        try {
            console.warn('event=engine.fallback reason=selector-ratio');
        } catch (e) {}
    }
    return snap;
}

function setTheme(id) {
    if (rt.disposed || typeof id !== 'string') return false;
    const norm = normalizeThemeId(id.trim());
    if (!THEMES.some((t) => t.id === norm)) return false;
    applyTheme(norm, true);
    return true;
}

function getAppearance() {
    return {
        followSystemColorScheme: Boolean(rt.followSystemColorScheme),
        glassIntensity: rt.glassIntensity || 'default'
    };
}

function setAppearance(patch) {
    if (rt.disposed || !patch || typeof patch !== 'object') return false;
    const next = normalizeAppearancePrefs(patch, getAppearance());
    if (!next) return false;
    saveAppearancePrefs(next, true);
    const activeId = activeThemeId();
    if (activeId !== 'stock') {
        ensureThemeAttributes(activeId);
        syncThemeState();
    }
    updateSelectorUI(activeId);
    return true;
}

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
        } catch (e) {}
        try {
            ensureSelectorMounted(true);
            syncMaximizeControls(activeThemeId() !== 'stock');
            if (rt.engineMode === 'fallback' && rt.modalChromeActive) restoreModalChrome();
        } catch (e) {}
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
            } catch (e) {}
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
    } catch (e) {}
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

    let structRafQueued = false;
    let pendingModalMutation = false;
    let pendingMaximizeMutation = false;
    const structObs = new MutationObserver((records) => {
        let hasRelevantMutation = false;
        const canL2 = rt.engineMode !== 'fallback';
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
            if (rt.disposed) return;
            ensureBodySchemeObserved();
            ensureSelectorMounted(false);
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
        } catch (e) {}
    }
    const selfHealTimerId = setInterval(selfHealTick, SELF_HEAL_INTERVAL_MS);

    function dispose() {
        if (rt.disposed) return;
        rt.disposed = true;
        try {
            if (engineController) engineController.abort();
        } catch (e) {}
        try {
            if (schemeQueryRef && onSchemeChangeRef) {
                if (schemeQueryRef.removeEventListener) {
                    schemeQueryRef.removeEventListener('change', onSchemeChangeRef);
                } else if (schemeQueryRef.removeListener) {
                    schemeQueryRef.removeListener(onSchemeChangeRef);
                }
            }
        } catch (e) {}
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
