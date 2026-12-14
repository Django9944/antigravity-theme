import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_CSS_FILES = ['src/runtime/styles/host-surfaces.css', 'src/runtime/styles/host-dark-overrides.css'];
const DEFAULT_FIXTURES_DIR = 'tests/runtime/fixtures';

// Critical host anchors present across our sanitized DOM fixtures that must remain targeted by host CSS
const DEFAULT_CRITICAL_ANCHORS = [
    '[data-testid="pane-titlebar-toolbar"]',
    '[data-testid="toggle-maximize-pane"]',
    '.xterm',
    '[data-testid="media-modal"]',
    '.animate-backdropFadeIn',
    '.settings-modal-backdrop',
    '.settings-modal-container',
    '[data-base-ui-portal]',
    '[role="dialog"]',
    '[role="listbox"]'
];

// Sanitized DOM elements that host CSS rules must actively match (positive drift guard)
const DEFAULT_STYLED_CRITICAL_TARGETS = [
    '[data-testid="media-modal"]',
    '.settings-modal-container',
    '[data-base-ui-portal]',
    '[role="dialog"]',
    '[role="listbox"]'
];

const TRANSPARENT_GUARD_HTML = `
  <div data-base-ui-portal>
    <div id="settings-backdrop-inline" class="settings-modal-backdrop" style="position: fixed; inset: 0px;"></div>
    <div role="dialog" aria-label="Settings" class="settings-modal-container">
      <div class="relative">
        <button role="combobox" aria-expanded="true" data-popup-open>Gemini 4 Neon High</button>
        <div role="presentation">
          <div id="settings-inner-inline-overlay" style="position: fixed; top: 0px; right: 0px; bottom: 0px; left: 0px;"></div>
        </div>
        <div id="settings-inner-focusable-overlay" data-base-ui-focusable class="fixed top-0 left-0 right-0 bottom-0"></div>
        <div id="settings-inline-listbox" role="listbox" data-select-popup data-open>Model option</div>
      </div>
    </div>
  </div>

  <div data-base-ui-portal>
    <div role="presentation">
      <div id="baseui-select-backdrop" data-select-backdrop style="position: fixed; inset: 0px;"></div>
      <div id="baseui-menu-backdrop" data-menu-backdrop style="position: fixed; inset: 0px;"></div>
      <div id="baseui-popover-backdrop" data-popover-backdrop style="position: fixed; inset: 0px;"></div>
      <div id="baseui-combobox-backdrop" data-combobox-backdrop style="position: fixed; inset: 0px;"></div>
      <div id="baseui-generic-backdrop" data-backdrop style="position: fixed; inset: 0px;"></div>
      <div id="baseui-internal-backdrop" role="presentation" data-base-ui-inert style="position: fixed; inset: 0px; user-select: none;"></div>
      <div id="baseui-aria-hidden-scrim" aria-hidden="true" style="position: fixed; inset: 0px;"></div>
    </div>
    <div id="baseui-focusable-fullscreen" data-base-ui-focusable style="position: fixed; inset: 0px;"></div>
    <div id="baseui-viewport-focusable" data-base-ui-focusable data-viewport></div>
    <div>
      <div id="baseui-positioner-wrapper" data-select-positioner style="position: fixed; top: 0px; left: 0px; transform: translate3d(600px, 350px, 0px);">
        <div id="baseui-select-popup" role="listbox" data-select-popup data-open data-side="bottom">Select menu</div>
      </div>
      <div id="baseui-unmarked-menu-wrapper" style="position: fixed; top: 0px; left: 0px;">
        <div id="baseui-menu-popup" role="menu" data-menu-popup data-open>
          <div id="baseui-submenu-popup" role="menu">Effort submenu</div>
        </div>
      </div>
    </div>
    <div role="presentation" style="position: fixed; top: 0px; left: 0px; transform: translate3d(120px, 40px, 0px);">
      <div id="baseui-tooltip-popup" data-open data-side="top" class="rounded-md px-2 py-1">Copy message</div>
    </div>
  </div>

  <div data-floating-ui-portal>
    <div id="floating-ui-overlay" style="position: fixed; overflow: auto; inset: 0px;"></div>
    <div id="floating-ui-menu-wrapper" style="position: fixed; top: 0px; left: 0px;">
      <div role="menu">Floating menu</div>
    </div>
    <div id="floating-ui-popover" data-open style="position: fixed; left: 0px; top: 0px; transform: translate(100px, 80px);">Floating popover</div>
  </div>

  <div data-radix-popper-content-wrapper>
    <div id="radix-wrapper-backdrop" data-backdrop style="position: fixed; inset: 0px;"></div>
  </div>

  <div id="inline-fullscreen-dialog-backdrop" role="dialog" style="position: fixed; inset: 0px;"></div>
  <div id="inline-fullscreen-aria-modal-backdrop" aria-modal="true" style="position: fixed; inset: 0px;"></div>
`;

const MUST_STAY_TRANSPARENT_IDS = [
    'settings-backdrop-inline',
    'settings-inner-inline-overlay',
    'settings-inner-focusable-overlay',
    'baseui-select-backdrop',
    'baseui-menu-backdrop',
    'baseui-popover-backdrop',
    'baseui-combobox-backdrop',
    'baseui-generic-backdrop',
    'baseui-internal-backdrop',
    'baseui-aria-hidden-scrim',
    'baseui-focusable-fullscreen',
    'baseui-viewport-focusable',
    'baseui-positioner-wrapper',
    'baseui-unmarked-menu-wrapper',
    'floating-ui-overlay',
    'floating-ui-menu-wrapper',
    'radix-wrapper-backdrop',
    'inline-fullscreen-dialog-backdrop',
    'inline-fullscreen-aria-modal-backdrop'
];

const MUST_STAY_OPAQUE_IDS = [
    'settings-inline-listbox',
    'baseui-select-popup',
    'baseui-menu-popup',
    'baseui-submenu-popup',
    'baseui-tooltip-popup',
    'floating-ui-popover'
];

/**
 * Splits a selector list on top-level commas, respecting (...) and [...].
 * @param {string} selectorText
 * @returns {string[]}
 */
export function splitSelectorList(selectorText) {
    const out = [];
    let parenDepth = 0;
    let bracketDepth = 0;
    let quoteChar = '';
    let current = '';

    for (let i = 0; i < selectorText.length; i++) {
        const ch = selectorText[i];
        if (quoteChar) {
            current += ch;
            if (ch === '\\' && i + 1 < selectorText.length) {
                current += selectorText[++i];
            } else if (ch === quoteChar) {
                quoteChar = '';
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quoteChar = ch;
            current += ch;
            continue;
        }
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);

        if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
            const trimmed = current.trim();
            if (trimmed) out.push(trimmed);
            current = '';
        } else {
            current += ch;
        }
    }
    const last = current.trim();
    if (last) out.push(last);
    return out;
}

/**
 * Normalizes a CSS selector for static DOM query matching by stripping
 * pseudo-elements and dynamic interactive pseudo-classes while keeping
 * structural selectors intact.
 * @param {string} selector
 * @returns {string}
 */
export function normalizeSelectorForQuery(selector) {
    let cleaned = selector
        .replace(/::(?:before|after|selection|placeholder|backdrop|file-selector-button|marker|-webkit-scrollbar[a-z-]*)/gi, '')
        .replace(/:(?:hover|focus-visible|focus-within|focus|active|visited|target|placeholder-shown)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return '';
    // Handle orphaned combinators after pseudo stripping (unlikely but safe)
    cleaned = cleaned.replace(/^[>+~]\s*|\s*[>+~]$/g, '').trim();
    return cleaned;
}

/**
 * Determines whether a selector targets host UI rather than global root/self chrome.
 * @param {string} selector
 * @returns {boolean}
 */
function isHostTargetedSelector(selector) {
    const trimmed = selector.trim();
    if (!trimmed) return false;
    if (/^(?::root|html|body|\*)(?:[.:[\s>+~].*)?$/i.test(trimmed) && !/[.#[]/.test(trimmed.replace(/^html\.dark/i, ''))) {
        return false;
    }
    if (/^#ag-theme-|^\.ag-theme-/i.test(trimmed)) return false;
    return true;
}

/**
 * Extracts CSS rule entries recursively, handling @media/@supports nesting.
 * @param {string} cssText
 * @param {string} fileName
 * @param {Array<{ file: string, selector: string, querySelector: string, paintsOpaqueSurface: boolean, isHostTargeted: boolean }>} out
 */
function walkCssBlocks(cssText, fileName, out) {
    let i = 0;
    const len = cssText.length;
    while (i < len) {
        while (i < len && /\s/.test(cssText[i])) i++;
        if (i >= len) break;

        let headerEnd = i;
        let quoteChar = '';
        let bracketDepth = 0;
        let parenDepth = 0;
        while (headerEnd < len) {
            const ch = cssText[headerEnd];
            if (quoteChar) {
                if (ch === '\\') headerEnd++;
                else if (ch === quoteChar) quoteChar = '';
                headerEnd++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                quoteChar = ch;
            } else if (ch === '[') {
                bracketDepth++;
            } else if (ch === ']') {
                bracketDepth = Math.max(0, bracketDepth - 1);
            } else if (ch === '(') {
                parenDepth++;
            } else if (ch === ')') {
                parenDepth = Math.max(0, parenDepth - 1);
            } else if (bracketDepth === 0 && parenDepth === 0) {
                if (ch === '{' || ch === ';') break;
            }
            headerEnd++;
        }

        if (headerEnd >= len) break;
        const header = cssText.slice(i, headerEnd).trim();
        if (cssText[headerEnd] === ';') {
            i = headerEnd + 1;
            continue;
        }

        // Find matching closing brace for '{'
        let depth = 1;
        const bodyStart = headerEnd + 1;
        let pos = bodyStart;
        quoteChar = '';
        while (pos < len && depth > 0) {
            const ch = cssText[pos];
            if (quoteChar) {
                if (ch === '\\') pos++;
                else if (ch === quoteChar) quoteChar = '';
                pos++;
                continue;
            }
            if (ch === '"' || ch === "'") quoteChar = ch;
            else if (ch === '{') depth++;
            else if (ch === '}') depth--;
            pos++;
        }
        const body = cssText.slice(bodyStart, Math.max(bodyStart, pos - 1));
        i = pos;

        if (!header) continue;
        if (header.startsWith('@')) {
            if (/^@(?:media|supports|layer)\b/i.test(header)) {
                walkCssBlocks(body, fileName, out);
            }
            continue;
        }

        const paintsOpaqueSurface = /background(?:-color)?\s*:\s*var\(--ag-surface-(?:popover|popover-opaque|modal)\)/i.test(body);
        const selectors = splitSelectorList(header);
        for (const selector of selectors) {
            out.push({
                file: fileName,
                selector,
                querySelector: normalizeSelectorForQuery(selector),
                paintsOpaqueSurface,
                isHostTargeted: isHostTargetedSelector(selector)
            });
        }
    }
}

/**
 * Extracts flattened rule entries from a CSS stylesheet string.
 * @param {string} css
 * @param {string} fileName
 */
export function extractCssRules(css, fileName) {
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const out = [];
    walkCssBlocks(stripped, fileName, out);
    return out;
}

/**
 * Runs bidirectional CSS selector audit across sanitized host fixtures and negative transparent backdrop guards.
 * @param {{
 *   rootDir?: string,
 *   cssSources?: Array<{ file: string, css: string }>,
 *   fixtures?: Array<{ name: string, html: string }>,
 *   criticalAnchors?: string[],
 *   styledTargets?: string[],
 *   minFixtureHitRate?: number
 * }} [options]
 */
export function auditCssSelectors(options = {}) {
    const rootDir = options.rootDir ?? ROOT_DIR;
    const cssSources =
        options.cssSources ??
        DEFAULT_CSS_FILES.map((rel) => ({
            file: rel,
            css: readFileSync(resolve(rootDir, rel), 'utf8')
        }));

    const fixturesDir = resolve(rootDir, DEFAULT_FIXTURES_DIR);
    const fixtures =
        options.fixtures ??
        readdirSync(fixturesDir)
            .filter((name) => name.endsWith('.html'))
            .sort()
            .map((name) => ({
                name,
                html: readFileSync(resolve(fixturesDir, name), 'utf8')
            }));

    const criticalAnchors = options.criticalAnchors ?? DEFAULT_CRITICAL_ANCHORS;
    const styledTargets = options.styledTargets ?? DEFAULT_STYLED_CRITICAL_TARGETS;
    const minFixtureHitRate = options.minFixtureHitRate ?? 0;

    const allRules = [];
    for (const source of cssSources) {
        allRules.push(...extractCssRules(source.css, source.file));
    }

    const hostRules = allRules.filter((rule) => rule.isHostTargeted);
    const matchedKeys = new Set();
    const unsupportedSelectors = [];
    const matchedCriticalAnchors = new Set();
    const matchedStyledTargets = new Set();

    // Positive drift check across sanitized DOM fixtures (dark & light document roots)
    for (const fixture of fixtures) {
        const win = new Window();
        try {
            win.document.body.innerHTML = fixture.html;
            const targetElements = new Map();
            for (const target of styledTargets) {
                const el = win.document.querySelector(target);
                if (el) targetElements.set(target, el);
            }

            const states = [
                { dark: true, theme: 'antigravity-dark' },
                { dark: false, theme: 'antigravity-light' }
            ];
            for (const state of states) {
                win.document.documentElement.classList.toggle('dark', state.dark);
                win.document.documentElement.setAttribute('data-ag-theme', state.theme);

                for (const anchor of criticalAnchors) {
                    if (win.document.querySelector(anchor)) {
                        matchedCriticalAnchors.add(anchor);
                    }
                }

                for (const rule of hostRules) {
                    if (!rule.querySelector) continue;
                    const key = `${rule.file}::${rule.selector}`;
                    try {
                        const nodes = win.document.querySelectorAll(rule.querySelector);
                        if (nodes.length > 0) {
                            matchedKeys.add(key);
                            for (const [target, targetEl] of targetElements.entries()) {
                                if (!matchedStyledTargets.has(target) && Array.prototype.includes.call(nodes, targetEl)) {
                                    matchedStyledTargets.add(target);
                                }
                            }
                        }
                    } catch {
                        if (!unsupportedSelectors.some((u) => u.selector === rule.selector && u.file === rule.file)) {
                            unsupportedSelectors.push({ file: rule.file, selector: rule.selector });
                        }
                    }
                }
            }
        } finally {
            win.close();
        }
    }

    const unmatchedSelectors = [];
    const uniqueHostKeys = new Set();
    for (const rule of hostRules) {
        const key = `${rule.file}::${rule.selector}`;
        if (uniqueHostKeys.has(key)) continue;
        uniqueHostKeys.add(key);
        if (!matchedKeys.has(key)) {
            unmatchedSelectors.push({ file: rule.file, selector: rule.selector });
        }
    }

    const hitRatePercent = uniqueHostKeys.size > 0 ? Number(((matchedKeys.size / uniqueHostKeys.size) * 100).toFixed(2)) : 0;

    // Negative backdrop/overlay/positioner mis-match guard + opaque popup positive baseline
    const opaqueRules = allRules.filter((rule) => rule.paintsOpaqueSurface);
    const negativeViolations = [];
    const opaqueMatchedIds = new Set();
    const unparseableOpaqueSelectors = [];

    const guardWin = new Window();
    try {
        guardWin.document.documentElement.classList.add('dark');
        guardWin.document.documentElement.setAttribute('data-ag-theme', 'antigravity-dark');
        guardWin.document.body.innerHTML = TRANSPARENT_GUARD_HTML;

        for (const rule of opaqueRules) {
            const rawSelector = rule.selector;
            if (/:(?:popover-open|hover|focus-visible|focus-within|focus)\b/.test(rawSelector)) {
                if (rawSelector.includes('[popover]:popover-open')) {
                    if (!rawSelector.includes('[data-backdrop]') || !rawSelector.includes('[style*="inset: 0"]')) {
                        negativeViolations.push({
                            file: rule.file,
                            selector: rawSelector,
                            targetId: 'popover-open-missing-backdrop-exclusion'
                        });
                    }
                }
                continue;
            }
            let nodes;
            try {
                nodes = guardWin.document.querySelectorAll(rawSelector);
            } catch {
                unparseableOpaqueSelectors.push({ file: rule.file, selector: rawSelector });
                continue;
            }
            for (const el of nodes) {
                if (!el.id) continue;
                opaqueMatchedIds.add(el.id);
                if (MUST_STAY_TRANSPARENT_IDS.includes(el.id)) {
                    negativeViolations.push({
                        file: rule.file,
                        selector: rawSelector,
                        targetId: el.id
                    });
                }
            }
        }
    } finally {
        guardWin.close();
    }

    const positiveOpaqueMissing = MUST_STAY_OPAQUE_IDS.filter((id) => !opaqueMatchedIds.has(id));
    const missingCriticalAnchors = criticalAnchors.filter((anchor) => !matchedCriticalAnchors.has(anchor));
    const missingStyledTargets = styledTargets.filter((target) => !matchedStyledTargets.has(target));

    const ok =
        negativeViolations.length === 0 &&
        unparseableOpaqueSelectors.length === 0 &&
        positiveOpaqueMissing.length === 0 &&
        missingCriticalAnchors.length === 0 &&
        missingStyledTargets.length === 0 &&
        hitRatePercent >= minFixtureHitRate;

    return {
        ok,
        summary: {
            totalRules: allRules.length,
            hostTargetedRules: uniqueHostKeys.size,
            matchedHostRules: matchedKeys.size,
            unmatchedHostRules: unmatchedSelectors.length,
            unsupportedSelectors: unsupportedSelectors.length,
            hitRatePercent,
            criticalMatched: matchedCriticalAnchors.size,
            criticalTotal: criticalAnchors.length,
            styledTargetsMatched: matchedStyledTargets.size,
            styledTargetsTotal: styledTargets.length,
            opaqueRulesChecked: opaqueRules.length,
            negativeViolationCount: negativeViolations.length,
            unparseableOpaqueCount: unparseableOpaqueSelectors.length,
            positiveOpaqueMissingCount: positiveOpaqueMissing.length
        },
        negativeViolations,
        unparseableOpaqueSelectors,
        positiveOpaqueMissing,
        missingCriticalAnchors,
        missingStyledTargets,
        unmatchedSample: unmatchedSelectors.slice(0, 20)
    };
}

function main() {
    const args = new Set(process.argv.slice(2));
    const result = auditCssSelectors();

    if (args.has('--json')) {
        console.log(JSON.stringify(result));
    } else {
        const s = result.summary;
        console.log('--- Antigravity Host CSS Selector Audit ---');
        console.log(`Total rules parsed       : ${s.totalRules}`);
        console.log(`Host-targeted selectors  : ${s.hostTargetedRules}`);
        console.log(`Matched fixture selectors: ${s.matchedHostRules} (${s.hitRatePercent}%)`);
        console.log(`Unmatched selectors      : ${s.unmatchedHostRules} (unsupported syntax: ${s.unsupportedSelectors})`);
        console.log(`Critical fixture anchors : ${s.criticalMatched}/${s.criticalTotal}`);
        console.log(`Styled host targets      : ${s.styledTargetsMatched}/${s.styledTargetsTotal}`);
        console.log(`Opaque surface rules     : ${s.opaqueRulesChecked}`);
        console.log(`Negative backdrop hits   : ${s.negativeViolationCount}`);
        console.log(`Missing opaque popups    : ${s.positiveOpaqueMissingCount}`);
        console.log(`Status                   : ${result.ok ? 'PASS' : 'FAIL'}`);
        if (result.negativeViolations.length > 0) {
            console.error('Negative backdrop/positioner violations:', JSON.stringify(result.negativeViolations, null, 2));
        }
        if (result.positiveOpaqueMissing.length > 0) {
            console.error('Missing opaque popup matches:', result.positiveOpaqueMissing);
        }
        if (result.missingCriticalAnchors.length > 0) {
            console.error('Missing critical fixture anchors:', result.missingCriticalAnchors);
        }
        if (result.missingStyledTargets.length > 0) {
            console.error('Missing styled host targets:', result.missingStyledTargets);
        }
    }

    process.exit(result.ok ? 0 : 1);
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
    main();
}
