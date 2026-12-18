import { ARIA_PRIMITIVES, PANE_TOOLBAR_SELECTOR, rt, SELF_SELECTORS } from './01-bootstrap-selectors.js';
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
    const iconEl = document.getElementById('antigravity-theme-icon');
    const btn = document.getElementById('antigravity-theme-btn');
    const dropdown = document.getElementById('antigravity-theme-dropdown');
    const labelText = themeNameFor(theme, effectiveDark);
    const swatchRing = isDarkTheme ? 'rgba(255, 255, 255, 0.24)' : 'rgba(15, 23, 42, 0.16)';

    if (iconEl) iconEl.innerHTML = renderThemeIcon(theme.icon, 'btn');

    if (btn) {
        btn.dataset.themeMode = isDarkTheme ? 'dark' : 'light';
        btn.style.color = isDarkTheme ? '#F3F4F6' : '#374151';
        btn.title = `主题: ${labelText}`;
        btn.setAttribute('aria-label', `切换主题 (${labelText})`);
    }

    if (dropdown) {
        if (activeId !== 'stock') {
            const fallbackBg = isDarkTheme ? 'rgba(18, 24, 34, 1)' : 'rgba(248, 251, 255, 1)';
            const fallbackBorder = isDarkTheme ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.10)';
            const fallbackShadow = isDarkTheme
                ? '0 14px 36px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.38)'
                : '0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.08)';
            dropdown.style.background = `var(--ag-surface-popover, ${fallbackBg})`;
            dropdown.style.borderColor = `var(--ag-popover-border, ${fallbackBorder})`;
            dropdown.style.boxShadow = `var(--ag-shadow-popover, ${fallbackShadow})`;
        } else if (isDarkTheme) {
            dropdown.style.background = 'rgba(24, 24, 27, 1)';
            dropdown.style.borderColor = 'rgba(255, 255, 255, 0.12)';
            dropdown.style.boxShadow = '0 14px 36px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.38)';
        } else {
            dropdown.style.background = 'rgba(255, 255, 255, 1)';
            dropdown.style.borderColor = 'rgba(0, 0, 0, 0.08)';
            dropdown.style.boxShadow = '0 8px 24px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06)';
        }
    }

    document.querySelectorAll(SELF_SELECTORS.item).forEach((el) => {
        const tid = el.dataset.themeId;
        const isCurrent = tid === activeId;
        const t = getTheme(tid);
        el.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
        el.setAttribute('tabindex', isCurrent ? '0' : '-1');
        el.style.color = isDarkTheme ? '#F3F4F6' : '#1B2A4A';
        el.style.background = isCurrent ? (isDarkTheme ? 'rgba(66, 133, 244, 0.25)' : 'rgba(66, 133, 244, 0.12)') : 'transparent';
        el.style.fontWeight = isCurrent ? '600' : 'normal';
        const nameSpan = el.querySelector(SELF_SELECTORS.itemText);
        if (nameSpan && t) {
            nameSpan.textContent = themeNameFor(t, effectiveDark);
        }
        if (t) {
            const swatch = themePreviewSwatches(t, effectiveDark);
            const baseDot = el.querySelector(SELF_SELECTORS.swatchBase);
            const accentDot = el.querySelector(SELF_SELECTORS.swatchAccent);
            if (baseDot) {
                baseDot.style.background = swatch.base;
                baseDot.style.borderColor = swatchRing;
            }
            if (accentDot) {
                accentDot.style.background = swatch.accent;
                accentDot.style.borderColor = swatchRing;
            }
        }
    });

    const modeHint = document.getElementById('antigravity-theme-mode-hint');
    if (modeHint) {
        const schemeLabel = effectiveDark ? '深色外观' : '浅色外观';
        modeHint.textContent = rt.followSystemColorScheme ? `${schemeLabel} · 跟随系统` : `${schemeLabel} · 跟随宿主`;
        modeHint.style.borderTopColor = isDarkTheme ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
        modeHint.style.color = isDarkTheme ? 'rgba(243, 244, 246, 0.56)' : 'rgba(27, 42, 74, 0.54)';
    }

    const prefsBar = document.getElementById('antigravity-theme-prefs-bar');
    if (prefsBar) {
        prefsBar.style.borderTopColor = isDarkTheme ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
    }
    const followBtn = document.getElementById('antigravity-theme-follow-system');
    if (followBtn) {
        const followOn = Boolean(rt.followSystemColorScheme);
        followBtn.setAttribute('aria-pressed', followOn ? 'true' : 'false');
        followBtn.textContent = followOn ? '外观: 跟随系统' : '外观: 跟随宿主';
        followBtn.style.color = isDarkTheme ? '#F3F4F6' : '#1B2A4A';
        followBtn.style.background = followOn
            ? isDarkTheme
                ? 'rgba(66, 133, 244, 0.22)'
                : 'rgba(66, 133, 244, 0.12)'
            : isDarkTheme
              ? 'rgba(255, 255, 255, 0.06)'
              : 'rgba(15, 23, 42, 0.04)';
    }
    const glassBtn = document.getElementById('antigravity-theme-glass-mode');
    if (glassBtn) {
        const glassLabels = { default: '标准', subtle: '柔和', solid: '纯色' };
        const glassMode = glassLabels[rt.glassIntensity] ? rt.glassIntensity : 'default';
        glassBtn.textContent = `毛玻璃: ${glassLabels[glassMode]}`;
        glassBtn.style.color = isDarkTheme ? '#F3F4F6' : '#1B2A4A';
        glassBtn.style.background =
            glassMode !== 'default'
                ? isDarkTheme
                    ? 'rgba(66, 133, 244, 0.22)'
                    : 'rgba(66, 133, 244, 0.12)'
                : isDarkTheme
                  ? 'rgba(255, 255, 255, 0.06)'
                  : 'rgba(15, 23, 42, 0.04)';
    }
    renderAutoHealAlertUI(isDarkTheme);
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
