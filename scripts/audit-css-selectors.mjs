// @ts-check

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import {
    DEFAULT_CRITICAL_ANCHORS,
    DEFAULT_CSS_FILES,
    DEFAULT_FIXTURES_DIR,
    DEFAULT_STYLED_CRITICAL_TARGETS,
    MUST_STAY_OPAQUE_IDS,
    MUST_STAY_TRANSPARENT_IDS,
    TRANSPARENT_GUARD_HTML
} from './lib/css-audit-guards.mjs';
import { extractCssRules, normalizeSelectorForQuery, splitSelectorList } from './lib/css-audit-parser.mjs';

export { extractCssRules, normalizeSelectorForQuery, splitSelectorList };

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function runFixtureDriftCheck(fixtures, hostRules, criticalAnchors, styledTargets) {
    const matchedKeys = new Set();
    const unsupportedSelectors = [];
    const matchedCriticalAnchors = new Set();
    const matchedStyledTargets = new Set();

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
                { dark: true, theme: 'antigravity-dark', custom: false, glass: '', maxAux: false, browserHole: false },
                { dark: false, theme: 'antigravity-light', custom: false, glass: '', maxAux: false, browserHole: false },
                { dark: true, theme: 'antigravity-dark', custom: true, glass: 'subtle', maxAux: true, browserHole: true },
                { dark: true, theme: 'antigravity-dark', custom: true, glass: 'solid', maxAux: false, browserHole: false }
            ];
            for (const state of states) {
                const rootEl = win.document.documentElement;
                const bodyEl = win.document.body;
                rootEl.classList.toggle('dark', state.dark);
                rootEl.setAttribute('data-ag-theme', state.theme);
                if (state.custom) rootEl.setAttribute('data-ag-custom-theme', 'true');
                else rootEl.removeAttribute('data-ag-custom-theme');
                if (state.glass) rootEl.setAttribute('data-ag-glass', state.glass);
                else rootEl.removeAttribute('data-ag-glass');
                if (state.maxAux) rootEl.setAttribute('data-aux-pane-maximized', 'true');
                else rootEl.removeAttribute('data-aux-pane-maximized');
                if (state.browserHole) {
                    rootEl.setAttribute('data-has-browser-hole', 'true');
                    bodyEl.setAttribute('data-has-browser-hole', 'true');
                } else {
                    rootEl.removeAttribute('data-has-browser-hole');
                    bodyEl.removeAttribute('data-has-browser-hole');
                }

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

    return { matchedKeys, unsupportedSelectors, matchedCriticalAnchors, matchedStyledTargets };
}

function runNegativeBackdropGuard(opaqueRules) {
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

    return { negativeViolations, opaqueMatchedIds, unparseableOpaqueSelectors };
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
    const { matchedKeys, unsupportedSelectors, matchedCriticalAnchors, matchedStyledTargets } = runFixtureDriftCheck(
        fixtures,
        hostRules,
        criticalAnchors,
        styledTargets
    );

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

    const opaqueRules = allRules.filter((rule) => rule.paintsOpaqueSurface);
    const { negativeViolations, opaqueMatchedIds, unparseableOpaqueSelectors } = runNegativeBackdropGuard(opaqueRules);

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
