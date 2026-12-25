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
const RESTORE_LABEL_PATTERNS = [
    /\b(restore|unmaximize|un-maximize|minimize|exit\s*full\s*screen|shrink)\b/i,
    /(还原|還原|恢复|恢復|取消最大化|退出全屏|退出全螢幕|缩小|縮小|收起全屏)/,
    /(元に戻す|復元|最大化を解除|縮小)/,
    /(복원|원래대로|최대화\s*해제|축소)/,
    /\b(wiederherstellen|restaurer|restaurar|ripristina|восстановить)\b/i
];
const MAXIMIZE_ACTION_GUARD_RE = /^\s*(maximize|expand|full\s*screen|最大化|全屏|全螢幕)/i;
const RESTORE_ICON_CLASS_RE = /\b(lucide-minimize|lucide-shrink|minimize-2)\b/i;

let modalDismissListenersInstalled = false;
let auxPaneListenersInstalled = false;
let lastMaximizedPaneEl = null;

export function clearAuxPaneMaximizedMark() {
    if (lastMaximizedPaneEl) {
        try {
            removeAttrIfPresent(lastMaximizedPaneEl, 'data-ag-aux-maximized-pane');
        } catch (_e) {}
        lastMaximizedPaneEl = null;
    }
}

function setAuxPaneMaximizedMark(paneEl) {
    if (lastMaximizedPaneEl && lastMaximizedPaneEl !== paneEl) {
        try {
            removeAttrIfPresent(lastMaximizedPaneEl, 'data-ag-aux-maximized-pane');
        } catch (_e) {}
    }
    if (paneEl) {
        setAttrIfChanged(paneEl, 'data-ag-aux-maximized-pane', 'true');
        lastMaximizedPaneEl = paneEl;
    } else {
        lastMaximizedPaneEl = null;
    }
}

function findAncestor(node, stopAt, predicate) {
    let cur = node;
    while (cur && cur !== stopAt) {
        if (cur.nodeType === 1 && predicate(cur)) return cur;
        cur = cur.parentElement;
    }
    return null;
}

function countDescendants(root, predicate) {
    let count = 0;
    const stack = root?.children ? Array.from(root.children) : [];
    while (stack.length > 0) {
        const el = stack.pop();
        if (el?.nodeType !== 1) continue;
        if (predicate(el)) count++;
        if (count > 1) return count;
        if (el.children) {
            for (const child of el.children) stack.push(child);
        }
    }
    return count;
}

function isLegacySheetWrapper(el) {
    const cl = el?.classList;
    return Boolean(
        cl?.contains('relative') &&
            cl.contains('flex') &&
            cl.contains('w-full') &&
            cl.contains('h-full') &&
            cl.contains('outline-none')
    );
}

function findDirectLegacyWrapper(sheet) {
    if (!sheet?.children) return null;
    for (const child of sheet.children) {
        if (child.nodeType === 1 && isLegacySheetWrapper(child)) return child;
    }
    return null;
}

function findClosestSheet(node) {
    return findAncestor(node, null, (el) => el.classList?.contains('agy-sheet'));
}

function findFirstSvg(node) {
    const stack = node?.children ? Array.from(node.children) : [];
    while (stack.length > 0) {
        const el = stack.shift();
        if (el?.nodeType !== 1) continue;
        if (String(el.tagName || '').toLowerCase() === 'svg') return el;
        if (el.children) {
            for (let i = el.children.length - 1; i >= 0; i--) stack.unshift(el.children[i]);
        }
    }
    return null;
}

function resolveAuxPaneContainer(btn) {
    const sheet = findClosestSheet(btn);
    if (!sheet) return null;

    const byPaneId = findAncestor(btn, sheet, (el) => el.hasAttribute?.('data-pane-id'));
    if (byPaneId) {
        const parent = byPaneId.parentElement;
        if (parent && parent !== sheet && parent.hasAttribute?.('data-tiling-pane')) {
            if (countDescendants(parent, (el) => el.hasAttribute?.('data-pane-id')) === 1) return parent;
        }
        return byPaneId;
    }

    const byTiling = findAncestor(btn, sheet, (el) => el.hasAttribute?.('data-tiling-pane'));
    if (byTiling) return byTiling;

    const byAuxClass = findAncestor(btn, sheet, (el) => el.classList?.contains('ag-aux-pane'));
    if (byAuxClass) return byAuxClass;

    const legacyWrapper = findDirectLegacyWrapper(sheet);
    let cur = btn;
    let absCandidate = null;
    while (cur && cur !== sheet) {
        const parent = cur.parentElement;
        if (!parent) break;
        if (legacyWrapper && parent === legacyWrapper) {
            return cur;
        }
        if (parent === sheet && sheet.children.length > 1) {
            return cur;
        }
        if (!absCandidate && cur.nodeType === 1) {
            const cls = typeof cur.className === 'string' ? cur.className : '';
            let pos = '';
            try {
                pos = getComputedStyle(cur).position;
            } catch (_e) {}
            if (pos === 'absolute' || pos === 'fixed' || cls.includes('inset-0')) {
                absCandidate = cur;
            }
        }
        cur = parent;
    }

    return absCandidate;
}

function isMaximizeBtnRestoring(btn, paneEl) {
    if (!btn) return false;
    if (
        btn.getAttribute('aria-pressed') === 'true' ||
        btn.getAttribute('data-maximized') === 'true' ||
        btn.getAttribute('data-state') === 'maximized'
    ) {
        return true;
    }

    const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''}`.trim();
    if (label) {
        for (const re of RESTORE_LABEL_PATTERNS) {
            if (re.test(label)) return true;
        }
        if (MAXIMIZE_ACTION_GUARD_RE.test(label)) {
            return false;
        }
    }

    try {
        const svg = findFirstSvg(btn);
        if (svg) {
            const svgClass = typeof svg.className === 'string' ? svg.className : svg.getAttribute?.('class') || '';
            if (RESTORE_ICON_CLASS_RE.test(svgClass)) return true;
        }
    } catch (_e) {}

    if (paneEl) {
        const sheet = findClosestSheet(paneEl);
        if (sheet && sheet !== paneEl) {
            try {
                const sheetRect = sheet.getBoundingClientRect();
                const paneRect = paneEl.getBoundingClientRect();
                if (sheetRect.width > 100 && paneRect.width >= sheetRect.width * 0.92) {
                    const cls = typeof paneEl.className === 'string' ? paneEl.className : '';
                    let pos = '';
                    try {
                        pos = getComputedStyle(paneEl).position;
                    } catch (_e) {}
                    if (pos === 'absolute' || cls.includes('inset-0')) return true;
                    const parent = paneEl.parentElement;
                    if (parent) {
                        for (const sib of parent.children) {
                            if (sib === paneEl) continue;
                            const sibRect = sib.getBoundingClientRect();
                            if (sibRect.width > 20 && sibRect.left < paneRect.right - 4 && sibRect.right > paneRect.left + 4) {
                                return true;
                            }
                        }
                    }
                }
            } catch (_e) {}
        }
    }

    return false;
}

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
            clearAuxPaneMaximizedMark();
            removeAttrIfPresent(root, 'data-aux-pane-maximized');
            return;
        }
        const btns = btnsInput || document.querySelectorAll(TOGGLE_MAXIMIZE_SELECTOR);
        let maximizedPane = null;
        let maximized = false;
        for (const btn of btns) {
            const paneEl = resolveAuxPaneContainer(btn);
            if (isMaximizeBtnRestoring(btn, paneEl)) {
                maximized = true;
                maximizedPane = paneEl;
                break;
            }
        }
        if (maximized) {
            setAttrIfChanged(root, 'data-aux-pane-maximized', 'true');
            setAuxPaneMaximizedMark(maximizedPane);
        } else {
            clearAuxPaneMaximizedMark();
            removeAttrIfPresent(root, 'data-aux-pane-maximized');
        }
    } catch (_e) {}
}
