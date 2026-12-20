import { ARIA_PRIMITIVES, PANE_TOOLBAR_SELECTOR, rt, SELF_SELECTORS, uiText } from './01-bootstrap-selectors.js';
import { renderAutoHealAlertUI } from './02-update-badge.js';
import {
    activeThemeId,
    getTheme,
    isEffectiveDark,
    PRIMARY_TOKEN_IDX,
    renderThemeIcon,
    resolveSelectorDark,
    themeNameFor
} from './03a-theme-prefs.js';
import { mountThemeSelector } from './07-switcher-mount.js';

export function themePreviewSwatches(t, isDark) {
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

export function updateSelectorUI(activeId) {
    const theme = getTheme(activeId);
    const isDarkTheme = resolveSelectorDark(activeId);
    const effectiveDark = isEffectiveDark();
    const tUi = uiText();
    const iconEl = document.getElementById('antigravity-theme-icon');
    const btn = document.getElementById('antigravity-theme-btn');
    const dropdown = document.getElementById('antigravity-theme-dropdown');
    const labelText = themeNameFor(theme, effectiveDark);

    if (iconEl) iconEl.innerHTML = renderThemeIcon(theme.icon, 'btn');

    if (btn) {
        btn.dataset.themeMode = isDarkTheme ? 'dark' : 'light';
        btn.title = tUi.themeTitle(labelText);
        btn.setAttribute('aria-label', tUi.switchThemeAria(labelText));
    }

    if (dropdown) {
        dropdown.dataset.themeMode = isDarkTheme ? 'dark' : 'light';
        dropdown.dataset.themeStock = activeId === 'stock' ? 'true' : 'false';
    }

    document.querySelectorAll(SELF_SELECTORS.item).forEach((node) => {
        const el = /** @type {HTMLElement} */ (node);
        const tid = el.dataset.themeId;
        const isCurrent = tid === activeId;
        const t = getTheme(tid);
        el.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
        el.setAttribute('tabindex', isCurrent ? '0' : '-1');
        const nameSpan = el.querySelector(SELF_SELECTORS.itemText);
        if (nameSpan && t) {
            nameSpan.textContent = themeNameFor(t, effectiveDark);
        }
        if (t) {
            const swatch = themePreviewSwatches(t, effectiveDark);
            const baseDot = /** @type {HTMLElement | null} */ (el.querySelector(SELF_SELECTORS.swatchBase));
            const accentDot = /** @type {HTMLElement | null} */ (el.querySelector(SELF_SELECTORS.swatchAccent));
            if (baseDot) baseDot.style.background = swatch.base;
            if (accentDot) accentDot.style.background = swatch.accent;
        }
    });

    const modeHint = document.getElementById('antigravity-theme-mode-hint');
    if (modeHint) {
        modeHint.textContent = tUi.modeHint(effectiveDark, Boolean(rt.followSystemColorScheme));
    }

    const followBtn = document.getElementById('antigravity-theme-follow-system');
    if (followBtn) {
        const followOn = Boolean(rt.followSystemColorScheme);
        followBtn.setAttribute('aria-pressed', followOn ? 'true' : 'false');
        followBtn.textContent = tUi.followBtn(followOn);
    }
    const glassBtn = document.getElementById('antigravity-theme-glass-mode');
    if (glassBtn) {
        const glassMode = ['default', 'subtle', 'solid'].includes(rt.glassIntensity) ? rt.glassIntensity : 'default';
        glassBtn.dataset.glassActive = glassMode !== 'default' ? 'true' : 'false';
        glassBtn.textContent = tUi.glassBtn(glassMode);
    }
    renderAutoHealAlertUI();
}

function sameElementList(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

export function findActiveToolbar(toolbarsInput) {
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
        } catch (_e) {}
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

export function ensureSelectorMounted(forceLayoutCheck = false) {
    const toolbars = Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
    const existing = document.getElementById('antigravity-theme-selector');
    if (toolbars.length > 0) {
        const listChanged = !sameElementList(toolbars, rt.lastToolbarNodes);
        if (!forceLayoutCheck && !listChanged && existing?.isConnected && existing.getAttribute('data-ag-fallback-capsule') !== 'true') {
            const parentTb = existing.closest(PANE_TOOLBAR_SELECTOR);
            if (parentTb && !parentTb.closest(ARIA_PRIMITIVES.ariaHidden)) return;
        }
    }
    const activeTb = findActiveToolbar(toolbars);
    const needFallback = !activeTb && (rt.engineMode === 'fallback' || rt.engineMode === 'degraded');
    if (needFallback) {
        rt.lastToolbarNodes = [];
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
        rt.lastToolbarNodes = [];
        return;
    }
    rt.lastToolbarNodes = toolbars;
    mountThemeSelector(toolbars, false, activeTb);
}

export function resolveToolbarMountTarget(toolbar) {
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
    } catch (_e) {}
    return toolbar;
}

export function applyNoDragStyle(el) {
    if (!el?.style) return;
    try {
        el.style.setProperty('-webkit-app-region', 'no-drag', 'important');
        el.style.setProperty('app-region', 'no-drag', 'important');
    } catch (_e) {}
}

export function getDropdownMenuItems(dropdown) {
    if (!dropdown) return [];
    const items = Array.from(dropdown.querySelectorAll(SELF_SELECTORS.item));
    const banner = dropdown.querySelector(SELF_SELECTORS.updateBanner);
    if (banner && banner.style.display !== 'none') {
        items.push(banner);
    }
    const ahBanner = dropdown.querySelector(SELF_SELECTORS.autoHealBanner);
    if (ahBanner && ahBanner.style.display !== 'none') {
        items.push(ahBanner);
    }
    return items;
}

export function focusDropdownItem(dropdown, targetIndex) {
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

export function setDropdownOpenState(dropdown, open, btn, opts) {
    if (!dropdown) return;
    const targetBtn = btn || document.getElementById('antigravity-theme-btn');
    if (open) {
        if (targetBtn) {
            const rect = targetBtn.getBoundingClientRect();
            const ddWidth = Math.max(Math.round(rect.width), 168);
            const rightAnchor = rect.right || rect.left + rect.width;
            const maxLeft = Math.max(8, (window.innerWidth || 1200) - ddWidth - 8);
            const left = Math.max(8, Math.min(Math.round(rightAnchor - ddWidth), maxLeft));
            const viewportHeight = window.innerHeight || 800;
            const spaceBelow = viewportHeight - rect.bottom - 14;
            const spaceAbove = rect.top - 14;
            const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;
            if (openUpward) {
                dropdown.style.top = 'auto';
                dropdown.style.bottom = `${Math.max(8, Math.round(viewportHeight - rect.top + 6))}px`;
                dropdown.style.maxHeight = `${Math.min(360, Math.max(120, Math.round(spaceAbove)))}px`;
            } else {
                dropdown.style.top = `${Math.round(rect.bottom + 6)}px`;
                dropdown.style.bottom = 'auto';
                dropdown.style.maxHeight = `${Math.min(360, Math.max(120, Math.round(spaceBelow)))}px`;
            }
            dropdown.style.left = `${left}px`;
            dropdown.style.right = 'auto';
            dropdown.style.width = `${ddWidth}px`;
            dropdown.style.minWidth = 'unset';
            dropdown.style.boxSizing = 'border-box';
            targetBtn.setAttribute('aria-expanded', 'true');
        }
        dropdown.style.display = 'block';
        dropdown.setAttribute('data-browser-occluder', 'true');
        if (opts?.focusActive) {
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
        if (opts?.restoreFocus && targetBtn && typeof targetBtn.focus === 'function') {
            targetBtn.focus();
        }
    }
}
