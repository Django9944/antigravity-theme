import {
    ARIA_PRIMITIVES,
    computeHealthMode,
    HOST_SELECTORS,
    matchedIds,
    normalizeAppearancePrefs,
    REGISTRY_VERSION,
    rt
} from './01-bootstrap-selectors.js';
import { activeThemeId, normalizeThemeId, saveAppearancePrefs, THEMES } from './03a-theme-prefs.js';
import { applyTheme, ensureThemeAttributes } from './04-theme-styles-and-titlebar.js';
import { syncThemeState } from './05b-modal-chrome-sync.js';
import { updateSelectorUI } from './06-switcher-ui.js';

export function isInsideXterm(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return Boolean(el?.closest?.(ARIA_PRIMITIVES.xterm));
}

export function cloneHealth(h) {
    return h ? { ...h, staticMissing: h.staticMissing.slice(), ondemandMissing: h.ondemandMissing.slice() } : null;
}

export function probeHealth() {
    let entries = HOST_SELECTORS;
    try {
        const c = window.__AGT_TEST_HOST_SELECTORS__;
        if (Array.isArray(c) && c.length) entries = c;
    } catch (_e) {}
    let st = 0;
    let sm = 0;
    const staticMissing = [];
    const ondemandMissing = [];
    matchedIds.clear();
    for (const e of entries) {
        if (!e?.id || !e.selector) continue;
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
    } catch (_e) {}
    if (mode === 'fallback' && !rt.fallbackLogged) {
        rt.fallbackLogged = true;
        try {
            console.warn('event=engine.fallback reason=selector-ratio');
        } catch (_e) {}
    }
    return snap;
}

export function setTheme(id) {
    if (rt.disposed || typeof id !== 'string') return false;
    const norm = normalizeThemeId(id.trim());
    if (!THEMES.some((t) => t.id === norm)) return false;
    applyTheme(norm, true);
    return true;
}

export function getAppearance() {
    return {
        followSystemColorScheme: Boolean(rt.followSystemColorScheme),
        glassIntensity: rt.glassIntensity || 'default'
    };
}

export function setAppearance(patch) {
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

export function nodeMatchesOrContains(node, selector) {
    if (node?.nodeType !== 1) return false;
    try {
        if (node.matches?.(selector)) return true;
        if (node.childElementCount === 0) return false;
        return Boolean(node.querySelector?.(selector));
    } catch (_e) {
        return false;
    }
}

export function mutationTouchesSelector(record, selector) {
    for (const n of record.addedNodes) {
        if (nodeMatchesOrContains(n, selector)) return true;
    }
    for (const n of record.removedNodes) {
        if (nodeMatchesOrContains(n, selector)) return true;
    }
    return false;
}
