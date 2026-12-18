import { GLASS_INTENSITIES, listen, onDispose, PANE_TOOLBAR_SELECTOR, removeDomByIds, rt } from './01-bootstrap-selectors.js';
import { checkThemeUpdateOnce, renderAutoHealAlertUI, renderUpdateBadgeUI, resolveTrustedReleaseUrl } from './02-update-badge.js';
import { activeThemeId, getTheme, isEffectiveDark, renderThemeIcon, resolveSelectorDark, THEMES, themeNameFor } from './03a-theme-prefs.js';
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

function isMacPlatform() {
    try {
        const uaDataPlat = navigator?.userAgentData?.platform || '';
        const plat = navigator?.platform || '';
        const ua = navigator?.userAgent || '';
        return /\bmac/i.test(uaDataPlat) || /\bmac/i.test(plat) || /macintosh|mac os x/i.test(ua);
    } catch (_e) {
        return false;
    }
}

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

    const container = document.createElement('div');
    container.id = 'antigravity-theme-selector';
    if (asFallback) {
        const anchorPos = isMacPlatform() ? 'top:10px;right:14px;' : 'bottom:14px;right:14px;';
        container.setAttribute('data-ag-fallback-capsule', 'true');
        container.style.cssText = `position:fixed;${anchorPos}display:inline-flex;align-items:center;user-select:none;pointer-events:auto;z-index:2147483640;padding:2px;border-radius:8px;background:rgba(24,24,27,0.92);border:1px solid rgba(255,255,255,0.16);`;
    } else {
        container.style.cssText =
            'position:relative;display:inline-flex;align-items:center;margin-right:2px;flex:0 0 auto;user-select:none;pointer-events:auto;z-index:10000;';
    }
    applyNoDragStyle(container);

    const initialLabel = themeNameFor(currentTheme, isEffectiveDark());
    const btn = document.createElement('button');
    btn.id = 'antigravity-theme-btn';
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-controls', 'antigravity-theme-dropdown');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', `切换主题 (${initialLabel})`);
    btn.title = `主题: ${initialLabel}`;
    btn.style.cssText = `position:relative;display:inline-flex;align-items:center;justify-content:center;height:26px;width:26px;min-width:26px;max-width:26px;padding:0;color:#374151;background:transparent;border:1px solid transparent;border-radius:6px;box-shadow:none;cursor:pointer;transition:opacity 0.15s ease,filter 0.15s ease,background-color 0.15s ease;font-family:inherit;line-height:1;flex:0 0 auto;user-select:none;pointer-events:auto;`;
    applyNoDragStyle(btn);

    btn.innerHTML = `<span id="antigravity-theme-icon" style="display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex-shrink:0;line-height:1">${renderThemeIcon(currentTheme.icon, 'btn')}</span><span id="antigravity-theme-update-dot" style="display:none;position:absolute;top:3px;right:3px;width:6px;height:6px;border-radius:50%;background:#3B82F6;box-shadow:0 0 0 1.5px rgba(255,255,255,.85);pointer-events:none"></span>`;

    let dropdown = document.getElementById('antigravity-theme-dropdown');
    if (!dropdown) {
        dropdown = document.createElement('div');
        dropdown.id = 'antigravity-theme-dropdown';
        document.body.appendChild(dropdown);
    }
    dropdown.setAttribute('role', 'menu');
    dropdown.setAttribute('aria-labelledby', 'antigravity-theme-btn');

    dropdown.style.cssText = `display:none;position:fixed;background: rgba(255, 255, 255, 1);backdrop-filter:var(--ag-blur-2xl);-webkit-backdrop-filter:var(--ag-blur-2xl);border:1px solid rgba(0,0,0,.08);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12),0 2px 6px rgba(0,0,0,.06);padding:4px;box-sizing:border-box;max-height:360px;overflow-y:auto;scrollbar-width:thin;pointer-events:auto;z-index:9999999;`;
    dropdown.removeAttribute('data-browser-occluder');
    applyNoDragStyle(dropdown);
    dropdown.innerHTML = '';

    THEMES.forEach((t) => {
        const isCurrent = t.id === currentId;
        const item = document.createElement('div');
        item.className = 'antigravity-theme-item';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
        item.setAttribute('tabindex', isCurrent ? '0' : '-1');
        item.dataset.themeId = t.id;
        item.style.cssText = `display:flex;align-items:center;justify-content:flex-start;padding:6px 8px;border-radius:6px;font-size:12px;cursor:pointer;color:#1B2A4A;transition:background-color .12s ease,color .12s ease;margin-bottom:2px;font-weight:${isCurrent ? '600' : 'normal'};background:${isCurrent ? 'rgba(66,133,244,.12)' : 'transparent'};box-sizing:border-box;pointer-events:auto`;
        applyNoDragStyle(item);
        const effectiveDark = isEffectiveDark();
        const initialDark = resolveSelectorDark(currentId);
        const swatch = themePreviewSwatches(t, effectiveDark);
        const swatchRing = initialDark ? 'rgba(255,255,255,.24)' : 'rgba(15,23,42,.16)';
        item.innerHTML = `<span style="display:inline-flex;align-items:center;gap:7px;width:100%;min-width:0"><span style="display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;flex-shrink:0;line-height:1">${renderThemeIcon(t.icon, `dd-${t.id}`)}</span><span class="antigravity-theme-item-text" style="font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0">${themeNameFor(t, effectiveDark)}</span><span class="antigravity-theme-item-swatch" style="display:inline-flex;align-items:center;flex-shrink:0;margin-left:6px"><span class="ag-swatch-base" style="width:10px;height:10px;border-radius:50%;background:${swatch.base};border:1px solid ${swatchRing};box-sizing:border-box"></span><span class="ag-swatch-accent" style="width:10px;height:10px;border-radius:50%;background:${swatch.accent};border:1px solid ${swatchRing};margin-left:-3px;box-sizing:border-box"></span></span></span>`;

        item.onmouseenter = () => {
            if (item.dataset.themeId !== activeThemeId()) {
                const isDarkTheme = resolveSelectorDark(activeThemeId());
                item.style.background = isDarkTheme ? 'rgba(255, 255, 255, 0.08)' : 'rgba(66, 133, 244, 0.08)';
            }
        };
        item.onmouseleave = () => {
            const isNow = item.dataset.themeId === activeThemeId();
            const isDarkTheme = resolveSelectorDark(activeThemeId());
            item.style.background = isNow ? (isDarkTheme ? 'rgba(66, 133, 244, 0.25)' : 'rgba(66, 133, 244, 0.12)') : 'transparent';
        };
        item.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            applyTheme(t.id);
            setDropdownOpenState(dropdown, false, btn);
        };
        dropdown.appendChild(item);
    });

    const modeHintDark = resolveSelectorDark(currentId);
    const prefsBar = document.createElement('div');
    prefsBar.id = 'antigravity-theme-prefs-bar';
    prefsBar.setAttribute('role', 'group');
    prefsBar.setAttribute('aria-label', '外观偏好');
    prefsBar.style.cssText = `display:flex;gap:4px;margin-top:4px;padding:5px 2px 2px;border-top:1px solid ${modeHintDark ? 'rgba(255,255,255,.08)' : 'rgba(15,23,42,.08)'};box-sizing:border-box;pointer-events:auto`;
    applyNoDragStyle(prefsBar);

    const prefBtnCss = `flex:1;min-width:0;padding:4px 6px;border-radius:5px;border:none;font-size:10.5px;line-height:1.2;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;pointer-events:auto`;
    const followBtn = document.createElement('button');
    followBtn.id = 'antigravity-theme-follow-system';
    followBtn.setAttribute('type', 'button');
    followBtn.setAttribute('aria-pressed', rt.followSystemColorScheme ? 'true' : 'false');
    followBtn.style.cssText = prefBtnCss;
    applyNoDragStyle(followBtn);
    followBtn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.__antigravityThemeEngine?.setAppearance?.({ followSystemColorScheme: !rt.followSystemColorScheme });
    };

    const glassBtn = document.createElement('button');
    glassBtn.id = 'antigravity-theme-glass-mode';
    glassBtn.setAttribute('type', 'button');
    glassBtn.style.cssText = prefBtnCss;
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
    modeHint.style.cssText = `margin-top:3px;padding:3px 8px 2px;font-size:10.5px;line-height:1.3;color:${modeHintDark ? 'rgba(243,244,246,.56)' : 'rgba(27,42,74,.54)'};text-align:center;user-select:none;pointer-events:none`;
    modeHint.textContent = isEffectiveDark() ? '深色外观 · 跟随宿主' : '浅色外观 · 跟随宿主';
    dropdown.appendChild(modeHint);

    const updateBanner = document.createElement('div');
    updateBanner.id = 'antigravity-theme-update-banner';
    updateBanner.setAttribute('role', 'menuitem');
    updateBanner.setAttribute('tabindex', '-1');
    updateBanner.style.cssText = `display:none;align-items:center;justify-content:center;margin-top:4px;padding:5px 8px;border-radius:6px;font-size:11px;font-weight:600;line-height:1.25;color:${modeHintDark ? '#93C5FD' : '#1D4ED8'};background:${modeHintDark ? 'rgba(59,130,246,.16)' : 'rgba(59,130,246,.10)'};cursor:pointer;user-select:none;pointer-events:auto;transition:background-color .15s ease`;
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
    ahBanner.style.cssText = `display:none;align-items:center;justify-content:center;text-align:center;margin-top:4px;padding:5px 8px;border-radius:6px;font-size:11px;font-weight:600;line-height:1.25;color:${modeHintDark ? '#FCD34D' : '#B45309'};background:${modeHintDark ? 'rgba(245,158,11,.16)' : 'rgba(245,158,11,.12)'};cursor:pointer;user-select:none;pointer-events:auto;transition:background-color .15s ease`;
    applyNoDragStyle(ahBanner);

    const ahDetail = document.createElement('div');
    ahDetail.id = 'antigravity-theme-autoheal-detail';
    ahDetail.style.cssText = `display:none;margin-top:4px;padding:6px 8px;border-radius:6px;border:1px solid ${modeHintDark ? 'rgba(245,158,11,.28)' : 'rgba(217,119,6,.25)'};font-size:10.5px;line-height:1.4;color:${modeHintDark ? 'rgba(254,243,199,.92)' : '#78350F'};background:${modeHintDark ? 'rgba(245,158,11,.10)' : 'rgba(245,158,11,.08)'};word-break:break-word;user-select:text;pointer-events:auto`;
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
    renderAutoHealAlertUI(resolveSelectorDark(currentId));
    checkThemeUpdateOnce();
    if (currentId !== 'stock') {
        enforceTitleBarColor(true);
    }
}

onDispose(() => {
    removeDomByIds(['antigravity-theme-selector', 'antigravity-theme-dropdown']);
});
