import { GLASS_INTENSITIES, isL2Enabled, normalizeAppearancePrefs, PANE_TOOLBAR_SELECTOR, rt } from './01-bootstrap-selectors.js';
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
    } catch (e) {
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
    } catch (e) {}
}

export function saveAppearancePrefs(prefs, persistNative) {
    rt.followSystemColorScheme = Boolean(prefs.followSystemColorScheme);
    rt.glassIntensity = GLASS_INTENSITIES.includes(prefs.glassIntensity) ? prefs.glassIntensity : 'default';
    const next = { followSystemColorScheme: rt.followSystemColorScheme, glassIntensity: rt.glassIntensity };
    try {
        localStorage.setItem(APPEARANCE_LS_KEY, JSON.stringify(next));
    } catch (e) {}
    if (persistNative === false) return;
    userInteractionEpoch++;
    queueNativeUpdate({ [APPEARANCE_PREF_KEY]: next });
}

export function saveThemePref(themeId, persistNative) {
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
    } catch (e) {}
}

export function isDarkMode() {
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
    } catch (e) {
        return 'orbital';
    }
}

export function getTheme(id) {
    return THEMES.find((t) => t.id === id) || THEMES[0];
}

function linearToSrgbByte(c) {
    const clamped = Math.max(0, Math.min(1, c));
    const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(srgb * 255);
}

function parseCssAlpha(raw) {
    if (raw === undefined || raw === 'none') return 1;
    return raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
}

// 把任意 CSS 颜色解析为 [r,g,b,a]，支持 3/4/6/8 位 Hex、rgb/rgba、color(srgb r g b / a)、oklch()、lab()
export function parseCssColor(str) {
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
    m = text.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/);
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
            const xr = fx ** 3 > epsilon ? fx ** 3 : (116 * fx - 16) / kappa;
            const yr = L > kappa * epsilon ? ((L + 16) / 116) ** 3 : L / kappa;
            const zr = fz ** 3 > epsilon ? fz ** 3 : (116 * fz - 16) / kappa;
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

export function toHex(r, g, b) {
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

export function contrastColor(hex) {
    const c = parseCssColor(hex);
    if (!c) return '#1B2A4A';
    const lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
    return lum > 0.55 ? '#1B2A4A' : '#FFFFFF';
}

let xtermBridgeInstalled = false;

// 终端（xterm）浅色基底定向桥接
export function installXtermBackgroundBridge() {
    if (xtermBridgeInstalled) return;
    xtermBridgeInstalled = true;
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
}

// 复用持久隐蔽探测节点，替代每次向 body 插拔 div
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

export function readCssVarHex(varName, fallback) {
    try {
        const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
        if (!raw || raw === 'transparent' || raw === 'inherit' || raw === 'initial' || raw === 'unset') return fallback;

        if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
            return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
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
