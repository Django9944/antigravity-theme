import {
    GLASS_INTENSITIES,
    isL2Enabled,
    isZhLocale,
    normalizeAppearancePrefs,
    PANE_TOOLBAR_SELECTOR,
    rt
} from './01-bootstrap-selectors.js';
import { parseCssColor } from './03b-color-and-xterm.js';
import { applyTheme } from './04-theme-styles-and-titlebar.js';

const CSS_DICT = __CSS_DICT_JSON__;
const expandEmbeddedCss = (raw) => raw.replace(/§([0-9a-z]+)§/g, (_, idx) => CSS_DICT[Number.parseInt(idx, 36)] ?? '');

export const BASE_CSS = expandEmbeddedCss(__BASE_CSS__);
export const DARK_DELTA_CSS = expandEmbeddedCss(__DARK_DELTA_CSS__);
const SHARED_TOKENS = __SHARED_TOKENS_JSON__;
const TOKEN_KEYS = __TOKEN_KEYS_JSON__;
export const PRIMARY_TOKEN_IDX = TOKEN_KEYS.indexOf('--primary');
export const THEMES = __THEMES_JSON__;
export const STYLE_VARS_ID = 'antigravity-theme-vars';
export const STYLE_BASE_ID = 'antigravity-theme-base';
export const STYLE_DARK_ID = 'antigravity-theme-dark';
export const LEGACY_STYLE_ID = 'antigravity-active-theme';

// 为 SVG icon 中的 id / url(#...) 注入作用域后缀，防止顶栏按钮与下拉菜单产生重复 SVG id
export function renderThemeIcon(iconSvg, scope) {
    if (!iconSvg) return '';
    return iconSvg.replace(/id="(ag-svg-[^"]+)"/g, `id="$1-${scope}"`).replace(/url\(#(ag-svg-[^)]+)\)/g, `url(#$1-${scope})`);
}

// 默认跟随宿主 DOM 外观模式；开启 followSystemColorScheme 后改由系统 prefers-color-scheme 驱动。
export function isSystemDarkMode() {
    try {
        return Boolean(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (_e) {
        return false;
    }
}

export function isEffectiveDark() {
    return rt.followSystemColorScheme ? isSystemDarkMode() : isDarkMode();
}

export function themeVarsCssFor(theme, dark) {
    if (!theme || theme.id === 'stock') return '';
    const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
    const cacheKey = useDark ? '_varsDark' : '_varsLight';
    if (theme[cacheKey] !== undefined) return theme[cacheKey];
    const vals = useDark ? theme.td : theme.t;
    let vars = '';
    const modeShared = useDark ? SHARED_TOKENS.dark || {} : SHARED_TOKENS.light || {};
    for (const [k, v] of Object.entries(SHARED_TOKENS.all || {})) {
        if (v) vars += `${k}:${v};`;
    }
    for (const [k, v] of Object.entries(modeShared)) {
        if (v) vars += `${k}:${v};`;
    }
    if (Array.isArray(vals)) {
        for (let i = 0; i < TOKEN_KEYS.length; i++) {
            const v = vals[i];
            if (v) vars += `${TOKEN_KEYS[i]}:${v};`;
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

export function currentThemeKey(theme, dark) {
    if (!theme || theme.id === 'stock') return 'stock';
    const useDark = dark === undefined ? isEffectiveDark() : Boolean(dark);
    return `${theme.id}:${useDark ? 'dark' : 'light'}`;
}

export function themeNameFor(theme, isDark) {
    if (!theme) return '';
    const dark = isDark === undefined ? isEffectiveDark() : isDark;
    if (!isZhLocale()) {
        return dark && theme.nameEnDark ? theme.nameEnDark : theme.nameEn || (dark && theme.nameDark ? theme.nameDark : theme.name);
    }
    return dark && theme.nameDark ? theme.nameDark : theme.name;
}

let userInteractionEpoch = 0;
let nativeWriteQueue = Promise.resolve();

function queueNativeUpdate(patch) {
    if (!(window.nativeStorage && typeof window.nativeStorage.updateItems === 'function')) return;
    nativeWriteQueue = nativeWriteQueue
        .then(() => {
            return Promise.resolve(window.nativeStorage.updateItems(patch)).then(
                () => undefined,
                () => undefined
            );
        })
        .catch(() => {});
}

const THEME_PREF_KEY = 'custom-theme-id';
const APPEARANCE_PREF_KEY = 'custom-theme-appearance';
const APPEARANCE_LS_KEY = 'antigravity_theme_appearance';

export function loadAppearancePrefs() {
    try {
        const raw = localStorage.getItem(APPEARANCE_LS_KEY);
        const parsed = raw ? normalizeAppearancePrefs(JSON.parse(raw)) : null;
        if (!parsed) return;
        rt.followSystemColorScheme = parsed.followSystemColorScheme;
        rt.glassIntensity = parsed.glassIntensity;
    } catch (_e) {}
}

export function saveAppearancePrefs(prefs, persistNative) {
    rt.followSystemColorScheme = Boolean(prefs.followSystemColorScheme);
    rt.glassIntensity = GLASS_INTENSITIES.includes(prefs.glassIntensity) ? prefs.glassIntensity : 'default';
    const next = { followSystemColorScheme: rt.followSystemColorScheme, glassIntensity: rt.glassIntensity };
    try {
        localStorage.setItem(APPEARANCE_LS_KEY, JSON.stringify(next));
    } catch (_e) {}
    if (persistNative === false) return;
    userInteractionEpoch++;
    queueNativeUpdate({ [APPEARANCE_PREF_KEY]: next });
}

export function saveThemePref(themeId, persistNative) {
    try {
        localStorage.setItem('antigravity_selected_theme', themeId);
    } catch (_e) {}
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

export function normalizeThemeId(rawId) {
    if (!rawId) return '';
    return LEGACY_THEME_ID_MAP[rawId] || rawId;
}

export function activeThemeId() {
    return rt.lastActiveId || getActiveThemeId();
}

export function reconcileAllPrefs() {
    try {
        if (!(window.nativeStorage && typeof window.nativeStorage.getItems === 'function')) return;
        const startEpoch = userInteractionEpoch;
        Promise.resolve(window.nativeStorage.getItems())
            .then((items) => {
                if (userInteractionEpoch !== startEpoch || !items) return;
                const savedTheme = normalizeThemeId(items[THEME_PREF_KEY]);
                const savedAppearance = normalizeAppearancePrefs(items[APPEARANCE_PREF_KEY]);
                let targetTheme = activeThemeId();
                let themeChanged = false;
                let appearanceChanged = false;
                if (savedTheme && savedTheme !== rt.lastActiveId && THEMES.some((t) => t.id === savedTheme)) {
                    targetTheme = savedTheme;
                    themeChanged = true;
                }
                if (
                    savedAppearance &&
                    (savedAppearance.followSystemColorScheme !== rt.followSystemColorScheme ||
                        savedAppearance.glassIntensity !== rt.glassIntensity)
                ) {
                    saveAppearancePrefs(savedAppearance, false);
                    appearanceChanged = true;
                }
                if (themeChanged || appearanceChanged) {
                    applyTheme(targetTheme, false);
                }
            })
            .catch(() => {});
    } catch (_e) {}
}

export function isDarkMode() {
    try {
        const hasD = (el) => el && ['dark', 'theme-dark', 'dark-theme'].some((c) => el.classList.contains(c));
        return Boolean(hasD(document.body) || hasD(document.documentElement));
    } catch (_e) {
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

export function resolveSelectorDark(activeId) {
    if (activeId === 'stock') {
        const sampled = actualSurfaceIsDark();
        if (sampled !== null) return sampled;
        return isDarkMode();
    }
    return isEffectiveDark();
}

export function getActiveThemeId() {
    try {
        const stored = normalizeThemeId(localStorage.getItem('antigravity_selected_theme'));
        if (stored && THEMES.some((t) => t.id === stored)) return stored;
        return 'orbital';
    } catch (_e) {
        return 'orbital';
    }
}

export function getTheme(id) {
    return THEMES.find((t) => t.id === id) || THEMES[0];
}
