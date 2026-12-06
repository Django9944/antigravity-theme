// Antigravity Theme — Compiled Runtime Engine
// Copyright (c) 2026 Django9944, licensed under the MIT License.
// 自动注入顶栏主题胶囊切换器 + 下拉菜单选择（深浅自适应交由 Antigravity 宿主原生控制）
(() => {
'use strict';
const THEME_PACK_VERSION = "v0.3.12";
const existingEngine = window.__antigravityThemeEngine;
if (existingEngine && existingEngine.version === THEME_PACK_VERSION) return;
if (existingEngine && typeof existingEngine.dispose === 'function') {
try {
existingEngine.dispose();
} catch (e) {}
} else if (!existingEngine && window.__antigravityThemeEngineLoaded) {
return;
}
window.__antigravityThemeEngineLoaded = true;
let disposed = false;
const engineController = typeof AbortController === 'function' ? new AbortController() : null;
const listenerSignal = engineController ? engineController.signal : undefined;
function listen(target, type, handler, capture) {
if (!target || typeof target.addEventListener !== 'function') return;
const opts = listenerSignal ? (capture ? { capture: true, signal: listenerSignal } : { signal: listenerSignal }) : Boolean(capture);
target.addEventListener(type, handler, opts);
}
const REGISTRY_VERSION = 2;
const _hs = (id, selector, kind, fragile) => Object.freeze({ id, selector, kind, fragile: !!fragile });
const HOST_SELECTORS = Object.freeze([
_hs('pane.toolbar', '[data-testid="pane-titlebar-toolbar"]', 'static'),
_hs('pane.maximize', '[data-testid="toggle-maximize-pane"]', 'static'),
_hs('media.modal', '[data-testid="media-modal"]', 'on-demand'),
_hs('mermaid.viewport', '[data-testid="mermaid-lightbox-viewport"]', 'on-demand'),
_hs(
'settings.dialog',
'.settings-modal-backdrop, [role="dialog"].settings-modal-container, [role="dialog"][aria-label="Settings"]',
'on-demand'
),
_hs('settings.wrap', 'div:has(> [role="dialog"][aria-label="Settings"])', 'on-demand'),
_hs('mermaid.backdrop', 'div[class*="animate-backdropFadeIn"]:has(~ * [data-testid="mermaid-lightbox-viewport"])', 'on-demand', 1)
]);
const HOST_MAP = Object.fromEntries(HOST_SELECTORS.map((e) => [e.id, e.selector]));
const SELF_SELECTORS = Object.freeze({
selector: '#antigravity-theme-selector',
btn: '#antigravity-theme-btn',
dropdown: '#antigravity-theme-dropdown',
item: '.antigravity-theme-item',
itemText: '.antigravity-theme-item-text',
swatchBase: '.ag-swatch-base',
swatchAccent: '.ag-swatch-accent',
updateBanner: '#antigravity-theme-update-banner'
});
const ARIA_PRIMITIVES = Object.freeze({
dialog: '[role="dialog"]',
button: 'button, [role="button"]',
ariaHidden: '[aria-hidden="true"]',
xterm: '.xterm'
});
const PANE_TOOLBAR_SELECTOR = HOST_MAP['pane.toolbar'];
const TOGGLE_MAXIMIZE_SELECTOR = HOST_MAP['pane.maximize'];
const MEDIA_MODAL_SELECTOR = HOST_MAP['media.modal'];
const MERMAID_VIEWPORT_SELECTOR = HOST_MAP['mermaid.viewport'];
const SETTINGS_DIALOG_SELECTOR = HOST_MAP['settings.dialog'];
const SETTINGS_WRAP_SELECTOR = HOST_MAP['settings.wrap'];
const MERMAID_BACKDROP_SELECTOR = HOST_MAP['mermaid.backdrop'];
let engineMode = 'full';
let healthSnap = null;
const matchedIds = new Set();
let fallbackLogged = false;
const isL2Enabled = (id) => engineMode !== 'fallback' && (engineMode === 'full' || !id || matchedIds.has(id));
const computeHealthMode = (m, t) => (!t || t <= 0 ? 'fallback' : m * 10 >= t * 7 ? 'full' : m * 10 >= t * 4 ? 'degraded' : 'fallback');
const THEME_PACK_REPO = "Django9944/antigravity-theme";
const DEFAULT_RELEASE_URL = `https://github.com/${THEME_PACK_REPO}/releases/latest`;
const UPDATE_CACHE_KEY = 'ag_custom_theme_update_cache_v1';
const UPDATE_DISABLE_KEY = 'ag_custom_theme_disable_update_check';
const UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
const UPDATE_FAIL_TTL_MS = 60 * 60 * 1000;
let latestUpdateInfo = null;
function isTrustedReleaseUrl(rawUrl) {
if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
try {
const parsed = new URL(rawUrl);
const prefix = `/${THEME_PACK_REPO}/releases`;
return (
parsed.protocol === 'https:' &&
parsed.hostname === 'github.com' &&
!parsed.username &&
!parsed.password &&
(parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`))
);
} catch (e) {
return false;
}
}
function resolveTrustedReleaseUrl(rawUrl) {
return isTrustedReleaseUrl(rawUrl) ? String(rawUrl) : DEFAULT_RELEASE_URL;
}
function parseThemeSemver(tag) {
const clean = String(tag || '')
.trim()
.replace(/^[vV]/, '')
.split('-')[0];
const parts = clean.split('.').map((n) => parseInt(n, 10));
if (!parts.length || parts.some((n) => Number.isNaN(n))) return null;
while (parts.length < 3) parts.push(0);
return parts.slice(0, 3);
}
function isRemoteNewer(remoteTag, localTag) {
const r = parseThemeSemver(remoteTag);
const l = parseThemeSemver(localTag);
if (!r || !l) return false;
for (let i = 0; i < 3; i++) {
if (r[i] > l[i]) return true;
if (r[i] < l[i]) return false;
}
return false;
}
function renderUpdateBadgeUI() {
const dot = document.getElementById('antigravity-theme-update-dot');
const banner = document.getElementById('antigravity-theme-update-banner');
const btn = document.getElementById('antigravity-theme-btn');
const hasUpdate = Boolean(latestUpdateInfo && latestUpdateInfo.hasUpdate && latestUpdateInfo.tag);
if (dot) {
dot.style.display = hasUpdate ? 'block' : 'none';
}
if (banner) {
if (hasUpdate) {
banner.style.display = 'flex';
banner.textContent = `发现新版本 ${latestUpdateInfo.tag} · 点击查看`;
banner.title = `当前 ${THEME_PACK_VERSION} -> 最新 ${latestUpdateInfo.tag}（可运行检查更新脚本一键升级）`;
banner.dataset.releaseUrl = resolveTrustedReleaseUrl(latestUpdateInfo.url);
} else {
banner.style.display = 'none';
}
}
if (btn && hasUpdate && !btn.title.includes(latestUpdateInfo.tag)) {
btn.title = `${btn.title} · 有新版本 ${latestUpdateInfo.tag}`;
}
}
function persistFailedUpdateCheck() {
const info = {
checkedAt: Date.now(),
localVersion: THEME_PACK_VERSION,
failed: true,
hasUpdate: false
};
latestUpdateInfo = info;
try {
localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(info));
} catch (e) {}
}
function checkThemeUpdateOnce() {
if (window.__antigravityThemeUpdateChecked) return;
window.__antigravityThemeUpdateChecked = true;
try {
if (localStorage.getItem(UPDATE_DISABLE_KEY) === '1') return;
const raw = localStorage.getItem(UPDATE_CACHE_KEY);
if (raw) {
const cached = JSON.parse(raw);
const ttl = cached && cached.failed ? UPDATE_FAIL_TTL_MS : UPDATE_CHECK_TTL_MS;
if (cached && cached.checkedAt && Date.now() - cached.checkedAt < ttl && cached.localVersion === THEME_PACK_VERSION) {
cached.url = resolveTrustedReleaseUrl(cached.url);
latestUpdateInfo = cached;
renderUpdateBadgeUI();
return;
}
}
} catch (e) {}
if (typeof fetch !== 'function') return;
fetch(`https://api.github.com/repos/${THEME_PACK_REPO}/releases/latest`, {
headers: { Accept: 'application/vnd.github+json' },
cache: 'no-store'
})
.then((res) => (res && res.ok ? res.json() : null))
.then((data) => {
if (!data || !data.tag_name) {
persistFailedUpdateCheck();
return;
}
const tag = String(data.tag_name);
const url = resolveTrustedReleaseUrl(data.html_url);
const info = {
checkedAt: Date.now(),
localVersion: THEME_PACK_VERSION,
tag,
url,
hasUpdate: isRemoteNewer(tag, THEME_PACK_VERSION)
};
latestUpdateInfo = info;
try {
localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(info));
} catch (e) {}
renderUpdateBadgeUI();
})
.catch(() => {
persistFailedUpdateCheck();
});
}
const BASE_CSS = "html{height:100% !important;min-height:0 !important;max-height:100% !important;overflow:hidden !important;background-color:var(--ag-base-bg) !important;background-image:var(--ag-mesh) !important;background-attachment:fixed !important;background-repeat:no-repeat !important;background-size:100% 100% !important;scrollbar-width:none !important}html::-webkit-scrollbar,body::-webkit-scrollbar{display:none !important;width:0 !important;height:0 !important}body{height:100% !important;min-height:0 !important;overflow:hidden !important;background:transparent !important;color:var(--ag-fg) !important}#root,#root > div,body > div:not([class*=\"fixed\"]):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not(dialog):not([data-base-ui-portal]):not([data-floating-ui-portal]):not([class*=\"animate-backdropFadeIn\"]):not([class*=\"animate-modalFadeIn\"]):not([data-testid=\"media-modal\"]):not(.settings-modal-backdrop),main,[class*=\"bg-background\"]:not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not(dialog):not([data-dialog-popup]):not([data-alert-dialog-popup]):not([data-radix-dialog-content]):not([data-radix-alert-dialog-content]):not([class*=\"animate-modalFadeIn\"]):not([class*=\"fixed\"][class*=\"inset-0\"] *):not([data-testid=\"browser-omnibox-pill\"]),[class*=\"bg-content\"]:not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not(dialog):not([data-dialog-popup]):not([data-alert-dialog-popup]):not([data-radix-dialog-content]):not([data-radix-alert-dialog-content]):not([class*=\"animate-modalFadeIn\"]):not([class*=\"fixed\"][class*=\"inset-0\"] *),div[class*=\"h-screen\"],div[class*=\"w-screen\"],div[class*=\"z-0\"][class*=\"flex-1\"],div[class*=\"min-h-0\"][class*=\"h-full\"],.agy-shell,.agy-sheet,.agy-sheet[data-sheet-inset],.agy-inset-shell,.agy-sheet [class*=\"bg-[var(--shell-canvas)]\"]:not([data-has-browser-hole=\"true\"]){background-color:transparent !important;background-image:none !important}.bg-sidebar{background-color:var(--ag-base-bg) !important;background-image:var(--sidebar-unified-bg) !important;background-position:0 0 !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important}.bg-sidebar div[class*=\"overflow-y-auto\"],.bg-sidebar div[class*=\"overscroll-none\"],div[class*=\"bg-sidebar\"] div[class*=\"overflow-y-auto\"]{overflow-x:hidden !important}div[class*=\"flex-col\"][class*=\"bg-sidebar\"]{border-right:1px solid rgba(255,255,255,0.32) !important}div[class*=\"flex-col\"][class*=\"bg-sidebar\"] .bg-sidebar:not([style*=\"position: sticky\"]):not([style*=\"position:sticky\"]):not([data-index=\"0\"]),.bg-sidebar div[data-sidebar-section-drop-id]:not([style*=\"position: sticky\"]):not([style*=\"position:sticky\"]):not([data-index=\"0\"]),.bg-sidebar div:has(> [data-testid=\"section-header\"]):not([style*=\"position: sticky\"]):not([style*=\"position:sticky\"]):not([data-index=\"0\"]){background:transparent !important;background-color:transparent !important;background-image:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border:none !important;box-shadow:none !important}.bg-sidebar .bg-card,.bg-sidebar .bg-sidebar-secondary,.bg-sidebar .bg-secondary,.bg-sidebar .bg-muted,.bg-sidebar [class*=\"bg-card\"],.bg-sidebar [class*=\"bg-secondary\"]:not([class*=\"bg-sidebar-secondary\"]),.bg-sidebar [class*=\"bg-muted\"]{background-color:transparent !important;background-image:none !important;box-shadow:none !important;border-color:transparent !important}.bg-sidebar button,.bg-sidebar a,.bg-sidebar [role=\"button\"]{background-color:transparent !important;background-image:none !important;box-shadow:none !important;border-color:transparent !important}[class*=\"group/section-header\"],[class*=\"group/section-header\"] button,[class*=\"group/section-header\"] span{background:transparent !important;box-shadow:none !important;border:none !important}.bg-sidebar div[style*=\"position: sticky\"],.bg-sidebar div[style*=\"position:sticky\"],.bg-sidebar div[data-index=\"0\"]{width:100% !important;margin:0 !important;box-sizing:border-box !important;background-color:var(--ag-base-bg) !important;background-image:var(--sidebar-unified-bg) !important;background-position:0 0 !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border:none !important;box-shadow:none !important;z-index:30 !important}.bg-sidebar div[style*=\"position: sticky\"]::before,.bg-sidebar div[style*=\"position:sticky\"]::before,.bg-sidebar div[data-index=\"0\"]::before,.bg-sidebar div[data-sidebar-section-drop-id=\"main-section-header\"]::before,.bg-sidebar div:has(> [data-testid=\"section-header\"][data-title=\"Projects\"])::before{display:none !important;content:none !important}.bg-sidebar [class*=\"bg-border\"],.bg-sidebar hr,div[class*=\"bg-border\"]{background-color:rgba(255,255,255,0.22) !important}.bg-sidebar a[href=\"/\"]{background:rgba(255,255,255,0.42) !important;border:1px solid rgba(255,255,255,0.72) !important;border-radius:8px !important;box-shadow:0 1px 4px rgba(0,0,0,0.06) !important;color:var(--ag-fg) !important;font-weight:600 !important}.bg-sidebar button:not([data-testid=\"title-menu-bar-option\"]):hover,.bg-sidebar a:not([href=\"/\"]):hover,.bg-sidebar [role=\"button\"]:not([data-testid=\"title-menu-bar-option\"]):hover{background-color:rgba(255,255,255,0.30) !important;border-radius:8px !important}.bg-sidebar,.bg-sidebar *{color:var(--ag-fg) !important}.bg-sidebar svg{color:var(--ag-fg-secondary) !important}.bg-sidebar [class*=\"text-muted\"],.bg-sidebar [class*=\"text-sidebar-muted\"]{color:var(--ag-fg-muted) !important}@layer theme{[data-testid^=\"conversation-row-\"]:hover,[data-testid^=\"conversation-row-\"]:focus-within,.agy-sidebar-row:hover,.agy-sidebar-row:focus-within{--row-bg:rgba(255,255,255,0.55) !important}[data-testid^=\"conversation-row-\"][data-selected=\"true\"],.agy-sidebar-row[data-selected=\"true\"]{--row-bg:rgba(255,255,255,0.66) !important}}[data-testid^=\"conversation-row-\"]:hover,[data-testid^=\"conversation-row-\"]:focus-within,.agy-sidebar-row:hover,.agy-sidebar-row:focus-within{background-color:rgba(255,255,255,0.55) !important;border-radius:8px !important}[data-testid^=\"conversation-row-\"][data-selected=\"true\"],.agy-sidebar-row[data-selected=\"true\"]{background-color:rgba(255,255,255,0.66) !important;border-radius:8px !important;box-shadow:none !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"])::before{background:none !important;background-image:none !important;box-shadow:none !important}[data-testid^=\"conversation-row-\"]:hover div[class*=\"flex-col\"][class*=\"min-w-0\"]:not(:has(input)),[data-testid^=\"conversation-row-\"]:focus-within div[class*=\"flex-col\"][class*=\"min-w-0\"]:not(:has(input)){-webkit-mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 52px),transparent calc(100% - 34px)) !important;mask-image:linear-gradient(to right,#000 0%,#000 calc(100% - 52px),transparent calc(100% - 34px)) !important}[data-testid^=\"conversation-row-\"]:hover span{color:var(--ag-fg) !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) button{background-color:transparent !important;border-radius:9999px !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) button:hover{background-color:rgba(10,10,12,0.06) !important;box-shadow:none !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) svg{color:var(--secondary-foreground) !important;opacity:0.85 !important;transition:opacity 0.15s ease,color 0.15s ease !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) button:hover svg{color:var(--foreground) !important;opacity:1 !important}[data-testid=\"title-menu-bar\"]{position:relative !important;background:transparent !important;background-color:transparent !important;background-image:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border:none !important;border-bottom:1px solid rgba(255,255,255,0.30) !important;box-shadow:none !important}div[class*=\"absolute\"][class*=\"left-0\"][class*=\"top-0\"]{padding:0 !important}div[class*=\"absolute\"][class*=\"left-0\"][class*=\"top-0\"] button{background-color:transparent !important;border:none !important;border-radius:6px !important;box-shadow:none !important;color:var(--ag-fg-secondary) !important}div[class*=\"absolute\"][class*=\"left-0\"][class*=\"top-0\"] button:hover,div[class*=\"absolute\"][class*=\"right-0\"][class*=\"top-0\"] button:hover{background-color:rgba(255,255,255,0.55) !important;border-radius:6px !important}[data-testid=\"title-menu-bar\"] [data-testid=\"title-menu-bar-item\"]{background:transparent !important;border:none !important;box-shadow:none !important;color:var(--ag-fg-secondary) !important;border-radius:6px !important}[data-testid=\"title-menu-bar\"] [data-testid=\"title-menu-bar-item\"]:hover{background:rgba(255,255,255,0.55) !important}[data-testid=\"pane-titlebar-toolbar\"] button:is([data-testid^=\"open-editor-\"],[data-testid=\"install-editor\"],[data-testid=\"editor-loading\"]){display:inline-flex !important;align-items:center !important;justify-content:center !important;height:24px !important;width:auto !important;min-width:unset !important;max-width:none !important;padding:0 8px !important;white-space:nowrap !important;font-size:12px !important;font-weight:500 !important;font-family:inherit !important;color:var(--foreground) !important;background:rgba(255,255,255,0.72) !important;backdrop-filter:var(--ag-blur-sm) !important;-webkit-backdrop-filter:var(--ag-blur-sm) !important;border:1px solid rgba(255,255,255,0.92) !important;border-radius:6px !important;box-shadow:0 1px 3px rgba(0,0,0,0.04) !important;flex:0 0 auto !important;gap:5px !important;line-height:1 !important;transition:background-color 0.15s ease,border-color 0.15s ease,color 0.15s ease,box-shadow 0.15s ease,transform 0.15s ease !important}[data-testid=\"pane-titlebar-toolbar\"] button:is([data-testid^=\"open-editor-\"],[data-testid=\"install-editor\"],[data-testid=\"editor-loading\"]) span{white-space:nowrap !important;line-height:1 !important}[data-testid=\"pane-titlebar-toolbar\"] button:is([data-testid^=\"open-editor-\"],[data-testid=\"install-editor\"],[data-testid=\"editor-loading\"]):hover{background:rgba(255,255,255,0.92) !important;box-shadow:0 2px 6px rgba(0,0,0,0.08) !important}div[class*=\"bg-card-border\"]:has([contenteditable=\"true\"]),div[class*=\"bg-card-border\"]:has(textarea),.surface-composer:has([contenteditable=\"true\"]),.surface-composer:has(textarea){background:rgba(255,255,255,0.78) !important;backdrop-filter:var(--ag-blur-lg-sat) !important;-webkit-backdrop-filter:var(--ag-blur-lg-sat) !important;border:1px solid rgba(255,255,255,0.85) !important;border-radius:16px !important;box-shadow:0 8px 28px rgba(0,0,0,0.08),inset 0 1px 0 rgba(255,255,255,0.95) !important}div[class*=\"bg-card-border\"]:has([contenteditable=\"true\"]) > div[class*=\"bg-card\"]:not([data-mention-menu]):not([role=\"listbox\"]),div[class*=\"bg-card-border\"]:has(textarea) > div[class*=\"bg-card\"]:not([data-mention-menu]):not([role=\"listbox\"]),.surface-composer > .surface-composer-card:not([data-mention-menu]):not([role=\"listbox\"]){background:transparent !important;box-shadow:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important}div[data-mention-menu],div[class*=\"bg-card-border\"] div[data-mention-menu],div[role=\"listbox\"][data-mention-menu],div[aria-label=\"Mentions\"],div[aria-label=\"Typeahead menu\"],div:has(> [id*=\"typeahead-item\"]){background-color:var(--ag-surface-popover) !important;background:var(--ag-surface-popover) !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--ag-fg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:16px !important;box-shadow:var(--ag-shadow-popover) !important;z-index:99999 !important}div[data-mention-menu] [role=\"option\"]{color:var(--ag-fg) !important}div[data-mention-menu] [role=\"option\"][aria-selected=\"true\"],div[data-mention-menu] [role=\"option\"]:hover,div[data-mention-menu] [role=\"option\"] > div:hover,div[data-mention-menu] [role=\"option\"] > div[class*=\"bg-secondary\"]{background-color:rgba(var(--ag-accent-rgb),0.15) !important;border-radius:8px !important}div[data-mention-menu] [role=\"option\"] svg{color:var(--ag-fg-secondary) !important}div[data-mention-menu] [class*=\"opacity-50\"],div[data-mention-menu] [class*=\"text-muted\"]{color:var(--ag-fg-muted) !important}[contenteditable=\"true\"] ~ p,div[class*=\"bg-card-border\"] p[class*=\"absolute\"]{color:var(--ag-fg-placeholder) !important;opacity:1 !important}textarea,[contenteditable=\"true\"]{color:var(--ag-fg) !important}div[class*=\"sticky\"][class*=\"top-0\"]:has(> div[class*=\"md-sticky-message-bleed\"]){background-color:transparent !important;background-image:var(--ag-mesh) !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border-radius:0 !important}div[class*=\"md-sticky-message-bleed\"]::after{background:none !important;background-color:transparent !important}[data-testid=\"user-input-step\"] div[class*=\"bg-card-border\"]{background:var(--ag-surface-user-bubble) !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border-radius:14px !important;box-shadow:0 3px 14px rgba(0,0,0,0.06),inset 0 0 0 1px rgba(var(--ag-accent-rgb),0.16) !important}[data-testid=\"user-input-step\"] div[class*=\"bg-card-border\"] > div[class*=\"bg-card\"]{background:var(--ag-surface-user-bubble) !important;box-shadow:none !important}[data-testid=\"user-input-step\"],[data-testid=\"user-input-step\"] *{color:var(--ag-fg) !important}[data-testid=\"user-input-step\"]{filter:none !important}[data-testid=\"user-input-step\"] [class*=\"user-input-buttons-container\"]{background:var(--ag-surface-user-bubble) !important;background-color:var(--ag-surface-user-bubble) !important;background-image:none !important;border:none !important;box-shadow:0 0 20px 10px var(--ag-surface-user-bubble) !important;padding:4px !important;border-radius:9999px !important;z-index:2 !important}[data-testid=\"user-input-step\"] [class*=\"user-input-buttons-container\"] button{background:transparent !important;background-color:transparent !important;border:none !important;box-shadow:none !important}[data-base-ui-portal] [data-base-ui-focusable]:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-base-ui-portal] [class*=\"bg-card\"]:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-base-ui-portal] div[role=\"presentation\"]:not(.settings-modal-container,.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-base-ui-inert],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"]) > div:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],:has(> :is([role=\"menu\"],[role=\"listbox\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],.settings-modal-container,[data-menu-popup],[data-select-popup],[data-popover-popup],[data-combobox-popup],[data-tooltip-popup],[data-dialog-popup],[data-alert-dialog-popup],[data-popup])),[data-testid=\"media-modal-zoom-controls\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-base-ui-portal] > div:not(.settings-modal-container,.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-base-ui-inert],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"]) > div:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],:has(> :is([role=\"menu\"],[role=\"listbox\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],.settings-modal-container,[data-menu-popup],[data-select-popup],[data-popover-popup],[data-combobox-popup],[data-tooltip-popup],[data-dialog-popup],[data-alert-dialog-popup],[data-popup])),[data-testid=\"media-modal-zoom-controls\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),:is(div[class*=\"animate-slideIn\"][class*=\"bg-card\"],div[class*=\"w-72\"][class*=\"bg-card\"],[role=\"tooltip\"]:not([data-closed]),.compact-tooltip,[data-radix-tooltip-content],[data-radix-hover-card-content],[data-radix-popover-content],[data-radix-popper-content-wrapper] [data-radix-hover-card-content],[data-radix-popper-content-wrapper] [data-radix-popover-content],[data-radix-popper-content-wrapper] [data-side],[data-sonner-toast],[data-radix-toast-root],div[class*=\"bubble-menu\"],div[class*=\"floating-menu\"],div[class*=\"floating-toolbar\"],div[class*=\"selection-toolbar\"],div.selection-quote-popup > div,div[class*=\"selection-popup\"] > div,div:has(> [data-testid=\"selection-quote-button\"]),div[role=\"toolbar\"]:not([data-testid=\"user-input-step\"] *,[data-testid=\"media-modal-zoom-controls\"]),div[class*=\"rounded\"]:has(> button[data-tooltip-id*=\"quote\"]),div[class*=\"rounded\"]:has(> button[data-tooltip-id*=\"explain\"]),div:has(> [data-testid=\"conversation-preview\"])):not([data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-floating-ui-portal] > div:not(.settings-modal-container,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],:has(> :is([role=\"menu\"],[role=\"listbox\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],.settings-modal-container,[data-menu-popup],[data-select-popup],[data-popover-popup],[data-combobox-popup],[data-tooltip-popup],[data-dialog-popup],[data-alert-dialog-popup],[data-popup])),[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *){background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--ag-fg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:8px !important;box-shadow:var(--ag-shadow-tooltip) !important;z-index:99999 !important}div.selection-popup,div.selection-quote-popup,div[class*=\"selection-popup\"],div[class*=\"selection-quote-popup\"]{background:transparent !important;background-color:transparent !important;border:none !important;box-shadow:none !important;overflow:visible !important;z-index:99999 !important}button[data-testid=\"selection-quote-button\"],div[class*=\"selection-popup\"] button{background-color:transparent !important;color:var(--ag-fg) !important;border-radius:6px !important}button[data-testid=\"selection-quote-button\"] span,div[class*=\"selection-popup\"] button span{color:var(--ag-fg) !important}button[data-testid=\"selection-quote-button\"] span.opacity-50,button[data-testid=\"selection-quote-button\"] span:last-child:not(:first-child),div[class*=\"selection-popup\"] button span.opacity-50{color:var(--ag-fg-muted) !important;opacity:0.85 !important}button[data-testid=\"selection-quote-button\"]:hover,div[class*=\"selection-popup\"] button:hover{background-color:rgba(var(--ag-accent-rgb),0.16) !important}[role=\"tooltip\"] *,.compact-tooltip *{color:var(--ag-fg) !important;background-color:transparent !important}div[class*=\"bubble-menu\"] [class*=\"bg-border\"],div[class*=\"floating-\"] [class*=\"bg-border\"],div[class*=\"selection-popup\"] [class*=\"bg-border\"],div[role=\"toolbar\"]:not([data-testid=\"user-input-step\"] *):not([data-testid=\"media-modal-zoom-controls\"]) [class*=\"bg-border\"],[data-base-ui-portal] [class*=\"bg-border\"],[data-radix-hover-card-content] [class*=\"bg-border\"]{background-color:rgba(var(--ag-accent-rgb),0.22) !important}[data-base-ui-portal] [data-base-ui-focusable] svg,[data-base-ui-portal] [class*=\"bg-card\"] svg,[data-radix-hover-card-content] svg,[data-radix-popover-content] svg,div[class*=\"bubble-menu\"] svg,div[class*=\"floating-\"] svg,div[class*=\"selection-popup\"] svg,div[role=\"toolbar\"]:not([data-testid=\"user-input-step\"] *):not([data-testid=\"media-modal-zoom-controls\"]) svg{color:var(--ag-fg-secondary) !important}div[class*=\"bubble-menu\"] button:hover,div[class*=\"floating-\"] button:hover,div[role=\"toolbar\"]:not([data-testid=\"user-input-step\"] *):not([data-testid=\"media-modal-zoom-controls\"]) button:hover,div[class*=\"rounded\"]:has(> button[data-tooltip-id*=\"quote\"]) button:hover{background-color:rgba(var(--ag-accent-rgb),0.15) !important;border-radius:6px !important}[data-base-ui-portal] [data-base-ui-focusable] [class*=\"text-muted\"],[data-base-ui-portal] [class*=\"bg-card\"] [class*=\"text-muted\"],[data-base-ui-portal] div[role=\"presentation\"] [class*=\"text-muted\"],[data-radix-hover-card-content] [class*=\"text-muted\"],[data-radix-popper-content-wrapper] [data-side] [class*=\"text-muted\"],[data-radix-hover-card-content] span:has(+ span){color:var(--ag-fg-muted) !important}[data-testid=\"context-usage-panel\"]{--context-track:rgba(0,0,0,0.08);--muted:rgba(0,0,0,0.08) !important;--color-muted:rgba(0,0,0,0.08) !important}[data-testid=\"context-usage-panel\"] [class~=\"bg-muted\"],[data-testid=\"context-usage-panel\"] .bg-muted{background-color:var(--context-track) !important;border-radius:999px !important}[data-testid=\"context-usage-panel\"] [class~=\"bg-muted\"] > div,[data-testid=\"context-usage-panel\"] .bg-muted > div{border-radius:999px !important}:is([role=\"menu\"],[role=\"listbox\"],div[role=\"menu\"],[data-base-ui-portal] [role=\"menu\"],[data-base-ui-portal] [role=\"menu\"] [role=\"menu\"],[cmdk-root],[cmdk-list],[data-radix-menu-content],[data-radix-dropdown-menu-content],[data-radix-context-menu-content],[data-radix-select-content]):not([data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),:is([data-popover-popup],[data-menu-popup],[data-select-popup],[data-combobox-popup],[data-popup],[popover]:popover-open,[class*=\"bg-popover\"],[data-radix-popper-content-wrapper] > div):not([data-closed],.settings-modal-container,.settings-modal-backdrop,[data-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *){background-color:var(--ag-surface-popover) !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--ag-fg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:12px !important;box-shadow:var(--ag-shadow-popover) !important}:is([role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],dialog[open],[data-dialog-popup],[data-alert-dialog-popup],[data-radix-dialog-content],[data-radix-alert-dialog-content],div[class*=\"animate-modalFadeIn\"]:not(:has([data-testid=\"mermaid-lightbox-viewport\"]))):not([class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[data-closed],.settings-modal-container,[aria-label=\"Settings\"],[data-testid^=\"overview-panel-host-\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),:is([class*=\"fixed\"][class*=\"inset-0\"]):is([class*=\"z-50\"],[class*=\"z-40\"],[class*=\"z-[\"],[class*=\"items-center\"],[class*=\"bg-black\"],[class*=\"animate-backdropFadeIn\"],[class*=\"animate-modalFadeIn\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"]):not(#root):not(#root > div):not(.agy-shell):not(.agy-sheet):not(.agy-inset-shell):not([data-testid=\"media-modal\"]):not([data-testid=\"media-modal\"] *):not(.settings-modal-backdrop):not(:has(.settings-modal-container)):not(:has([aria-label=\"Settings\"])):not(:has([data-testid=\"mermaid-lightbox-viewport\"])) > div:is([class*=\"rounded-\"],[class*=\"bg-card\"],[class*=\"bg-background\"],[class*=\"bg-popover\"],[class*=\"shadow-\"],[class*=\"border\"]):not([class*=\"inset-0\"]):not([class*=\"pointer-events-none\"]):not([data-testid=\"media-modal\"]):not(.settings-modal-container){background-color:var(--ag-surface-modal) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--ag-fg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:12px !important;box-shadow:var(--ag-shadow-popover) !important}:is([role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],dialog[open],[data-dialog-popup],[data-alert-dialog-popup],[data-radix-dialog-content],[data-radix-alert-dialog-content]):not(.settings-modal-container):not([aria-label=\"Settings\"]):not([data-testid^=\"overview-panel-host-\"]):not([data-testid=\"media-modal\"]) button:not([class*=\"bg-primary\"]):not([class*=\"bg-destructive\"]):not([class*=\"bg-red-\"]):not([class*=\"bg-blue-\"]):not(:disabled):is(:hover,:focus-visible){background-color:rgba(15,23,42,0.08) !important}[role=\"menuitem\"],[role=\"option\"]{color:var(--ag-fg) !important}[role=\"menuitem\"]:hover,[role=\"option\"]:hover,[role=\"option\"][aria-selected=\"true\"],[cmdk-item][data-selected=\"true\"],[cmdk-item]:hover,[data-highlighted]{background-color:rgba(var(--ag-accent-rgb),0.15) !important;border-radius:6px !important}[data-testid=\"title-menu-bar\"] [class*=\"border-menu-border\"],[data-testid=\"title-menu-bar\"] div[class*=\"bg-sidebar\"],[data-testid=\"title-menu-bar\"] [role=\"menu\"]{background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;border:1px solid var(--ag-popover-border) !important;border-radius:10px !important;box-shadow:var(--ag-shadow-popover) !important}[data-testid=\"title-menu-bar-option\"]{color:var(--ag-fg) !important}[data-testid=\"title-menu-bar\"] button[data-testid=\"title-menu-bar-option\"]:hover,[data-testid=\"title-menu-bar\"] button[data-testid=\"title-menu-bar-option\"]:focus-visible,div[class*=\"bg-sidebar\"] button[data-testid=\"title-menu-bar-option\"]:hover,div[class*=\"bg-sidebar\"] button[data-testid=\"title-menu-bar-option\"]:focus-visible,[data-testid=\"title-menu-bar\"] [data-testid=\"title-menu-bar-option\"]:hover,[data-testid=\"title-menu-bar-option\"]:hover{background-color:rgba(var(--ag-accent-rgb),0.16) !important;border-radius:6px !important}[data-testid^=\"overview-panel-host-\"]{background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--ag-fg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:12px !important;box-shadow:var(--ag-shadow-popover) !important;contain:layout style paint;will-change:transform,opacity}[data-testid^=\"overview-panel-host-\"]:is([data-starting-style],[data-ending-style]){background-color:var(--ag-surface-popover-opaque) !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;pointer-events:none !important}[data-testid^=\"overview-panel-host-\"],[data-testid=\"overview-panel\"],[data-testid=\"aux-pane-new-tab-view\"],[data-testid=\"side-panel-new-tab-view\"],[data-testid^=\"aux-pane-new-tab-\"],[data-testid^=\"side-panel-new-tab-\"]{--overview-item-hover:rgba(var(--ag-accent-rgb),0.15);--muted:var(--overview-item-hover) !important;--secondary:var(--overview-item-hover) !important;--color-muted:var(--overview-item-hover) !important;--color-secondary:var(--overview-item-hover) !important}[data-testid^=\"overview-panel-row-\"]:hover,[data-testid^=\"overview-panel-row-\"]:focus-visible,[data-testid^=\"overview-panel-row-\"][data-state=\"active\"],[data-testid^=\"overview-panel-row-\"][data-state=\"open\"],[data-testid^=\"overview-panel-row-\"][aria-selected=\"true\"],[data-testid^=\"overview-panel-row-\"][data-selected=\"true\"],[data-testid=\"overview-panel\"] button:not([data-testid=\"overview-panel-customize-trigger\"]):hover,[data-testid^=\"overview-panel-host-\"] button:not([data-testid=\"overview-panel-customize-trigger\"]):hover,[data-testid=\"overview-panel\"] [role=\"button\"]:hover,[data-testid^=\"overview-panel-host-\"] [role=\"button\"]:hover,[data-testid=\"overview-panel\"] [class*=\"cursor-pointer\"]:hover,[data-testid^=\"overview-panel-host-\"] [class*=\"cursor-pointer\"]:hover,[data-testid=\"overview-panel\"] [role=\"menuitem\"]:hover,[data-testid^=\"overview-panel-host-\"] [role=\"menuitem\"]:hover,[data-testid=\"overview-panel\"] [role=\"option\"]:hover,[data-testid^=\"overview-panel-host-\"] [role=\"option\"]:hover,[data-testid=\"overview-panel\"] [role=\"option\"][aria-selected=\"true\"],[data-testid^=\"overview-panel-host-\"] [role=\"option\"][aria-selected=\"true\"]{background-color:var(--overview-item-hover) !important;border-radius:6px !important}[data-testid^=\"new-tab-card-\"]:hover,[data-testid^=\"new-tab-card-\"]:focus-visible,[data-testid^=\"new-tab-card-\"][data-state=\"active\"],[data-testid^=\"new-tab-card-\"][data-state=\"open\"],[data-testid^=\"new-tab-card-\"][aria-selected=\"true\"],[data-testid^=\"new-tab-card-\"][data-selected=\"true\"],[data-testid=\"aux-pane-new-tab-view\"] button:not([class*=\"rounded-full\"]):hover,[data-testid=\"side-panel-new-tab-view\"] button:not([class*=\"rounded-full\"]):hover,[data-testid=\"aux-pane-new-tab-view\"] [class*=\"cursor-pointer\"]:hover,[data-testid=\"side-panel-new-tab-view\"] [class*=\"cursor-pointer\"]:hover{background-color:var(--overview-item-hover) !important;border-radius:8px !important;color:var(--foreground) !important}[data-testid=\"new-tab-search-input\"]{background-color:rgba(255,255,255,0.55) !important;border:1px solid rgba(var(--ag-accent-rgb),0.24) !important;border-radius:8px !important;color:var(--foreground) !important;box-shadow:inset 0 1px 2px rgba(0,0,0,0.05) !important;transition:background-color 0.15s ease,border-color 0.15s ease,box-shadow 0.15s ease !important}[data-testid=\"new-tab-search-input\"]:hover{border-color:rgba(var(--ag-accent-rgb),0.40) !important}[data-testid=\"new-tab-search-input\"]:focus,[data-testid=\"new-tab-search-input\"]:focus-visible,[data-testid=\"new-tab-search-input\"]:focus-within{background-color:rgba(255,255,255,0.85) !important;border-color:rgba(var(--ag-accent-rgb),0.58) !important;box-shadow:0 0 0 3px rgba(var(--ag-accent-rgb),0.16) !important}[data-testid=\"new-tab-search-input\"]::placeholder{color:var(--placeholder) !important}button[aria-label=\"Scroll to Bottom\"],button[aria-label*=\"Scroll to bottom\" i],button[aria-label*=\"bottom\" i]:has(svg){background-color:var(--ag-surface-popover) !important;color:var(--ag-fg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:9999px !important;box-shadow:var(--ag-shadow-floating) !important;backdrop-filter:var(--ag-blur-sm) !important;z-index:30 !important}button[aria-label=\"Scroll to Bottom\"]:hover,button[aria-label*=\"Scroll to bottom\" i]:hover{background-color:#FFFFFF !important;box-shadow:0 6px 18px rgba(0,0,0,0.16) !important}button[aria-label=\"Scroll to Bottom\"] svg,button[aria-label*=\"Scroll to bottom\" i] svg{color:var(--ag-fg) !important}[data-base-ui-portal] [data-closed],[data-base-ui-portal] [data-closed] *,[data-base-ui-portal] [data-ending-style],[data-base-ui-portal] [data-ending-style] *,[data-base-ui-portal] [data-state=\"closed\"],[data-base-ui-portal] [data-state=\"closed\"] *,[data-radix-popper-content-wrapper]:has([data-state=\"closed\"]){opacity:0 !important;visibility:hidden !important;pointer-events:none !important;transition:opacity 0.08s ease-out !important}[data-testid=\"builtin-browser-pane\"],[data-testid=\"browser-pane\"]{color:var(--foreground) !important;border-top:1px solid var(--border) !important}[data-testid=\"builtin-browser-pane\"]:not([data-has-browser-hole=\"true\"]),[data-testid=\"browser-pane\"]:not([data-has-browser-hole=\"true\"]){background-color:var(--terminal-bg) !important;background-image:none !important}[data-testid=\"browser-omnibox-pill\"],[data-testid=\"browser-url-input\"]:not([data-testid=\"browser-omnibox-pill\"] *){background-color:rgba(255,255,255,0.72) !important;border:1px solid rgba(var(--ag-accent-rgb),0.24) !important;border-radius:9999px !important;box-shadow:inset 0 1px 2px rgba(0,0,0,0.05) !important;transition:background-color 0.16s ease,border-color 0.16s ease,box-shadow 0.16s ease !important}[data-testid=\"browser-omnibox-pill\"]:hover,[data-testid=\"browser-url-input\"]:not([data-testid=\"browser-omnibox-pill\"] *):hover{border-color:rgba(var(--ag-accent-rgb),0.38) !important}[data-testid=\"browser-omnibox-pill\"]:focus-within,[data-testid=\"browser-url-input\"]:focus:not([data-testid=\"browser-omnibox-pill\"] *),[data-testid=\"browser-url-input\"]:focus-visible:not([data-testid=\"browser-omnibox-pill\"] *),[data-testid=\"browser-url-input\"]:focus-within:not([data-testid=\"browser-omnibox-pill\"] *){background-color:#FFFFFF !important;border-color:rgba(var(--ag-accent-rgb),0.62) !important;box-shadow:0 0 0 3px rgba(var(--ag-accent-rgb),0.18) !important}[data-testid=\"browser-omnibox-pill\"] [data-testid=\"browser-url-input\"]{background:transparent !important;background-color:transparent !important;border:none !important;border-radius:0 !important;box-shadow:none !important}[data-testid=\"browser-url-input\"]:not(.text-transparent),[data-testid=\"browser-url-display\"],[data-testid=\"browser-url-display\"] > span:not(.text-error):not(.text-muted-foreground){color:var(--foreground) !important}[data-testid=\"browser-url-input\"].text-transparent{color:transparent !important;-webkit-text-fill-color:transparent !important}[data-testid=\"browser-url-input\"]::placeholder{color:var(--placeholder) !important}[data-testid=\"builtin-browser-pane\"] button:not([data-testid=\"url-security-indicator\"]),[data-testid=\"browser-pane\"] button:not([data-testid=\"url-security-indicator\"]){border-radius:6px !important;color:var(--foreground) !important;transition:background-color 0.15s ease,color 0.15s ease !important}[data-testid=\"builtin-browser-pane\"] [data-testid=\"url-security-indicator\"],[data-testid=\"builtin-browser-pane\"] [data-testid=\"url-security-pending\"]{border-radius:9999px !important;background-color:rgba(var(--ag-accent-rgb),0.12) !important;color:var(--foreground) !important;transition:background-color 0.15s ease,color 0.15s ease !important}[data-testid=\"builtin-browser-pane\"] [data-testid=\"url-security-indicator\"]:hover{background-color:rgba(var(--ag-accent-rgb),0.22) !important}[data-testid=\"builtin-browser-pane\"] button:not([data-testid=\"url-security-indicator\"]):hover,[data-testid=\"browser-pane\"] button:not([data-testid=\"url-security-indicator\"]):hover{background-color:rgba(var(--ag-accent-rgb),0.12) !important}[data-testid=\"builtin-browser-pane\"] svg,[data-testid=\"browser-pane\"] svg{color:var(--foreground) !important;opacity:0.85 !important}.settings-modal-container,[role=\"dialog\"][aria-label=\"Settings\"]{--settings-dialog-bg:var(--ag-settings-bg);--settings-text:var(--ag-fg);--settings-text-muted:var(--ag-fg-muted);--settings-accent-rgb:var(--ag-accent-rgb);--settings-accent:var(--ag-accent);--settings-accent-deep:var(--ag-accent-deep);--settings-card-bg:#FFFFFF;--settings-card-border:rgba(0,0,0,0.11);--settings-card-shadow:0 1px 2px rgba(0,0,0,0.04);--settings-row-hover:rgba(var(--ag-accent-rgb),0.07);--settings-control-bg:rgba(0,0,0,0.055);--settings-control-bg-hover:rgba(var(--ag-accent-rgb),0.10);--settings-control-border:rgba(0,0,0,0.13);--settings-control-top:rgba(255,255,255,0.55);--settings-control-bottom:rgba(255,255,255,0);--settings-control-inset:inset 0 1px 0 rgba(255,255,255,0.85);--settings-control-shadow:0 1px 2px rgba(0,0,0,0.05);--settings-focus-ring:rgba(var(--ag-accent-rgb),0.22);--settings-nav-active-bg:rgba(var(--ag-accent-rgb),0.14);--settings-nav-hover-bg:rgba(0,0,0,0.05);--settings-nav-active-border:rgba(var(--ag-accent-rgb),0.24);--settings-track-bg:rgba(0,0,0,0.05);--settings-track-border:rgba(0,0,0,0.10);--settings-track-inset:inset 0 1px 2px rgba(0,0,0,0.06);--settings-pressed-bg:#FFFFFF;--settings-pressed-fg:var(--ag-accent-deep);--settings-pressed-shadow:0 1px 3px rgba(0,0,0,0.12);--settings-badge-bg:rgba(var(--ag-accent-rgb),0.12);--settings-badge-fg:var(--ag-accent-deep);--settings-badge-border:rgba(var(--ag-accent-rgb),0.22);--settings-switch-off:rgba(0,0,0,0.18);--settings-switch-thumb:#FFFFFF;--settings-switch-thumb-shadow:0 1px 2px rgba(0,0,0,0.18);--settings-code-bg:rgba(0,0,0,0.045);--settings-code-border:rgba(0,0,0,0.12);--settings-code-fg:var(--ag-fg);--settings-picker-border:rgba(0,0,0,0.16);--settings-dialog-shadow:0 24px 64px rgba(0,0,0,0.20);--secondary:var(--settings-control-bg) !important;--secondary-foreground:var(--settings-text) !important;--border:var(--settings-control-border) !important;--sidebar-secondary:var(--settings-nav-active-bg) !important;--sidebar-muted:var(--settings-nav-hover-bg) !important;--color-secondary:var(--settings-control-bg) !important;--color-secondary-foreground:var(--settings-text) !important;--color-border:var(--settings-control-border) !important;--color-sidebar-secondary:var(--settings-nav-active-bg) !important;--color-sidebar-muted:var(--settings-nav-hover-bg) !important;--sidebar-border:var(--settings-card-border) !important;--muted:var(--settings-row-hover) !important;--color-muted:var(--settings-row-hover) !important}.settings-modal-container[role=\"dialog\"]:not([data-testid=\"media-modal\"]){background-color:var(--settings-dialog-bg) !important;background-image:none !important;border-color:var(--settings-card-border) !important;color:var(--settings-text) !important;box-shadow:var(--settings-dialog-shadow) !important}.settings-modal-container div.rounded-xl.border.border-border,.settings-modal-container [data-slot=\"card\"]{background-color:var(--settings-card-bg) !important;border-color:var(--settings-card-border) !important;box-shadow:var(--settings-card-shadow) !important}.settings-modal-container .divide-border > * + *,.settings-modal-container [class*=\"divide-\"] > * + *{border-color:var(--settings-card-border) !important}.settings-modal-container hr{border-color:var(--settings-card-border) !important;background-color:var(--settings-card-border) !important}.settings-modal-container button[role=\"combobox\"]{background:linear-gradient(180deg,var(--settings-control-top) 0%,var(--settings-control-bottom) 100%) !important;color:var(--settings-text) !important;border-color:var(--settings-control-border) !important;border-radius:8px !important;box-shadow:var(--settings-control-inset),var(--settings-control-shadow) !important;transition:background-color 0.16s ease,border-color 0.16s ease,box-shadow 0.16s ease,color 0.16s ease !important}.settings-modal-container button[role=\"combobox\"]:hover{background-color:var(--settings-control-bg-hover) !important;border-color:rgba(var(--ag-accent-rgb),0.40) !important;color:var(--settings-text) !important}.settings-modal-container button[role=\"combobox\"]:focus-visible,.settings-modal-container button[role=\"combobox\"][aria-expanded=\"true\"],.settings-modal-container button[role=\"combobox\"][data-popup-open]{outline:none !important;border-color:var(--settings-accent) !important;box-shadow:0 0 0 2px var(--settings-focus-ring) !important}.settings-modal-container button[role=\"combobox\"] svg{color:var(--settings-accent) !important;opacity:0.9 !important}.settings-modal-container button.bg-secondary:not([role=\"combobox\"]):not([data-slot=\"toggle-group\"] button):not([data-testid^=\"settings-nav-item-\"]){background:linear-gradient(180deg,var(--settings-control-top),var(--settings-control-bottom)) !important;color:var(--settings-text) !important;border-color:var(--settings-control-border) !important;border-radius:8px !important;box-shadow:var(--settings-control-inset),var(--settings-control-shadow) !important;font-weight:600 !important;transition:background-color 0.16s ease,border-color 0.16s ease,box-shadow 0.16s ease,color 0.16s ease !important}.settings-modal-container button.bg-secondary:not([role=\"combobox\"]):not([data-slot=\"toggle-group\"] button):not([data-testid^=\"settings-nav-item-\"]):hover{background-color:var(--settings-control-bg-hover) !important;border-color:rgba(var(--ag-accent-rgb),0.40) !important;color:var(--settings-accent-deep) !important}.settings-modal-container button.bg-secondary:not([role=\"combobox\"]):not([data-slot=\"toggle-group\"] button):not([data-testid^=\"settings-nav-item-\"]):focus-visible{outline:none !important;border-color:var(--settings-accent) !important;box-shadow:0 0 0 2px var(--settings-focus-ring) !important}.settings-modal-container span.bg-secondary.rounded-full,.settings-modal-container [data-slot=\"badge\"]{background-color:var(--settings-badge-bg) !important;color:var(--settings-badge-fg) !important;border-color:var(--settings-badge-border) !important;font-weight:700 !important;box-shadow:none !important}.settings-modal-container [class*=\"group/nav-item\"] > button[data-testid^=\"settings-nav-item-\"]{background-color:transparent !important;border-color:transparent !important;border-radius:8px !important;transition:background-color 0.16s ease,border-color 0.16s ease,color 0.16s ease !important}.settings-modal-container [class*=\"group/nav-item\"] > button[data-testid^=\"settings-nav-item-\"]:hover{background-color:var(--settings-nav-hover-bg) !important;border-color:var(--settings-card-border) !important}.settings-modal-container [class*=\"group/nav-item\"] > button[data-testid^=\"settings-nav-item-\"][class*=\"bg-sidebar-secondary\"]{background-color:var(--settings-nav-active-bg) !important;border-color:var(--settings-nav-active-border) !important;box-shadow:inset 0 0 0 1px var(--settings-nav-active-border) !important}.settings-modal-container [class*=\"group/nav-item\"] > button[data-testid^=\"settings-nav-item-\"] span{color:var(--settings-text) !important}.settings-modal-container [class*=\"group/nav-item\"] > button[data-testid^=\"settings-nav-item-\"][class*=\"bg-sidebar-secondary\"] span{color:var(--settings-accent-deep) !important;font-weight:650 !important}.settings-modal-container [data-testid=\"settings-nav-item-Account\"]{border-color:transparent !important;border-radius:8px !important}.settings-modal-container [data-testid=\"settings-nav-item-Account\"]:hover{background-color:var(--settings-nav-hover-bg) !important;border-color:var(--settings-card-border) !important}.settings-modal-container [data-slot=\"toggle-group\"]{background-color:var(--settings-track-bg) !important;border-color:var(--settings-track-border) !important;border-radius:10px !important;box-shadow:var(--settings-track-inset) !important}.settings-modal-container [data-slot=\"toggle-group\"] button{background-color:transparent !important;color:var(--settings-text-muted) !important;border-radius:7px !important;font-weight:500 !important;box-shadow:none !important}.settings-modal-container [data-slot=\"toggle-group\"] button[aria-pressed=\"false\"]{background-color:transparent !important;background-image:none !important;color:var(--settings-text-muted) !important;border-color:transparent !important;box-shadow:none !important}.settings-modal-container [data-slot=\"toggle-group\"] button:hover{background-color:var(--settings-nav-hover-bg) !important;color:var(--settings-text) !important}.settings-modal-container [data-slot=\"toggle-group\"] button[data-pressed],.settings-modal-container [data-slot=\"toggle-group\"] button[aria-pressed=\"true\"]{background-color:var(--settings-pressed-bg) !important;background-image:none !important;color:var(--settings-pressed-fg) !important;font-weight:650 !important;box-shadow:var(--settings-pressed-shadow) !important}.settings-modal-container input:not([type=\"hidden\"]):not([type=\"checkbox\"]):not([type=\"radio\"]):not([type=\"range\"]):not([aria-hidden=\"true\"]),.settings-modal-container textarea,.settings-modal-container select{background-color:var(--settings-control-bg) !important;border-color:var(--settings-control-border) !important;color:var(--settings-text) !important;border-radius:7px !important}.settings-modal-container input:not([type=\"hidden\"]):not([type=\"checkbox\"]):not([type=\"radio\"]):not([type=\"range\"]):not([aria-hidden=\"true\"]):focus-visible,.settings-modal-container textarea:focus-visible,.settings-modal-container select:focus-visible{outline:none !important;border-color:var(--settings-accent) !important;box-shadow:0 0 0 2px var(--settings-focus-ring) !important}.settings-modal-container input[type=\"color\"]{background-color:var(--settings-control-bg) !important;border-color:var(--settings-picker-border) !important;border-radius:8px !important;box-shadow:var(--settings-control-inset) !important}.settings-modal-container input[type=\"color\"]:hover{border-color:rgba(var(--ag-accent-rgb),0.48) !important}.settings-modal-container button[aria-label*=\"color\" i],.settings-modal-container [data-testid*=\"color-swatch\"]{border-color:var(--settings-picker-border) !important;border-radius:8px !important;box-shadow:var(--settings-control-inset) !important}.settings-modal-container button[aria-label*=\"color\" i][aria-pressed=\"true\"],.settings-modal-container button[aria-label*=\"color\" i][aria-checked=\"true\"],.settings-modal-container [data-testid*=\"color-swatch\"][aria-pressed=\"true\"],.settings-modal-container [data-testid*=\"color-swatch\"][aria-checked=\"true\"]{border-color:var(--settings-accent) !important;box-shadow:0 0 0 2px var(--settings-focus-ring) !important}.settings-modal-container pre,.settings-modal-container code.bg-secondary,.settings-modal-container [data-testid*=\"code-preview\"],.settings-modal-container [class*=\"code-preview\"]{background-color:var(--settings-code-bg) !important;border-color:var(--settings-code-border) !important;border-radius:8px !important;color:var(--settings-code-fg) !important;box-shadow:none !important}.settings-modal-container [role=\"switch\"]{background-color:var(--settings-switch-off) !important;border-color:var(--settings-control-border) !important;box-shadow:none !important}.settings-modal-container [role=\"switch\"][data-state=\"checked\"],.settings-modal-container [role=\"switch\"][aria-checked=\"true\"],.settings-modal-container [role=\"switch\"][data-checked]{background-color:var(--settings-accent) !important;border-color:var(--settings-accent) !important}.settings-modal-container [role=\"switch\"] > span,.settings-modal-container [role=\"switch\"] > div{background-color:var(--settings-switch-thumb) !important;box-shadow:var(--settings-switch-thumb-shadow) !important}.settings-modal-container input[type=\"checkbox\"],.settings-modal-container input[type=\"radio\"]{accent-color:var(--settings-accent) !important}.settings-modal-container [class*=\"hover:bg-muted\"]:hover,.settings-modal-container [class*=\"hover:bg-secondary\"]:hover,.settings-modal-container [class*=\"hover:bg-sidebar-muted\"]:hover{background-color:var(--settings-row-hover) !important}[data-testid=\"model-selector-trigger\"],[data-testid=\"permissions-selector-trigger\"]{background:transparent !important;color:var(--ag-fg-secondary) !important}[data-testid=\"send-button\"],button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]){border-radius:9999px !important;transition:background-color 0.18s ease,border-color 0.18s ease,box-shadow 0.18s ease,color 0.18s ease !important}[data-testid=\"send-button\"]:disabled,button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):disabled{background:rgba(255,255,255,0.45) !important;color:var(--ag-fg-muted) !important;opacity:0.55 !important;border:1px solid rgba(255,255,255,0.60) !important;box-shadow:none !important}[data-testid=\"send-button\"]:not(:disabled),button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):not(:disabled){background:var(--ag-accent-solid) !important;color:#FFFFFF !important;border:1px solid rgba(255,255,255,0.90) !important;box-shadow:0 4px 12px rgba(var(--ag-accent-rgb),0.35) !important;opacity:1 !important}[data-testid=\"send-button\"]:not(:disabled) svg,button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):not(:disabled) svg{color:#FFFFFF !important;fill:#FFFFFF !important}[data-testid=\"send-button\"]:not(:disabled):hover,button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):not(:disabled):hover{background:var(--ag-accent-deep) !important;box-shadow:0 6px 16px rgba(var(--ag-accent-rgb),0.38) !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"]{background-color:rgba(255,255,255,0.42) !important;background-image:none !important;color:var(--muted-foreground) !important;border:1px solid rgba(255,255,255,0.55) !important;border-radius:9999px !important;box-shadow:none !important;opacity:1 !important;transition:background-color 0.16s ease,border-color 0.16s ease,color 0.16s ease,box-shadow 0.16s ease !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"] svg{color:inherit !important;fill:currentColor !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"]:hover{background-color:rgba(255,255,255,0.72) !important;color:var(--ag-accent) !important;border-color:rgba(var(--ag-accent-rgb),0.32) !important;box-shadow:0 2px 8px rgba(var(--ag-accent-rgb),0.18) !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"]:disabled{background-color:rgba(255,255,255,0.32) !important;color:var(--muted-foreground) !important;opacity:0.55 !important;box-shadow:none !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-recording=\"true\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-state=\"recording\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-state=\"active\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-active=\"true\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][aria-pressed=\"true\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"].bg-red-500{background-color:var(--ag-danger) !important;background-image:none !important;color:#FFFFFF !important;border-color:rgba(255,255,255,0.55) !important;box-shadow:0 0 0 3px rgba(239,68,68,0.16),0 2px 10px rgba(239,68,68,0.35) !important;opacity:1 !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-recording=\"true\"] svg,button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-state=\"recording\"] svg,button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-state=\"active\"] svg,button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-active=\"true\"] svg,button[data-tooltip-id=\"input-send-button-record-tooltip\"][aria-pressed=\"true\"] svg{color:#FFFFFF !important;fill:currentColor !important}[data-testid=\"voice-call-controls\"],[data-testid=\"voice-dock\"],[data-testid=\"voice-speed-panel\"],[data-popover-popup]:has([data-testid=\"voice-speed-panel\"]),[data-testid=\"voice-picker\"],[data-testid=\"voice-mic-warning\"],[data-testid=\"voice-mic-switched\"],[data-testid=\"voice-error-tip\"],[data-testid=\"voice-live-pill\"],[data-testid=\"voice-start-button\"],[data-testid=\"voice-mute-button\"],[data-testid=\"voice-call-agent-mute\"],[data-testid=\"voice-call-speed\"],[data-testid=\"voice-call-collapse\"],[data-testid=\"voice-call-end\"],[data-testid=\"voice-dock-end\"],[data-testid=\"voice-dock-send\"],[data-testid=\"voice-dock-compose\"],[data-testid=\"voice-dock-composer\"]{--voice-accent-rgb:var(--ag-accent-rgb);--voice-icon:var(--ag-accent);--voice-solid:var(--ag-accent-solid);--voice-text:var(--foreground);--voice-pill-bg:rgba(255,255,255,0.68);--voice-pill-hover:rgba(255,255,255,0.95);--voice-pill-border:rgba(var(--ag-accent-rgb),0.28);--voice-pill-shadow:0 1px 3px rgba(0,0,0,0.08),inset 0 1px 0 rgba(255,255,255,0.85);--voice-chip-bg:rgba(255,255,255,0.55);--voice-chip-hover:rgba(255,255,255,0.85);--voice-chip-border:rgba(var(--ag-accent-rgb),0.22);--voice-chip-shadow:0 1px 2px rgba(0,0,0,0.08);--voice-panel-bg:rgba(255,255,255,0.82);--voice-panel-border:rgba(var(--ag-accent-rgb),0.28);--voice-panel-gradient:linear-gradient(180deg,rgba(255,255,255,0.94) 0%,rgba(255,255,255,0.76) 100%);--voice-panel-shadow:0 10px 30px rgba(0,0,0,0.12),inset 0 1px 0 rgba(255,255,255,0.90);--voice-line:rgba(var(--ag-accent-rgb),0.42);--voice-track-bg:rgba(var(--ag-accent-rgb),0.12);--voice-track-border:rgba(var(--ag-accent-rgb),0.26);--voice-thumb-bg:#FFFFFF;--voice-card-bg:var(--ag-surface-popover);--voice-card-border:var(--ag-popover-border);--voice-card-shadow:var(--ag-shadow-popover);--voice-pressed-bg:var(--foreground);--voice-pressed-fg:#FFFFFF;--voice-pressed-border:rgba(255,255,255,0.55);--voice-danger:var(--ag-danger);--voice-danger-hover:var(--ag-danger-hover);--secondary:var(--voice-chip-bg) !important;--secondary-foreground:var(--voice-text) !important;--border:var(--voice-line) !important;--color-secondary:var(--voice-chip-bg) !important;--color-secondary-foreground:var(--voice-text) !important;--color-border:var(--voice-line) !important;--card:var(--voice-card-bg) !important;--color-card:var(--voice-card-bg) !important;--card-border:var(--voice-card-border) !important;--color-card-border:var(--voice-card-border) !important}[data-testid=\"live-docked\"]{--voice-accent-rgb:var(--ag-accent-rgb);--voice-line:rgba(var(--ag-accent-rgb),0.42);--voice-text:var(--foreground);--voice-panel-bg:rgba(255,255,255,0.82);--voice-panel-border:rgba(var(--ag-accent-rgb),0.28);--voice-panel-gradient:linear-gradient(180deg,rgba(255,255,255,0.94) 0%,rgba(255,255,255,0.76) 100%);--voice-panel-shadow:0 10px 30px rgba(0,0,0,0.12),inset 0 1px 0 rgba(255,255,255,0.90);background-color:var(--voice-panel-bg) !important;background-image:var(--voice-panel-gradient) !important;color:var(--voice-text) !important;border:1px solid var(--voice-panel-border) !important;border-bottom:0 !important;border-radius:16px 16px 0 0 !important;box-shadow:var(--voice-panel-shadow) !important;-webkit-backdrop-filter:var(--ag-blur-xl) !important;backdrop-filter:var(--ag-blur-xl) !important}[data-testid=\"live-docked\"] div:has(> [data-testid=\"live-docked-scroll\"]){border-top-color:var(--voice-line) !important}[data-testid=\"voice-start-button\"],[data-testid=\"voice-live-pill\"]:where(:not(.bg-red-600)):where(:not(:has([data-testid=\"voice-end-button\"]))){background-color:var(--voice-pill-bg) !important;background-image:none !important;color:var(--voice-icon) !important;border:1px solid var(--voice-pill-border) !important;border-radius:9999px !important;box-shadow:var(--voice-pill-shadow) !important;opacity:1 !important;transition:background-color 0.18s ease,border-color 0.18s ease,box-shadow 0.18s ease,color 0.18s ease !important}[data-testid=\"voice-start-button\"] svg,[data-testid=\"voice-start-button\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"]:where(:not(.bg-red-600)):where(:not(:has([data-testid=\"voice-end-button\"]))) svg,[data-testid=\"voice-live-pill\"]:where(:not(.bg-red-600)):where(:not(:has([data-testid=\"voice-end-button\"]))) [class*=\"text-background\"]{color:var(--voice-icon) !important}[data-testid=\"voice-start-button\"] svg[class*=\"fill-background\"],[data-testid=\"voice-start-button\"] svg [class*=\"fill-background\"],[data-testid=\"voice-live-pill\"]:where(:not(.bg-red-600)):where(:not(:has([data-testid=\"voice-end-button\"]))) svg[class*=\"fill-background\"],[data-testid=\"voice-live-pill\"]:where(:not(.bg-red-600)):where(:not(:has([data-testid=\"voice-end-button\"]))) svg [class*=\"fill-background\"]{fill:currentColor !important}[data-testid=\"voice-start-button\"]:hover,[data-testid=\"voice-live-pill\"]:where(:not(.bg-red-600)):where(:not(:has([data-testid=\"voice-end-button\"]))):hover{background-color:var(--voice-pill-hover) !important;border-color:rgba(var(--voice-accent-rgb),0.42) !important;box-shadow:0 2px 8px rgba(var(--voice-accent-rgb),0.25) !important}[data-testid=\"voice-live-pill\"][data-state=\"active\"],[data-testid=\"voice-live-pill\"][data-state=\"live\"],[data-testid=\"voice-live-pill\"][data-active=\"true\"],[data-testid=\"voice-live-pill\"][data-live=\"true\"],[data-testid=\"voice-live-pill\"][aria-pressed=\"true\"],[data-testid=\"voice-live-pill\"].bg-red-500,[data-testid=\"voice-live-pill\"].bg-red-600,[data-testid=\"voice-live-pill\"]:has([data-testid=\"voice-end-button\"]){background-color:var(--ag-danger) !important;background-image:none !important;color:#FFFFFF !important;border-color:rgba(255,255,255,0.55) !important;box-shadow:0 0 0 3px rgba(239,68,68,0.16),0 2px 10px rgba(239,68,68,0.35) !important;animation:ag-voice-breathe 2.4s ease-in-out infinite !important}[data-testid=\"voice-live-pill\"][data-state=\"active\"] svg,[data-testid=\"voice-live-pill\"][data-state=\"live\"] svg,[data-testid=\"voice-live-pill\"][data-active=\"true\"] svg,[data-testid=\"voice-live-pill\"][data-live=\"true\"] svg,[data-testid=\"voice-live-pill\"][aria-pressed=\"true\"] svg,[data-testid=\"voice-live-pill\"].bg-red-500 svg,[data-testid=\"voice-live-pill\"].bg-red-600 svg,[data-testid=\"voice-live-pill\"]:has([data-testid=\"voice-end-button\"]) svg,[data-testid=\"voice-live-pill\"][data-state=\"active\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"][data-state=\"live\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"][data-active=\"true\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"][data-live=\"true\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"][aria-pressed=\"true\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"].bg-red-500 [class*=\"text-background\"],[data-testid=\"voice-live-pill\"].bg-red-600 [class*=\"text-background\"],[data-testid=\"voice-live-pill\"]:has([data-testid=\"voice-end-button\"]) [class*=\"text-background\"]{color:#FFFFFF !important}[data-testid=\"voice-live-pill\"].bg-red-600 [data-testid=\"voice-speed-button\"]:hover,[data-testid=\"voice-live-pill\"].bg-red-600 [data-testid=\"voice-speed-button\"][aria-expanded=\"true\"],[data-testid=\"voice-live-pill\"]:has([data-testid=\"voice-end-button\"]) [data-testid=\"voice-speed-button\"]:hover,[data-testid=\"voice-live-pill\"]:has([data-testid=\"voice-end-button\"]) [data-testid=\"voice-speed-button\"][aria-expanded=\"true\"]{background-color:rgba(255,255,255,0.20) !important;background-image:none !important;color:#FFFFFF !important}[data-testid=\"voice-end-button\"]{background-color:var(--ag-danger) !important;background-image:none !important;color:#FFFFFF !important;border:1px solid rgba(255,255,255,0.55) !important;border-radius:9999px !important;box-shadow:0 0 0 3px rgba(239,68,68,0.16),0 2px 10px rgba(239,68,68,0.35) !important;opacity:1 !important;animation:ag-voice-breathe 2.4s ease-in-out infinite !important}[data-testid=\"voice-end-button\"] svg,[data-testid=\"voice-end-button\"] [class*=\"text-background\"]{color:#FFFFFF !important;fill:currentColor !important}@keyframes ag-voice-breathe{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.03);opacity:0.90}}[data-testid=\"voice-live-pill\"] [data-testid=\"voice-start-button\"],[data-testid=\"voice-live-pill\"] [data-testid=\"voice-end-button\"]{background-color:transparent !important;background-image:none !important;border-color:transparent !important;box-shadow:none !important;color:inherit !important;animation:none !important}[data-testid=\"voice-live-pill\"] [data-testid=\"voice-end-button\"]:hover{background-color:rgba(255,255,255,0.20) !important;color:#FFFFFF !important}[data-testid=\"voice-live-pill\"] [data-testid=\"voice-start-button\"] svg,[data-testid=\"voice-live-pill\"] [data-testid=\"voice-start-button\"] [class*=\"text-background\"],[data-testid=\"voice-live-pill\"] [data-testid=\"voice-end-button\"] svg{color:inherit !important;fill:currentColor !important}[data-testid=\"voice-call-controls\"]{background-color:transparent !important;background-image:none !important;color:var(--voice-text) !important;border:0 !important;border-radius:0 !important;box-shadow:none !important}[data-testid=\"voice-mute-button\"]:not([aria-pressed=\"true\"]),[data-testid=\"voice-call-agent-mute\"]:not([aria-pressed=\"true\"]),[data-testid=\"voice-call-speed\"]:not([aria-expanded=\"true\"]){background-color:var(--voice-chip-bg) !important;background-image:none !important;color:var(--voice-text) !important;border:1px solid var(--voice-chip-border) !important;border-radius:9999px !important;box-shadow:var(--voice-chip-shadow) !important;opacity:1 !important}[data-testid=\"voice-mute-button\"]:not([aria-pressed=\"true\"]) svg,[data-testid=\"voice-call-agent-mute\"]:not([aria-pressed=\"true\"]) svg,[data-testid=\"voice-call-speed\"]:not([aria-expanded=\"true\"]) svg{color:var(--voice-text) !important;fill:currentColor !important}[data-testid=\"voice-call-speed\"][aria-expanded=\"true\"]{background-color:rgba(var(--voice-accent-rgb),0.14) !important;background-image:none !important;color:var(--voice-icon) !important;border:1px solid rgba(var(--voice-accent-rgb),0.32) !important;border-radius:9999px !important;box-shadow:var(--voice-chip-shadow) !important;opacity:1 !important}[data-testid=\"voice-call-speed\"][aria-expanded=\"true\"] svg{color:var(--voice-icon) !important;fill:currentColor !important}[data-testid=\"voice-mute-button\"]:not([aria-pressed=\"true\"]):hover,[data-testid=\"voice-call-agent-mute\"]:not([aria-pressed=\"true\"]):hover,[data-testid=\"voice-call-speed\"]:hover{background-color:var(--voice-chip-hover) !important;color:var(--voice-icon) !important;border-color:rgba(var(--voice-accent-rgb),0.38) !important;box-shadow:0 2px 8px rgba(var(--voice-accent-rgb),0.20) !important}[data-testid=\"voice-mute-button\"]:not([aria-pressed=\"true\"]):hover svg,[data-testid=\"voice-call-agent-mute\"]:not([aria-pressed=\"true\"]):hover svg,[data-testid=\"voice-call-speed\"]:hover svg{color:var(--voice-icon) !important;fill:currentColor !important}[data-testid=\"voice-call-agent-mute\"][aria-pressed=\"true\"]{background-color:var(--voice-pressed-bg) !important;background-image:none !important;color:var(--voice-pressed-fg) !important;border:1px solid var(--voice-pressed-border) !important;border-radius:9999px !important;box-shadow:0 2px 8px rgba(var(--voice-accent-rgb),0.22) !important;opacity:1 !important}[data-testid=\"voice-call-agent-mute\"][aria-pressed=\"true\"] svg{color:var(--voice-pressed-fg) !important;fill:currentColor !important}[data-testid=\"voice-mute-button\"][aria-pressed=\"true\"],[data-testid=\"voice-mute-button\"].bg-red-600{background-color:var(--ag-danger) !important;background-image:none !important;color:#FFFFFF !important;border:1px solid rgba(255,255,255,0.55) !important;border-radius:9999px !important;box-shadow:0 0 0 3px rgba(239,68,68,0.16),0 2px 10px rgba(239,68,68,0.35) !important;opacity:1 !important}[data-testid=\"voice-mute-button\"][aria-pressed=\"true\"] svg,[data-testid=\"voice-mute-button\"].bg-red-600 svg{color:#FFFFFF !important;fill:currentColor !important}[data-testid=\"voice-call-collapse\"]{border-radius:9999px !important;transition:background-color 0.16s ease,color 0.16s ease !important}[data-testid=\"voice-call-collapse\"]:hover{background-color:var(--voice-chip-hover) !important;color:var(--voice-icon) !important}[data-testid=\"voice-call-collapse\"]:hover svg{color:var(--voice-icon) !important;fill:currentColor !important}[data-testid=\"voice-call-end\"],[data-testid=\"voice-dock-end\"]{background-color:var(--voice-danger) !important;background-image:none !important;color:#FFFFFF !important;border:1px solid rgba(255,255,255,0.55) !important;border-radius:9999px !important;box-shadow:0 0 0 3px rgba(239,68,68,0.16),0 2px 10px rgba(239,68,68,0.35) !important;opacity:1 !important}[data-testid=\"voice-call-end\"]:hover,[data-testid=\"voice-dock-end\"]:hover{background-color:var(--voice-danger-hover) !important;color:#FFFFFF !important}[data-testid=\"voice-call-end\"] svg,[data-testid=\"voice-dock-end\"] svg{color:#FFFFFF !important;fill:currentColor !important}[data-popover-popup]:has([data-testid=\"voice-speed-panel\"]){background-color:var(--voice-card-bg) !important;background-image:none !important;color:var(--voice-text) !important;border:1px solid var(--voice-card-border) !important;border-radius:12px !important;box-shadow:var(--voice-card-shadow) !important;opacity:1 !important}[data-testid=\"voice-speed-panel\"]{color:var(--voice-text) !important}[data-testid=\"voice-speed-panel\"] [data-testid=\"voice-speed-track\"]{background-color:var(--voice-track-bg) !important;background-image:none !important;border-radius:9999px !important;box-shadow:inset 0 1px 2px rgba(var(--voice-accent-rgb),0.16),0 0 0 1px var(--voice-track-border) !important}[data-testid=\"voice-speed-panel\"] [data-testid=\"voice-speed-fill\"]{background:linear-gradient(90deg,rgba(var(--voice-accent-rgb),0.86) 0%,var(--voice-icon) 100%) !important;border-radius:9999px !important}[data-testid=\"voice-speed-panel\"] [data-testid=\"voice-speed-thumb\"]{background-color:var(--voice-thumb-bg) !important;box-shadow:0 1px 3px rgba(var(--voice-accent-rgb),0.28),0 0 0 1px rgba(var(--voice-accent-rgb),0.22) !important}[data-testid=\"voice-speed-panel\"] [data-testid=\"voice-speed-dot\"]{opacity:1 !important}[data-testid=\"voice-dock\"]{background-color:transparent !important;background-image:none !important;border:0 !important;box-shadow:none !important;-webkit-backdrop-filter:none !important;backdrop-filter:none !important}[data-testid=\"voice-dock\"] div:has(> [data-testid=\"voice-dock-open\"]),[data-testid=\"voice-dock-compose\"],[data-testid=\"voice-dock-composer\"] > div{background-color:var(--voice-card-bg) !important;background-image:none !important;border:1px solid var(--voice-panel-border) !important;box-shadow:var(--voice-card-shadow) !important;-webkit-backdrop-filter:var(--ag-blur-xl) !important;backdrop-filter:var(--ag-blur-xl) !important}[data-testid=\"voice-dock-compose\"],[data-testid=\"voice-dock\"] div:has(> [data-testid=\"voice-dock-open\"]){border-radius:9999px !important}[data-testid=\"voice-dock-composer\"] > div{border-radius:20px !important}[data-testid=\"voice-dock-send\"]:not(:disabled){background-color:var(--voice-solid) !important;background-image:none !important;color:#FFFFFF !important;border:1px solid rgba(255,255,255,0.85) !important;border-radius:9999px !important;box-shadow:0 4px 12px rgba(var(--voice-accent-rgb),0.35) !important;opacity:1 !important}[data-testid=\"voice-dock-send\"]:not(:disabled) svg{color:#FFFFFF !important;fill:#FFFFFF !important}[data-testid=\"voice-dock-send\"]:not(:disabled):hover{filter:brightness(0.94);box-shadow:0 6px 16px rgba(var(--voice-accent-rgb),0.38) !important}[data-testid=\"voice-dock-send\"]:disabled{background-color:transparent !important;background-image:none !important;color:var(--muted-foreground) !important;border-color:transparent !important;box-shadow:none !important;opacity:0.6 !important}[data-testid=\"voice-picker\"]{background-color:var(--voice-card-bg) !important;background-image:none !important;color:var(--voice-text) !important;border:1px solid var(--voice-card-border) !important;border-radius:20px !important;box-shadow:var(--voice-card-shadow) !important;opacity:1 !important}[data-testid=\"voice-picker\"] [data-testid=\"voice-picker-use\"]{background-color:var(--voice-solid) !important;background-image:none !important;color:#FFFFFF !important;border:0 !important;border-radius:12px !important;box-shadow:0 4px 14px rgba(var(--voice-accent-rgb),0.35) !important;opacity:1 !important}[data-testid=\"voice-picker\"] [data-testid=\"voice-picker-use\"]:hover{background-color:var(--voice-solid) !important;filter:brightness(1.08)}[data-testid=\"voice-mic-warning\"],[data-testid=\"voice-mic-switched\"],[data-testid=\"voice-error-tip\"]{background-color:var(--voice-card-bg) !important;background-image:none !important;color:var(--voice-text) !important;border:1px solid var(--voice-card-border) !important;border-radius:20px !important;box-shadow:var(--voice-card-shadow) !important;opacity:1 !important}[data-testid=\"voice-mic-warning\"] [class*=\"text-muted\"],[data-testid=\"voice-error-tip\"] [class*=\"text-muted\"]{color:var(--muted-foreground) !important}@media (prefers-reduced-motion:reduce){[data-testid=\"voice-live-pill\"][data-state=\"active\"],[data-testid=\"voice-live-pill\"][data-state=\"live\"],[data-testid=\"voice-live-pill\"][data-active=\"true\"],[data-testid=\"voice-live-pill\"][data-live=\"true\"],[data-testid=\"voice-live-pill\"][aria-pressed=\"true\"],[data-testid=\"voice-live-pill\"].bg-red-500,[data-testid=\"voice-live-pill\"].bg-red-600,[data-testid=\"voice-live-pill\"]:has([data-testid=\"voice-end-button\"]),[data-testid=\"voice-end-button\"]{animation:none !important}}.bg-sidebar *::-webkit-scrollbar:horizontal{display:none !important;height:0 !important;width:0 !important}[data-testid=\"conversation-view\"]{overflow-y:hidden !important;overflow-x:hidden !important;scrollbar-width:none !important}[data-testid=\"conversation-view\"]::-webkit-scrollbar{display:none !important;width:0 !important;height:0 !important}[data-testid=\"overlay-scrollbar\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"] [data-testid=\"overlay-scrollbar-thumb\"]{width:5px !important;background-color:rgba(var(--ag-accent-rgb),0.40) !important;background-image:none !important;border-radius:9999px !important;transition:width 0.15s ease-out,background-color 0.15s ease-out,box-shadow 0.15s ease-out !important}[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"] [data-testid=\"overlay-scrollbar-thumb\"]{width:auto !important;height:5px !important;background-color:rgba(var(--ag-accent-rgb),0.40) !important;background-image:none !important;border-radius:9999px !important;transition:height 0.15s ease-out,background-color 0.15s ease-out,box-shadow 0.15s ease-out !important}[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"][data-expanded=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"][data-hovered=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"][data-dragging=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"]:hover [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"] [data-testid=\"overlay-scrollbar-thumb\"]:hover{width:6px !important;background:var(--ag-scrollbar-v) !important;border-radius:9999px !important;box-shadow:0 0 6px rgba(var(--ag-accent-rgb),0.30) !important}[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"][data-expanded=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"][data-hovered=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"][data-dragging=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"]:hover [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"] [data-testid=\"overlay-scrollbar-thumb\"]:hover{height:6px !important;background:var(--ag-scrollbar-h) !important;border-radius:9999px !important;box-shadow:0 0 6px rgba(var(--ag-accent-rgb),0.30) !important}.md-table-scroll{scrollbar-width:auto !important;scrollbar-color:auto !important}.md-table-scroll::-webkit-scrollbar{height:5px !important;width:5px !important}.md-table-scroll::-webkit-scrollbar-track{background:transparent !important}.md-table-scroll::-webkit-scrollbar-thumb{background:rgba(var(--ag-accent-rgb),0.40) !important;border:none !important;border-radius:9999px !important}.md-table-scroll::-webkit-scrollbar-thumb:hover,.md-table-scroll::-webkit-scrollbar-thumb:active{background:var(--ag-scrollbar-h) !important}[data-testid=\"conversation-navigator\"] ol{opacity:1 !important}[data-testid=\"conversation-navigator-turn\"] > span,[data-testid=\"conversation-navigator-group\"] > span{background-color:rgba(var(--ag-accent-rgb),0.40) !important;background-image:none !important;box-shadow:none !important}[data-testid=\"conversation-navigator-turn\"][data-active=\"true\"] > span,[data-testid=\"conversation-navigator-turn\"]:hover > span,[data-testid=\"conversation-navigator-turn\"]:focus-visible > span,[data-testid=\"conversation-navigator-turn\"][data-popup-open] > span,[data-testid=\"conversation-navigator-group\"]:hover > span,[data-testid=\"conversation-navigator-group\"]:focus-visible > span,[data-testid=\"conversation-navigator-group\"][data-popup-open] > span{background:var(--ag-scrollbar-v) !important;box-shadow:0 0 6px rgba(var(--ag-accent-rgb),0.30) !important}[data-testid=\"status-loading-spinner\"]{opacity:1 !important}[data-testid=\"status-loading-spinner\"] > [data-agent-state-dot]{background-image:none !important}[data-testid=\"status-loading-spinner\"] > [data-agent-state-dot]:nth-child(1){background-color:var(--ag-spinner-1) !important;box-shadow:0 0 4px color-mix(in srgb,var(--ag-spinner-1) 55%,transparent) !important}[data-testid=\"status-loading-spinner\"] > [data-agent-state-dot]:nth-child(2){background-color:var(--ag-spinner-2) !important;box-shadow:0 0 4px color-mix(in srgb,var(--ag-spinner-2) 55%,transparent) !important}[data-testid=\"status-loading-spinner\"] > [data-agent-state-dot]:nth-child(3){background-color:var(--ag-spinner-3) !important;box-shadow:0 0 4px color-mix(in srgb,var(--ag-spinner-3) 55%,transparent) !important}[data-testid=\"status-loading-spinner\"] > [data-agent-state-dot]:nth-child(4){background-color:var(--ag-spinner-4) !important;box-shadow:0 0 4px color-mix(in srgb,var(--ag-spinner-4) 55%,transparent) !important}div:not(.agy-aux-tab):has(> button[data-tab-id]),div:not(.agy-aux-tab):has(> .agy-aux-tab),div.border-b:has(button[data-tab-id]),div.border-b:has(.agy-aux-tab){background:transparent !important;background-color:transparent !important;border:none !important;box-shadow:none !important}:is(.agy-aux-tab,button[data-tab-id]){border:none !important;box-shadow:none !important;color:var(--ag-fg) !important;transition:background-color 0.15s ease !important}.agy-aux-tab > button[data-tab-id]{background:transparent !important;background-color:transparent !important;border:none !important;box-shadow:none !important}:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]){background-color:transparent !important}:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]):hover{background-color:rgba(255,255,255,0.35) !important;border-radius:6px !important}:is(.agy-aux-tab,button[data-tab-id])[class*=\"bg-secondary\"]{background-color:rgba(255,255,255,0.55) !important;backdrop-filter:var(--ag-blur-sm) !important;-webkit-backdrop-filter:var(--ag-blur-sm) !important;border-radius:6px !important;color:var(--ag-fg) !important}:is(.agy-aux-tab,button[data-tab-id])[class*=\"bg-secondary\"] :is(div[class*=\"truncate\"],.agy-aux-tab-title),:is(.agy-aux-tab,button[data-tab-id]):hover :is(div[class*=\"truncate\"],.agy-aux-tab-title),:is(.agy-aux-tab,button[data-tab-id]):focus-within :is(div[class*=\"truncate\"],.agy-aux-tab-title){padding-right:24px !important}:is(.agy-aux-tab,button[data-tab-id])[class*=\"bg-secondary\"] :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]){opacity:1 !important;pointer-events:auto !important;background:linear-gradient(to right,transparent 0%,rgba(255,255,255,0.86) 32%,rgba(255,255,255,0.95) 100%) !important;border-top-right-radius:6px !important;border-bottom-right-radius:6px !important}:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]) :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]){opacity:0 !important;pointer-events:none !important;background:transparent !important;transition:opacity 0.15s ease !important}:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]):hover :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]),:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]):focus-within :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]){opacity:1 !important;pointer-events:auto !important;background:linear-gradient(to right,transparent 0%,rgba(255,255,255,0.86) 32%,rgba(255,255,255,0.95) 100%) !important;border-top-right-radius:6px !important;border-bottom-right-radius:6px !important}:is(.agy-aux-tab .agy-hover-actions button,button[data-tab-id] [role=\"button\"]){background:transparent !important;border-radius:4px !important;pointer-events:auto !important;width:20px !important;height:20px !important;color:var(--ag-fg) !important;opacity:0.85 !important;transition:background-color 0.15s ease,border-color 0.15s ease,color 0.15s ease,box-shadow 0.15s ease,transform 0.15s ease !important}:is(.agy-aux-tab .agy-hover-actions button,button[data-tab-id] [role=\"button\"]):hover{background:rgba(255,255,255,0.65) !important;color:var(--ag-fg) !important;opacity:1 !important;box-shadow:0 1px 3px rgba(0,0,0,0.08) !important}button[data-testid=\"aux-pane-new-tab-button\"],[data-testid=\"new-tab-button\"]{background-color:transparent !important;border:none !important;box-shadow:none !important;color:var(--ag-fg) !important}button[data-testid=\"aux-pane-new-tab-button\"]:hover,[data-testid=\"new-tab-button\"]:hover,[data-testid=\"new-tab-button\"]:focus-visible{background-color:rgba(255,255,255,0.35) !important;border-radius:6px !important}html[data-ag-custom-theme][data-aux-pane-maximized=\"true\"] .agy-sheet{z-index:50 !important;position:relative !important}html[data-ag-custom-theme][data-aux-pane-maximized=\"true\"] .agy-sheet > div.relative.flex.w-full.h-full.outline-none > div:last-child div:has(> button[data-tab-id]),html[data-ag-custom-theme][data-aux-pane-maximized=\"true\"] .agy-sheet > div.relative.flex.w-full.h-full.outline-none > div:last-child div:has(> .agy-aux-tab){background-color:var(--terminal-bg,var(--ag-base-bg)) !important;background-image:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border-bottom:1px solid rgba(0,0,0,0.08) !important}[data-testid=\"new-tab-button\"]{background-color:transparent !important;border:none !important;border-radius:8px !important;color:var(--foreground) !important;transition:background-color 0.15s ease,color 0.15s ease !important}[data-testid=\"new-tab-button\"]:hover,[data-testid=\"new-tab-button\"]:focus-visible{background-color:rgba(var(--ag-accent-rgb),0.15) !important;color:var(--foreground) !important}html[data-has-browser-hole=\"true\"],html:has(> body[data-has-browser-hole=\"true\"]){background-color:transparent !important;background-image:none !important}body[data-has-browser-hole=\"true\"] .browser-hole-opaque:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-main-content-header]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-side-panel-strip]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-testid=\"title-menu-bar\"]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-split-sash],body[data-has-browser-hole=\"true\"] [data-pane-id]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-tiling-pane]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-tiling-pane] > [data-pane-id]:not([data-has-browser-hole=\"true\"]) > :first-child,body[data-has-browser-hole=\"true\"] .agy-sheet[data-sheet-inset] [data-testid=\"tiling-splitter\"] > [data-splitter-band],body[data-has-browser-hole=\"true\"] .browser-hole-ancestor[data-has-browser-hole=\"true\"] > :not([data-has-browser-hole=\"true\"]):not([data-browser-hole]:not([data-browser-hole=\"false\"])):not(.absolute):not(.fixed):not(.bg-sidebar):not(:has(> .bg-sidebar)):not([data-testid=\"media-modal\"]):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]){background-color:var(--ag-base-bg) !important;background-image:var(--ag-mesh) !important;background-position:0 0 !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important}body[data-has-browser-hole=\"true\"] .agy-sheet[data-sheet-inset] [data-main-content-body]:not([data-has-browser-hole=\"true\"]){background-color:transparent !important;background-image:none !important;box-shadow:none !important}[data-testid=\"media-modal\"],div[class*=\"animate-backdropFadeIn\"]:has(~ div [data-testid=\"mermaid-lightbox-viewport\"]),div[class*=\"animate-backdropFadeIn\"]:has(~ * [data-testid=\"mermaid-lightbox-viewport\"]){position:fixed !important;inset:0 !important;background-color:var(--media-modal-bg) !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;opacity:1 !important;z-index:5000 !important}div[class*=\"animate-modalFadeIn\"]:has([data-testid=\"mermaid-lightbox-viewport\"]){position:fixed !important;inset:0 !important;background:transparent !important;background-color:transparent !important;z-index:5001 !important}[data-testid=\"mermaid-lightbox-viewport\"]{background-color:var(--ag-mermaid-viewport-bg) !important;box-shadow:0 12px 36px rgba(0,0,0,0.16) !important}[data-testid=\"media-modal-header\"]{position:absolute !important;top:18px !important;left:0 !important;right:0 !important;bottom:auto !important;width:auto !important;height:auto !important;padding:0 !important;margin:0 !important;display:flex !important;align-items:center !important;justify-content:center !important;background:transparent !important;background-color:transparent !important;border:none !important;box-shadow:none !important;transform:none !important;z-index:100 !important;pointer-events:none !important}[data-testid=\"media-modal-header\"] > div{pointer-events:auto !important;display:inline-flex !important;align-items:center !important;height:40px !important;box-sizing:border-box !important;gap:4px !important;padding:0 8px !important;background:var(--media-capsule-bg) !important;backdrop-filter:var(--ag-blur-2xl-sat) !important;-webkit-backdrop-filter:var(--ag-blur-2xl-sat) !important;border:1px solid var(--media-capsule-border) !important;border-radius:9999px !important;box-shadow:0 8px 24px rgba(0,0,0,0.12) !important}[data-testid=\"media-modal-header\"] button{background:transparent !important;background-color:transparent !important;color:var(--media-capsule-fg) !important;width:30px !important;height:30px !important;padding:0 !important;border:none !important;border-radius:9999px !important;box-shadow:none !important;display:inline-flex !important;align-items:center !important;justify-content:center !important;cursor:pointer !important;transition:background-color 0.15s ease !important}[data-testid=\"media-modal-header\"] button:hover{background:var(--media-capsule-hover) !important}[data-testid=\"media-modal-header\"] button:active{background:var(--media-capsule-hover) !important}[data-testid=\"media-modal-header\"] button svg{width:18px !important;height:18px !important;color:inherit !important;fill:currentColor !important}[data-testid=\"media-modal-zoom-controls\"]{height:40px !important;box-sizing:border-box !important;gap:2px !important;padding:0 8px !important;background:var(--media-capsule-bg) !important;backdrop-filter:var(--ag-blur-2xl-sat) !important;-webkit-backdrop-filter:var(--ag-blur-2xl-sat) !important;border:1px solid var(--media-capsule-border) !important;border-radius:9999px !important;box-shadow:0 8px 24px rgba(0,0,0,0.12) !important}[data-testid=\"media-modal-zoom-controls\"] button{background:transparent !important;color:var(--media-capsule-fg) !important;border:none !important;box-shadow:none !important;border-radius:9999px !important}[data-testid=\"media-modal-zoom-controls\"] button:hover{background:var(--media-capsule-hover) !important}[data-testid=\"media-modal-zoom-controls\"] button svg{color:inherit !important;fill:currentColor !important}[data-testid=\"media-modal-zoom-reset\"]{color:var(--media-capsule-fg) !important;font-weight:600 !important;font-size:12px !important;opacity:1 !important}div[class*=\"sticky\"][class*=\"top-0\"]:has(> h1),div[class*=\"sticky\"][class*=\"top-0\"]:has(> div > h1),div[class*=\"sticky\"][class*=\"top-0\"]:has(input[data-testid=\"history-search-input\"]),div[class*=\"sticky\"][class*=\"top-0\"]:has(input[data-testid=\"customizations-search\"]),div[class*=\"sticky\"][class*=\"top-0\"]:has([data-testid=\"file-diff-accordion-toggle\"]),div[style*=\"position: sticky\"]:has([data-testid=\"file-diff-accordion-toggle\"]){background-color:var(--ag-base-bg) !important;background-image:var(--ag-mesh) !important;background-position:0 0 !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important}div:has(> button[data-testid=\"file-diff-accordion-toggle\"]){border-bottom:1px solid var(--border) !important}div:has(> input[data-testid=\"history-search-input\"]),div:has(> input[data-testid=\"customizations-search\"]),[data-testid=\"sidecars-view\"] div.relative:has(> input){background:rgba(255,255,255,0.82) !important;backdrop-filter:var(--ag-blur-sm) !important;-webkit-backdrop-filter:var(--ag-blur-sm) !important;border:1px solid rgba(255,255,255,0.92) !important;border-radius:8px !important;box-shadow:0 1px 4px rgba(0,0,0,0.06) !important}div:has(> input[data-testid=\"history-search-input\"]):focus-within,div:has(> input[data-testid=\"customizations-search\"]):focus-within,[data-testid=\"sidecars-view\"] div.relative:has(> input):focus-within{background:rgba(255,255,255,0.95) !important;border-color:var(--ag-accent) !important;box-shadow:0 0 0 2px rgba(var(--ag-accent-rgb),0.22) !important}[data-testid=\"sidecars-view\"] button:is([data-testid=\"sidecar-create-with-prompt\"],[data-testid=\"sidecar-new-button\"]){background:rgba(255,255,255,0.72) !important;backdrop-filter:var(--ag-blur-sm) !important;-webkit-backdrop-filter:var(--ag-blur-sm) !important;border:1px solid rgba(255,255,255,0.92) !important;border-radius:8px !important;box-shadow:0 1px 3px rgba(0,0,0,0.04) !important}[data-testid=\"sidecars-view\"] button:is([data-testid=\"sidecar-create-with-prompt\"],[data-testid=\"sidecar-new-button\"]):hover{background:rgba(255,255,255,0.92) !important;box-shadow:0 2px 6px rgba(0,0,0,0.08) !important}nav[data-testid=\"plugins-tabs\"],div.inline-flex.rounded-full:has(> a[href*=\"/plugins\"]){background:rgba(255,255,255,0.72) !important;backdrop-filter:var(--ag-blur-sm) !important;-webkit-backdrop-filter:var(--ag-blur-sm) !important;border:1px solid rgba(255,255,255,0.92) !important;border-radius:8px !important;box-shadow:0 1px 3px rgba(0,0,0,0.04) !important}nav[data-testid=\"plugins-tabs\"] [data-testid^=\"plugins-tab-\"][aria-current=\"page\"],div.inline-flex.rounded-full:has(> a[href*=\"/plugins\"]) a[href*=\"/plugins\"].bg-background{background:rgba(255,255,255,0.95) !important;border:1px solid rgba(255,255,255,0.92) !important;border-radius:6px !important;box-shadow:0 1px 3px rgba(0,0,0,0.08) !important;color:var(--foreground) !important;font-weight:600 !important}nav[data-testid=\"plugins-tabs\"] [data-testid^=\"plugins-tab-\"]:not([aria-current=\"page\"]):hover{background:rgba(255,255,255,0.45) !important;color:var(--foreground) !important}div[class*=\"sticky\"][class*=\"top-0\"] div[class*=\"bg-card\"]:has(svg):not([class*=\"user-input-buttons-container\"]){background-color:rgba(255,255,255,0.88) !important;backdrop-filter:var(--ag-blur-lg) !important;-webkit-backdrop-filter:var(--ag-blur-lg) !important;border:1px solid var(--ag-popover-border) !important;border-radius:10px !important;box-shadow:var(--ag-shadow-floating) !important}label[data-testid=\"ask-question-option\"]:has(input:checked),label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"],label:has(> textarea[data-testid=\"ask-question-writein\"]):has(input:checked),label:has(> textarea[data-testid=\"ask-question-writein\"])[class~=\"bg-secondary\"],label:has(> div > textarea[data-testid=\"ask-question-writein\"]):has(input:checked),label:has(> div > textarea[data-testid=\"ask-question-writein\"])[class~=\"bg-secondary\"],label[for*=\"__write_in__\"]:has(input:checked),label[for*=\"__write_in__\"][class~=\"bg-secondary\"]{background-color:rgba(var(--ag-accent-rgb),0.12) !important;border-color:rgba(var(--ag-accent-rgb),0.32) !important;box-shadow:0 1px 4px rgba(0,0,0,0.06) !important}label[data-testid=\"ask-question-option\"]:has(input:checked) div[class*=\"bg-border\"],label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"] div[class*=\"bg-border\"],label[for*=\"__write_in__\"]:has(input:checked) div[class*=\"bg-border\"],label[for*=\"__write_in__\"][class~=\"bg-secondary\"] div[class*=\"bg-border\"]{background-color:rgba(var(--ag-accent-rgb),0.20) !important}label[data-testid=\"ask-question-option\"]:has(input:checked) div[class*=\"bg-border\"] span,label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"] div[class*=\"bg-border\"] span,label[for*=\"__write_in__\"]:has(input:checked) div[class*=\"bg-border\"] span,label[for*=\"__write_in__\"][class~=\"bg-secondary\"] div[class*=\"bg-border\"] span{color:var(--ag-accent) !important;font-weight:700 !important}label[data-testid=\"ask-question-option\"]:has(input:checked) [data-testid=\"ask-question-option-text\"],label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"] [data-testid=\"ask-question-option-text\"]{color:var(--ag-fg) !important;font-weight:600 !important}[data-testid=\"ask-question-collapse-button\"],[data-testid=\"ask-question-dismiss-button\"]{background-color:rgba(255,255,255,0.42) !important;border:1px solid rgba(var(--ag-accent-rgb),0.22) !important;border-radius:6px !important;color:var(--foreground) !important;transition:background-color 0.15s ease,border-color 0.15s ease,color 0.15s ease !important}[data-testid=\"ask-question-collapse-button\"]:hover,[data-testid=\"ask-question-dismiss-button\"]:hover,[data-testid=\"ask-question-collapse-button\"]:focus-visible,[data-testid=\"ask-question-dismiss-button\"]:focus-visible{background-color:rgba(var(--ag-accent-rgb),0.16) !important;border-color:rgba(var(--ag-accent-rgb),0.42) !important;color:var(--foreground) !important}[data-testid=\"ask-question-option-hover-card\"]{background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;border:1px solid var(--ag-popover-border) !important;border-radius:8px !important;color:var(--foreground) !important;box-shadow:var(--ag-shadow-tooltip) !important}[data-testid=\"terminal-surface\"],[data-testid=\"terminal-tab-surface\"],[data-testid=\"terminal-split-container\"],[data-testid^=\"terminal-pane-\"],[data-testid=\"terminal-active\"]{background:transparent !important;background-color:transparent !important}:is([data-testid=\"terminal-surface\"],[data-testid^=\"terminal-pane-\"],[data-testid=\"terminal-active\"]):has(.xterm) :is([class*=\"animate-spin\"],svg[class*=\"spin\" i],[data-testid*=\"loading\" i],[data-testid*=\"spinner\" i]):not(.xterm):not(.xterm *){display:none !important}[data-testid=\"terminal-active\"] > div:has(> .xterm){background:var(--ag-terminal-panel-bg) !important;-webkit-backdrop-filter:none !important;backdrop-filter:none !important;border:1px solid rgba(255,255,255,0.74) !important;border-radius:12px !important;box-shadow:0 4px 18px rgba(0,0,0,0.05),inset 0 1px 0 rgba(255,255,255,0.85) !important;overflow:hidden !important}[data-testid=\"terminal-active\"] .xterm{padding:10px 14px !important;box-sizing:border-box !important;background:transparent !important;background-color:transparent !important}[data-testid=\"terminal-active\"] .xterm-viewport,[data-testid=\"terminal-active\"] .xterm-scrollable-element,[data-testid=\"terminal-active\"] .xterm-screen{background:transparent !important;background-color:transparent !important}[data-testid=\"terminal-active\"] .xterm .xterm-rows,[data-testid=\"terminal-active\"] .xterm .xterm-rows span{font-family:\"JetBrains Mono\",\"SF Mono\",Menlo,Monaco,\"Cascadia Mono\",Consolas,\"PingFang SC\",\"Hiragino Sans GB\",\"Microsoft YaHei UI\",\"Microsoft YaHei\",monospace !important;letter-spacing:normal !important}[data-testid=\"terminal-active\"] .xterm .xterm-scrollable-element > .shadow.top,[data-testid=\"terminal-active\"] .xterm .xterm-scrollable-element > .shadow.left{box-shadow:rgba(0,0,0,0.18) 0 6px 6px -6px inset !important}[data-testid=\"terminal-active\"] .xterm .xterm-cursor.xterm-cursor-block{background-color:var(--ag-terminal-cursor) !important;color:#FFFFFF !important}[data-testid=\"terminal-active\"] .xterm .xterm-cursor.xterm-cursor-outline{outline-color:var(--ag-terminal-cursor) !important}[data-testid=\"terminal-active\"] .xterm .xterm-cursor.xterm-cursor-bar{box-shadow:2px 0 0 var(--ag-terminal-cursor) inset !important}[data-testid=\"terminal-active\"] .xterm .xterm-cursor.xterm-cursor-underline{border-bottom-color:var(--ag-terminal-cursor) !important}[data-testid=\"terminal-active\"] .xterm .xterm-selection div{background-color:var(--ag-terminal-selection) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-0{color: var(--ag-terminal-ansi-0) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-1{color: var(--ag-terminal-ansi-1) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-2{color: var(--ag-terminal-ansi-2) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-3{color: var(--ag-terminal-ansi-3) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-4{color: var(--ag-terminal-ansi-4) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-5{color: var(--ag-terminal-ansi-5) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-6{color: var(--ag-terminal-ansi-6) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-7{color: var(--ag-terminal-ansi-7) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-8{color: var(--ag-terminal-ansi-8) !important}[data-testid=\"terminal-active\"] .xterm .xterm-fg-9{color: var(--ag-terminal-ansi-9) !important}#antigravity-theme-btn:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--ring,var(--ag-accent)) !important;outline-offset:2px !important}@media (prefers-reduced-transparency:reduce){:root{--ag-surface-popover:var(--ag-surface-popover-opaque);--ag-surface-modal:var(--ag-surface-popover-opaque);--ag-popover-backdrop:none;--ag-blur-sm:none;--ag-blur-md:none;--ag-blur-lg:none;--ag-blur-lg-sat:none;--ag-blur-xl:none;--ag-blur-2xl:none;--ag-blur-2xl-sat:none}html:not([data-has-browser-hole=\"true\"]):not(:has(> body[data-has-browser-hole=\"true\"])),.bg-sidebar,.bg-sidebar div[style*=\"position: sticky\"],.bg-sidebar div[style*=\"position:sticky\"],.bg-sidebar div[data-index=\"0\"],div[class*=\"sticky\"][class*=\"top-0\"]:has(> div[class*=\"md-sticky-message-bleed\"]),div[class*=\"sticky\"][class*=\"top-0\"]:has(> h1),div[class*=\"sticky\"][class*=\"top-0\"]:has(> div > h1),body[data-has-browser-hole=\"true\"] .browser-hole-opaque:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-main-content-header]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-side-panel-strip]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-testid=\"title-menu-bar\"]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-split-sash],body[data-has-browser-hole=\"true\"] [data-pane-id]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-tiling-pane]:not([data-has-browser-hole=\"true\"]),body[data-has-browser-hole=\"true\"] [data-tiling-pane] > [data-pane-id]:not([data-has-browser-hole=\"true\"]) > :first-child,body[data-has-browser-hole=\"true\"] .agy-sheet[data-sheet-inset] [data-testid=\"tiling-splitter\"] > [data-splitter-band],body[data-has-browser-hole=\"true\"] .browser-hole-ancestor[data-has-browser-hole=\"true\"] > :not([data-has-browser-hole=\"true\"]):not([data-browser-hole]:not([data-browser-hole=\"false\"])):not(.absolute):not(.fixed):not(.bg-sidebar):not(:has(> .bg-sidebar)):not([data-testid=\"media-modal\"]):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]){background-image:none !important;background-color:var(--ag-base-bg) !important}div[class*=\"bg-card-border\"]:has([contenteditable=\"true\"]),div[class*=\"bg-card-border\"]:has(textarea),.surface-composer:has([contenteditable=\"true\"]),.surface-composer:has(textarea),[data-testid=\"pane-titlebar-toolbar\"] button,[data-testid=\"live-docked\"],[data-testid=\"voice-dock\"] div:has(> [data-testid=\"voice-dock-open\"]),[data-testid=\"voice-dock-compose\"],[data-testid=\"voice-dock-composer\"] > div,button[aria-label=\"Scroll to Bottom\"],#antigravity-theme-dropdown,[data-testid=\"media-modal-header\"] > div,[data-testid=\"media-modal-zoom-controls\"]{backdrop-filter:none !important;-webkit-backdrop-filter:none !important}}@media (prefers-reduced-motion:reduce){[data-testid=\"voice-live-pill\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"]{animation:none !important}[data-testid=\"pane-titlebar-toolbar\"] button,[data-testid=\"new-tab-search-input\"],[data-testid=\"ask-question-collapse-button\"],[data-testid=\"ask-question-dismiss-button\"]{transition-duration:0.01ms !important}}";
const DARK_DELTA_CSS = "html:not([data-has-browser-hole=\"true\"]):not(:has(> body[data-has-browser-hole=\"true\"])){background-color:var(--ag-base-bg) !important}div[class*=\"flex-col\"][class*=\"bg-sidebar\"]{border-right:1px solid var(--border) !important}.bg-sidebar{background-color:var(--sidebar) !important}.bg-sidebar div[style*=\"position: sticky\"],.bg-sidebar div[style*=\"position:sticky\"],.bg-sidebar div[data-index=\"0\"]{width:100% !important;margin:0 !important;box-sizing:border-box !important;background-color:var(--ag-surface-popover-opaque) !important;background-image:var(--sidebar-unified-bg) !important;background-position:0 0 !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border:none !important;box-shadow:none !important;z-index:30 !important}.bg-sidebar [class*=\"bg-border\"],.bg-sidebar hr,div[class*=\"bg-border\"]{background-color:rgba(255,255,255,0.08) !important}.bg-sidebar a[href=\"/\"]{background:rgba(var(--ag-accent-rgb),0.14) !important;border:1px solid rgba(255,255,255,0.14) !important;color:var(--foreground) !important;box-shadow:0 2px 8px rgba(0,0,0,0.25) !important}.bg-sidebar button:not([data-testid=\"title-menu-bar-option\"]):hover,.bg-sidebar a:not([href=\"/\"]):hover,.bg-sidebar [role=\"button\"]:not([data-testid=\"title-menu-bar-option\"]):hover{background-color:rgba(255,255,255,0.08) !important}.bg-sidebar,.bg-sidebar *{color:var(--foreground) !important}.bg-sidebar svg{color:var(--primary) !important;opacity:0.88}.bg-sidebar [class*=\"text-muted\"],.bg-sidebar [class*=\"text-sidebar-muted\"]{color:var(--muted-foreground) !important}@layer theme{[data-testid^=\"conversation-row-\"]:hover,[data-testid^=\"conversation-row-\"]:focus-within,.agy-sidebar-row:hover,.agy-sidebar-row:focus-within{--row-bg:rgba(255,255,255,0.08) !important}[data-testid^=\"conversation-row-\"][data-selected=\"true\"],.agy-sidebar-row[data-selected=\"true\"]{--row-bg:color-mix(in srgb,var(--primary) 20%,transparent) !important}}[data-testid^=\"conversation-row-\"]:hover,[data-testid^=\"conversation-row-\"]:focus-within,.agy-sidebar-row:hover,.agy-sidebar-row:focus-within{background-color:rgba(255,255,255,0.08) !important}[data-testid^=\"conversation-row-\"][data-selected=\"true\"],.agy-sidebar-row[data-selected=\"true\"]{background-color:rgba(var(--ag-accent-rgb),0.20) !important;box-shadow:none !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"])::before{background:none !important;background-image:none !important;box-shadow:none !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) button{background-color:transparent !important;border-radius:9999px !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) button:hover{background-color:rgba(255,255,255,0.12) !important;box-shadow:none !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) svg{color:var(--secondary-foreground) !important;opacity:0.85 !important;transition:opacity 0.15s ease,color 0.15s ease !important}:is([data-testid^=\"conversation-row-\"],[data-testid=\"conversation-row-history\"]) :is(.agy-row-actions,[class*=\"top-0 bottom-0\"]) button:hover svg{color:var(--foreground) !important;opacity:1 !important}[data-testid=\"title-menu-bar\"]{border-bottom:1px solid var(--border) !important}div[class*=\"absolute\"][class*=\"left-0\"][class*=\"top-0\"] button,div[class*=\"absolute\"][class*=\"right-0\"][class*=\"top-0\"] button{color:var(--secondary-foreground) !important}div[class*=\"absolute\"][class*=\"left-0\"][class*=\"top-0\"] button:hover,div[class*=\"absolute\"][class*=\"right-0\"][class*=\"top-0\"] button:hover{background-color:rgba(255,255,255,0.10) !important}[data-testid=\"title-menu-bar\"] [data-testid=\"title-menu-bar-item\"]{color:var(--secondary-foreground) !important}[data-testid=\"title-menu-bar\"] [data-testid=\"title-menu-bar-item\"]:hover{background:rgba(255,255,255,0.10) !important}[data-testid=\"pane-titlebar-toolbar\"] button:is([data-testid^=\"open-editor-\"],[data-testid=\"install-editor\"],[data-testid=\"editor-loading\"]){background:rgba(255,255,255,0.08) !important;border:1px solid var(--border) !important;border-radius:6px !important;box-shadow:none !important;color:var(--foreground) !important}[data-testid=\"pane-titlebar-toolbar\"] button:is([data-testid^=\"open-editor-\"],[data-testid=\"install-editor\"],[data-testid=\"editor-loading\"]):hover{background:rgba(255,255,255,0.14) !important}div[class*=\"bg-card-border\"]:has([contenteditable=\"true\"]),div[class*=\"bg-card-border\"]:has(textarea),.surface-composer:has([contenteditable=\"true\"]),.surface-composer:has(textarea){background:rgba(15,23,42,0.74) !important;border:1px solid rgba(255,255,255,0.14) !important;box-shadow:0 8px 28px rgba(0,0,0,0.45),inset 0 1px 0 rgba(255,255,255,0.08) !important}div[class*=\"bg-card-border\"] > div[class*=\"bg-card\"]:not([data-mention-menu]):not([role=\"listbox\"]),div[class*=\"bg-card-border\"]:has(textarea) > div[class*=\"bg-card\"]:not([data-mention-menu]):not([role=\"listbox\"]),.surface-composer > .surface-composer-card:not([data-mention-menu]):not([role=\"listbox\"]){background:transparent !important;box-shadow:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important}div[data-mention-menu],div[class*=\"bg-card-border\"] div[data-mention-menu],div[role=\"listbox\"][data-mention-menu],div[aria-label=\"Mentions\"],div[aria-label=\"Typeahead menu\"],div:has(> [id*=\"typeahead-item\"]){background-color:var(--ag-surface-popover) !important;background:var(--ag-surface-popover) !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--foreground) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-popover) !important}div[data-mention-menu] [role=\"option\"]{color:var(--foreground) !important}div[data-mention-menu] [role=\"option\"][aria-selected=\"true\"],div[data-mention-menu] [role=\"option\"]:hover,div[data-mention-menu] [role=\"option\"] > div:hover,div[data-mention-menu] [role=\"option\"] > div[class*=\"bg-secondary\"]{background-color:rgba(var(--ag-accent-rgb),0.16) !important}div[data-mention-menu] [role=\"option\"] svg{color:var(--secondary-foreground) !important}div[data-mention-menu] [class*=\"opacity-50\"],div[data-mention-menu] [class*=\"text-muted\"]{color:var(--muted-foreground) !important}[data-testid=\"user-input-step\"] div[class*=\"bg-card-border\"]{background:var(--ag-surface-user-bubble) !important;box-shadow:0 3px 14px rgba(0,0,0,0.30),inset 0 0 0 1px rgba(var(--ag-accent-rgb),0.25) !important}[data-testid=\"user-input-step\"] div[class*=\"bg-card-border\"] > div[class*=\"bg-card\"]{background:var(--ag-surface-user-bubble) !important;box-shadow:none !important}[data-testid=\"user-input-step\"],[data-testid=\"user-input-step\"] *{color:var(--foreground) !important}[data-testid=\"user-input-step\"] [class*=\"user-input-buttons-container\"]{background:var(--ag-surface-user-bubble) !important;background-color:var(--ag-surface-user-bubble) !important;box-shadow:0 0 20px 10px var(--ag-surface-user-bubble) !important}[data-testid=\"user-input-step\"] [class*=\"user-input-buttons-container\"] button{color:var(--secondary-foreground) !important}[data-base-ui-portal] [data-base-ui-focusable]:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-base-ui-portal] [class*=\"bg-card\"]:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-base-ui-portal] div[role=\"presentation\"]:not(.settings-modal-container,.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-base-ui-inert],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"]) > div:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],:has(> :is([role=\"menu\"],[role=\"listbox\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],.settings-modal-container,[data-menu-popup],[data-select-popup],[data-popover-popup],[data-combobox-popup],[data-tooltip-popup],[data-dialog-popup],[data-alert-dialog-popup],[data-popup])),[data-testid=\"media-modal-zoom-controls\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-base-ui-portal] > div:not(.settings-modal-container,.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-base-ui-inert],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"]) > div:not(.settings-modal-container):not([role=\"dialog\"]):not([role=\"alertdialog\"]):not([aria-modal=\"true\"]):not([data-dialog-popup]):not([data-alert-dialog-popup]):not(.settings-modal-container *,[aria-label=\"Settings\"],[aria-label=\"Settings\"] *,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-select-positioner],[data-menu-positioner],[data-popover-positioner],[data-combobox-positioner],[data-tooltip-positioner],[data-viewport],[data-dialog-viewport],[data-alert-dialog-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],:has(> :is([role=\"menu\"],[role=\"listbox\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],.settings-modal-container,[data-menu-popup],[data-select-popup],[data-popover-popup],[data-combobox-popup],[data-tooltip-popup],[data-dialog-popup],[data-alert-dialog-popup],[data-popup])),[data-testid=\"media-modal-zoom-controls\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),:is(div[class*=\"animate-slideIn\"][class*=\"bg-card\"],div[class*=\"w-72\"][class*=\"bg-card\"],[role=\"tooltip\"]:not([data-closed]),.compact-tooltip,[data-radix-tooltip-content],[data-radix-hover-card-content],[data-radix-popover-content],[data-radix-popper-content-wrapper] [data-radix-hover-card-content],[data-radix-popper-content-wrapper] [data-radix-popover-content],[data-radix-popper-content-wrapper] [data-side],[data-sonner-toast],[data-radix-toast-root],div[class*=\"bubble-menu\"],div[class*=\"floating-menu\"],div[class*=\"floating-toolbar\"],div[class*=\"selection-toolbar\"],div.selection-quote-popup > div,div[class*=\"selection-popup\"] > div,div:has(> [data-testid=\"selection-quote-button\"]),div[role=\"toolbar\"]:not([data-testid=\"user-input-step\"] *,[data-testid=\"media-modal-zoom-controls\"]),div[class*=\"rounded\"]:has(> button[data-tooltip-id*=\"quote\"]),div[class*=\"rounded\"]:has(> button[data-tooltip-id*=\"explain\"]),div:has(> [data-testid=\"conversation-preview\"])):not([data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),[data-floating-ui-portal] > div:not(.settings-modal-container,.settings-modal-backdrop,[data-closed],[data-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-tooltip-backdrop],[data-drawer-backdrop],[data-positioner],[data-viewport],[data-base-ui-inert],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[style*=\"width: 100vw\"],[style*=\"height: 100vh\"],[class*=\"top-0\"][class*=\"bottom-0\"],[style*=\"top: 0\"][style*=\"bottom: 0\"],[style*=\"top:0\"][style*=\"bottom:0\"],:has(> :is([role=\"menu\"],[role=\"listbox\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],.settings-modal-container,[data-menu-popup],[data-select-popup],[data-popover-popup],[data-combobox-popup],[data-tooltip-popup],[data-dialog-popup],[data-alert-dialog-popup],[data-popup])),[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *){background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--foreground) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-tooltip) !important}:is([role=\"menu\"],[role=\"listbox\"],div[role=\"menu\"],[data-base-ui-portal] [role=\"menu\"],[data-base-ui-portal] [role=\"menu\"] [role=\"menu\"],[cmdk-root],[cmdk-list],[data-radix-menu-content],[data-radix-dropdown-menu-content],[data-radix-context-menu-content],[data-radix-select-content]):not([data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),:is([data-popover-popup],[data-menu-popup],[data-select-popup],[data-combobox-popup],[data-popup],[popover]:popover-open,[class*=\"bg-popover\"],[data-radix-popper-content-wrapper] > div):not([data-closed],.settings-modal-container,.settings-modal-backdrop,[data-backdrop],[data-select-backdrop],[data-menu-backdrop],[data-popover-backdrop],[data-combobox-backdrop],[data-dialog-backdrop],[data-alert-dialog-backdrop],[role=\"presentation\"],[aria-hidden=\"true\"],[inert],[class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *){background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--foreground) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-popover) !important}:is([role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],dialog[open],[data-dialog-popup],[data-alert-dialog-popup],[data-radix-dialog-content],[data-radix-alert-dialog-content],div[class*=\"animate-modalFadeIn\"]:not(:has([data-testid=\"mermaid-lightbox-viewport\"]))):not([class*=\"inset-0\"],[style*=\"inset: 0\"],[style*=\"inset:0\"],[class*=\"w-screen\"],[class*=\"h-screen\"],[data-closed],.settings-modal-container,[aria-label=\"Settings\"],[data-testid^=\"overview-panel-host-\"],[data-testid=\"media-modal\"],[data-testid=\"media-modal\"] *),:is([class*=\"fixed\"][class*=\"inset-0\"]):is([class*=\"z-50\"],[class*=\"z-40\"],[class*=\"z-[\"],[class*=\"items-center\"],[class*=\"bg-black\"],[class*=\"animate-backdropFadeIn\"],[class*=\"animate-modalFadeIn\"],[role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"]):not(#root):not(#root > div):not(.agy-shell):not(.agy-sheet):not(.agy-inset-shell):not([data-testid=\"media-modal\"]):not([data-testid=\"media-modal\"] *):not(.settings-modal-backdrop):not(:has(.settings-modal-container)):not(:has([aria-label=\"Settings\"])):not(:has([data-testid=\"mermaid-lightbox-viewport\"])) > div:is([class*=\"rounded-\"],[class*=\"bg-card\"],[class*=\"bg-background\"],[class*=\"bg-popover\"],[class*=\"shadow-\"],[class*=\"border\"]):not([class*=\"inset-0\"]):not([class*=\"pointer-events-none\"]):not([data-testid=\"media-modal\"]):not(.settings-modal-container){background-color:var(--ag-surface-modal) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--foreground) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-popover) !important}:is([role=\"dialog\"],[role=\"alertdialog\"],[aria-modal=\"true\"],dialog[open],[data-dialog-popup],[data-alert-dialog-popup],[data-radix-dialog-content],[data-radix-alert-dialog-content]):not(.settings-modal-container):not([aria-label=\"Settings\"]):not([data-testid^=\"overview-panel-host-\"]):not([data-testid=\"media-modal\"]) button:not([class*=\"bg-primary\"]):not([class*=\"bg-destructive\"]):not([class*=\"bg-red-\"]):not([class*=\"bg-blue-\"]):not(:disabled):is(:hover,:focus-visible){background-color:rgba(255,255,255,0.12) !important}[data-testid=\"title-menu-bar\"] [class*=\"border-menu-border\"],[data-testid=\"title-menu-bar\"] div[class*=\"bg-sidebar\"],[data-testid=\"title-menu-bar\"] [role=\"menu\"]{background-color:var(--ag-surface-popover) !important;background-image:none !important;backdrop-filter:var(--ag-popover-backdrop) !important;-webkit-backdrop-filter:var(--ag-popover-backdrop) !important;color:var(--foreground) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-popover) !important}[role=\"menuitem\"],[role=\"option\"],[data-testid=\"title-menu-bar-option\"]{color:var(--foreground) !important}[role=\"menuitem\"]:hover,[role=\"option\"]:hover,[role=\"option\"][aria-selected=\"true\"],[cmdk-item][data-selected=\"true\"],[cmdk-item]:hover,[data-highlighted]{background-color:rgba(var(--ag-accent-rgb),0.16) !important;border-radius:6px !important}[data-testid=\"title-menu-bar\"] button[data-testid=\"title-menu-bar-option\"]:hover,[data-testid=\"title-menu-bar\"] button[data-testid=\"title-menu-bar-option\"]:focus-visible,div[class*=\"bg-sidebar\"] button[data-testid=\"title-menu-bar-option\"]:hover,div[class*=\"bg-sidebar\"] button[data-testid=\"title-menu-bar-option\"]:focus-visible,[data-testid=\"title-menu-bar\"] [data-testid=\"title-menu-bar-option\"]:hover,[data-testid=\"title-menu-bar-option\"]:hover{background-color:rgba(var(--ag-accent-rgb),0.18) !important;border-radius:6px !important}[data-testid^=\"overview-panel-host-\"],[data-testid=\"overview-panel\"],[data-testid=\"aux-pane-new-tab-view\"],[data-testid=\"side-panel-new-tab-view\"],[data-testid^=\"aux-pane-new-tab-\"],[data-testid^=\"side-panel-new-tab-\"]{--overview-item-hover:rgba(var(--ag-accent-rgb),0.18);--muted:var(--overview-item-hover) !important;--secondary:var(--overview-item-hover) !important;--color-muted:var(--overview-item-hover) !important;--color-secondary:var(--overview-item-hover) !important}[data-testid=\"context-usage-panel\"]{--context-track:rgba(255,255,255,0.10);--muted:rgba(255,255,255,0.10) !important;--color-muted:rgba(255,255,255,0.10) !important}[data-testid=\"browser-omnibox-pill\"],[data-testid=\"browser-url-input\"]:not([data-testid=\"browser-omnibox-pill\"] *){background-color:rgba(15,23,42,0.56) !important;border-color:rgba(var(--ag-accent-rgb),0.24) !important;box-shadow:inset 0 1px 2px rgba(0,0,0,0.24) !important}[data-testid=\"browser-omnibox-pill\"]:focus-within,[data-testid=\"browser-url-input\"]:focus:not([data-testid=\"browser-omnibox-pill\"] *),[data-testid=\"browser-url-input\"]:focus-visible:not([data-testid=\"browser-omnibox-pill\"] *),[data-testid=\"browser-url-input\"]:focus-within:not([data-testid=\"browser-omnibox-pill\"] *),[data-testid=\"new-tab-search-input\"]:focus,[data-testid=\"new-tab-search-input\"]:focus-visible,[data-testid=\"new-tab-search-input\"]:focus-within{background-color:var(--ag-surface-popover-opaque) !important;border-color:rgba(var(--ag-accent-rgb),0.62) !important;box-shadow:0 0 0 3px rgba(var(--ag-accent-rgb),0.18) !important}[data-testid=\"builtin-browser-pane\"] [data-testid=\"url-security-indicator\"],[data-testid=\"builtin-browser-pane\"] [data-testid=\"url-security-pending\"]{border-radius:9999px !important;background-color:rgba(255,255,255,0.08) !important;color:var(--foreground) !important}[data-testid=\"builtin-browser-pane\"] [data-testid=\"url-security-indicator\"]:hover{background-color:rgba(255,255,255,0.14) !important}button[aria-label=\"Scroll to Bottom\"],button[aria-label*=\"Scroll to bottom\" i],button[aria-label*=\"bottom\" i]:has(svg){background-color:var(--ag-surface-popover) !important;color:var(--foreground) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-floating) !important}button[aria-label=\"Scroll to Bottom\"]:hover,button[aria-label*=\"Scroll to bottom\" i]:hover{background-color:var(--ag-surface-popover) !important;box-shadow:0 8px 22px rgba(0,0,0,0.65) !important}button[aria-label=\"Scroll to Bottom\"] svg,button[aria-label*=\"Scroll to bottom\" i] svg{color:var(--foreground) !important}[data-base-ui-portal] [data-base-ui-focusable] [class*=\"text-muted\"],[data-base-ui-portal] [class*=\"bg-card\"] [class*=\"text-muted\"],[data-radix-hover-card-content] [class*=\"text-muted\"],[data-radix-popper-content-wrapper] [data-side] [class*=\"text-muted\"]{color:var(--muted-foreground) !important}div[class*=\"bubble-menu\"] [class*=\"bg-border\"],div[class*=\"floating-\"] [class*=\"bg-border\"],div[class*=\"selection-popup\"] [class*=\"bg-border\"],[data-base-ui-portal] [class*=\"bg-border\"],[data-base-ui-portal] [role=\"separator\"],[role=\"menu\"] [role=\"separator\"],[role=\"listbox\"] [role=\"separator\"],[data-popover-popup] [role=\"separator\"],[data-menu-popup] [role=\"separator\"],[data-base-ui-portal] hr{background-color:rgba(255,255,255,0.08) !important;border-color:rgba(255,255,255,0.08) !important}.settings-modal-container,[role=\"dialog\"][aria-label=\"Settings\"]{--settings-dialog-bg:var(--ag-surface-popover-opaque);--settings-text:var(--ag-fg);--settings-text-muted:var(--ag-fg-muted);--settings-accent-rgb:var(--ag-accent-rgb);--settings-accent:var(--ag-accent);--settings-accent-deep:var(--ag-fg);--settings-card-bg:rgba(255,255,255,0.045);--settings-card-border:rgba(255,255,255,0.10);--settings-card-shadow:0 1px 2px rgba(0,0,0,0.28);--settings-row-hover:rgba(var(--ag-accent-rgb),0.10);--settings-control-bg:rgba(255,255,255,0.08);--settings-control-bg-hover:rgba(var(--ag-accent-rgb),0.16);--settings-control-border:rgba(255,255,255,0.14);--settings-control-top:rgba(255,255,255,0.07);--settings-control-bottom:rgba(255,255,255,0);--settings-control-inset:inset 0 1px 0 rgba(255,255,255,0.06);--settings-control-shadow:0 1px 2px rgba(0,0,0,0.25);--settings-focus-ring:rgba(var(--ag-accent-rgb),0.28);--settings-nav-active-bg:rgba(var(--ag-accent-rgb),0.20);--settings-nav-hover-bg:rgba(255,255,255,0.08);--settings-nav-active-border:rgba(var(--ag-accent-rgb),0.38);--settings-track-bg:rgba(0,0,0,0.28);--settings-track-border:rgba(255,255,255,0.12);--settings-track-inset:inset 0 1px 2px rgba(0,0,0,0.30);--settings-pressed-bg:rgba(var(--ag-accent-rgb),0.26);--settings-pressed-fg:#FFFFFF;--settings-pressed-shadow:0 1px 3px rgba(0,0,0,0.35);--settings-badge-bg:rgba(var(--ag-accent-rgb),0.20);--settings-badge-fg:var(--ag-fg);--settings-badge-border:rgba(var(--ag-accent-rgb),0.34);--settings-switch-off:rgba(255,255,255,0.18);--settings-switch-thumb:#FFFFFF;--settings-switch-thumb-shadow:0 1px 2px rgba(0,0,0,0.45);--settings-code-bg:rgba(0,0,0,0.26);--settings-code-border:rgba(255,255,255,0.12);--settings-code-fg:var(--ag-fg);--settings-picker-border:rgba(255,255,255,0.20);--settings-dialog-shadow:0 24px 64px rgba(0,0,0,0.55);--secondary:rgba(255,255,255,0.08) !important;--secondary-foreground:var(--ag-fg) !important;--border:rgba(255,255,255,0.14) !important;--sidebar-secondary:rgba(var(--ag-accent-rgb),0.20) !important;--sidebar-muted:rgba(255,255,255,0.08) !important;--color-secondary:rgba(255,255,255,0.08) !important;--color-secondary-foreground:var(--ag-fg) !important;--color-border:rgba(255,255,255,0.14) !important;--color-sidebar-secondary:rgba(var(--ag-accent-rgb),0.20) !important;--color-sidebar-muted:rgba(255,255,255,0.08) !important;--sidebar-border:rgba(255,255,255,0.10) !important;--muted:var(--settings-row-hover) !important;--color-muted:var(--settings-row-hover) !important}[data-testid=\"voice-call-controls\"],[data-testid=\"voice-dock\"],[data-testid=\"voice-speed-panel\"],[data-popover-popup]:has([data-testid=\"voice-speed-panel\"]),[data-testid=\"voice-picker\"],[data-testid=\"voice-mic-warning\"],[data-testid=\"voice-mic-switched\"],[data-testid=\"voice-error-tip\"],[data-testid=\"voice-live-pill\"],[data-testid=\"voice-start-button\"],[data-testid=\"voice-mute-button\"],[data-testid=\"voice-call-agent-mute\"],[data-testid=\"voice-call-speed\"],[data-testid=\"voice-call-collapse\"],[data-testid=\"voice-call-end\"],[data-testid=\"voice-dock-end\"],[data-testid=\"voice-dock-send\"],[data-testid=\"voice-dock-compose\"],[data-testid=\"voice-dock-composer\"]{--voice-pill-bg:rgba(15,23,42,0.61);--voice-pill-hover:rgba(15,23,42,0.73);--voice-pill-border:rgba(var(--ag-accent-rgb),0.32);--voice-pill-shadow:0 2px 6px rgba(0,0,0,0.36),inset 0 1px 0 rgba(255,255,255,0.06);--voice-chip-bg:rgba(15,23,42,0.55);--voice-chip-hover:rgba(15,23,42,0.68);--voice-chip-border:rgba(var(--ag-accent-rgb),0.25);--voice-chip-shadow:0 1px 3px rgba(0,0,0,0.32);--voice-panel-bg:rgba(15,23,42,0.67);--voice-panel-border:rgba(var(--ag-accent-rgb),0.32);--voice-panel-gradient:linear-gradient(180deg,rgba(15,23,42,0.72) 0%,rgba(15,23,42,0.64) 100%);--voice-panel-shadow:0 12px 32px rgba(0,0,0,0.56),inset 0 1px 0 rgba(255,255,255,0.06);--voice-line:rgba(var(--ag-accent-rgb),0.48);--voice-track-bg:rgba(var(--ag-accent-rgb),0.14);--voice-track-border:rgba(var(--ag-accent-rgb),0.30);--voice-thumb-bg:rgba(15,23,42,0.75);--voice-card-bg:rgba(15,23,42,0.75);--voice-card-border:var(--ag-popover-border);--voice-card-shadow:var(--ag-shadow-popover);--voice-pressed-fg:rgba(15,23,42,0.75);--voice-pressed-border:rgba(255,255,255,0.13)}[data-testid=\"live-docked\"]{--voice-line:rgba(var(--ag-accent-rgb),0.48);--voice-panel-bg:rgba(15,23,42,0.67);--voice-panel-border:rgba(var(--ag-accent-rgb),0.32);--voice-panel-gradient:linear-gradient(180deg,rgba(15,23,42,0.72) 0%,rgba(15,23,42,0.64) 100%);--voice-panel-shadow:0 12px 32px rgba(0,0,0,0.56),inset 0 1px 0 rgba(255,255,255,0.06)}[data-testid=\"send-button\"]:disabled,button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):disabled{background:rgba(255,255,255,0.08) !important;color:var(--muted-foreground) !important;border:1px solid rgba(255,255,255,0.12) !important;opacity:1 !important;box-shadow:none !important}[data-testid=\"send-button\"]:not(:disabled),button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):not(:disabled){background:var(--ag-accent-solid) !important;color:#FFFFFF !important;border:1px solid rgba(255,255,255,0.22) !important;box-shadow:0 4px 12px rgba(0,0,0,0.35) !important;opacity:1 !important}[data-testid=\"send-button\"]:not(:disabled):hover,button[data-tooltip-id=\"input-send-button-send-tooltip\"]:not([aria-label*=\"Cancel\" i]):not(:disabled):hover{background:var(--ag-accent-solid) !important;filter:brightness(1.08);box-shadow:0 6px 16px rgba(0,0,0,0.42) !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"]{background-color:rgba(255,255,255,0.06) !important;background-image:none !important;color:var(--muted-foreground) !important;border:1px solid rgba(255,255,255,0.12) !important;border-radius:9999px !important;box-shadow:none !important;opacity:1 !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"]:hover{background-color:rgba(255,255,255,0.12) !important;color:var(--ag-accent) !important;border-color:rgba(var(--ag-accent-rgb),0.40) !important;box-shadow:0 2px 8px rgba(0,0,0,0.36) !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"]:disabled{background-color:rgba(255,255,255,0.04) !important;color:var(--muted-foreground) !important;opacity:0.45 !important;box-shadow:none !important}button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-recording=\"true\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-state=\"recording\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-state=\"active\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][data-active=\"true\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"][aria-pressed=\"true\"],button[data-tooltip-id=\"input-send-button-record-tooltip\"].bg-red-500{background-color:#EF4444 !important;border-color:rgba(255,255,255,0.55) !important;box-shadow:0 0 0 3px rgba(239,68,68,0.18),0 2px 10px rgba(239,68,68,0.40) !important}[data-testid=\"overlay-scrollbar\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"] [data-testid=\"overlay-scrollbar-thumb\"],.md-table-scroll::-webkit-scrollbar-thumb,[data-testid=\"conversation-navigator-turn\"] > span,[data-testid=\"conversation-navigator-group\"] > span{background-color:rgba(var(--ag-accent-rgb),0.42) !important}[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"][data-expanded=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"][data-hovered=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"][data-dragging=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"]:hover [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"vertical\"] [data-testid=\"overlay-scrollbar-thumb\"]:hover,[data-testid=\"conversation-navigator-turn\"][data-active=\"true\"] > span,[data-testid=\"conversation-navigator-turn\"]:hover > span,[data-testid=\"conversation-navigator-turn\"]:focus-visible > span,[data-testid=\"conversation-navigator-turn\"][data-popup-open] > span,[data-testid=\"conversation-navigator-group\"]:hover > span,[data-testid=\"conversation-navigator-group\"]:focus-visible > span,[data-testid=\"conversation-navigator-group\"][data-popup-open] > span{background:var(--ag-scrollbar-v) !important;box-shadow:0 0 6px rgba(var(--ag-accent-rgb),0.35) !important}[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"][data-expanded=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"][data-hovered=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"][data-dragging=\"true\"] [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"]:hover [data-testid=\"overlay-scrollbar-thumb\"],[data-testid=\"overlay-scrollbar\"][data-orientation=\"horizontal\"] [data-testid=\"overlay-scrollbar-thumb\"]:hover,.md-table-scroll::-webkit-scrollbar-thumb:hover,.md-table-scroll::-webkit-scrollbar-thumb:active{background:var(--ag-scrollbar-h) !important;box-shadow:0 0 6px rgba(var(--ag-accent-rgb),0.35) !important}:is(.agy-aux-tab,button[data-tab-id]){color:var(--foreground) !important}:is(.agy-aux-tab,button[data-tab-id])[class*=\"bg-secondary\"]{background-color:rgba(0,0,0,0.55) !important;border:1px solid rgba(255,255,255,0.10) !important;box-shadow:0 2px 8px rgba(0,0,0,0.35) !important;color:var(--foreground) !important}:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]):hover{background-color:rgba(0,0,0,0.28) !important}:is(.agy-aux-tab,button[data-tab-id])[class*=\"bg-secondary\"] :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]),:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]):hover :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]),:is(.agy-aux-tab,button[data-tab-id]):not([class*=\"bg-secondary\"]):focus-within :is(.agy-hover-actions,> div[class*=\"absolute\"][class*=\"right-0\"]){background:linear-gradient(to right,transparent 0%,rgba(255,255,255,0.08) 32%,rgba(255,255,255,0.18) 100%) !important}:is(.agy-aux-tab .agy-hover-actions button,button[data-tab-id] [role=\"button\"]){color:var(--foreground) !important;pointer-events:auto !important}:is(.agy-aux-tab .agy-hover-actions button,button[data-tab-id] [role=\"button\"]):hover{background:rgba(255,255,255,0.18) !important;color:#FFFFFF !important;box-shadow:none !important}button[data-testid=\"aux-pane-new-tab-button\"]{color:var(--foreground) !important}button[data-testid=\"aux-pane-new-tab-button\"]:hover{background-color:rgba(255,255,255,0.10) !important}html[data-ag-custom-theme][data-aux-pane-maximized=\"true\"] .agy-sheet > div.relative.flex.w-full.h-full.outline-none > div:last-child div:has(> button[data-tab-id]),html[data-ag-custom-theme][data-aux-pane-maximized=\"true\"] .agy-sheet > div.relative.flex.w-full.h-full.outline-none > div:last-child div:has(> .agy-aux-tab){background-color:var(--ag-base-bg) !important;background-image:none !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important;border-bottom-color:rgba(255,255,255,0.10) !important}[data-testid=\"mermaid-lightbox-viewport\"]{background-color:var(--ag-mermaid-viewport-bg) !important;box-shadow:0 12px 36px rgba(0,0,0,0.45) !important}div[class*=\"sticky\"][class*=\"top-0\"]:has(> h1),div[class*=\"sticky\"][class*=\"top-0\"]:has(> div > h1),div[class*=\"sticky\"][class*=\"top-0\"]:has(input[data-testid=\"history-search-input\"]),div[class*=\"sticky\"][class*=\"top-0\"]:has(input[data-testid=\"customizations-search\"]),div[class*=\"sticky\"][class*=\"top-0\"]:has([data-testid=\"file-diff-accordion-toggle\"]),div[style*=\"position: sticky\"]:has([data-testid=\"file-diff-accordion-toggle\"]){background-color:var(--ag-base-bg) !important;background-image:var(--ag-mesh) !important;background-position:0 0 !important;background-size:100vw 100vh !important;background-attachment:fixed !important;background-repeat:no-repeat !important;backdrop-filter:none !important;-webkit-backdrop-filter:none !important}div:has(> button[data-testid=\"file-diff-accordion-toggle\"]){border-bottom:1px solid var(--border) !important}div:has(> input[data-testid=\"history-search-input\"]),div:has(> input[data-testid=\"customizations-search\"]),[data-testid=\"sidecars-view\"] div.relative:has(> input){background:rgba(15,23,42,0.72) !important;border:1px solid var(--border) !important;box-shadow:0 1px 4px rgba(0,0,0,0.28) !important}div:has(> input[data-testid=\"history-search-input\"]):focus-within,div:has(> input[data-testid=\"customizations-search\"]):focus-within,[data-testid=\"sidecars-view\"] div.relative:has(> input):focus-within{background:rgba(15,23,42,0.85) !important;border-color:var(--primary) !important;box-shadow:0 0 0 2px rgba(var(--ag-accent-rgb),0.22) !important}[data-testid=\"sidecars-view\"] button:is([data-testid=\"sidecar-create-with-prompt\"],[data-testid=\"sidecar-new-button\"]){background:rgba(255,255,255,0.08) !important;border:1px solid var(--border) !important;border-radius:8px !important}[data-testid=\"sidecars-view\"] button:is([data-testid=\"sidecar-create-with-prompt\"],[data-testid=\"sidecar-new-button\"]):hover{background:rgba(255,255,255,0.14) !important}nav[data-testid=\"plugins-tabs\"],div.inline-flex.rounded-full:has(> a[href*=\"/plugins\"]){background:rgba(255,255,255,0.08) !important;backdrop-filter:var(--ag-blur-sm) !important;-webkit-backdrop-filter:var(--ag-blur-sm) !important;border:1px solid var(--border) !important;border-radius:8px !important;box-shadow:0 1px 3px rgba(0,0,0,0.20) !important}nav[data-testid=\"plugins-tabs\"] [data-testid^=\"plugins-tab-\"][aria-current=\"page\"],div.inline-flex.rounded-full:has(> a[href*=\"/plugins\"]) a[href*=\"/plugins\"].bg-background{background:rgba(255,255,255,0.16) !important;border:1px solid rgba(255,255,255,0.12) !important;border-radius:6px !important;box-shadow:0 1px 3px rgba(0,0,0,0.25) !important;color:var(--foreground) !important;font-weight:600 !important}nav[data-testid=\"plugins-tabs\"] [data-testid^=\"plugins-tab-\"]:not([aria-current=\"page\"]):hover{background:rgba(255,255,255,0.08) !important;color:var(--foreground) !important}div[class*=\"sticky\"][class*=\"top-0\"] div[class*=\"bg-card\"]:has(svg):not([class*=\"user-input-buttons-container\"]){background-color:var(--ag-surface-popover) !important;border:1px solid var(--ag-popover-border) !important;box-shadow:var(--ag-shadow-floating) !important}label[data-testid=\"ask-question-option\"]:has(input:checked),label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"],label:has(> textarea[data-testid=\"ask-question-writein\"]):has(input:checked),label:has(> div > textarea[data-testid=\"ask-question-writein\"]):has(input:checked),label[for*=\"__write_in__\"]:has(input:checked){background-color:rgba(var(--ag-accent-rgb),0.14) !important;border-color:rgba(var(--ag-accent-rgb),0.32) !important;box-shadow:none !important}label[data-testid=\"ask-question-option\"]:has(input:checked) div[class*=\"bg-border\"],label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"] div[class*=\"bg-border\"]{background-color:rgba(var(--ag-accent-rgb),0.20) !important}label[data-testid=\"ask-question-option\"]:has(input:checked) div[class*=\"bg-border\"] span,label[data-testid=\"ask-question-option\"][class~=\"bg-secondary\"] div[class*=\"bg-border\"] span{color:var(--primary) !important}label[data-testid=\"ask-question-option\"]:has(input:checked) [data-testid=\"ask-question-option-text\"]{color:var(--foreground) !important}[data-testid=\"terminal-active\"] > div:has(> .xterm){border:1px solid rgba(255,255,255,0.12) !important;box-shadow:0 4px 18px rgba(0,0,0,0.24),inset 0 1px 0 rgba(255,255,255,0.08) !important}";
const SHARED_TOKENS = {"all":{"--ag-popover-backdrop":"blur(24px) saturate(145%)","--background":"transparent !important","--card":"transparent !important","--card-border":"transparent !important","--color-background":"transparent !important","--color-card":"transparent !important","--color-card-border":"transparent !important","--color-content":"transparent !important","--color-muted":"transparent !important","--color-secondary":"transparent !important","--color-sidebar-muted":"transparent !important","--color-sidebar-secondary":"transparent !important","--content":"transparent !important","--font-mono":"\"SF Mono\", \"JetBrains Mono\", \"Fira Code\", ui-monospace, monospace","--font-sans":"-apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Inter\", \"Segoe UI\", sans-serif","--muted":"transparent !important","--secondary":"transparent !important","--sidebar-muted":"transparent !important","--sidebar-secondary":"transparent !important"},"light":{"--ag-danger":"#962b2d","--ag-popover-border":"rgba(15, 23, 42, 0.10)","--ag-shadow-floating":"0 4px 14px rgba(0, 0, 0, 0.12), 0 1px 4px rgba(0, 0, 0, 0.06)","--ag-shadow-popover":"0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.08)","--ag-shadow-tooltip":"0 8px 20px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06)","--ag-terminal-ansi-2":"#006330","--ag-terminal-ansi-3":"#794900","--ag-terminal-ansi-5":"#803072","--border":"rgba(255, 255, 255, 0.35) !important","--color-background-success":"#71b78521","--color-background-warning":"#daa75a21","--color-border":"rgba(255, 255, 255, 0.35) !important","--color-border-success":"#0063304d","--color-border-warning":"#7949004d","--color-menu-border":"rgba(15, 23, 42, 0.10) !important","--color-primary-foreground":"#f9fbfd !important","--color-ring-success":"#006330e0","--color-ring-warning":"#794900e0","--color-text-success":"#006330","--color-text-warning":"#794900","--menu-border":"rgba(15, 23, 42, 0.10) !important","--primary-foreground":"#f9fbfd !important"},"dark":{"--ag-danger":"#9f3c3e","--ag-popover-border":"rgba(255, 255, 255, 0.10)","--ag-shadow-floating":"0 6px 18px rgba(0, 0, 0, 0.52), 0 2px 6px rgba(0, 0, 0, 0.32)","--ag-shadow-popover":"0 14px 36px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.38)","--ag-shadow-tooltip":"0 8px 24px rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.34)","--ag-terminal-ansi-2":"#77d296","--ag-terminal-ansi-3":"#ecb75f","--ag-terminal-ansi-5":"#ed9edb","--border":"rgba(255, 255, 255, 0.12) !important","--color-background-success":"#056f3c24","--color-background-warning":"#92650024","--color-border":"rgba(255, 255, 255, 0.12) !important","--color-border-success":"#77d2965c","--color-border-warning":"#ecb75f5c","--color-menu-border":"rgba(255, 255, 255, 0.10) !important","--color-primary-foreground":"#fafbfd !important","--color-ring-success":"#77d296e0","--color-ring-warning":"#ecb75fe0","--color-text-success":"#77d296","--color-text-warning":"#ecb75f","--menu-border":"rgba(255, 255, 255, 0.10) !important","--primary-foreground":"#fafbfd !important"}};
const TOKEN_KEYS = ["--ag-accent","--ag-accent-deep","--ag-accent-rgb","--ag-accent-solid","--ag-base-bg","--ag-danger-hover","--ag-fg","--ag-fg-muted","--ag-fg-placeholder","--ag-fg-secondary","--ag-inline-code-bg","--ag-inline-code-border","--ag-inline-code-fg","--ag-mermaid-viewport-bg","--ag-mesh","--ag-scrollbar-h","--ag-scrollbar-v","--ag-settings-bg","--ag-spinner-1","--ag-spinner-2","--ag-spinner-3","--ag-spinner-4","--ag-surface-modal","--ag-surface-popover","--ag-surface-popover-opaque","--ag-surface-user-bubble","--ag-terminal-ansi-0","--ag-terminal-ansi-1","--ag-terminal-ansi-4","--ag-terminal-ansi-6","--ag-terminal-ansi-7","--ag-terminal-ansi-8","--ag-terminal-ansi-9","--ag-terminal-cursor","--ag-terminal-panel-bg","--ag-terminal-selection","--agy-inline-code-bg","--agy-inline-code-fg","--color-background-danger","--color-background-disabled","--color-background-info","--color-background-inverse","--color-background-primary","--color-background-secondary","--color-background-tertiary","--color-border-danger","--color-border-info","--color-border-inverse","--color-border-primary","--color-border-secondary","--color-foreground","--color-menu","--color-muted-foreground","--color-placeholder","--color-popover","--color-popover-foreground","--color-primary","--color-ring-danger","--color-ring-info","--color-ring-primary","--color-secondary-foreground","--color-sidebar","--color-text-danger","--color-text-disabled","--color-text-info","--color-text-inverse","--color-text-primary","--color-text-secondary","--color-text-tertiary","--foreground","--media-capsule-bg","--media-capsule-border","--media-capsule-fg","--media-capsule-hover","--media-modal-bg","--menu","--muted-foreground","--placeholder","--popover","--popover-foreground","--primary","--secondary-foreground","--selection","--shell","--sidebar","--sidebar-unified-bg","--terminal-bg"];
const PRIMARY_TOKEN_IDX = TOKEN_KEYS.indexOf('--primary');
const THEMES = [{"id":"orbital","variantIdLight":"antigravity-light","variantIdDark":"antigravity-dark","name":"星轨云瓷","nameDark":"星轨岩板","titlebarColor":"#ecf1f5","titlebarColorDark":"#10151c","symbolColor":"#192028","symbolColorDark":"#dee4e9","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-orbital\" x1=\"2\" y1=\"2\" x2=\"14\" y2=\"14\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#86C1FF\"/><stop offset=\"55%\" stop-color=\"#3B82F6\"/><stop offset=\"100%\" stop-color=\"#6366F1\"/></linearGradient></defs><ellipse cx=\"8\" cy=\"8\" rx=\"6.2\" ry=\"2.7\" transform=\"rotate(-28 8 8)\" stroke=\"url(#ag-svg-orbital)\" stroke-width=\"1.45\"/><circle cx=\"8\" cy=\"8\" r=\"2.3\" fill=\"url(#ag-svg-orbital)\"/><circle cx=\"12.5\" cy=\"5.5\" r=\"1.1\" fill=\"#5CD0DC\"/></svg>","t":["#005697","#004981","0, 86, 151","#005697","#f5f9fc","#962b2d","#192028","#5c636a","#5c636a","#383f47","#69a0d81f","rgba(0, 86, 151, 0.24)","#005697","#f5f9fc","linear-gradient(180deg, #ecf1f5 0px, #ecf1f5 34px, rgba(236, 241, 245, 0) 96px), radial-gradient(circle at 18% 18%, rgba(76, 157, 235, 0.16) 0%, transparent 48%), radial-gradient(circle at 82% 18%, rgba(54, 184, 197, 0.12) 0%, transparent 45%), radial-gradient(circle at 84% 82%, rgba(152, 137, 227, 0.12) 0%, transparent 50%), linear-gradient(135deg, #f7fafd 0%, #f0f5fa 52%, #e8eff4 100%)","linear-gradient(90deg, rgba(31, 116, 191, 0.88) 0%, rgba(0, 132, 143, 0.88) 50%, rgba(117, 100, 189, 0.88) 100%)","linear-gradient(180deg, rgba(31, 116, 191, 0.88) 0%, rgba(0, 132, 143, 0.88) 50%, rgba(117, 100, 189, 0.88) 100%)","#f5f9fc","#066bb8","#007781","#6a57b3","#007b3d","rgba(249, 252, 254, 1)","rgba(249, 252, 254, 1)","#f9fcfe","#fdfeff","#192028","#962b2d","#005697","#005f67","#ecf1f5","#383f47","#85171e","#005697","linear-gradient(135deg, rgba(0, 86, 151, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#69a0d847","#69a0d81f","#005697","#e78a8421","#eff3f7","#69a0d821","#192028","#f5f9fc","#ecf1f5","#eff3f7","#962b2d4d","#0056974d","#f9fbfd","#97a0a7","#bbc3c9","#192028 !important","rgba(249, 252, 254, 1) !important","#5c636a !important","#5c636a !important","rgba(249, 252, 254, 1) !important","#192028 !important","#005697 !important","#962b2de0","#005697e0","#005697","#192028 !important","#ecf1f5 !important","#962b2d","#5c636aa6","#005697","#f9fbfd","#192028","#383f47","#5c636a","#192028 !important","rgba(250, 253, 255, 0.9) !important","rgba(0, 86, 151, 0.28) !important","#192028 !important","rgba(0, 86, 151, 0.14) !important","#d9dfe4 !important","rgba(249, 252, 254, 1) !important","#5c636a !important","#5c636a !important","rgba(249, 252, 254, 1) !important","#192028 !important","#005697 !important","#192028 !important","#00569738 !important","#ecf1f5 !important","#ecf1f5 !important","linear-gradient(0deg, rgba(235, 241, 247, 0.35), rgba(235, 241, 247, 0.35)), var(--ag-mesh)","#f5f9fc !important"],"td":["#86c1ff","#86c1ff","134, 193, 255","#1164a9","#10151c","#ffa09c","#dee4e9","#9da4ac","#9da4ac","#c8ced5","#2266a424","rgba(134, 193, 255, 0.28)","#86c1ff","#161b22","linear-gradient(180deg, #10151c 0px, #10151c 34px, rgba(16, 21, 28, 0) 96px), radial-gradient(circle at 18% 18%, rgba(50, 132, 208, 0.18) 0%, transparent 48%), radial-gradient(circle at 82% 16%, rgba(0, 152, 164, 0.12) 0%, transparent 44%), radial-gradient(circle at 84% 82%, rgba(117, 99, 192, 0.14) 0%, transparent 50%), linear-gradient(135deg, #0a0f14 0%, #10151c 50%, #161b22 100%)","linear-gradient(90deg, rgba(134, 193, 255, 0.92) 0%, rgba(92, 208, 220, 0.92) 50%, rgba(189, 179, 255, 0.92) 100%)","linear-gradient(180deg, rgba(134, 193, 255, 0.92) 0%, rgba(92, 208, 220, 0.92) 50%, rgba(189, 179, 255, 0.92) 100%)","#10151c","#86c1ff","#5cd0dc","#bdb3ff","#77d296","rgba(21, 26, 33, 1)","rgba(21, 26, 33, 1)","#151a21","#1a2028","#1d2229","#ffa09c","#86c1ff","#5cd0dc","#c8ced5","#9da4ac","#ffb8b5","#86c1ff","linear-gradient(135deg, rgba(134, 193, 255, 0.08) 0%, rgba(12, 17, 23, 0.72) 100%)","#2266a447","#2266a424","#86c1ff","#8d363824","#1d2229","#2266a424","#dee4e9","#161b22","#10151c","#1d2229","#ffa09c5c","#86c1ff5c","#10151c","#767c85","#61676f","#dee4e9 !important","rgba(21, 26, 33, 1) !important","#9da4ac !important","#9da4ac !important","rgba(21, 26, 33, 1) !important","#dee4e9 !important","#86c1ff !important","#ffa09ce0","#86c1ffe0","#86c1ff","#dee4e9 !important","#10151c !important","#ffa09c","#9da4aca6","#86c1ff","#10151c","#dee4e9","#c8ced5","#9da4ac","#dee4e9 !important","rgba(16, 21, 28, 0.84) !important","rgba(134, 193, 255, 0.3) !important","#dee4e9 !important","rgba(134, 193, 255, 0.22) !important","#070a10 !important","rgba(21, 26, 33, 1) !important","#9da4ac !important","#9da4ac !important","rgba(21, 26, 33, 1) !important","#dee4e9 !important","#86c1ff !important","#dee4e9 !important","#86c1ff38 !important","#10151c !important","#10151c !important","linear-gradient(0deg, rgba(13, 18, 24, 0.35), rgba(13, 18, 24, 0.35)), var(--ag-mesh)","#10151c !important"]},{"id":"prism","variantIdLight":"antigravity-prism-light","variantIdDark":"antigravity-prism-dark","name":"流光棱镜","nameDark":"暗夜棱光","titlebarColor":"#e7effb","titlebarColorDark":"#0e1622","symbolColor":"#172130","symbolColorDark":"#dfe4ec","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-prism\" x1=\"1\" y1=\"1\" x2=\"15\" y2=\"15\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#4285F4\"/><stop offset=\"35%\" stop-color=\"#8B5CF6\"/><stop offset=\"70%\" stop-color=\"#EC4899\"/><stop offset=\"100%\" stop-color=\"#F59E0B\"/></linearGradient></defs><path d=\"M8 1C8 4.866 4.866 8 1 8C4.866 8 8 11.134 8 15C8 11.134 11.134 8 15 8C11.134 8 8 4.866 8 1Z\" fill=\"url(#ag-svg-prism)\"/><circle cx=\"8\" cy=\"8\" r=\"1.6\" fill=\"#FFFFFF\" fill-opacity=\"0.95\"/></svg>","t":["#1153a0","#00448e","17, 83, 160","#13539f","#f6f9fd","#962b2d","#1a2028","#5d626a","#5d626a","#393f47","#719eda1f","rgba(17, 83, 160, 0.24)","#1153a0","#f6f9fd","linear-gradient(180deg, #e7effb 0px, #e7effb 34px, rgba(231, 239, 251, 0) 96px), radial-gradient(circle at 18% 18%, rgba(74, 145, 248, 0.22) 0%, transparent 48%), radial-gradient(circle at 82% 16%, rgba(236, 90, 94, 0.15) 0%, transparent 45%), radial-gradient(circle at 14% 78%, rgba(59, 179, 96, 0.14) 0%, transparent 45%), radial-gradient(circle at 86% 82%, rgba(156, 107, 238, 0.18) 0%, transparent 50%), linear-gradient(135deg, #f7faff 0%, #eff4fc 50%, #e6eef8 100%)","linear-gradient(90deg, rgba(41, 115, 208, 0.88) 0%, rgba(129, 90, 196, 0.88) 50%, rgba(199, 74, 81, 0.88) 100%)","linear-gradient(180deg, rgba(41, 115, 208, 0.88) 0%, rgba(129, 90, 196, 0.88) 50%, rgba(199, 74, 81, 0.88) 100%)","#f6f9fd","#2879dc","#885ed0","#edb333","#cf4047","rgba(249, 252, 255, 1)","rgba(249, 252, 255, 1)","#f9fcff","#fdfeff","#1a2028","#962b2d","#1153a0","#005f67","#edf0f6","#393f47","#85171e","#1153a0","linear-gradient(135deg, rgba(17, 83, 160, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#719eda47","#719eda1f","#1153a0","#e78a8421","#f0f3f7","#719eda21","#1a2028","#f6f9fd","#edf0f6","#f0f3f7","#962b2d4d","#1153a04d","#fafbfd","#999fa7","#bdc2c9","#1a2028 !important","rgba(249, 252, 255, 1) !important","#5d626a !important","#5d626a !important","rgba(249, 252, 255, 1) !important","#1a2028 !important","#1153a0 !important","#962b2de0","#1153a0e0","#1153a0","#1a2028 !important","#e7effb !important","#962b2d","#5d626aa6","#1153a0","#fafbfd","#1a2028","#393f47","#5d626a","#1a2028 !important","rgba(251, 253, 255, 0.9) !important","rgba(17, 83, 160, 0.28) !important","#1a2028 !important","rgba(17, 83, 160, 0.14) !important","#d9dee8 !important","rgba(249, 252, 255, 1) !important","#5d626a !important","#5d626a !important","rgba(249, 252, 255, 1) !important","#1a2028 !important","#1153a0 !important","#1a2028 !important","#1153a038 !important","#e7effb !important","#e7effb !important","linear-gradient(0deg, rgba(229, 239, 252, 0.35), rgba(229, 239, 252, 0.35)), var(--ag-mesh)","#f6f9fd !important"],"td":["#95c2ff","#95c2ff","149, 194, 255","#2761ab","#11151c","#ffa09c","#dfe3ea","#9ea3ac","#9ea3ac","#cbd0d8","#3063a624","rgba(149, 194, 255, 0.28)","#95c2ff","#161b22","linear-gradient(180deg, #0e1622 0px, #0e1622 34px, rgba(14, 22, 34, 0) 96px), radial-gradient(circle at 18% 20%, rgba(61, 132, 234, 0.22) 0%, transparent 48%), radial-gradient(circle at 82% 18%, rgba(222, 77, 82, 0.14) 0%, transparent 45%), radial-gradient(circle at 14% 78%, rgba(46, 169, 87, 0.13) 0%, transparent 46%), radial-gradient(circle at 86% 82%, rgba(144, 95, 225, 0.18) 0%, transparent 50%), linear-gradient(135deg, #070c17 0%, #0b131f 50%, #0f1a28 100%)","linear-gradient(90deg, rgba(115, 177, 255, 0.92) 0%, rgba(188, 156, 255, 0.92) 50%, rgba(255, 131, 134, 0.92) 100%)","linear-gradient(180deg, rgba(115, 177, 255, 0.92) 0%, rgba(188, 156, 255, 0.92) 50%, rgba(255, 131, 134, 0.92) 100%)","#11151c","#73b1ff","#b89eff","#f8c153","#ff8382","rgba(18, 27, 40, 1)","rgba(18, 27, 40, 1)","#121b28","#17212f","#1d2229","#ffa09c","#95c2ff","#5cd0dc","#cbd0d8","#9ea3ac","#ffb8b5","#95c2ff","linear-gradient(135deg, rgba(149, 194, 255, 0.08) 0%, rgba(13, 17, 23, 0.72) 100%)","#3063a647","#3063a624","#95c2ff","#8d363824","#1d2229","#3063a624","#dfe3ea","#161b22","#11151c","#1d2229","#ffa09c5c","#95c2ff5c","#11151c","#767c86","#62676f","#dfe3ea !important","rgba(18, 27, 40, 1) !important","#9ea3ac !important","#9ea3ac !important","rgba(18, 27, 40, 1) !important","#dfe3ea !important","#95c2ff !important","#ffa09ce0","#95c2ffe0","#95c2ff","#dfe3ea !important","#0e1622 !important","#ffa09c","#9ea3aca6","#95c2ff","#11151c","#dfe3ea","#cbd0d8","#9ea3ac","#dfe3ea !important","rgba(17, 21, 28, 0.84) !important","rgba(149, 194, 255, 0.3) !important","#dfe3ea !important","rgba(149, 194, 255, 0.22) !important","#050a13 !important","rgba(18, 27, 40, 1) !important","#9ea3ac !important","#9ea3ac !important","rgba(18, 27, 40, 1) !important","#dfe3ea !important","#95c2ff !important","#dfe3ea !important","#95c2ff38 !important","#0e1622 !important","#0e1622 !important","linear-gradient(0deg, rgba(8, 14, 25, 0.35), rgba(8, 14, 25, 0.35)), var(--ag-mesh)","#11151c !important"]},{"id":"zenith","variantIdLight":"antigravity-zenith-light","variantIdDark":"antigravity-zenith-dark","name":"天穹澄蓝","nameDark":"天穹深蓝","titlebarColor":"#7ec9ef","titlebarColorDark":"#071823","symbolColor":"#0a2230","symbolColorDark":"#d8ebf6","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-zenith-sun\" x1=\"4\" y1=\"4\" x2=\"12\" y2=\"12\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#FDE047\"/><stop offset=\"100%\" stop-color=\"#EA580C\"/></linearGradient><linearGradient id=\"ag-svg-zenith-ray\" x1=\"8\" y1=\"1\" x2=\"8\" y2=\"15\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#F59E0B\"/><stop offset=\"100%\" stop-color=\"#D97706\"/></linearGradient></defs><circle cx=\"8\" cy=\"8\" r=\"3.4\" fill=\"url(#ag-svg-zenith-sun)\"/><path d=\"M8 1.5V3M8 13V14.5M1.5 8H3M13 8H14.5M3.4 3.4L4.5 4.5M11.5 11.5L12.6 12.6M3.4 12.6L4.5 11.5M11.5 4.5L12.6 3.4\" stroke=\"url(#ag-svg-zenith-ray)\" stroke-width=\"1.6\" stroke-linecap=\"round\"/></svg>","t":["#005c83","#004d6f","0, 92, 131","#005c83","#f5f9fc","#962b2d","#172127","#5b6369","#5b6369","#374046","#56aeb81f","rgba(0, 95, 103, 0.24)","#005f67","#f5f9fc","linear-gradient(180deg, #7ec9ef 0px, #7ec9ef 34px, #a5dcf7 25%, #c7ebfc 50%, #e0f4fd 72%, #f0fafe 88%, #f8fdff 100%)","linear-gradient(90deg, rgba(0, 132, 186, 0.88) 0%, rgba(1, 155, 194, 0.88) 50%, rgba(0, 119, 186, 0.88) 100%)","linear-gradient(180deg, rgba(0, 132, 186, 0.88) 0%, rgba(1, 155, 194, 0.88) 50%, rgba(0, 119, 186, 0.88) 100%)","#f5f9fc","#0084ba","#009cbd","#0f72bb","#0098a4","rgba(238, 248, 253, 1)","rgba(238, 248, 253, 1)","#eef8fd","#fcfeff","#172127","#962b2d","#005c83","#005f67","#ebf1f5","#374046","#85171e","#005c83","linear-gradient(135deg, rgba(0, 92, 131, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#56a5d247","#56aeb81f","#005f67","#e78a8421","#eef3f7","#56a5d221","#172127","#f5f9fc","#ebf1f5","#eef3f7","#962b2d4d","#005c834d","#f9fbfd","#97a0a6","#bbc3c8","#172127 !important","rgba(238, 248, 253, 1) !important","#5b6369 !important","#5b6369 !important","rgba(238, 248, 253, 1) !important","#172127 !important","#005c83 !important","#962b2de0","#005c83e0","#005c83","#172127 !important","#7ec9ef !important","#962b2d","#5b6369a6","#005c83","#f9fbfd","#172127","#374046","#5b6369","#172127 !important","rgba(250, 253, 255, 0.9) !important","rgba(0, 92, 131, 0.28) !important","#172127 !important","rgba(0, 92, 131, 0.14) !important","#dfecf4 !important","rgba(238, 248, 253, 1) !important","#5b6369 !important","#5b6369 !important","rgba(238, 248, 253, 1) !important","#172127 !important","#005c83 !important","#172127 !important","#005c8338 !important","#7ec9ef !important","#7ec9ef !important","linear-gradient(0deg, rgba(123, 196, 233, 0.22), rgba(123, 196, 233, 0.22)), var(--ag-mesh)","#f5f9fc !important"],"td":["#70cbff","#70cbff","112, 203, 255","#006a96","#0e161b","#ffa09c","#dde4e9","#9ba5ab","#9ba5ab","#c9d1d7","#007a8524","rgba(92, 208, 220, 0.28)","#5cd0dc","#131c21","linear-gradient(180deg, #071823 0px, #071823 34px, rgba(7, 24, 35, 0) 96px), radial-gradient(circle at 20% 22%, rgba(54, 186, 235, 0.22) 0%, transparent 50%), radial-gradient(circle at 82% 24%, rgba(12, 158, 220, 0.16) 0%, transparent 48%), radial-gradient(circle at 50% 85%, rgba(0, 130, 192, 0.15) 0%, transparent 55%), linear-gradient(180deg, #04121b 0%, #071a26 55%, #0a2332 100%)","linear-gradient(90deg, rgba(63, 192, 242, 0.92) 0%, rgba(12, 158, 220, 0.92) 50%, rgba(0, 130, 196, 0.92) 100%)","linear-gradient(180deg, rgba(63, 192, 242, 0.92) 0%, rgba(12, 158, 220, 0.92) 50%, rgba(0, 130, 196, 0.92) 100%)","#0e161b","#3fc0f2","#1ca4e2","#238dd4","#53cfdc","rgba(11, 29, 41, 1)","rgba(11, 29, 41, 1)","#0b1d29","#102431","#1a2328","#ffa09c","#70cbff","#5cd0dc","#c9d1d7","#9ba5ab","#ffb8b5","#70cbff","linear-gradient(135deg, rgba(112, 203, 255, 0.08) 0%, rgba(11, 18, 22, 0.72) 100%)","#006b9847","#007a8524","#5cd0dc","#8d363824","#1a2328","#006b9824","#dde4e9","#131c21","#0e161b","#1a2328","#ffa09c5c","#70cbff5c","#0e161b","#737d84","#5f686e","#dde4e9 !important","rgba(11, 29, 41, 1) !important","#9ba5ab !important","#9ba5ab !important","rgba(11, 29, 41, 1) !important","#dde4e9 !important","#70cbff !important","#ffa09ce0","#70cbffe0","#70cbff","#dde4e9 !important","#071823 !important","#ffa09c","#9ba5aba6","#70cbff","#0e161b","#dde4e9","#c9d1d7","#9ba5ab","#dde4e9 !important","rgba(14, 22, 27, 0.84) !important","rgba(112, 203, 255, 0.3) !important","#dde4e9 !important","rgba(112, 203, 255, 0.22) !important","#020d15 !important","rgba(11, 29, 41, 1) !important","#9ba5ab !important","#9ba5ab !important","rgba(11, 29, 41, 1) !important","#dde4e9 !important","#70cbff !important","#dde4e9 !important","#70cbff38 !important","#071823 !important","#071823 !important","linear-gradient(0deg, rgba(4, 19, 29, 0.35), rgba(4, 19, 29, 0.35)), var(--ag-mesh)","#0e161b !important"]},{"id":"lagoon","variantIdLight":"antigravity-lagoon-light","variantIdDark":"antigravity-lagoon-dark","name":"沧澜青瓷","nameDark":"沧澜暗青","titlebarColor":"#74d4c2","titlebarColorDark":"#051c19","symbolColor":"#022b26","symbolColorDark":"#d7f4ed","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-lagoon-crest\" x1=\"1\" y1=\"2\" x2=\"15\" y2=\"14\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#34D399\"/><stop offset=\"60%\" stop-color=\"#059669\"/><stop offset=\"100%\" stop-color=\"#0D9488\"/></linearGradient><linearGradient id=\"ag-svg-lagoon-wave\" x1=\"2\" y1=\"13\" x2=\"14\" y2=\"13\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#06B6D4\"/><stop offset=\"100%\" stop-color=\"#10B981\"/></linearGradient></defs><path d=\"M14 2C10.5 2 6 4 4 8C2.5 11 3.5 13 4.5 13C6.5 13 11 11.5 13 8C14 6 14 3.5 14 2Z\" fill=\"url(#ag-svg-lagoon-crest)\"/><path d=\"M4 8C7 7.5 10 5.5 12 3\" stroke=\"#A7F3D0\" stroke-width=\"1.2\" stroke-linecap=\"round\"/><path d=\"M2 13.5C4 12 6.5 12 8.5 13.5C10.5 15 13 15 15 13.5\" stroke=\"url(#ag-svg-lagoon-wave)\" stroke-width=\"1.5\" stroke-linecap=\"round\"/></svg>","t":["#006158","#00514a","0, 97, 88","#00635a","#f4faf9","#962b2d","#152220","#596563","#596563","#354140","#5bb0a41f","rgba(0, 97, 88, 0.24)","#006158","#f4faf9","linear-gradient(180deg, #74d4c2 0px, #74d4c2 34px, #a4e3d4 25%, #c7efe5 50%, #e1f7f1 72%, #f0fbf8 88%, #f8fdfc 100%)","linear-gradient(90deg, rgba(0, 132, 120, 0.88) 0%, rgba(26, 144, 100, 0.88) 50%, rgba(0, 130, 133, 0.88) 100%)","linear-gradient(180deg, rgba(0, 132, 120, 0.88) 0%, rgba(26, 144, 100, 0.88) 50%, rgba(0, 130, 133, 0.88) 100%)","#f4faf9","#008478","#009163","#00858a","#137d41","rgba(237, 249, 247, 1)","rgba(237, 249, 247, 1)","#edf9f7","#fbfffe","#152220","#962b2d","#005697","#006158","#ebf2f1","#354140","#85171e","#006158","linear-gradient(135deg, rgba(0, 97, 88, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#5bb0a447","#5bb0a41f","#006158","#e78a8421","#eef4f3","#69a0d821","#152220","#f4faf9","#ebf2f1","#eef4f3","#962b2d4d","#0056974d","#f9fcfb","#95a1a0","#b9c4c3","#152220 !important","rgba(237, 249, 247, 1) !important","#596563 !important","#596563 !important","rgba(237, 249, 247, 1) !important","#152220 !important","#006158 !important","#962b2de0","#005697e0","#006158","#152220 !important","#74d4c2 !important","#962b2d","#596563a6","#005697","#f9fcfb","#152220","#354140","#596563","#152220 !important","rgba(250, 253, 253, 0.9) !important","rgba(0, 97, 88, 0.28) !important","#152220 !important","rgba(0, 97, 88, 0.14) !important","#e4f4f0 !important","rgba(237, 249, 247, 1) !important","#596563 !important","#596563 !important","rgba(237, 249, 247, 1) !important","#152220 !important","#006158 !important","#152220 !important","#00615838 !important","#74d4c2 !important","#74d4c2 !important","linear-gradient(0deg, rgba(116, 212, 194, 0.22), rgba(116, 212, 194, 0.22)), var(--ag-mesh)","#f4faf9 !important"],"td":["#66d5c7","#66d5c7","102, 213, 199","#007267","#0d1716","#ffa09c","#dce5e4","#9aa6a4","#9aa6a4","#c7d2d1","#007d7224","rgba(102, 213, 199, 0.28)","#66d5c7","#121d1c","linear-gradient(180deg, #051c19 0px, #051c19 34px, rgba(5, 28, 25, 0) 96px), radial-gradient(circle at 20% 22%, rgba(66, 202, 180, 0.2) 0%, transparent 50%), radial-gradient(circle at 82% 25%, rgba(47, 185, 131, 0.15) 0%, transparent 48%), radial-gradient(circle at 50% 82%, rgba(4, 176, 161, 0.15) 0%, transparent 55%), linear-gradient(180deg, #041513 0%, #051e1b 55%, #072724 100%)","linear-gradient(90deg, rgba(74, 208, 186, 0.92) 0%, rgba(63, 183, 133, 0.92) 50%, rgba(0, 168, 164, 0.92) 100%)","linear-gradient(180deg, rgba(74, 208, 186, 0.92) 0%, rgba(63, 183, 133, 0.92) 50%, rgba(0, 168, 164, 0.92) 100%)","#0d1716","#4ad0ba","#39bf89","#2bb3b9","#78d197","rgba(9, 33, 30, 1)","rgba(9, 33, 30, 1)","#09211e","#0d2723","#192423","#ffa09c","#86c1ff","#66d5c7","#c7d2d1","#9aa6a4","#ffb8b5","#66d5c7","linear-gradient(135deg, rgba(102, 213, 199, 0.08) 0%, rgba(9, 19, 17, 0.72) 100%)","#007d7247","#007d7224","#66d5c7","#8d363824","#192423","#2266a424","#dce5e4","#121d1c","#0d1716","#192423","#ffa09c5c","#86c1ff5c","#0d1716","#727f7d","#5e6968","#dce5e4 !important","rgba(9, 33, 30, 1) !important","#9aa6a4 !important","#9aa6a4 !important","rgba(9, 33, 30, 1) !important","#dce5e4 !important","#66d5c7 !important","#ffa09ce0","#86c1ffe0","#66d5c7","#dce5e4 !important","#051c19 !important","#ffa09c","#9aa6a4a6","#86c1ff","#0d1716","#dce5e4","#c7d2d1","#9aa6a4","#dce5e4 !important","rgba(13, 23, 22, 0.84) !important","rgba(102, 213, 199, 0.3) !important","#dce5e4 !important","rgba(102, 213, 199, 0.22) !important","#020f0d !important","rgba(9, 33, 30, 1) !important","#9aa6a4 !important","#9aa6a4 !important","rgba(9, 33, 30, 1) !important","#dce5e4 !important","#66d5c7 !important","#dce5e4 !important","#66d5c738 !important","#051c19 !important","#051c19 !important","linear-gradient(0deg, rgba(3, 21, 19, 0.35), rgba(3, 21, 19, 0.35)), var(--ag-mesh)","#0d1716 !important"]},{"id":"solar","variantIdLight":"antigravity-solar-light","variantIdDark":"antigravity-solar-dark","name":"曦光暖橙","nameDark":"日珥暮橙","titlebarColor":"#f7a077","titlebarColorDark":"#22130d","symbolColor":"#3f1f12","symbolColorDark":"#fde9d8","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-solar\" x1=\"8\" y1=\"3\" x2=\"8\" y2=\"9.5\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#FBBF24\"/><stop offset=\"60%\" stop-color=\"#F97316\"/><stop offset=\"100%\" stop-color=\"#E11D48\"/></linearGradient><linearGradient id=\"ag-svg-solar-horizon\" x1=\"2\" y1=\"10\" x2=\"14\" y2=\"14.5\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#EA580C\"/><stop offset=\"50%\" stop-color=\"#FB923C\"/><stop offset=\"100%\" stop-color=\"#FBBF24\"/></linearGradient></defs><path d=\"M3.5 9.5C3.5 7 5.5 5 8 5C10.5 5 12.5 7 12.5 9.5H3.5Z\" fill=\"url(#ag-svg-solar)\"/><path d=\"M8 2.5V3.8M4.2 4.2L5.1 5.1M11.8 4.2L10.9 5.1\" stroke=\"#FBBF24\" stroke-width=\"1.3\" stroke-linecap=\"round\"/><path d=\"M2 10.5H14M3.5 12.5H12.5M5.5 14.5H10.5\" stroke=\"url(#ag-svg-solar-horizon)\" stroke-width=\"1.4\" stroke-linecap=\"round\"/></svg>","t":["#923605","#7e2c00","146, 54, 5","#8f3300","#fcf7f5","#962b2d","#271d18","#695f5b","#695f5b","#463c38","#e38f6f1f","rgba(146, 54, 5, 0.24)","#923605","#fcf7f5","linear-gradient(180deg, #f7a077 0px, #f7a077 34px, #fbba99 25%, #fed4be 50%, #fee8db 72%, #fff3ed 88%, #fffbf8 100%)","linear-gradient(90deg, rgba(185, 80, 25, 0.88) 0%, rgba(187, 116, 0, 0.88) 50%, rgba(189, 64, 69, 0.88) 100%)","linear-gradient(180deg, rgba(185, 80, 25, 0.88) 0%, rgba(187, 116, 0, 0.88) 50%, rgba(189, 64, 69, 0.88) 100%)","#fcf7f5","#b95019","#bb7400","#c04448","#137d41","rgba(254, 243, 237, 1)","rgba(254, 243, 237, 1)","#fef3ed","#fffdfd","#271d18","#962b2d","#005697","#005f67","#f5efec","#463c38","#85171e","#923605","linear-gradient(135deg, rgba(146, 54, 5, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#e38f6f47","#e38f6f1f","#923605","#e78a8421","#f7f1ef","#69a0d821","#271d18","#fcf7f5","#f5efec","#f7f1ef","#962b2d4d","#0056974d","#fdfaf9","#a69c97","#c9bfbb","#271d18 !important","rgba(254, 243, 237, 1) !important","#695f5b !important","#695f5b !important","rgba(254, 243, 237, 1) !important","#271d18 !important","#923605 !important","#962b2de0","#005697e0","#923605","#271d18 !important","#f7a077 !important","#962b2d","#695f5ba6","#005697","#fdfaf9","#271d18","#463c38","#695f5b","#271d18 !important","rgba(255, 252, 250, 0.9) !important","rgba(146, 54, 5, 0.28) !important","#271d18 !important","rgba(146, 54, 5, 0.14) !important","#fdece4 !important","rgba(254, 243, 237, 1) !important","#695f5b !important","#695f5b !important","rgba(254, 243, 237, 1) !important","#271d18 !important","#923605 !important","#271d18 !important","#92360538 !important","#f7a077 !important","#f7a077 !important","linear-gradient(0deg, rgba(247, 160, 119, 0.22), rgba(247, 160, 119, 0.22)), var(--ag-mesh)","#fcf7f5 !important"],"td":["#ffa683","#ffa683","255, 166, 131","#9d4219","#1b130f","#ffa09c","#e9e1de","#aba09c","#aba09c","#d7cdc9","#a3513024","rgba(255, 166, 131, 0.28)","#ffa683","#211815","linear-gradient(180deg, #22130d 0px, #22130d 34px, rgba(34, 19, 13, 0) 96px), radial-gradient(circle at 22% 20%, rgba(245, 139, 75, 0.2) 0%, transparent 50%), radial-gradient(circle at 80% 24%, rgba(228, 83, 102, 0.13) 0%, transparent 46%), radial-gradient(circle at 50% 84%, rgba(203, 126, 0, 0.15) 0%, transparent 52%), linear-gradient(180deg, #190d09 0%, #22130d 55%, #2d1a12 100%)","linear-gradient(90deg, rgba(247, 148, 90, 0.92) 0%, rgba(236, 168, 66, 0.92) 50%, rgba(244, 123, 118, 0.92) 100%)","linear-gradient(180deg, rgba(247, 148, 90, 0.92) 0%, rgba(236, 168, 66, 0.92) 50%, rgba(244, 123, 118, 0.92) 100%)","#1b130f","#f7945a","#edb154","#f47b76","#78d197","rgba(39, 24, 17, 1)","rgba(39, 24, 17, 1)","#271811","#2e1d16","#281f1b","#ffa09c","#86c1ff","#5cd0dc","#d7cdc9","#aba09c","#ffb8b5","#ffa683","linear-gradient(135deg, rgba(255, 166, 131, 0.08) 0%, rgba(22, 15, 12, 0.72) 100%)","#a3513047","#a3513024","#ffa683","#8d363824","#281f1b","#2266a424","#e9e1de","#211815","#1b130f","#281f1b","#ffa09c5c","#86c1ff5c","#1b130f","#857974","#6e6460","#e9e1de !important","rgba(39, 24, 17, 1) !important","#aba09c !important","#aba09c !important","rgba(39, 24, 17, 1) !important","#e9e1de !important","#ffa683 !important","#ffa09ce0","#86c1ffe0","#ffa683","#e9e1de !important","#22130d !important","#ffa09c","#aba09ca6","#86c1ff","#1b130f","#e9e1de","#d7cdc9","#aba09c","#e9e1de !important","rgba(27, 19, 15, 0.84) !important","rgba(255, 166, 131, 0.3) !important","#e9e1de !important","rgba(255, 166, 131, 0.22) !important","#120805 !important","rgba(39, 24, 17, 1) !important","#aba09c !important","#aba09c !important","rgba(39, 24, 17, 1) !important","#e9e1de !important","#ffa683 !important","#e9e1de !important","#ffa68338 !important","#22130d !important","#22130d !important","linear-gradient(0deg, rgba(27, 14, 9, 0.35), rgba(27, 14, 9, 0.35)), var(--ag-mesh)","#1b130f !important"]},{"id":"nova","variantIdLight":"antigravity-nova-light","variantIdDark":"antigravity-nova-dark","name":"绯星初霞","nameDark":"绯星绛夜","titlebarColor":"#ee8691","titlebarColorDark":"#221013","symbolColor":"#3e141a","symbolColorDark":"#fde3e5","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-nova-petal\" x1=\"2\" y1=\"2\" x2=\"14\" y2=\"14\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#FB7185\"/><stop offset=\"50%\" stop-color=\"#E11D48\"/><stop offset=\"100%\" stop-color=\"#BE123C\"/></linearGradient><radialGradient id=\"ag-svg-nova-core\" cx=\"8\" cy=\"8\" r=\"2.2\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#FDE047\"/><stop offset=\"100%\" stop-color=\"#F59E0B\"/></radialGradient></defs><circle cx=\"8\" cy=\"4.8\" r=\"2.7\" fill=\"url(#ag-svg-nova-petal)\"/><circle cx=\"11.2\" cy=\"7.1\" r=\"2.7\" fill=\"url(#ag-svg-nova-petal)\"/><circle cx=\"10\" cy=\"11\" r=\"2.7\" fill=\"url(#ag-svg-nova-petal)\"/><circle cx=\"6\" cy=\"11\" r=\"2.7\" fill=\"url(#ag-svg-nova-petal)\"/><circle cx=\"4.8\" cy=\"7.1\" r=\"2.7\" fill=\"url(#ag-svg-nova-petal)\"/><circle cx=\"8\" cy=\"8\" r=\"2.2\" fill=\"url(#ag-svg-nova-core)\"/><circle cx=\"8\" cy=\"8\" r=\"0.8\" fill=\"#FFFBEB\"/></svg>","t":["#952a3b","#84152c","149, 42, 59","#912a3a","#fcf7f7","#952a3b","#271c1d","#6a5f5f","#6a5f5f","#473b3c","#e7898f1f","rgba(149, 42, 59, 0.24)","#952a3b","#fcf7f7","linear-gradient(180deg, #ee8691 0px, #ee8691 34px, #f4a5ab 25%, #fbc6ca 50%, #fde2e3 72%, #fef1f1 88%, #fffafa 100%)","linear-gradient(90deg, rgba(188, 63, 81, 0.88) 0%, rgba(175, 74, 136, 0.88) 50%, rgba(195, 95, 54, 0.88) 100%)","linear-gradient(180deg, rgba(188, 63, 81, 0.88) 0%, rgba(175, 74, 136, 0.88) 50%, rgba(195, 95, 54, 0.88) 100%)","#fcf7f7","#bc3f51","#af4a88","#c35f36","#137d41","rgba(253, 239, 241, 1)","rgba(253, 239, 241, 1)","#fdeff1","#fffdfd","#271c1d","#952a3b","#005697","#005f67","#f5eeee","#473b3c","#84152c","#952a3b","linear-gradient(135deg, rgba(149, 42, 59, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#e7898f47","#e7898f1f","#952a3b","#e7898f21","#f7f1f1","#69a0d821","#271c1d","#fcf7f7","#f5eeee","#f7f1f1","#952a3b4d","#0056974d","#fdfafa","#a79b9c","#c9bfbf","#271c1d !important","rgba(253, 239, 241, 1) !important","#6a5f5f !important","#6a5f5f !important","rgba(253, 239, 241, 1) !important","#271c1d !important","#952a3b !important","#952a3be0","#005697e0","#952a3b","#271c1d !important","#ee8691 !important","#952a3b","#6a5f5fa6","#005697","#fdfafa","#271c1d","#473b3c","#6a5f5f","#271c1d !important","rgba(255, 251, 252, 0.9) !important","rgba(149, 42, 59, 0.28) !important","#271c1d !important","rgba(149, 42, 59, 0.14) !important","#fcecec !important","rgba(253, 239, 241, 1) !important","#6a5f5f !important","#6a5f5f !important","rgba(253, 239, 241, 1) !important","#271c1d !important","#952a3b !important","#271c1d !important","#952a3b38 !important","#ee8691 !important","#ee8691 !important","linear-gradient(0deg, rgba(238, 134, 145, 0.22), rgba(238, 134, 145, 0.22)), var(--ag-mesh)","#fcf7f7 !important"],"td":["#ffa1a7","#ffa1a7","255, 161, 167","#9f3b48","#1b1213","#ffa1a7","#e9e0e1","#aca0a0","#aca0a0","#d7cdcd","#8c354024","rgba(255, 161, 167, 0.28)","#ffa1a7","#221818","linear-gradient(180deg, #221013 0px, #221013 34px, rgba(34, 16, 19, 0) 96px), radial-gradient(circle at 20% 22%, rgba(241, 111, 124, 0.2) 0%, transparent 50%), radial-gradient(circle at 82% 22%, rgba(220, 75, 105, 0.15) 0%, transparent 48%), radial-gradient(circle at 50% 84%, rgba(195, 69, 127, 0.15) 0%, transparent 52%), linear-gradient(180deg, #1a0b0d 0%, #241014 55%, #30161b 100%)","linear-gradient(90deg, rgba(253, 137, 147, 0.92) 0%, rgba(232, 133, 191, 0.92) 50%, rgba(250, 157, 104, 0.92) 100%)","linear-gradient(180deg, rgba(253, 137, 147, 0.92) 0%, rgba(232, 133, 191, 0.92) 50%, rgba(250, 157, 104, 0.92) 100%)","#1b1213","#fd8993","#e88fcb","#eab35f","#78d197","rgba(40, 20, 23, 1)","rgba(40, 20, 23, 1)","#281417","#2f191c","#291f1f","#ffa1a7","#86c1ff","#5cd0dc","#d7cdcd","#aca0a0","#ffb7bb","#ffa1a7","linear-gradient(135deg, rgba(255, 161, 167, 0.08) 0%, rgba(22, 14, 15, 0.72) 100%)","#8c354047","#8c354024","#ffa1a7","#8c354024","#291f1f","#2266a424","#e9e0e1","#221818","#1b1213","#291f1f","#ffa1a75c","#86c1ff5c","#1b1213","#857879","#6e6464","#e9e0e1 !important","rgba(40, 20, 23, 1) !important","#aca0a0 !important","#aca0a0 !important","rgba(40, 20, 23, 1) !important","#e9e0e1 !important","#ffa1a7 !important","#ffa1a7e0","#86c1ffe0","#ffa1a7","#e9e0e1 !important","#221013 !important","#ffa1a7","#aca0a0a6","#86c1ff","#1b1213","#e9e0e1","#d7cdcd","#aca0a0","#e9e0e1 !important","rgba(27, 18, 19, 0.84) !important","rgba(255, 161, 167, 0.3) !important","#e9e0e1 !important","rgba(255, 161, 167, 0.22) !important","#130709 !important","rgba(40, 20, 23, 1) !important","#aca0a0 !important","#aca0a0 !important","rgba(40, 20, 23, 1) !important","#e9e0e1 !important","#ffa1a7 !important","#e9e0e1 !important","#ffa1a738 !important","#221013 !important","#221013 !important","linear-gradient(0deg, rgba(28, 12, 14, 0.35), rgba(28, 12, 14, 0.35)), var(--ag-mesh)","#1b1213 !important"]},{"id":"nebula","variantIdLight":"antigravity-nebula-light","variantIdDark":"antigravity-nebula-dark","name":"星云霞紫","nameDark":"星云夜紫","titlebarColor":"#9e8df0","titlebarColorDark":"#181227","symbolColor":"#221443","symbolColorDark":"#edeafd","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-nebula\" x1=\"3\" y1=\"2\" x2=\"13\" y2=\"14\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#C4B5FD\"/><stop offset=\"46%\" stop-color=\"#8B5CF6\"/><stop offset=\"100%\" stop-color=\"#5B21B6\"/></linearGradient><linearGradient id=\"ag-svg-nebula-spark\" x1=\"11\" y1=\"1.9\" x2=\"15\" y2=\"5.8\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#FFFFFF\"/><stop offset=\"100%\" stop-color=\"#C084FC\"/></linearGradient></defs><g><ellipse cx=\"8\" cy=\"5.15\" rx=\"2.05\" ry=\"3.1\" transform=\"rotate(0 8 8.6)\" fill=\"url(#ag-svg-nebula)\"/><ellipse cx=\"8\" cy=\"5.15\" rx=\"2.05\" ry=\"3.1\" transform=\"rotate(72 8 8.6)\" fill=\"url(#ag-svg-nebula)\"/><ellipse cx=\"8\" cy=\"5.15\" rx=\"2.05\" ry=\"3.1\" transform=\"rotate(144 8 8.6)\" fill=\"url(#ag-svg-nebula)\"/><ellipse cx=\"8\" cy=\"5.15\" rx=\"2.05\" ry=\"3.1\" transform=\"rotate(216 8 8.6)\" fill=\"url(#ag-svg-nebula)\"/><ellipse cx=\"8\" cy=\"5.15\" rx=\"2.05\" ry=\"3.1\" transform=\"rotate(288 8 8.6)\" fill=\"url(#ag-svg-nebula)\"/><circle cx=\"8\" cy=\"8.6\" r=\"1.5\" fill=\"#F5E9FF\" fill-opacity=\"0.96\"/><circle cx=\"8\" cy=\"8.6\" r=\"0.55\" fill=\"#6D28D9\"/><path d=\"M8 3.15V6.4\" stroke=\"#F3E8FF\" stroke-width=\"0.8\" stroke-linecap=\"round\" stroke-opacity=\"0.8\"/></g><path d=\"M13.05 1.9L13.55 3.35L15 3.85L13.55 4.35L13.05 5.8L12.55 4.35L11.1 3.85L12.55 3.35Z\" fill=\"url(#ag-svg-nebula-spark)\"/></svg>","t":["#5a3f98","#4d3089","90, 63, 152","#5b4098","#f8f8fc","#962b2d","#201e27","#626069","#626069","#3f3d46","#cb87bc1f","rgba(128, 48, 114, 0.24)","#803072","#f8f8fc","linear-gradient(180deg, #9e8df0 0px, #9e8df0 34px, #bcaef9 25%, #cbc1fe 50%, #e0dbfe 72%, #f0eeff 88%, #faf9ff 100%)","linear-gradient(90deg, rgba(121, 91, 206, 0.88) 0%, rgba(96, 112, 210, 0.88) 50%, rgba(173, 81, 167, 0.88) 100%)","linear-gradient(180deg, rgba(121, 91, 206, 0.88) 0%, rgba(96, 112, 210, 0.88) 50%, rgba(173, 81, 167, 0.88) 100%)","#f8f8fc","#795bce","#6070d2","#ad51a7","#1b71bc","rgba(243, 241, 254, 1)","rgba(243, 241, 254, 1)","#f3f1fe","#fefdff","#201e27","#962b2d","#005697","#005f67","#f0eff5","#3f3d46","#85171e","#5a3f98","linear-gradient(135deg, rgba(90, 63, 152, 0.06) 0%, rgba(255, 255, 255, 0.82) 100%)","#a292d847","#cb87bc1f","#803072","#e78a8421","#f2f2f7","#69a0d821","#201e27","#f8f8fc","#f0eff5","#f2f2f7","#962b2d4d","#0056974d","#fbfbfd","#9f9da7","#c2c0c9","#201e27 !important","rgba(243, 241, 254, 1) !important","#626069 !important","#626069 !important","rgba(243, 241, 254, 1) !important","#201e27 !important","#5a3f98 !important","#962b2de0","#005697e0","#5a3f98","#201e27 !important","#9e8df0 !important","#962b2d","#626069a6","#005697","#fbfbfd","#201e27","#3f3d46","#626069","#201e27 !important","rgba(252, 252, 255, 0.9) !important","rgba(90, 63, 152, 0.28) !important","#201e27 !important","rgba(90, 63, 152, 0.14) !important","#edeafd !important","rgba(243, 241, 254, 1) !important","#626069 !important","#626069 !important","rgba(243, 241, 254, 1) !important","#201e27 !important","#5a3f98 !important","#201e27 !important","#5a3f9838 !important","#9e8df0 !important","#9e8df0 !important","linear-gradient(0deg, rgba(158, 141, 240, 0.22), rgba(158, 141, 240, 0.22)), var(--ag-mesh)","#f8f8fc !important"],"td":["#c3b2ff","#c3b2ff","195, 178, 255","#674fa4","#15141b","#ffa09c","#e3e2e9","#a3a1ab","#a3a1ab","#d0ced7","#89457c24","rgba(237, 158, 219, 0.28)","#ed9edb","#1b1921","linear-gradient(180deg, #181227 0px, #181227 34px, rgba(24, 18, 39, 0) 96px), radial-gradient(circle at 18% 20%, rgba(156, 107, 238, 0.22) 0%, transparent 50%), radial-gradient(circle at 82% 24%, rgba(97, 106, 226, 0.16) 0%, transparent 48%), radial-gradient(circle at 50% 84%, rgba(120, 85, 223, 0.17) 0%, transparent 55%), linear-gradient(180deg, #100b1c 0%, #171126 55%, #201932 100%)","linear-gradient(90deg, rgba(186, 152, 255, 0.92) 0%, rgba(148, 162, 255, 0.92) 50%, rgba(227, 143, 219, 0.92) 100%)","linear-gradient(180deg, rgba(186, 152, 255, 0.92) 0%, rgba(148, 162, 255, 0.92) 50%, rgba(227, 143, 219, 0.92) 100%)","#15141b","#ba98ff","#9caaff","#e995e2","#53cfdc","rgba(29, 23, 44, 1)","rgba(29, 23, 44, 1)","#1d172c","#221c33","#222029","#ffa09c","#86c1ff","#5cd0dc","#d0ced7","#a3a1ab","#ffb8b5","#c3b2ff","linear-gradient(135deg, rgba(195, 178, 255, 0.08) 0%, rgba(17, 15, 22, 0.72) 100%)","#6853a047","#89457c24","#ed9edb","#8d363824","#222029","#2266a424","#e3e2e9","#1b1921","#15141b","#222029","#ffa09c5c","#86c1ff5c","#15141b","#7c7a85","#67656e","#e3e2e9 !important","rgba(29, 23, 44, 1) !important","#a3a1ab !important","#a3a1ab !important","rgba(29, 23, 44, 1) !important","#e3e2e9 !important","#c3b2ff !important","#ffa09ce0","#86c1ffe0","#c3b2ff","#e3e2e9 !important","#181227 !important","#ffa09c","#a3a1aba6","#86c1ff","#15141b","#e3e2e9","#d0ced7","#a3a1ab","#e3e2e9 !important","rgba(21, 20, 27, 0.84) !important","rgba(195, 178, 255, 0.3) !important","#e3e2e9 !important","rgba(195, 178, 255, 0.22) !important","#0b0715 !important","rgba(29, 23, 44, 1) !important","#a3a1ab !important","#a3a1ab !important","rgba(29, 23, 44, 1) !important","#e3e2e9 !important","#c3b2ff !important","#e3e2e9 !important","#c3b2ff38 !important","#181227 !important","#181227 !important","linear-gradient(0deg, rgba(19, 14, 32, 0.35), rgba(19, 14, 32, 0.35)), var(--ag-mesh)","#15141b !important"]},{"id":"stock","name":"官方原版","nameDark":"官方原版","icon":"<svg width=\"15\" height=\"15\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><defs><linearGradient id=\"ag-svg-stock\" x1=\"2\" y1=\"2\" x2=\"14\" y2=\"14\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0%\" stop-color=\"#3B82F6\"/><stop offset=\"100%\" stop-color=\"#64748B\"/></linearGradient></defs><path d=\"M13.5 6.5C13 4.2 11 2.5 8.5 2.5C5.5 2.5 3 4.8 2.6 7.8M13.5 3V6.5H10\" stroke=\"url(#ag-svg-stock)\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M2.5 9.5C3 11.8 5 13.5 7.5 13.5C10.5 13.5 13 11.2 13.4 8.2M2.5 13V9.5H6\" stroke=\"url(#ag-svg-stock)\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>"}];
const STYLE_VARS_ID = 'antigravity-theme-vars';
const STYLE_BASE_ID = 'antigravity-theme-base';
const STYLE_DARK_ID = 'antigravity-theme-dark';
const LEGACY_STYLE_ID = 'antigravity-active-theme';
function renderThemeIcon(iconSvg, scope) {
if (!iconSvg) return '';
return iconSvg.replace(/id="(ag-svg-[^"]+)"/g, `id="$1-${scope}"`).replace(/url\(#(ag-svg-[^)]+)\)/g, `url(#$1-${scope})`);
}
function isEffectiveDark() {
return isDarkMode();
}
function themeVarsCssFor(theme, dark) {
if (!theme || theme.id === 'stock') return '';
const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
const cacheKey = useDark ? '_varsDark' : '_varsLight';
if (theme[cacheKey] !== undefined) return theme[cacheKey];
const vals = useDark ? theme.td : theme.t;
let vars = '';
const modeShared = useDark ? SHARED_TOKENS.dark || {} : SHARED_TOKENS.light || {};
for (const [k, v] of Object.entries(SHARED_TOKENS.all || {})) {
if (v) vars += k + ':' + v + ';';
}
for (const [k, v] of Object.entries(modeShared)) {
if (v) vars += k + ':' + v + ';';
}
if (Array.isArray(vals)) {
for (let i = 0; i < TOKEN_KEYS.length; i++) {
const v = vals[i];
if (v) vars += TOKEN_KEYS[i] + ':' + v + ';';
}
} else {
const tok = useDark ? theme.tokensDark : theme.tokens;
if (!tok) return '';
for (const [k, v] of Object.entries(tok)) {
vars += `${k}:${v};`;
}
}
const css = vars ? `:root{${vars}}` : '';
theme[cacheKey] = css;
return css;
}
function currentThemeKey(theme, dark) {
if (!theme || theme.id === 'stock') return 'stock';
const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
return `${theme.id}:${useDark ? 'dark' : 'light'}`;
}
function themeNameFor(theme, isDark) {
if (!theme) return '';
const dark = isDark === undefined ? isEffectiveDark() : isDark;
return dark && theme.nameDark ? theme.nameDark : theme.name;
}
let userInteractionEpoch = 0;
let nativeWriteQueue = Promise.resolve();
function queueNativeUpdate(patch) {
if (!(window.nativeStorage && typeof window.nativeStorage.updateItems === 'function')) return;
nativeWriteQueue = nativeWriteQueue
.then(() => {
return Promise.resolve(window.nativeStorage.updateItems(patch)).catch(() => {});
})
.catch(() => {});
}
let lastAppliedOverlay = null;
let lastIsDark = null;
let lastEffectiveDark = null;
let lastActiveId = null;
let modalChromeActive = false;
let modalChromeThemeId = null;
let modalChromeDark = null;
let activeModalOverlay = null;
let titleBarGuardUnwritable = false;
const THEME_PREF_KEY = 'custom-theme-id';
function saveThemePref(themeId, persistNative) {
try {
localStorage.setItem('antigravity_selected_theme', themeId);
} catch (e) {}
if (persistNative === false) return;
userInteractionEpoch++;
queueNativeUpdate({ [THEME_PREF_KEY]: themeId });
}
const LEGACY_THEME_ID_MAP = {
gemini: 'prism',
sky: 'zenith',
cyan: 'lagoon',
orange: 'solar',
red: 'nova',
purple: 'nebula'
};
function normalizeThemeId(rawId) {
if (!rawId) return '';
return LEGACY_THEME_ID_MAP[rawId] || rawId;
}
function activeThemeId() {
return lastActiveId || getActiveThemeId();
}
function reconcileAllPrefs() {
try {
if (!(window.nativeStorage && typeof window.nativeStorage.getItems === 'function')) return;
const startEpoch = userInteractionEpoch;
Promise.resolve(window.nativeStorage.getItems())
.then((items) => {
if (userInteractionEpoch !== startEpoch || !items) return;
const savedTheme = normalizeThemeId(items[THEME_PREF_KEY]);
let targetTheme = activeThemeId();
let themeChanged = false;
if (savedTheme && savedTheme !== lastActiveId && THEMES.some((t) => t.id === savedTheme)) {
targetTheme = savedTheme;
themeChanged = true;
}
if (themeChanged) {
applyTheme(targetTheme, false);
}
})
.catch(() => {});
} catch (e) {}
}
const MODAL_PULSE_MS = 120;
const MODAL_PULSE_STEP = 16;
const MODAL_CLOSE_GRACE_MS = 450;
let modalChromePulseTimer = null;
let modalChromePulseEnd = 0;
let modalChromePulseSession = false;
let modalChromeCloseIntentUntil = 0;
let modalChromeCloseIntentTimer = null;
let modalChromeDismissedNode = null;
let modalDismissListenersInstalled = false;
function isDarkMode() {
try {
const hasD = (el) => el && ['dark', 'theme-dark', 'dark-theme'].some((c) => el.classList.contains(c));
return Boolean(hasD(document.body) || hasD(document.documentElement));
} catch (e) {
return false;
}
}
function actualSurfaceIsDark() {
const candidates = [];
const toolbar = isL2Enabled('pane.toolbar') ? document.querySelector(PANE_TOOLBAR_SELECTOR) : null;
if (toolbar) candidates.push(toolbar);
if (document.body) candidates.push(document.body);
candidates.push(document.documentElement);
for (const el of candidates) {
if (!el) continue;
const c = parseCssColor(getComputedStyle(el).backgroundColor);
if (!c || c[3] < 0.2) continue;
const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
return lum < 0.55;
}
return null;
}
function resolveSelectorDark(activeId) {
if (activeId === 'stock') {
const sampled = actualSurfaceIsDark();
if (sampled !== null) return sampled;
return isDarkMode();
}
return isEffectiveDark();
}
function getActiveThemeId() {
try {
const stored = normalizeThemeId(localStorage.getItem('antigravity_selected_theme'));
if (stored && THEMES.some((t) => t.id === stored)) return stored;
return 'orbital';
} catch (e) {
return 'orbital';
}
}
function getTheme(id) {
return THEMES.find((t) => t.id === id) || THEMES[0];
}
function linearToSrgbByte(c) {
const clamped = Math.max(0, Math.min(1, c));
const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
return Math.round(srgb * 255);
}
function parseCssAlpha(raw) {
if (raw === undefined || raw === 'none') return 1;
return raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
}
function parseCssColor(str) {
if (!str || str === 'none' || str === 'transparent') return null;
const text = String(str).trim();
let m = text.match(/^#([0-9a-fA-F]{3,8})$/);
if (m) {
let h = m[1];
if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
else if (h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
if (h.length === 6) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
if (h.length === 8)
return [
parseInt(h.slice(0, 2), 16),
parseInt(h.slice(2, 4), 16),
parseInt(h.slice(4, 6), 16),
parseInt(h.slice(6, 8), 16) / 255
];
}
m = text.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s\/]+([\d.]+%?))?\s*\)/);
if (m) {
return [+m[1], +m[2], +m[3], parseCssAlpha(m[4])];
}
m = text.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?/);
if (m) {
return [Math.round(+m[1] * 255), Math.round(+m[2] * 255), Math.round(+m[3] * 255), parseCssAlpha(m[4])];
}
m = text.match(/^oklch\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i);
if (m) {
const L = m[1] === 'none' ? 0 : m[1].endsWith('%') ? parseFloat(m[1]) / 100 : parseFloat(m[1]);
const C = m[2] === 'none' ? 0 : m[2].endsWith('%') ? parseFloat(m[2]) * 0.004 : parseFloat(m[2]);
let hDeg = 0;
if (m[3] !== 'none') {
if (m[3].endsWith('rad')) hDeg = (parseFloat(m[3]) * 180) / Math.PI;
else if (m[3].endsWith('grad')) hDeg = parseFloat(m[3]) * 0.9;
else if (m[3].endsWith('turn')) hDeg = parseFloat(m[3]) * 360;
else hDeg = parseFloat(m[3]);
}
if (Number.isFinite(L) && Number.isFinite(C) && Number.isFinite(hDeg)) {
const hRad = (hDeg * Math.PI) / 180;
const okA = C * Math.cos(hRad);
const okB = C * Math.sin(hRad);
const l_ = L + 0.3963377774 * okA + 0.2158037573 * okB;
const m_ = L - 0.1055613458 * okA - 0.0638541728 * okB;
const s_ = L - 0.0894841775 * okA - 1.291485548 * okB;
const l3 = l_ * l_ * l_;
const m3 = m_ * m_ * m_;
const s3 = s_ * s_ * s_;
const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
return [linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin), parseCssAlpha(m[4])];
}
}
m = text.match(/^lab\(\s*([^\s/]+)\s+([^\s/]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/i);
if (m) {
const L = m[1] === 'none' ? 0 : parseFloat(m[1]);
const a = m[2] === 'none' ? 0 : m[2].endsWith('%') ? parseFloat(m[2]) * 1.25 : parseFloat(m[2]);
const b = m[3] === 'none' ? 0 : m[3].endsWith('%') ? parseFloat(m[3]) * 1.25 : parseFloat(m[3]);
if (Number.isFinite(L) && Number.isFinite(a) && Number.isFinite(b)) {
const kappa = 24389 / 27;
const epsilon = 216 / 24389;
const fy = (L + 16) / 116;
const fx = a / 500 + fy;
const fz = fy - b / 200;
const xr = Math.pow(fx, 3) > epsilon ? Math.pow(fx, 3) : (116 * fx - 16) / kappa;
const yr = L > kappa * epsilon ? Math.pow((L + 16) / 116, 3) : L / kappa;
const zr = Math.pow(fz, 3) > epsilon ? Math.pow(fz, 3) : (116 * fz - 16) / kappa;
const X50 = xr * 0.9642956764295677;
const Y50 = yr;
const Z50 = zr * 0.8251046025104602;
const X65 = 0.9554734527042182 * X50 - 0.0230985368742614 * Y50 + 0.0632593086610217 * Z50;
const Y65 = -0.0283697069632081 * X50 + 1.0099954580058226 * Y50 + 0.021041398966943 * Z50;
const Z65 = 0.0123140016883199 * X50 - 0.0205076964334779 * Y50 + 1.3303659366080753 * Z50;
const rLin = 3.2409699419045213 * X65 - 1.5373831775700935 * Y65 - 0.4986107602930033 * Z65;
const gLin = -0.9692436362808798 * X65 + 1.8759675015077206 * Y65 + 0.0415550574071756 * Z65;
const bLin = 0.0556300796969936 * X65 - 0.2039769588889766 * Y65 + 1.0569715142428786 * Z65;
return [linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin), parseCssAlpha(m[4])];
}
}
return null;
}
function toHex(r, g, b) {
return (
'#' +
[r, g, b]
.map((v) =>
Math.max(0, Math.min(255, Math.round(v)))
.toString(16)
.padStart(2, '0')
.toUpperCase()
)
.join('')
);
}
function contrastColor(hex) {
const c = parseCssColor(hex);
if (!c) return '#1B2A4A';
const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
return lum > 0.55 ? '#1B2A4A' : '#FFFFFF';
}
try {
const origGetPropertyValue = CSSStyleDeclaration.prototype.getPropertyValue;
const rootDeclarations = new WeakSet();
let capturingRootDecl = false;
CSSStyleDeclaration.prototype.getPropertyValue = function (prop) {
if (prop !== '--background') {
return origGetPropertyValue.call(this, prop);
}
if (capturingRootDecl) {
try {
rootDeclarations.add(this);
} catch (e) {}
return '';
}
const val = origGetPropertyValue.call(this, prop);
if (val && val.trim() === 'transparent' && activeThemeId() !== 'stock') {
let isRoot = false;
try {
isRoot = this === document.documentElement.style || rootDeclarations.has(this);
} catch (e) {}
if (isRoot) {
const termBg = origGetPropertyValue.call(this, '--terminal-bg').trim();
if (termBg) return termBg;
}
}
return val;
};
const registerRootDeclaration = (decl) => {
if (!decl) return;
try {
rootDeclarations.add(decl);
capturingRootDecl = true;
decl.getPropertyValue('--background');
} catch (e) {
} finally {
capturingRootDecl = false;
}
};
try {
if (document.documentElement) {
registerRootDeclaration(document.documentElement.style);
if (typeof window.getComputedStyle === 'function') {
const origGetComputedStyle = window.getComputedStyle;
registerRootDeclaration(origGetComputedStyle.call(window, document.documentElement));
window.getComputedStyle = function (el, pseudo) {
const decl = origGetComputedStyle.call(window, el, pseudo);
try {
if (el === document.documentElement && !pseudo) registerRootDeclaration(decl);
} catch (e) {}
return decl;
};
}
}
} catch (e) {}
} catch (e) {}
let cssVarProbeEl = null;
function getCssVarProbe() {
if (cssVarProbeEl && cssVarProbeEl.isConnected) return cssVarProbeEl;
const host = document.body || document.documentElement;
if (!host) return null;
if (!cssVarProbeEl) {
cssVarProbeEl = document.createElement('div');
cssVarProbeEl.setAttribute('aria-hidden', 'true');
cssVarProbeEl.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;visibility:hidden;pointer-events:none;';
}
host.appendChild(cssVarProbeEl);
return cssVarProbeEl;
}
function readCssVarHex(varName, fallback) {
try {
const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
if (!raw || raw === 'transparent' || raw === 'inherit' || raw === 'initial' || raw === 'unset') return fallback;
if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
return '#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3];
}
if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
const direct = parseCssColor(raw);
if (direct) {
return direct[3] < 0.95 ? fallback : toHex(direct[0], direct[1], direct[2]);
}
const probe = getCssVarProbe();
if (!probe) return fallback;
probe.style.color = raw;
const computed = getComputedStyle(probe).color;
const c = parseCssColor(computed);
if (!c || c[3] < 0.95) return fallback;
return toHex(c[0], c[1], c[2]);
} catch (e) {}
return fallback;
}
function setAttrIfChanged(el, name, value) {
if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}
function removeAttrIfPresent(el, name) {
if (el.hasAttribute(name)) el.removeAttribute(name);
}
function setPropIfChanged(el, prop, value) {
if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
}
function removePropIfPresent(el, prop) {
if (el.style.getPropertyValue(prop)) el.style.removeProperty(prop);
}
function ensureThemeAttributes(themeId) {
try {
const root = document.documentElement;
if (!themeId || themeId === 'stock') {
removePropIfPresent(root, '--antigravity-active-theme-id');
removeAttrIfPresent(root, 'data-ag-custom-theme');
removeAttrIfPresent(root, 'data-ag-theme-id');
removeAttrIfPresent(root, 'data-ag-color-scheme');
removeAttrIfPresent(root, 'data-antigravity-theme');
} else {
const theme = getTheme(themeId);
const darkNow = isEffectiveDark();
const variantId = darkNow ? theme.variantIdDark || themeId : theme.variantIdLight || themeId;
setPropIfChanged(root, '--antigravity-active-theme-id', themeId);
setAttrIfChanged(root, 'data-ag-custom-theme', 'true');
setAttrIfChanged(root, 'data-ag-theme-id', themeId);
setAttrIfChanged(root, 'data-ag-color-scheme', darkNow ? 'dark' : 'light');
setAttrIfChanged(root, 'data-antigravity-theme', variantId);
}
} catch (e) {}
}
function setStyleDisabled(el, disabled) {
if (!el) return;
const targetMedia = disabled ? 'not all' : 'all';
if (el.media !== targetMedia) el.media = targetMedia;
if (el.disabled !== disabled) el.disabled = disabled;
}
function ensureThemeStyleLayers(needBase, needDark) {
const container = document.head || document.documentElement;
if (!container) return null;
const legacyEl = document.getElementById(LEGACY_STYLE_ID);
if (legacyEl) legacyEl.remove();
let varsEl = document.getElementById(STYLE_VARS_ID);
let baseEl = document.getElementById(STYLE_BASE_ID);
let darkEl = document.getElementById(STYLE_DARK_ID);
let recreated = false;
if (!varsEl) {
varsEl = document.createElement('style');
varsEl.id = STYLE_VARS_ID;
container.appendChild(varsEl);
recreated = true;
}
if (!baseEl) {
baseEl = document.createElement('style');
baseEl.id = STYLE_BASE_ID;
if (needBase) baseEl.textContent = BASE_CSS;
container.appendChild(baseEl);
recreated = true;
} else if (needBase && !baseEl.textContent) {
baseEl.textContent = BASE_CSS;
recreated = true;
}
if (!darkEl) {
darkEl = document.createElement('style');
darkEl.id = STYLE_DARK_ID;
if (needDark) darkEl.textContent = DARK_DELTA_CSS;
container.appendChild(darkEl);
recreated = true;
} else if (needDark && !darkEl.textContent) {
darkEl.textContent = DARK_DELTA_CSS;
recreated = true;
}
if (varsEl.nextElementSibling !== baseEl) {
varsEl.after(baseEl);
}
if (baseEl.nextElementSibling !== darkEl) {
baseEl.after(darkEl);
}
return { varsEl, baseEl, darkEl, recreated };
}
function syncThemeStyleSheets(theme, dark) {
const isStock = !theme || theme.id === 'stock';
const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
const layers = ensureThemeStyleLayers(!isStock, !isStock && useDark);
if (!layers) return false;
const { varsEl, baseEl, darkEl, recreated } = layers;
const desiredKey = currentThemeKey(theme, useDark);
if (recreated || varsEl.dataset.themeKey !== desiredKey) {
const nextVars = isStock ? '' : themeVarsCssFor(theme, useDark);
if (varsEl.textContent !== nextVars) {
varsEl.textContent = nextVars;
}
varsEl.dataset.themeKey = desiredKey;
}
setStyleDisabled(varsEl, isStock);
setStyleDisabled(baseEl, isStock);
setStyleDisabled(darkEl, isStock || !useDark);
return recreated;
}
function applyTheme(themeId, persistNative) {
const theme = getTheme(themeId);
const wasCustomTheme = lastActiveId !== null && lastActiveId !== 'stock';
saveThemePref(theme.id, persistNative);
lastActiveId = theme.id;
lastEffectiveDark = isEffectiveDark();
lastIsDark = isDarkMode();
syncThemeStyleSheets(theme, lastEffectiveDark);
ensureThemeAttributes(theme.id);
if (theme.id === 'stock') {
clearModalCloseIntent();
stopModalChromePulse();
modalChromeActive = false;
modalChromeThemeId = null;
modalChromeDark = null;
activeModalOverlay = null;
if (wasCustomTheme) {
enforceTitleBarColor(true);
}
lastAppliedOverlay = null;
lastSyncedSurfaceColor = null;
updateSelectorUI(theme.id);
syncAuxPaneState();
return;
}
enforceTitleBarColor(true);
updateSelectorUI(theme.id);
syncModalChrome();
syncAuxPaneState();
}
function titleBarBaseColors() {
const activeId = activeThemeId();
if (activeId === 'stock') {
const isDark = isDarkMode();
return {
color: readCssVarHex('--sidebar', isDark ? '#161616' : '#FAFAFA'),
symbolColor: readCssVarHex('--foreground', isDark ? '#CCCCCC' : '#101010')
};
}
const theme = getTheme(activeId);
const darkNow = isEffectiveDark();
return {
color: darkNow && theme.titlebarColorDark ? theme.titlebarColorDark : theme.titlebarColor || '#F3F3F3',
symbolColor: darkNow && theme.symbolColorDark ? theme.symbolColorDark : theme.symbolColor || '#1B2A4A'
};
}
function compositeOverBase(overlayColor, baseColor) {
const c = parseCssColor(overlayColor);
if (!c) return null;
if (c[3] >= 0.95) return toHex(c[0], c[1], c[2]);
if (c[3] < 0.05) return null;
const base = parseCssColor(baseColor);
if (!base) return null;
const a = c[3];
return toHex(c[0] * a + base[0] * (1 - a), c[1] * a + base[1] * (1 - a), c[2] * a + base[2] * (1 - a));
}
let lastSyncedSurfaceColor = null;
function safeSetTitleBarOverlay(overlay, forceSurfaceSync = false) {
try {
window.electronNative?.setTitleBarOverlay?.(overlay);
} catch (e) {}
try {
const rawColor = overlay && overlay.color;
if (rawColor) {
let hex = rawColor;
if (!/^#[0-9a-fA-F]{6}$/.test(hex)) {
const parsed = parseCssColor(rawColor);
if (parsed) hex = toHex(parsed[0], parsed[1], parsed[2]);
}
if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
const normalized = hex.toUpperCase();
if (forceSurfaceSync || normalized !== lastSyncedSurfaceColor) {
lastSyncedSurfaceColor = normalized;
window.electronNative?.wcvBrowser?.setThemeColor?.(normalized);
}
}
}
} catch (e) {}
}
function enforceTitleBarColor(force = false) {
const base = titleBarBaseColors();
if (
!force &&
lastAppliedOverlay &&
lastAppliedOverlay.color === base.color &&
lastAppliedOverlay.symbolColor === base.symbolColor &&
lastAppliedOverlay.height === 30
) {
return;
}
lastAppliedOverlay = { color: base.color, symbolColor: base.symbolColor, height: 30 };
safeSetTitleBarOverlay(lastAppliedOverlay, force);
}
const MODAL_SELECTOR = [MEDIA_MODAL_SELECTOR, MERMAID_VIEWPORT_SELECTOR, SETTINGS_DIALOG_SELECTOR].join(', ');
function installTitleBarOverlayGuard() {
const native = window.electronNative;
if (!native) return false;
try {
const wcv = native.wcvBrowser;
if (
wcv &&
typeof wcv.setThemeColor === 'function' &&
!wcv.__antigravitySurfaceColorGuardInstalled &&
!Object.isFrozen(wcv) &&
!Object.isSealed(wcv)
) {
const wcvDesc = Object.getOwnPropertyDescriptor(wcv, 'setThemeColor');
if (!wcvDesc || wcvDesc.writable || wcvDesc.set) {
const origSetThemeColor = wcv.setThemeColor.bind(wcv);
wcv.__antigravityOriginalSetThemeColor = origSetThemeColor;
wcv.setThemeColor = function (hex, ...rest) {
if (modalChromeActive && activeModalOverlay && activeModalOverlay.color) {
return origSetThemeColor(activeModalOverlay.color, ...rest);
}
if (
activeThemeId() !== 'stock' &&
lastAppliedOverlay &&
lastAppliedOverlay.color &&
(!hex || hex === 'transparent')
) {
return origSetThemeColor(lastAppliedOverlay.color, ...rest);
}
return origSetThemeColor(hex, ...rest);
};
wcv.__antigravitySurfaceColorGuardInstalled = true;
}
}
} catch (e) {}
if (titleBarGuardUnwritable) return false;
if (typeof native.setTitleBarOverlay !== 'function') return false;
if (native.__antigravityTitleBarGuardInstalled) return true;
if (Object.isFrozen(native) || Object.isSealed(native)) {
titleBarGuardUnwritable = true;
return false;
}
const desc = Object.getOwnPropertyDescriptor(native, 'setTitleBarOverlay');
if (desc && !desc.writable && !desc.set) {
titleBarGuardUnwritable = true;
return false;
}
const original = native.setTitleBarOverlay.bind(native);
try {
native.__antigravityOriginalSetTitleBarOverlay = original;
native.setTitleBarOverlay = function (...args) {
if (modalChromeActive && activeModalOverlay) {
return original(activeModalOverlay);
}
return original(...args);
};
native.__antigravityTitleBarGuardInstalled = true;
return true;
} catch (e) {
titleBarGuardUnwritable = true;
return false;
}
}
function isVisibleNode(el) {
if (!el || !el.isConnected) return false;
try {
if (el.offsetWidth <= 1 && el.offsetHeight <= 1) return false;
const cs = getComputedStyle(el);
return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0;
} catch (e) {
return true;
}
}
function visibleModal(selector) {
let nodes;
try {
nodes = document.querySelectorAll(selector);
} catch (e) {
return null;
}
for (const el of nodes) {
if (isVisibleNode(el)) return el;
}
return null;
}
function collectVisibleModals() {
const state = { any: null, media: null, mermaid: null, settingsBackdrop: null, settingsDialog: null };
let nodes;
try {
nodes = document.querySelectorAll(MODAL_SELECTOR);
} catch (e) {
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
} catch (e) {
return false;
}
}
function applyModalChrome(force, modalState) {
const activeId = activeThemeId();
const snapshot = modalState || collectVisibleModals();
const mediaModal = snapshot.media;
const mermaidViewport = snapshot.mermaid;
const settingsBackdrop = snapshot.settingsBackdrop;
const settingsDialog = snapshot.settingsDialog;
if (!mediaModal && !mermaidViewport && !settingsBackdrop && !settingsDialog) return;
const darkNow = isEffectiveDark();
if (modalChromeActive && modalChromeThemeId === activeId && modalChromeDark === darkNow && !force) return;
const baseColors = titleBarBaseColors();
let rawColor = null;
if (mediaModal) {
rawColor = getComputedStyle(mediaModal).backgroundColor;
} else if (mermaidViewport) {
const backdrop = document.querySelector(MERMAID_BACKDROP_SELECTOR);
if (backdrop) rawColor = getComputedStyle(backdrop).backgroundColor;
} else {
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
rawColor = layer ? getComputedStyle(layer).backgroundColor : null;
}
let color = compositeOverBase(rawColor, baseColors.color);
if (!color && (mediaModal || mermaidViewport)) {
const varColor = readCssVarHex('--media-modal-bg', isDarkMode() ? '#18181B' : '#E4E4E7');
color = compositeOverBase(varColor, baseColors.color);
}
if (!color) {
let base = parseCssColor(baseColors.color);
if (!base && document.body) {
base = parseCssColor(getComputedStyle(document.body).backgroundColor);
}
if (!base || base[3] < 0.05) {
base = parseCssColor(getComputedStyle(document.documentElement).backgroundColor);
}
if (!base) return;
let r = base[0],
g = base[1],
b = base[2];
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
color = toHex(r, g, b);
}
modalChromeActive = true;
modalChromeThemeId = activeId;
modalChromeDark = darkNow;
const overlay = { color: color, symbolColor: contrastColor(color), height: 30 };
activeModalOverlay = overlay;
lastAppliedOverlay = overlay;
safeSetTitleBarOverlay(overlay);
}
function restoreModalChrome() {
if (!modalChromeActive) {
activeModalOverlay = null;
return;
}
modalChromeActive = false;
modalChromeThemeId = null;
modalChromeDark = null;
activeModalOverlay = null;
const baseColors = titleBarBaseColors();
lastAppliedOverlay = { color: baseColors.color, symbolColor: baseColors.symbolColor, height: 30 };
safeSetTitleBarOverlay(lastAppliedOverlay, true);
}
function stopModalChromePulse() {
if (modalChromePulseTimer !== null) {
clearTimeout(modalChromePulseTimer);
modalChromePulseTimer = null;
}
modalChromePulseEnd = 0;
modalChromePulseSession = false;
}
function startModalChromePulse() {
if (modalChromePulseSession) return;
modalChromePulseSession = true;
modalChromePulseEnd = performance.now() + MODAL_PULSE_MS;
const tick = () => {
modalChromePulseTimer = null;
if (!modalChromeActive) return;
if (performance.now() < modalChromeCloseIntentUntil) return;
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
function clearModalCloseIntent() {
modalChromeCloseIntentUntil = 0;
modalChromeDismissedNode = null;
if (modalChromeCloseIntentTimer !== null) {
clearTimeout(modalChromeCloseIntentTimer);
modalChromeCloseIntentTimer = null;
}
}
function beginModalDismiss() {
if (!modalChromeActive) return;
const snapshot = collectVisibleModals();
modalChromeDismissedNode = snapshot.any;
modalChromeCloseIntentUntil = performance.now() + MODAL_CLOSE_GRACE_MS;
stopModalChromePulse();
restoreModalChrome();
if (modalChromeCloseIntentTimer !== null) clearTimeout(modalChromeCloseIntentTimer);
modalChromeCloseIntentTimer = setTimeout(() => {
modalChromeCloseIntentTimer = null;
modalChromeCloseIntentUntil = 0;
modalChromeDismissedNode = null;
if (collectVisibleModals().any) syncModalChrome();
}, MODAL_CLOSE_GRACE_MS);
}
function isModalDismissTarget(target) {
if (!target || target.nodeType !== 1) return false;
const modal = target.closest(MODAL_SELECTOR);
if (!modal) return false;
if (target === modal) return true;
if (modal.classList.contains('settings-modal-backdrop') && !target.closest(ARIA_PRIMITIVES.dialog)) return true;
const control = target.closest(ARIA_PRIMITIVES.button);
if (!control || !modal.contains(control)) return false;
const label = ((control.getAttribute('aria-label') || '') + ' ' + (control.getAttribute('title') || '')).toLowerCase();
const testid = (control.getAttribute('data-testid') || '').toLowerCase();
return testid.indexOf('close') >= 0 || /(^|[\s_-])(close|dismiss)([\s_-]|$)/.test(label) || label.indexOf('关闭') >= 0;
}
function installModalDismissListeners() {
if (modalDismissListenersInstalled) return;
modalDismissListenersInstalled = true;
listen(
document,
'keydown',
(e) => {
if (e.key !== 'Escape' || !modalChromeActive) return;
beginModalDismiss();
},
true
);
listen(
document,
'click',
(e) => {
if (!modalChromeActive || !isModalDismissTarget(e.target)) return;
beginModalDismiss();
},
true
);
}
let auxPaneResizingUntil = 0;
function syncModalChrome() {
if (activeThemeId() === 'stock' || engineMode === 'fallback') {
clearModalCloseIntent();
stopModalChromePulse();
if (modalChromeActive) restoreModalChrome();
return;
}
const modals = collectVisibleModals();
if (performance.now() < modalChromeCloseIntentUntil) {
if (!modals.any) {
clearModalCloseIntent();
stopModalChromePulse();
restoreModalChrome();
return;
}
if (modals.any === modalChromeDismissedNode) return;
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
function syncThemeState() {
const activeId = activeThemeId();
const currentDark = isDarkMode();
const currentEffectiveDark = isEffectiveDark();
if (currentDark === lastIsDark && currentEffectiveDark === lastEffectiveDark) return;
lastIsDark = currentDark;
const effectiveChanged = currentEffectiveDark !== lastEffectiveDark;
lastEffectiveDark = currentEffectiveDark;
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
function syncAuxPaneState(btnsInput) {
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
} catch (e) {}
}
listen(
document,
'click',
(e) => {
if (activeThemeId() === 'stock') return;
const target = e.target && e.target.closest ? e.target.closest(TOGGLE_MAXIMIZE_SELECTOR) : null;
if (target) {
auxPaneResizingUntil = performance.now() + 350;
setTimeout(() => {
if (!disposed) syncAuxPaneState();
}, 50);
setTimeout(() => {
if (!disposed) syncAuxPaneState();
}, 200);
setTimeout(() => {
if (!disposed) syncAuxPaneState();
}, 360);
}
},
true
);
function themePreviewSwatches(t, isDark) {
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
function updateSelectorUI(activeId) {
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
modeHint.textContent = effectiveDark ? '深色外观 · 跟随宿主' : '浅色外观 · 跟随宿主';
modeHint.style.borderTopColor = isDarkTheme ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
modeHint.style.color = isDarkTheme ? 'rgba(243, 244, 246, 0.56)' : 'rgba(27, 42, 74, 0.54)';
}
}
let lastToolbarNodes = [];
function sameElementList(a, b) {
if (a.length !== b.length) return false;
for (let i = 0; i < a.length; i++) {
if (a[i] !== b[i]) return false;
}
return true;
}
function findActiveToolbar(toolbarsInput) {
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
} catch (e) {}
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
function ensureSelectorMounted(forceLayoutCheck = false) {
const toolbars = engineMode === 'fallback' ? [] : Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
const activeTb = findActiveToolbar(toolbars);
const needFallback = engineMode === 'fallback' || (!activeTb && engineMode === 'degraded');
const existing = document.getElementById('antigravity-theme-selector');
if (needFallback) {
lastToolbarNodes = [];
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
lastToolbarNodes = [];
return;
}
const listChanged = !sameElementList(toolbars, lastToolbarNodes);
if (!forceLayoutCheck && !listChanged && existing?.isConnected && existing.getAttribute('data-ag-fallback-capsule') !== 'true') {
const parentTb = existing.closest(PANE_TOOLBAR_SELECTOR);
if (parentTb && !parentTb.closest(ARIA_PRIMITIVES.ariaHidden)) return;
}
lastToolbarNodes = toolbars;
mountThemeSelector(toolbars, false);
}
function resolveToolbarMountTarget(toolbar) {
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
} catch (e) {}
return toolbar;
}
function applyNoDragStyle(el) {
if (!el || !el.style) return;
try {
el.style.setProperty('-webkit-app-region', 'no-drag', 'important');
el.style.setProperty('app-region', 'no-drag', 'important');
} catch (e) {}
}
function getDropdownMenuItems(dropdown) {
if (!dropdown) return [];
const items = Array.from(dropdown.querySelectorAll(SELF_SELECTORS.item));
const banner = dropdown.querySelector(SELF_SELECTORS.updateBanner);
if (banner && banner.style.display !== 'none') {
items.push(banner);
}
return items;
}
function focusDropdownItem(dropdown, targetIndex) {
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
function setDropdownOpenState(dropdown, open, btn, opts) {
if (!dropdown) return;
const targetBtn = btn || document.getElementById('antigravity-theme-btn');
if (open) {
if (targetBtn) {
const rect = targetBtn.getBoundingClientRect();
const ddWidth = Math.max(Math.round(rect.width), 168);
const rightAnchor = rect.right || rect.left + rect.width;
const maxLeft = Math.max(8, (window.innerWidth || 1200) - ddWidth - 8);
const left = Math.max(8, Math.min(Math.round(rightAnchor - ddWidth), maxLeft));
dropdown.style.top = `${Math.round(rect.bottom + 6)}px`;
dropdown.style.left = `${left}px`;
dropdown.style.right = 'auto';
dropdown.style.width = `${ddWidth}px`;
dropdown.style.minWidth = 'unset';
dropdown.style.boxSizing = 'border-box';
targetBtn.setAttribute('aria-expanded', 'true');
}
dropdown.style.display = 'block';
dropdown.setAttribute('data-browser-occluder', 'true');
if (opts && opts.focusActive) {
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
if (opts && opts.restoreFocus && targetBtn && typeof targetBtn.focus === 'function') {
targetBtn.focus();
}
}
}
let themeMenuListenersInstalled = false;
function mountThemeSelector(toolbarsInput, asFallback = false) {
const toolbars = asFallback ? [] : toolbarsInput || Array.from(document.querySelectorAll(PANE_TOOLBAR_SELECTOR));
lastToolbarNodes = toolbars;
const toolbar = asFallback ? null : findActiveToolbar(toolbars);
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
container.setAttribute('data-ag-fallback-capsule', 'true');
container.style.cssText =
'position:fixed;top:10px;right:14px;display:inline-flex;align-items:center;user-select:none;pointer-events:auto;z-index:2147483640;padding:2px;border-radius:8px;background:rgba(24,24,27,0.92);border:1px solid rgba(255,255,255,0.16);';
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
dropdown.style.cssText = `display:none;position:fixed;background: rgba(255, 255, 255, 1);backdrop-filter:var(--ag-blur-2xl);-webkit-backdrop-filter:var(--ag-blur-2xl);border:1px solid rgba(0,0,0,.08);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12),0 2px 6px rgba(0,0,0,.06);padding:4px;box-sizing:border-box;max-height:310px;overflow-y:auto;scrollbar-width:thin;pointer-events:auto;z-index:9999999;`;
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
item.innerHTML = `<span style="display:inline-flex;align-items:center;gap:7px;width:100%;min-width:0"><span style="display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;flex-shrink:0;line-height:1">${renderThemeIcon(t.icon, 'dd-' + t.id)}</span><span class="antigravity-theme-item-text" style="font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0">${themeNameFor(t, effectiveDark)}</span><span class="antigravity-theme-item-swatch" style="display:inline-flex;align-items:center;flex-shrink:0;margin-left:6px"><span class="ag-swatch-base" style="width:10px;height:10px;border-radius:50%;background:${swatch.base};border:1px solid ${swatchRing};box-sizing:border-box"></span><span class="ag-swatch-accent" style="width:10px;height:10px;border-radius:50%;background:${swatch.accent};border:1px solid ${swatchRing};margin-left:-3px;box-sizing:border-box"></span></span></span>`;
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
const modeHint = document.createElement('div');
modeHint.id = 'antigravity-theme-mode-hint';
modeHint.style.cssText = `margin-top:4px;padding:5px 8px 2px;border-top:1px solid ${modeHintDark ? 'rgba(255,255,255,.08)' : 'rgba(15,23,42,.08)'};font-size:10.5px;line-height:1.3;color:${modeHintDark ? 'rgba(243,244,246,.56)' : 'rgba(27,42,74,.54)'};text-align:center;user-select:none;pointer-events:none`;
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
} catch (err) {}
setDropdownOpenState(dropdown, false, btn, restoreFocus ? { restoreFocus: true } : undefined);
}
updateBanner.onclick = (e) => {
e.preventDefault();
e.stopPropagation();
openUpdateBanner(false);
};
dropdown.appendChild(updateBanner);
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
const focusedItem = items[curIdx >= 0 ? curIdx : 0];
if (focusedItem && focusedItem.id === 'antigravity-theme-update-banner') {
openUpdateBanner(true);
return;
}
if (focusedItem && focusedItem.dataset.themeId) {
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
if (!disposed) ensureSelectorMounted(true);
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
checkThemeUpdateOnce();
if (currentId !== 'stock') {
enforceTitleBarColor(true);
}
}
const scheduleFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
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
engineMode = mode;
const snap = {
schema: 1,
themeVersion: String(THEME_PACK_VERSION || '').replace(/^v/i, ''),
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
healthSnap = snap;
try {
if (window.__antigravityThemeEngine) window.__antigravityThemeEngine.health = cloneHealth(snap);
} catch (e) {}
if (mode === 'fallback' && !fallbackLogged) {
fallbackLogged = true;
try {
console.warn('event=engine.fallback reason=selector-ratio');
} catch (e) {}
}
return snap;
}
function setTheme(id) {
if (disposed || typeof id !== 'string') return false;
const norm = normalizeThemeId(id.trim());
if (!THEMES.some((t) => t.id === norm)) return false;
applyTheme(norm, true);
return true;
}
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
if (engineMode === 'fallback' && modalChromeActive) restoreModalChrome();
} catch (e) {}
resolveH(cloneHealth(healthSnap));
}
function armFrames() {
if (hDone || hClosed || hFrames || disposed) return;
hFrames = true;
scheduleFrame(() => {
if (!hDone && !hClosed && !disposed)
scheduleFrame(() => {
if (!disposed) endHealth();
});
});
}
function pollHealth() {
if (hDone || hClosed || disposed) return;
hPollT = setTimeout(() => {
hPollT = null;
if (hDone || hClosed || disposed) return;
const prev = engineMode;
try {
probeHealth();
} catch (e) {}
if (engineMode !== prev || !document.getElementById('antigravity-theme-selector')) ensureSelectorMounted(true);
if (matchedIds.has('pane.toolbar')) armFrames();
if (!hDone && !hClosed) pollHealth();
}, 500);
}
installTitleBarOverlayGuard();
installModalDismissListeners();
try {
probeHealth();
} catch (e) {}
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
let structRafQueued = false;
let pendingModalMutation = false;
let pendingMaximizeMutation = false;
const structObs = new MutationObserver((records) => {
let hasRelevantMutation = false;
const canL2 = engineMode !== 'fallback';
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
if (disposed) return;
ensureBodySchemeObserved();
ensureSelectorMounted(false);
if (engineMode === 'fallback') {
pendingModalMutation = pendingMaximizeMutation = false;
return;
}
const customActive = activeThemeId() !== 'stock';
if (pendingModalMutation && customActive && performance.now() >= auxPaneResizingUntil) {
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
if (disposed || document.hidden || !document.body) return;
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
if (disposed) return;
disposed = true;
try {
if (engineController) engineController.abort();
} catch (e) {}
try {
if (schemeQueryRef && onSchemeChangeRef) {
if (!listenerSignal && schemeQueryRef.removeEventListener) {
schemeQueryRef.removeEventListener('change', onSchemeChangeRef);
} else if (schemeQueryRef.removeListener) {
schemeQueryRef.removeListener(onSchemeChangeRef);
}
}
} catch (e) {}
clearInterval(selfHealTimerId);
resolveH(undefined);
stopModalChromePulse();
clearModalCloseIntent();
schemeObs.disconnect();
structObs.disconnect();
maximizeObs.disconnect();
try {
const removeById = (id) => {
const node = document.getElementById(id);
if (node && node.parentNode) node.parentNode.removeChild(node);
};
removeById('antigravity-theme-selector');
removeById('antigravity-theme-dropdown');
removeById(STYLE_VARS_ID);
removeById(STYLE_BASE_ID);
removeById(STYLE_DARK_ID);
removeById(LEGACY_STYLE_ID);
} catch (e) {}
try {
const native = window.electronNative;
if (native && native.__antigravityOriginalSetTitleBarOverlay) {
native.setTitleBarOverlay = native.__antigravityOriginalSetTitleBarOverlay;
delete native.__antigravityTitleBarGuardInstalled;
delete native.__antigravityOriginalSetTitleBarOverlay;
}
const wcv = native && native.wcvBrowser;
if (wcv && wcv.__antigravityOriginalSetThemeColor) {
wcv.setThemeColor = wcv.__antigravityOriginalSetThemeColor;
delete wcv.__antigravitySurfaceColorGuardInstalled;
delete wcv.__antigravityOriginalSetThemeColor;
}
} catch (e) {}
if (window.__antigravityThemeEngine && window.__antigravityThemeEngine.version === THEME_PACK_VERSION) {
delete window.__antigravityThemeEngine;
}
delete window.__antigravityThemeEngineLoaded;
}
window.__antigravityThemeEngine = {
version: THEME_PACK_VERSION,
dispose,
setTheme,
health: cloneHealth(healthSnap),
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
})();
