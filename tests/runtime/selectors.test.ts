import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assembleRuntimeEngineTemplate, RUNTIME_ENGINE_MODULES } from '../../src/adapters/runtime-bundle.js';

const require = createRequire(import.meta.url);
const { sanitizeDomOutline } = require('../../core/asar-patcher.js') as {
  sanitizeDomOutline: (html: string) => string;
};

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ENGINE_TEMPLATE = assembleRuntimeEngineTemplate();
const RUNTIME_JS = readFileSync(resolve(ROOT_DIR, 'dist/runtime/current.js'), 'utf8');
const HOST_SURFACES_CSS = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-surfaces.css'), 'utf8');
const HOST_DARK_CSS = readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-dark-overrides.css'), 'utf8');
const ROOT_MANIFEST = JSON.parse(readFileSync(resolve(ROOT_DIR, 'manifest.json'), 'utf8')) as {
  version: string;
};

const FIXTURE_MAIN = readFileSync(resolve(ROOT_DIR, 'tests/runtime/fixtures/main-view.html'), 'utf8');
const FIXTURE_SETTINGS = readFileSync(resolve(ROOT_DIR, 'tests/runtime/fixtures/settings-dropdown-open.html'), 'utf8');
const FIXTURE_MODALS = readFileSync(resolve(ROOT_DIR, 'tests/runtime/fixtures/modals-open.html'), 'utf8');

interface HostSelectorEntry {
  id: string;
  selector: string;
  kind: 'static' | 'on-demand';
  fragile: boolean;
}

interface EngineHealthSnapshot {
  schema: number;
  themeVersion: string;
  registryVersion: number;
  total: number;
  staticTotal: number;
  staticMatched: number;
  staticRatio: number;
  staticMissing: string[];
  ondemandMissing: string[];
  mode: string;
  measuredAt: string;
}

interface EngineApi {
  version: string;
  dispose: () => void;
  setTheme: (id: string) => boolean;
  health: EngineHealthSnapshot | null;
  selectors: readonly HostSelectorEntry[];
}

const activeWindows: Window[] = [];

function getHostSelector(api: EngineApi, id: string): HostSelectorEntry {
  const entry = api.selectors.find((s) => s.id === id);
  if (!entry) throw new Error(`missing selector entry: ${id}`);
  return entry;
}

function mountFixture(html: string): {
  win: Window;
  api: EngineApi;
  promise: Promise<EngineHealthSnapshot | undefined>;
} {
  const win = new Window({ url: 'https://127.0.0.1/', width: 1280, height: 800 });
  activeWindows.push(win);
  Object.defineProperty(win, 'fetch', {
    configurable: true,
    writable: true,
    value: vi.fn(() => Promise.reject(new Error('network disabled in test'))),
  });
  win.document.body.innerHTML = html;
  const promise = win.eval(RUNTIME_JS) as Promise<EngineHealthSnapshot | undefined>;
  const api = (win as unknown as { __antigravityThemeEngine: EngineApi }).__antigravityThemeEngine;
  return { win, api, promise };
}

afterEach(async () => {
  while (activeWindows.length > 0) {
    const win = activeWindows.pop();
    if (!win) continue;
    const api = (win as unknown as { __antigravityThemeEngine?: EngineApi }).__antigravityThemeEngine;
    api?.dispose();
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
});

describe('engine', () => {
  it('enforces three-table selector boundaries with zero unregistered literals in engine-template.js (TS-15)', () => {
    expect(ENGINE_TEMPLATE).toContain('const HOST_SELECTORS');
    expect(ENGINE_TEMPLATE).toContain('const SELF_SELECTORS');
    expect(ENGINE_TEMPLATE).toContain('const ARIA_PRIMITIVES');
    expect(ENGINE_TEMPLATE).toContain("xterm: '.xterm'");

    const domCallRe = /\.\s*(querySelector|querySelectorAll|closest|matches)\s*\(\s*([^)]+?)\s*\)/g;
    const literalViolations: string[] = [];
    for (const match of ENGINE_TEMPLATE.matchAll(domCallRe)) {
      const method = match[1];
      const arg = match[2]?.trim() ?? '';
      if (arg.startsWith("'") || arg.startsWith('"') || arg.startsWith('`')) {
        literalViolations.push(`${method}(${arg})`);
      }
    }
    expect(literalViolations).toEqual([]);

    const { api } = mountFixture(FIXTURE_MAIN);
    expect(api.selectors.length).toBe(7);
    expect(api.selectors.filter((s) => s.kind === 'static').length).toBe(1);
    const mermaidBackdrop = api.selectors.find((s) => s.id === 'mermaid.backdrop');
    expect(mermaidBackdrop?.fragile).toBe(true);
    const settingsDialog = api.selectors.find((s) => s.id === 'settings.dialog');
    expect(settingsDialog?.selector).toContain('.settings-modal-backdrop');
  });

  it('keeps each runtime module under src/runtime/modules/ modular and <= 450 lines (OPT-13)', () => {
    expect(RUNTIME_ENGINE_MODULES.length).toBeGreaterThanOrEqual(6);
    for (const file of RUNTIME_ENGINE_MODULES) {
      const content = readFileSync(resolve(ROOT_DIR, 'src/runtime/modules', file), 'utf8');
      const lineCount = content.split('\n').length;
      expect(lineCount, `${file} must stay <= 450 lines`).toBeLessThanOrEqual(450);
    }
  });

  it('emits 11-field engine health snapshot with registryVersion=2 and pure semver themeVersion (TS-09)', async () => {
    const { api, promise } = mountFixture(FIXTURE_MAIN);
    const snap = await promise;
    expect(snap).toBeDefined();
    if (!snap) throw new Error('expected health snapshot');
    expect(Object.keys(snap).sort()).toEqual(
      [
        'measuredAt',
        'mode',
        'ondemandMissing',
        'registryVersion',
        'schema',
        'staticMatched',
        'staticMissing',
        'staticRatio',
        'staticTotal',
        'themeVersion',
        'total',
      ].sort(),
    );
    expect(snap.schema).toBe(1);
    expect(snap.registryVersion).toBe(2);
    expect(snap.themeVersion).toBe(ROOT_MANIFEST.version.replace(/^v/i, ''));
    expect(snap.themeVersion.startsWith('v')).toBe(false);
    expect(snap.total).toBe(api.selectors.length);
    expect(snap.staticTotal).toBe(api.selectors.filter((s) => s.kind === 'static').length);
    expect(snap.staticMatched).toBe(1);
    expect(snap.staticRatio).toBe(1);
    expect(snap.staticMissing).toEqual([]);
    expect(snap.mode).toBe('full');
  });

  it('matches static selector pane.toolbar on main-view fixture', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'pane.toolbar');
    expect(win.document.querySelector(entry.selector)).not.toBeNull();
    expect(api.health?.staticMissing).not.toContain('pane.toolbar');
  });

  it('registers pane.maximize as on-demand and keeps main view without split pane in full mode', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'pane.maximize');
    expect(entry.kind).toBe('on-demand');
    expect(win.document.querySelector(entry.selector)).not.toBeNull();
    expect(api.health?.ondemandMissing).not.toContain('pane.maximize');

    const singlePane = mountFixture('<header data-testid="pane-titlebar-toolbar"><div class="flex"></div></header>');
    expect(singlePane.api.health?.mode).toBe('full');
    expect(singlePane.api.health?.staticTotal).toBe(1);
    expect(singlePane.api.health?.staticMatched).toBe(1);
    expect(singlePane.api.health?.staticMissing).toEqual([]);
    expect(singlePane.api.health?.ondemandMissing).toContain('pane.maximize');
  });

  it('matches on-demand selector media.modal when modals-open fixture is mounted', () => {
    const { win, api } = mountFixture(FIXTURE_MODALS);
    const entry = getHostSelector(api, 'media.modal');
    expect(win.document.querySelector(entry.selector)).not.toBeNull();
    expect(api.health?.ondemandMissing).not.toContain('media.modal');
  });

  it('reports on-demand selector media.modal missing on main-view fixture', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'media.modal');
    expect(win.document.querySelector(entry.selector)).toBeNull();
    expect(api.health?.ondemandMissing).toContain('media.modal');
  });

  it('matches on-demand selector mermaid.viewport when modals-open fixture is mounted', () => {
    const { win, api } = mountFixture(FIXTURE_MODALS);
    const entry = getHostSelector(api, 'mermaid.viewport');
    expect(win.document.querySelector(entry.selector)).not.toBeNull();
    expect(api.health?.ondemandMissing).not.toContain('mermaid.viewport');
  });

  it('reports on-demand selector mermaid.viewport missing on main-view fixture', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'mermaid.viewport');
    expect(win.document.querySelector(entry.selector)).toBeNull();
    expect(api.health?.ondemandMissing).toContain('mermaid.viewport');
  });

  it('matches on-demand selector settings.dialog when settings-dropdown-open fixture is mounted', () => {
    const { win, api } = mountFixture(FIXTURE_SETTINGS);
    const entry = getHostSelector(api, 'settings.dialog');
    expect(win.document.querySelector(entry.selector)).not.toBeNull();
    expect(api.health?.ondemandMissing).not.toContain('settings.dialog');
  });

  it('reports on-demand selector settings.dialog missing on main-view fixture', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'settings.dialog');
    expect(win.document.querySelector(entry.selector)).toBeNull();
    expect(api.health?.ondemandMissing).toContain('settings.dialog');
  });

  it('matches on-demand selector settings.wrap when settings-dropdown-open fixture is mounted', () => {
    const { win, api } = mountFixture(FIXTURE_SETTINGS);
    const entry = getHostSelector(api, 'settings.wrap');
    expect(win.document.querySelector(entry.selector)).not.toBeNull();
    expect(api.health?.ondemandMissing).not.toContain('settings.wrap');
  });

  it('reports on-demand selector settings.wrap missing on main-view fixture', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'settings.wrap');
    expect(win.document.querySelector(entry.selector)).toBeNull();
    expect(api.health?.ondemandMissing).toContain('settings.wrap');
  });

  it('matches fragile on-demand selector mermaid.backdrop when modals-open fixture is mounted', () => {
    const { win, api } = mountFixture(FIXTURE_MODALS);
    const entry = getHostSelector(api, 'mermaid.backdrop');
    expect(entry.fragile).toBe(true);
    expect(entry.selector).toBe(
      'div[class*="animate-backdropFadeIn"]:has(~ * [data-testid="mermaid-lightbox-viewport"])',
    );
    // happy-dom throws on relative `:has(~ *)` combinator; verify structural equivalent directly on fixture DOM
    const backdrop = win.document.querySelector('div[class*="animate-backdropFadeIn"]');
    expect(backdrop).not.toBeNull();
    if (!backdrop) throw new Error('missing backdrop');
    let sibling = backdrop.nextElementSibling;
    let foundFollowingViewport = false;
    while (sibling) {
      if (
        sibling.matches('[data-testid="mermaid-lightbox-viewport"]') ||
        sibling.querySelector('[data-testid="mermaid-lightbox-viewport"]')
      ) {
        foundFollowingViewport = true;
        break;
      }
      sibling = sibling.nextElementSibling;
    }
    expect(foundFollowingViewport).toBe(true);
  });

  it('reports fragile on-demand selector mermaid.backdrop missing on main-view fixture', () => {
    const { win, api } = mountFixture(FIXTURE_MAIN);
    const entry = getHostSelector(api, 'mermaid.backdrop');
    expect(entry.fragile).toBe(true);
    expect(win.document.querySelector(entry.selector)).toBeNull();
    expect(api.health?.ondemandMissing).toContain('mermaid.backdrop');
  });

  it('keeps transparent Settings select backdrop clear of opaque portal rules while matching menu listbox (AC-11.3)', () => {
    const win = new Window({ url: 'https://127.0.0.1/', width: 1280, height: 800 });
    activeWindows.push(win);
    win.document.body.innerHTML = FIXTURE_SETTINGS;
    const backdrop = win.document.querySelector('[data-select-backdrop]');
    const listbox = win.document.querySelector('[role="listbox"]');
    expect(backdrop).not.toBeNull();
    expect(listbox).not.toBeNull();
    if (!backdrop || !listbox) throw new Error('missing backdrop or listbox');

    const combinedCss = `${HOST_SURFACES_CSS}\n${HOST_DARK_CSS}`.replace(/\/\*[\s\S]*?\*\//g, '');
    const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
    const opaquePortalSelectors: string[] = [];
    for (const m of combinedCss.matchAll(blockRe)) {
      const selText = m[1]?.trim() ?? '';
      const body = m[2] ?? '';
      if (!/background(?:-color)?\s*:\s*var\(--ag-surface-(?:popover|modal)\)/i.test(body)) continue;
      if (!selText.includes('portal')) continue;
      for (const s of (() => {
        const out: string[] = [];
        let depth = 0;
        let cur = '';
        for (const ch of selText) {
          if (ch === '(') depth++;
          else if (ch === ')') depth = Math.max(0, depth - 1);
          if (ch === ',' && depth === 0) {
            if (cur.trim()) out.push(cur.trim());
            cur = '';
          } else cur += ch;
        }
        if (cur.trim()) out.push(cur.trim());
        return out;
      })()) {
        opaquePortalSelectors.push(s);
      }
    }
    expect(opaquePortalSelectors.length).toBeGreaterThan(0);

    const selectorsMatchingBackdrop: string[] = [];
    let listboxMatched = false;
    for (const sel of opaquePortalSelectors) {
      try {
        if (backdrop.matches(sel)) selectorsMatchingBackdrop.push(sel);
        if (listbox.matches(sel)) listboxMatched = true;
      } catch (_e) {}
    }
    expect(selectorsMatchingBackdrop).toEqual([]);
    expect(listboxMatched).toBe(true);
  });

  it('sanitizes HTML into PII-free DOM outline via dump-dom-outline (T-03-00)', () => {
    const rawHtml = `
      <!-- private comment alice@example.com -->
      <div data-testid="pane-titlebar-toolbar" style="color:red" data-user-email="alice@example.com" onclick="alert(1)">
        <button aria-label="Secret Project Prompt" data-testid="toggle-maximize-pane">Sensitive text</button>
        <div role="dialog" aria-label="Settings" title="user-token-xyz">
          <a href="https://secret.example.com/path">https://secret.example.com/path</a>
        </div>
        <script>window.secret="abc";</script>
      </div>
    `;
    const outline = sanitizeDomOutline(rawHtml);
    expect(outline).toContain('data-testid="pane-titlebar-toolbar"');
    expect(outline).toContain('data-testid="toggle-maximize-pane"');
    expect(outline).toContain('role="dialog"');
    expect(outline).toContain('aria-label="Settings"');
    expect(outline).not.toContain('alice@example.com');
    expect(outline).not.toContain('Sensitive text');
    expect(outline).not.toContain('Secret Project Prompt');
    expect(outline).not.toContain('secret.example.com');
    expect(outline).not.toContain('window.secret');
    expect(outline).not.toContain('style=');
  });
});
