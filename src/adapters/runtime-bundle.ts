import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SemanticIR, ThemeFamilyId } from '../core/types.js';
import { collectCssVariableGroups } from './css-vars.js';

const RUNTIME_SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../runtime');

const STOCK_ICON_SVG =
  '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="ag-svg-stock" x1="2" y1="2" x2="14" y2="14" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#3B82F6"/><stop offset="100%" stop-color="#64748B"/></linearGradient></defs><path d="M13.5 6.5C13 4.2 11 2.5 8.5 2.5C5.5 2.5 3 4.8 2.6 7.8M13.5 3V6.5H10" stroke="url(#ag-svg-stock)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.5 9.5C3 11.8 5 13.5 7.5 13.5C10.5 13.5 13 11.2 13.4 8.2M2.5 13V9.5H6" stroke="url(#ag-svg-stock)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const FAMILY_ORDER: readonly ThemeFamilyId[] = ['orbital', 'prism', 'zenith', 'lagoon', 'solar', 'nova', 'nebula'];

function parseHex6(hex: string): readonly [number, number, number] {
  const clean = hex.trim().replace(/^#/, '').slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color for popover mixing, got: ${hex}`);
  }
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
}

function mixRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  ratioB: number,
): readonly [number, number, number] {
  const ratioA = 1 - ratioB;
  return [
    Math.round(a[0] * ratioA + b[0] * ratioB),
    Math.round(a[1] * ratioA + b[1] * ratioB),
    Math.round(a[2] * ratioA + b[2] * ratioB),
  ];
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}

const PREFIXED_CSS_VAR_RE = /--(?:ag|agy)-[a-z0-9-]+/g;

function collectReferencedPrefixedVars(sources: readonly string[]): Set<string> {
  const used = new Set<string>();
  for (const src of sources) {
    for (const match of src.matchAll(PREFIXED_CSS_VAR_RE)) {
      used.add(match[0]);
    }
  }
  return used;
}

function buildRuntimeTokenMap(ir: SemanticIR, referencedPrefixedVars: ReadonlySet<string>): Record<string, string> {
  const isDark = ir.meta.mode === 'dark' || ir.meta.mode === 'hc-dark';
  const { hostVars, glassVars, agentVars } = collectCssVariableGroups(ir);
  const borderHairline = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.35)';

  const popoverRgb = isDark
    ? mixRgb(parseHex6(ir.runtime.titlebarColor), parseHex6(ir.runtime.userBubbleSolid), 0.45)
    : mixRgb(parseHex6(ir.surface.elevated), parseHex6(ir.runtime.titlebarColor), 0.1);
  const popoverOpaqueHex = rgbToHex(popoverRgb);
  const popoverGlassBg = `rgba(${popoverRgb.join(', ')}, 1)`;
  const modalGlassBg = `rgba(${popoverRgb.join(', ')}, 1)`;
  const popoverBorder = isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.10)';

  const rawEntries: Array<readonly [string, string]> = [
    ...hostVars,
    ...glassVars,
    ...agentVars,
    // Host Tailwind / Radix bridge variables
    ['--ag-mesh', ir.runtime.auroraMesh],
    ['--sidebar-unified-bg', ir.runtime.sidebarUnifiedBg],
    ['--background', 'transparent !important'],
    ['--color-background', 'transparent !important'],
    ['--content', 'transparent !important'],
    ['--color-content', 'transparent !important'],
    ['--card', 'transparent !important'],
    ['--color-card', 'transparent !important'],
    ['--card-border', 'transparent !important'],
    ['--color-card-border', 'transparent !important'],
    ['--muted', 'transparent !important'],
    ['--color-muted', 'transparent !important'],
    ['--secondary', 'transparent !important'],
    ['--color-secondary', 'transparent !important'],
    ['--sidebar-muted', 'transparent !important'],
    ['--color-sidebar-muted', 'transparent !important'],
    ['--sidebar-secondary', 'transparent !important'],
    ['--color-sidebar-secondary', 'transparent !important'],
    ['--popover', `${popoverGlassBg} !important`],
    ['--color-popover', `${popoverGlassBg} !important`],
    ['--popover-foreground', `${ir.fg.primary} !important`],
    ['--color-popover-foreground', `${ir.fg.primary} !important`],
    ['--menu', `${popoverGlassBg} !important`],
    ['--color-menu', `${popoverGlassBg} !important`],
    ['--menu-border', `${popoverBorder} !important`],
    ['--color-menu-border', `${popoverBorder} !important`],
    ['--foreground', `${ir.fg.primary} !important`],
    ['--color-foreground', `${ir.fg.primary} !important`],
    ['--secondary-foreground', `${ir.fg.primary} !important`],
    ['--color-secondary-foreground', `${ir.fg.primary} !important`],
    ['--muted-foreground', `${ir.fg.muted} !important`],
    ['--color-muted-foreground', `${ir.fg.muted} !important`],
    ['--placeholder', `${ir.fg.muted} !important`],
    ['--color-placeholder', `${ir.fg.muted} !important`],
    ['--primary', `${ir.fg.accent} !important`],
    ['--color-primary', `${ir.fg.accent} !important`],
    ['--primary-foreground', `${ir.agent.approveBtnFg} !important`],
    ['--color-primary-foreground', `${ir.agent.approveBtnFg} !important`],
    ['--sidebar', `${ir.runtime.titlebarColor} !important`],
    ['--color-sidebar', `${ir.runtime.titlebarColor} !important`],
    ['--shell', `${ir.runtime.titlebarColor} !important`],
    ['--border', `${borderHairline} !important`],
    ['--color-border', `${borderHairline} !important`],
    ['--terminal-bg', `${ir.runtime.baseFallbackBg} !important`],
    ['--selection', `${ir.runtime.selectionBg} !important`],
    ['--media-modal-bg', `${ir.runtime.mediaModalBg} !important`],
    ['--media-capsule-bg', `${ir.runtime.mediaCapsuleBg} !important`],
    ['--media-capsule-border', `${ir.runtime.mediaCapsuleBorder} !important`],
    ['--media-capsule-hover', `${ir.runtime.mediaCapsuleHover} !important`],
    ['--media-capsule-fg', `${ir.runtime.mediaCapsuleFg} !important`],
    // Semantic runtime tokens consumed by host-surfaces.css & host-dark-overrides.css
    ['--ag-base-bg', ir.runtime.baseFallbackBg],
    ['--ag-fg', ir.fg.primary],
    ['--ag-fg-secondary', ir.fg.secondary],
    ['--ag-fg-muted', ir.fg.muted],
    ['--ag-fg-placeholder', ir.fg.muted],
    ['--ag-accent', ir.fg.accent],
    ['--ag-accent-deep', ir.runtime.accentDeep],
    ['--ag-accent-solid', ir.agent.approveBtnBg],
    ['--ag-accent-rgb', ir.runtime.accentRgb],
    ['--ag-accent-gradient', ir.runtime.accentGradient],
    ['--ag-scrollbar-v', ir.runtime.scrollbarGradientV],
    ['--ag-scrollbar-h', ir.runtime.scrollbarGradientH],
    ['--ag-spinner-1', ir.runtime.spinnerDots[0]],
    ['--ag-spinner-2', ir.runtime.spinnerDots[1]],
    ['--ag-spinner-3', ir.runtime.spinnerDots[2]],
    ['--ag-spinner-4', ir.runtime.spinnerDots[3]],
    ['--ag-inline-code-bg', ir.artifact.inlineCodeBg],
    ['--ag-inline-code-fg', ir.artifact.inlineCodeFg],
    ['--ag-inline-code-border', ir.runtime.inlineCodeBorder],
    ['--ag-popover-backdrop', 'blur(24px) saturate(145%)'],
    ['--ag-popover-border', popoverBorder],
    [
      '--ag-shadow-floating',
      isDark
        ? '0 6px 18px rgba(0, 0, 0, 0.52), 0 2px 6px rgba(0, 0, 0, 0.32)'
        : '0 4px 14px rgba(0, 0, 0, 0.12), 0 1px 4px rgba(0, 0, 0, 0.06)',
    ],
    [
      '--ag-shadow-popover',
      isDark
        ? '0 14px 36px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.38)'
        : '0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.08)',
    ],
    [
      '--ag-shadow-tooltip',
      isDark
        ? '0 8px 24px rgba(0, 0, 0, 0.56), 0 2px 8px rgba(0, 0, 0, 0.34)'
        : '0 8px 20px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06)',
    ],
    ['--ag-surface-popover', popoverGlassBg],
    ['--ag-surface-modal', modalGlassBg],
    ['--ag-surface-popover-opaque', popoverOpaqueHex],
    ['--ag-surface-user-bubble', ir.runtime.userBubbleSolid],
    ['--ag-terminal-panel-bg', ir.runtime.terminalPanelBg],
    ['--ag-terminal-cursor', ir.terminal.cursor],
    ['--ag-terminal-selection', ir.terminal.selectionBackground],
    ['--ag-terminal-ansi-0', ir.terminal.ansi.black],
    ['--ag-terminal-ansi-1', ir.terminal.ansi.red],
    ['--ag-terminal-ansi-2', ir.terminal.ansi.green],
    ['--ag-terminal-ansi-3', ir.terminal.ansi.yellow],
    ['--ag-terminal-ansi-4', ir.terminal.ansi.blue],
    ['--ag-terminal-ansi-5', ir.terminal.ansi.magenta],
    ['--ag-terminal-ansi-6', ir.terminal.ansi.cyan],
    ['--ag-terminal-ansi-7', ir.terminal.ansi.white],
    ['--ag-terminal-ansi-8', ir.terminal.ansi.brightBlack],
    ['--ag-terminal-ansi-9', ir.terminal.ansi.brightRed],
    ['--ag-settings-bg', ir.runtime.settingsDialogBg],
    ['--ag-danger', ir.status.danger.solid],
    ['--ag-danger-hover', ir.agent.errorAccent],
    ['--ag-mermaid-viewport-bg', ir.surface.canvas],
    ['--ag-mermaid-viewport-shadow', isDark ? '0 12px 36px rgba(0, 0, 0, 0.45)' : '0 12px 36px rgba(0, 0, 0, 0.16)'],
    // Token-First host bridge tokens (shared across Light + Dark without selector duplication)
    ['--ag-sidebar-border-r', isDark ? borderHairline : 'rgba(255, 255, 255, 0.32)'],
    ['--ag-sidebar-panel-bg', isDark ? ir.runtime.titlebarColor : ir.runtime.baseFallbackBg],
    ['--ag-sidebar-sticky-bg', isDark ? popoverOpaqueHex : ir.runtime.baseFallbackBg],
    ['--ag-divider-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.22)'],
    ['--ag-sidebar-cta-bg', isDark ? 'rgba(var(--ag-accent-rgb), 0.14)' : 'rgba(255, 255, 255, 0.42)'],
    ['--ag-sidebar-cta-border', isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.72)'],
    ['--ag-sidebar-cta-shadow', isDark ? '0 2px 8px rgba(0, 0, 0, 0.25)' : '0 1px 4px rgba(0, 0, 0, 0.06)'],
    ['--ag-sidebar-hover-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.30)'],
    ['--ag-sidebar-icon', isDark ? ir.fg.accent : ir.fg.secondary],
    ['--ag-sidebar-icon-opacity', isDark ? '0.88' : '1'],
    ['--ag-row-hover-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.55)'],
    ['--ag-row-selected-bg', isDark ? 'rgba(var(--ag-accent-rgb), 0.20)' : 'rgba(255, 255, 255, 0.66)'],
    ['--ag-row-action-hover-bg', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(10, 10, 12, 0.06)'],
    ['--ag-titlebar-border-b', isDark ? borderHairline : 'rgba(255, 255, 255, 0.30)'],
    ['--ag-hover-chip-bg', isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.55)'],
    ['--ag-toolbar-pill-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.72)'],
    ['--ag-toolbar-pill-hover-bg', isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.92)'],
    ['--ag-toolbar-pill-border', isDark ? borderHairline : 'rgba(255, 255, 255, 0.92)'],
    ['--ag-toolbar-pill-shadow', isDark ? 'none' : '0 1px 3px rgba(0, 0, 0, 0.04)'],
    ['--ag-toolbar-pill-hover-shadow', isDark ? 'none' : '0 2px 6px rgba(0, 0, 0, 0.08)'],
    ['--ag-tabs-bg-shadow', isDark ? '0 1px 3px rgba(0, 0, 0, 0.20)' : '0 1px 3px rgba(0, 0, 0, 0.04)'],
    ['--ag-tabs-active-bg', isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.95)'],
    ['--ag-tabs-active-border', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.92)'],
    ['--ag-tabs-active-shadow', isDark ? '0 1px 3px rgba(0, 0, 0, 0.25)' : '0 1px 3px rgba(0, 0, 0, 0.08)'],
    ['--ag-tabs-inactive-hover-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.45)'],
    ['--ag-composer-bg', isDark ? 'rgba(15, 23, 42, 0.74)' : 'rgba(255, 255, 255, 0.78)'],
    ['--ag-composer-border', isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.85)'],
    [
      '--ag-composer-shadow',
      isDark
        ? '0 8px 28px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
        : '0 8px 28px rgba(0, 0, 0, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.95)',
    ],
    ['--ag-search-bg', isDark ? 'rgba(15, 23, 42, 0.72)' : 'rgba(255, 255, 255, 0.82)'],
    ['--ag-search-border', isDark ? borderHairline : 'rgba(255, 255, 255, 0.92)'],
    ['--ag-search-shadow', isDark ? '0 1px 4px rgba(0, 0, 0, 0.28)' : '0 1px 4px rgba(0, 0, 0, 0.06)'],
    ['--ag-search-focus-bg', isDark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.95)'],
    [
      '--ag-user-bubble-shadow',
      isDark
        ? '0 3px 14px rgba(0, 0, 0, 0.30), inset 0 0 0 1px rgba(var(--ag-accent-rgb), 0.25)'
        : '0 3px 14px rgba(0, 0, 0, 0.06), inset 0 0 0 1px rgba(var(--ag-accent-rgb), 0.16)',
    ],
    ['--ag-send-disabled-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.45)'],
    ['--ag-send-disabled-border', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.60)'],
    ['--ag-send-disabled-opacity', isDark ? '1' : '0.55'],
    ['--ag-send-border', isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.90)'],
    ['--ag-send-shadow', isDark ? '0 4px 12px rgba(0, 0, 0, 0.35)' : '0 4px 12px rgba(var(--ag-accent-rgb), 0.35)'],
    ['--ag-send-hover-bg', isDark ? ir.agent.approveBtnBg : ir.runtime.accentDeep],
    ['--ag-send-hover-filter', isDark ? 'brightness(1.08)' : 'none'],
    [
      '--ag-send-hover-shadow',
      isDark ? '0 6px 16px rgba(0, 0, 0, 0.42)' : '0 6px 16px rgba(var(--ag-accent-rgb), 0.38)',
    ],
    ['--ag-record-bg', isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.42)'],
    ['--ag-record-border', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.55)'],
    ['--ag-record-hover-bg', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.72)'],
    ['--ag-record-hover-border', isDark ? 'rgba(var(--ag-accent-rgb), 0.40)' : 'rgba(var(--ag-accent-rgb), 0.32)'],
    [
      '--ag-record-hover-shadow',
      isDark ? '0 2px 8px rgba(0, 0, 0, 0.36)' : '0 2px 8px rgba(var(--ag-accent-rgb), 0.18)',
    ],
    ['--ag-record-disabled-bg', isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.32)'],
    ['--ag-record-disabled-opacity', isDark ? '0.45' : '0.55'],
    [
      '--ag-record-active-shadow',
      isDark
        ? '0 0 0 3px rgba(239, 68, 68, 0.18), 0 2px 10px rgba(239, 68, 68, 0.40)'
        : '0 0 0 3px rgba(239, 68, 68, 0.16), 0 2px 10px rgba(239, 68, 68, 0.35)',
    ],
    ['--ag-accent-hover-bg', isDark ? 'rgba(var(--ag-accent-rgb), 0.16)' : 'rgba(var(--ag-accent-rgb), 0.15)'],
    ['--ag-overview-hover', isDark ? 'rgba(var(--ag-accent-rgb), 0.18)' : 'rgba(var(--ag-accent-rgb), 0.15)'],
    ['--ag-context-track', isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.08)'],
    ['--ag-security-pill-bg', isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(var(--ag-accent-rgb), 0.12)'],
    ['--ag-security-pill-hover-bg', isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(var(--ag-accent-rgb), 0.22)'],
    ['--ag-scroll-btn-hover-bg', isDark ? popoverGlassBg : '#FFFFFF'],
    ['--ag-scroll-btn-hover-shadow', isDark ? '0 8px 22px rgba(0, 0, 0, 0.65)' : '0 6px 18px rgba(0, 0, 0, 0.16)'],
    ['--ag-scrollbar-idle', isDark ? 'rgba(var(--ag-accent-rgb), 0.42)' : 'rgba(var(--ag-accent-rgb), 0.40)'],
    [
      '--ag-scrollbar-glow',
      isDark ? '0 0 6px rgba(var(--ag-accent-rgb), 0.35)' : '0 0 6px rgba(var(--ag-accent-rgb), 0.30)',
    ],
    ['--ag-aux-tab-active-bg', isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)'],
    ['--ag-aux-tab-active-border', isDark ? '1px solid rgba(255, 255, 255, 0.10)' : 'none'],
    ['--ag-aux-tab-active-shadow', isDark ? '0 2px 8px rgba(0, 0, 0, 0.35)' : 'none'],
    ['--ag-aux-tab-hover-bg', isDark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(255, 255, 255, 0.35)'],
    [
      '--ag-aux-tab-actions-fade',
      isDark
        ? 'linear-gradient(to right, transparent 0%, rgba(255, 255, 255, 0.08) 32%, rgba(255, 255, 255, 0.18) 100%)'
        : 'linear-gradient(to right, transparent 0%, rgba(255, 255, 255, 0.86) 32%, rgba(255, 255, 255, 0.95) 100%)',
    ],
    ['--ag-aux-tab-btn-hover-bg', isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.65)'],
    ['--ag-aux-tab-btn-hover-fg', isDark ? '#FFFFFF' : ir.fg.primary],
    ['--ag-aux-tab-btn-hover-shadow', isDark ? 'none' : '0 1px 3px rgba(0, 0, 0, 0.08)'],
    ['--ag-aux-max-border-b', isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.08)'],
    ['--ag-sticky-card-bg', isDark ? popoverGlassBg : 'rgba(255, 255, 255, 0.88)'],
    ['--ag-terminal-frame-border', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.74)'],
    [
      '--ag-terminal-frame-shadow',
      isDark
        ? '0 4px 18px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
        : '0 4px 18px rgba(0, 0, 0, 0.05), inset 0 1px 0 rgba(255, 255, 255, 0.85)',
    ],
  ];

  const prunedEntries = rawEntries.filter(([name]) => {
    if (!name.startsWith('--ag-') && !name.startsWith('--agy-')) return true;
    return referencedPrefixedVars.has(name);
  });
  prunedEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(prunedEntries);
}

export interface CompiledRuntimeBundle {
  readonly currentCss: string;
  readonly currentJs: string;
}

export const RUNTIME_ENGINE_MODULES = [
  '01-bootstrap-selectors.js',
  '02-update-badge.js',
  '03-theme-prefs-and-color.js',
  '04-theme-styles-and-titlebar.js',
  '05-modal-chrome.js',
  '06-switcher-ui.js',
  '07-switcher-mount.js',
  '08-health-and-lifecycle.js',
] as const;

const ENGINE_MODULES_PLACEHOLDER = '/* __ENGINE_MODULES__ */';

/** Strips ESM import/export wrappers so runtime modules evaluate inside the single compiled IIFE. */
function unwrapRuntimeModule(source: string): string {
  const normalized = source.replace(/\r\n/g, '\n');
  return normalized
    .replace(
      /^import\s+(?:\{[\s\S]*?\}|[A-Za-z_$][\w$]*|\*\s+as\s+[A-Za-z_$][\w$]*)\s+from\s+['"]\.\/[^'"]+['"];?\s*\n?/gm,
      '',
    )
    .replace(/^export\s+(?=(?:const|let|var|function)\b)/gm, '');
}

/** Assembles `engine-template.js` and ordered `src/runtime/modules/*.js` sources into a single runtime template string. */
export function assembleRuntimeEngineTemplate(): string {
  const normalizeLf = (s: string): string => s.replace(/\r\n/g, '\n');
  const shell = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'engine-template.js'), 'utf8'));
  if (!shell.includes(ENGINE_MODULES_PLACEHOLDER)) {
    throw new Error(`Missing ${ENGINE_MODULES_PLACEHOLDER} placeholder in src/runtime/engine-template.js`);
  }
  const assembledModules = RUNTIME_ENGINE_MODULES.map((file) =>
    unwrapRuntimeModule(readFileSync(resolve(RUNTIME_SRC_DIR, 'modules', file), 'utf8')).trimEnd(),
  ).join('\n\n');
  return shell.replace(ENGINE_MODULES_PLACEHOLDER, () => assembledModules);
}

/** Strips internal comments and leading indentation from assembled engine template while preserving its license header. */
function compactTemplateJs(js: string): string {
  const lines = js.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trimStart();
    if (!trimmed) continue;
    if (i >= 3 && trimmed.startsWith('//')) continue;
    out.push(trimmed);
  }
  return `${out.join('\n')}\n`;
}

/**
 * Tokenizes quoted strings and strips CSS comments / non-semantic whitespace when embedding styles into JS.
 * Preserves spaces inside quoted attribute values and math `+`/`-` operators.
 */
export function compactEmbeddedCss(css: string): string {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const strings: string[] = [];
  const tokenized = withoutComments.replace(/(["'])(?:\\.|(?!\1).)*\1/g, (m) => {
    const token = `__AG_STR_${strings.length}__`;
    strings.push(m);
    return token;
  });
  const compacted = tokenized
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*!important\b/gi, '!important')
    .replace(/;}/g, '}')
    .trim();
  return compacted.replace(/__AG_STR_(\d+)__/g, (_, idx) => strings[Number(idx)] ?? '');
}

const CSS_DICT_SENTINEL = '§';

const EMBEDDED_CSS_TOKENS: readonly string[] = [
  '[data-has-browser-hole="true"]',
  '[data-testid="voice-live-pill"]',
  'var(--ag-popover-backdrop)',
  '[data-testid="media-modal"]',
  'var(--ag-surface-popover)',
  'rgba(var(--ag-accent-rgb),',
  '-webkit-backdrop-filter:',
  'var(--ag-popover-border)',
  '[data-base-ui-portal]',
  'transparent!important',
  'background-color:',
  'rgba(255,255,255,',
  'backdrop-filter:',
  '[data-testid="',
  'border-radius:',
  'border-color:',
  'var(--ag-fg)',
  'box-shadow:',
  'rgba(0,0,0,',
  '!important',
  '[class*="',
  'var(--ag-',
].sort((a, b) => b.length - a.length);

/** Compresses compacted base & dark CSS pair via a collision-checked dictionary sentinel (`§<base36>§`). */
function compressEmbeddedCssPair(
  baseCss: string,
  darkCss: string,
): { dict: readonly string[]; baseEncoded: string; darkEncoded: string } {
  if (baseCss.includes(CSS_DICT_SENTINEL) || darkCss.includes(CSS_DICT_SENTINEL)) {
    throw new Error(`Embedded CSS already contains dictionary sentinel "${CSS_DICT_SENTINEL}"`);
  }
  const dict: string[] = [];
  let baseEncoded = baseCss;
  let darkEncoded = darkCss;
  for (const token of EMBEDDED_CSS_TOKENS) {
    const baseCount = baseEncoded.split(token).length - 1;
    const darkCount = darkEncoded.split(token).length - 1;
    const occurrences = baseCount + darkCount;
    if (occurrences === 0) continue;
    const refLen = 2 + dict.length.toString(36).length;
    const netSavings = occurrences * (token.length - refLen) - (token.length + 3);
    if (netSavings <= 0) continue;
    const placeholder = `${CSS_DICT_SENTINEL}${dict.length.toString(36)}${CSS_DICT_SENTINEL}`;
    dict.push(token);
    baseEncoded = baseEncoded.split(token).join(placeholder);
    darkEncoded = darkEncoded.split(token).join(placeholder);
  }
  return { dict, baseEncoded, darkEncoded };
}

/** Encodes a string as a JS template literal without escaping double quotes. */
function encodeJsTemplateLiteral(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r');
  return `\`${escaped}\``;
}

/**
 * Compiles all 14 OKLCH SemanticIRs and modular runtime sources into deterministic
 * desktop Electron injection payloads: `dist/runtime/current.css` and `dist/runtime/current.js`.
 */
export function emitDesktopRuntimeBundle(
  irs: readonly SemanticIR[],
  version: string,
  repoSlug = 'Django9944/antigravity-theme',
): CompiledRuntimeBundle {
  const normalizeLf = (s: string): string => s.replace(/\r\n/g, '\n');

  const companionCss = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'styles/companion.css'), 'utf8'));
  const hostSurfacesCss = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'styles/host-surfaces.css'), 'utf8'));
  const hostDarkCss = normalizeLf(readFileSync(resolve(RUNTIME_SRC_DIR, 'styles/host-dark-overrides.css'), 'utf8'));
  const templateJs = assembleRuntimeEngineTemplate();
  const referencedPrefixedVars = collectReferencedPrefixedVars([
    companionCss,
    hostSurfacesCss,
    hostDarkCss,
    templateJs,
  ]);

  const byFamily = new Map<ThemeFamilyId, { light?: SemanticIR; dark?: SemanticIR }>();
  for (const ir of irs) {
    const slot = byFamily.get(ir.meta.family) ?? {};
    if (ir.meta.mode === 'dark' || ir.meta.mode === 'hc-dark') slot.dark = ir;
    else slot.light = ir;
    byFamily.set(ir.meta.family, slot);
  }

  const rawPairs: Array<{
    family: ThemeFamilyId;
    light: SemanticIR;
    dark: SemanticIR;
    tokens: Record<string, string>;
    tokensDark: Record<string, string>;
  }> = [];
  const tokenKeySet = new Set<string>();

  for (const family of FAMILY_ORDER) {
    const pair = byFamily.get(family);
    if (!pair?.light || !pair.dark) {
      throw new Error(`Missing light/dark pair for runtime family "${family}"`);
    }
    const tokens = buildRuntimeTokenMap(pair.light, referencedPrefixedVars);
    const tokensDark = buildRuntimeTokenMap(pair.dark, referencedPrefixedVars);
    for (const k of Object.keys(tokens)) tokenKeySet.add(k);
    for (const k of Object.keys(tokensDark)) tokenKeySet.add(k);
    rawPairs.push({ family, light: pair.light, dark: pair.dark, tokens, tokensDark });
  }

  const allKeys = [...tokenKeySet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sharedAll: Record<string, string> = {};
  const sharedLight: Record<string, string> = {};
  const sharedDark: Record<string, string> = {};
  const tokenKeys: string[] = [];

  for (const key of allKeys) {
    const lightVals = rawPairs.map((p) => p.tokens[key] ?? '');
    const darkVals = rawPairs.map((p) => p.tokensDark[key] ?? '');
    const firstLight = lightVals[0] ?? '';
    const firstDark = darkVals[0] ?? '';
    const lightConst = lightVals.every((v) => v === firstLight);
    const darkConst = darkVals.every((v) => v === firstDark);

    if (lightConst && darkConst && firstLight === firstDark) {
      if (firstLight) sharedAll[key] = firstLight;
    } else {
      if (lightConst && firstLight) sharedLight[key] = firstLight;
      if (darkConst && firstDark) sharedDark[key] = firstDark;
      if (!lightConst || !darkConst) {
        tokenKeys.push(key);
      }
    }
  }

  const sharedTokens = {
    all: sharedAll,
    light: sharedLight,
    dark: sharedDark,
  };

  const runtimeThemes: Array<Record<string, unknown>> = rawPairs.map(({ family, light, dark, tokens, tokensDark }) => ({
    id: family,
    variantIdLight: light.meta.id,
    variantIdDark: dark.meta.id,
    name: light.meta.nameZh,
    nameDark: dark.meta.nameZh,
    titlebarColor: light.runtime.titlebarColor,
    titlebarColorDark: dark.runtime.titlebarColor,
    symbolColor: light.runtime.titlebarSymbolColor,
    symbolColorDark: dark.runtime.titlebarSymbolColor,
    icon: light.meta.iconSvg,
    t: tokenKeys.map((k) => (Object.prototype.hasOwnProperty.call(sharedLight, k) ? '' : (tokens[k] ?? ''))),
    td: tokenKeys.map((k) => (Object.prototype.hasOwnProperty.call(sharedDark, k) ? '' : (tokensDark[k] ?? ''))),
  }));

  runtimeThemes.push({
    id: 'stock',
    name: '官方原版',
    nameDark: '官方原版',
    icon: STOCK_ICON_SVG,
  });

  const embeddedBaseCss = compactEmbeddedCss(hostSurfacesCss);
  const embeddedDarkCss = compactEmbeddedCss(hostDarkCss);
  const { dict: cssDict, baseEncoded, darkEncoded } = compressEmbeddedCssPair(embeddedBaseCss, embeddedDarkCss);
  const compactedTemplateJs = compactTemplateJs(templateJs);
  const versionTag = version.startsWith('v') ? version : `v${version}`;
  const currentJs = compactedTemplateJs
    .replace('__THEME_PACK_VERSION__', () => JSON.stringify(versionTag))
    .replace('__THEME_PACK_REPO__', () => JSON.stringify(repoSlug))
    .replace('__CSS_DICT_JSON__', () => JSON.stringify(cssDict))
    .replace('__BASE_CSS__', () => encodeJsTemplateLiteral(baseEncoded))
    .replace('__DARK_DELTA_CSS__', () => encodeJsTemplateLiteral(darkEncoded))
    .replace('__SHARED_TOKENS_JSON__', () => JSON.stringify(sharedTokens))
    .replace('__TOKEN_KEYS_JSON__', () => JSON.stringify(tokenKeys))
    .replace('__THEMES_JSON__', () => JSON.stringify(runtimeThemes));

  return {
    currentCss: companionCss,
    currentJs,
  };
}
