import {
    GLASS_INTENSITIES,
    isMacPlatform,
    listen,
    onDispose,
    PANE_TOOLBAR_SELECTOR,
    removeDomByIds,
    rt,
    uiText
} from './01-bootstrap-selectors.js';
import { checkThemeUpdateOnce, renderAutoHealAlertUI, renderUpdateBadgeUI, resolveTrustedReleaseUrl } from './02-update-badge.js';
import { activeThemeId, getTheme, isEffectiveDark, renderThemeIcon, THEMES, themeNameFor } from './03a-theme-prefs.js';
import { applyTheme, enforceTitleBarColor } from './04-theme-styles-and-titlebar.js';
import {
    applyNoDragStyle,
    ensureSelectorMounted,
    findActiveToolbar,
    focusDropdownItem,
    getDropdownMenuItems,
    resolveToolbarMountTarget,
    setDropdownOpenState,
    themePreviewSwatches,
    updateSelectorUI
} from './06-switcher-ui.js';

let themeMenuListenersInstalled = false;

export const scheduleFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);

export function mountThemeSelector(toolbarsInput, asFallback = false, activeToolbarInput = null) {
    const toolbars = asFallback ? [] : toolbarsInput || Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
    rt.lastToolbarNodes = toolbars;
    const toolbar = asFallback ? null : activeToolbarInput || findActiveToolbar(toolbars);
    const mountTarget = asFallback ? document.body : resolveToolbarMountTarget(toolbar);
    if (!document.body || (!asFallback && (!toolbar || !mountTarget))) return;

    const existing = document.getElementById('antigravity-theme-selector');
    if (existing) {
        const isExistingFallback = existing.getAttribute('data-ag-fallback-capsule') === 'true';
        if (
            (asFallback && isExistingFallback && existing.parentNode === document.body) ||
            (!asFallback && !isExistingFallback && mountTarget.contains(existing))
        ) {
            return;
        }
        existing.remove();
    }

    const currentId = activeThemeId();
    const currentTheme = getTheme(currentId);
    const tUi = uiText();

    const container = document.createElement('div');
    container.id = 'antigravity-theme-selector';
    if (asFallback) {
        const anchorPos = isMacPlatform() ? 'top:10px;right:14px;' : 'bottom:14px;right:14px;';
        container.setAttribute('data-ag-fallback-capsule', 'true');
        container.style.cssText = `position:fixed;${anchorPos}display:inline-flex;align-items:center;user-select:none;pointer-events:auto;z-index:2147483640;padding:2px;border-radius:8px;background:rgba(24,24,27,0.92);border:1px solid rgba(255,255,255,0.16);`;
    }
    applyNoDragStyle(container);

    const initialLabel = themeNameFor(currentTheme, isEffectiveDark());
    const btn = document.createElement('button');
    btn.id = 'antigravity-theme-btn';
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-controls', 'antigravity-theme-dropdown');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', tUi.switchThemeAria(initialLabel));
    btn.title = tUi.themeTitle(initialLabel);
    applyNoDragStyle(btn);

    btn.innerHTML = `<span id="antigravity-theme-icon">${renderThemeIcon(currentTheme.icon, 'btn')}</span><span id="antigravity-theme-update-dot" style="display:none"></span>`;

    let dropdown = document.getElementById('antigravity-theme-dropdown');
    if (!dropdown) {
        dropdown = document.createElement('div');
        dropdown.id = 'antigravity-theme-dropdown';
        document.body.appendChild(dropdown);
    }
    dropdown.setAttribute('role', 'menu');
    dropdown.setAttribute('aria-labelledby', 'antigravity-theme-btn');
    dropdown.style.display = 'none';
    dropdown.removeAttribute('data-browser-occluder');
    applyNoDragStyle(dropdown);
    dropdown.innerHTML = '';

    const effectiveDark = isEffectiveDark();
    THEMES.forEach((t) => {
        const isCurrent = t.id === currentId;
        const item = document.createElement('div');
        item.className = 'antigravity-theme-item';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
        item.setAttribute('tabindex', isCurrent ? '0' : '-1');
        item.dataset.themeId = t.id;
        applyNoDragStyle(item);
        const swatch = themePreviewSwatches(t, effectiveDark);
        item.innerHTML = `<span class="antigravity-theme-item-inner"><span class="antigravity-theme-item-icon">${renderThemeIcon(t.icon, `dd-${t.id}`)}</span><span class="antigravity-theme-item-text">${themeNameFor(t, effectiveDark)}</span><span class="antigravity-theme-item-swatch"><span class="ag-swatch-base" style="background:${swatch.base}"></span><span class="ag-swatch-accent" style="background:${swatch.accent}"></span></span></span>`;
        item.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            applyTheme(t.id);
            setDropdownOpenState(dropdown, false, btn);
        };
        dropdown.appendChild(item);
    });

    const prefsBar = document.createElement('div');
    prefsBar.id = 'antigravity-theme-prefs-bar';
    prefsBar.setAttribute('role', 'group');
    prefsBar.setAttribute('aria-label', tUi.prefsAria);
    applyNoDragStyle(prefsBar);

    const followBtn = document.createElement('button');
    followBtn.id = 'antigravity-theme-follow-system';
    followBtn.setAttribute('type', 'button');
    followBtn.setAttribute('aria-pressed', rt.followSystemColorScheme ? 'true' : 'false');
    applyNoDragStyle(followBtn);
    followBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.__antigravityThemeEngine?.setAppearance?.({ followSystemColorScheme: !rt.followSystemColorScheme });
    };

    const glassBtn = document.createElement('button');
    glassBtn.id = 'antigravity-theme-glass-mode';
    glassBtn.setAttribute('type', 'button');
    applyNoDragStyle(glassBtn);
    glassBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const curIdx = GLASS_INTENSITIES.indexOf(rt.glassIntensity);
        const nextGlass = GLASS_INTENSITIES[(curIdx + 1) % GLASS_INTENSITIES.length];
        window.__antigravityThemeEngine?.setAppearance?.({ glassIntensity: nextGlass });
    };

    prefsBar.appendChild(followBtn);
    prefsBar.appendChild(glassBtn);
    dropdown.appendChild(prefsBar);

    const modeHint = document.createElement('div');
    modeHint.id = 'antigravity-theme-mode-hint';
    modeHint.textContent = tUi.modeHint(effectiveDark, Boolean(rt.followSystemColorScheme));
    dropdown.appendChild(modeHint);

    const updateBanner = document.createElement('div');
    updateBanner.id = 'antigravity-theme-update-banner';
    updateBanner.setAttribute('role', 'menuitem');
    updateBanner.setAttribute('tabindex', '-1');
    updateBanner.style.display = 'none';
    applyNoDragStyle(updateBanner);
    function openUpdateBanner(restoreFocus) {
        const targetUrl = resolveTrustedReleaseUrl(updateBanner.dataset.releaseUrl);
        try {
            window.open(targetUrl, '_blank', 'noopener,noreferrer');
        } catch (_err) {}
        setDropdownOpenState(dropdown, false, btn, restoreFocus ? { restoreFocus: true } : undefined);
    }
    updateBanner.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        openUpdateBanner(false);
    };
    dropdown.appendChild(updateBanner);

    const ahBanner = document.createElement('div');
    ahBanner.id = 'antigravity-theme-autoheal-banner';
    ahBanner.setAttribute('role', 'menuitem');
    ahBanner.setAttribute('tabindex', '-1');
    ahBanner.setAttribute('aria-expanded', 'false');
    ahBanner.setAttribute('aria-controls', 'antigravity-theme-autoheal-detail');
    ahBanner.style.display = 'none';
    applyNoDragStyle(ahBanner);

    const ahDetail = document.createElement('div');
    ahDetail.id = 'antigravity-theme-autoheal-detail';
    ahDetail.style.display = 'none';
    applyNoDragStyle(ahDetail);

    function toggleAutoHealDetail() {
        const nextOpen = ahDetail.style.display !== 'block';
        ahDetail.style.display = nextOpen ? 'block' : 'none';
        ahBanner.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    }
    ahBanner.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleAutoHealDetail();
    };
    dropdown.appendChild(ahBanner);
    dropdown.appendChild(ahDetail);

    btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isOpen = dropdown.style.display === 'block';
        setDropdownOpenState(dropdown, !isOpen, btn, !isOpen ? { focusActive: true } : undefined);
    };

    btn.onkeydown = (e) => {
        if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setDropdownOpenState(dropdown, true, btn, { focusActive: true });
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            setDropdownOpenState(dropdown, true, btn, { focusActive: true, focusEdge: 'last' });
        }
    };

    dropdown.onkeydown = (e) => {
        const items = getDropdownMenuItems(dropdown);
        if (!items.length) return;
        const curIdx = items.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            focusDropdownItem(dropdown, curIdx >= 0 ? curIdx + 1 : 0);
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            focusDropdownItem(dropdown, curIdx >= 0 ? curIdx - 1 : items.length - 1);
        } else if (e.key === 'Home') {
            e.preventDefault();
            focusDropdownItem(dropdown, 0);
        } else if (e.key === 'End') {
            e.preventDefault();
            focusDropdownItem(dropdown, items.length - 1);
        } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            const focusedItem = items[Math.max(curIdx, 0)];
            if (focusedItem && focusedItem.id === 'antigravity-theme-update-banner') {
                openUpdateBanner(true);
                return;
            }
            if (focusedItem && focusedItem.id === 'antigravity-theme-autoheal-banner') {
                toggleAutoHealDetail();
                return;
            }
            if (focusedItem?.dataset.themeId) {
                applyTheme(focusedItem.dataset.themeId);
            }
            setDropdownOpenState(dropdown, false, btn, { restoreFocus: true });
        } else if (e.key === 'Tab') {
            setDropdownOpenState(dropdown, false, btn);
        }
    };

    if (!themeMenuListenersInstalled) {
        themeMenuListenersInstalled = true;
        listen(document, 'click', (e) => {
            const dd = document.getElementById('antigravity-theme-dropdown');
            const b = document.getElementById('antigravity-theme-btn');
            if (dd && b && !b.contains(e.target) && !dd.contains(e.target)) {
                setDropdownOpenState(dd, false, b);
            }
        });

        listen(document, 'keydown', (e) => {
            if (e.key === 'Escape') {
                const dd = document.getElementById('antigravity-theme-dropdown');
                if (dd && dd.style.display === 'block') {
                    setDropdownOpenState(dd, false, document.getElementById('antigravity-theme-btn'), { restoreFocus: true });
                }
            }
        });

        let resizeAnchorQueued = false;
        listen(window, 'resize', () => {
            const dd = document.getElementById('antigravity-theme-dropdown');
            if (dd) setDropdownOpenState(dd, false);
            if (!resizeAnchorQueued) {
                resizeAnchorQueued = true;
                scheduleFrame(() => {
                    resizeAnchorQueued = false;
                    if (!rt.disposed) ensureSelectorMounted(true);
                });
            }
        });
    }

    container.appendChild(btn);
    if (asFallback) {
        document.body.appendChild(container);
    } else {
        mountTarget.insertBefore(container, mountTarget.firstChild);
    }
    updateSelectorUI(currentId);
    renderUpdateBadgeUI();
    renderAutoHealAlertUI();
    checkThemeUpdateOnce();
    if (currentId !== 'stock') {
        enforceTitleBarColor(true);
    }
}

onDispose(() => {
    removeDomByIds(['antigravity-theme-selector', 'antigravity-theme-dropdown']);
});
