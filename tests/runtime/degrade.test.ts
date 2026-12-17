import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RUNTIME_JS = readFileSync(resolve(ROOT_DIR, 'dist/runtime/current.js'), 'utf8');
const RUNTIME_CSS = readFileSync(resolve(ROOT_DIR, 'dist/runtime/current.css'), 'utf8');

interface HealthSnapshot {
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
  health: HealthSnapshot | null;
  classifyMode: (matched: number, total: number) => string;
}

const activeWindows: Window[] = [];

function syncFakeTimers(win: Window): void {
  Object.defineProperty(win, 'setTimeout', {
    configurable: true,
    writable: true,
    value: globalThis.setTimeout.bind(globalThis),
  });
  Object.defineProperty(win, 'clearTimeout', {
    configurable: true,
    writable: true,
    value: globalThis.clearTimeout.bind(globalThis),
  });
  Object.defineProperty(win, 'setInterval', {
    configurable: true,
    writable: true,
    value: globalThis.setInterval.bind(globalThis),
  });
  Object.defineProperty(win, 'clearInterval', {
    configurable: true,
    writable: true,
    value: globalThis.clearInterval.bind(globalThis),
  });
  Object.defineProperty(win, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: (cb: FrameRequestCallback) => globalThis.setTimeout(() => cb(Date.now()), 16),
  });
}

function createWindow(html: string, setup?: (w: Window) => void): Window {
  const win = new Window({ url: 'https://127.0.0.1/', width: 1280, height: 800 });
  activeWindows.push(win);
  Object.defineProperty(win, 'fetch', {
    configurable: true,
    writable: true,
    value: vi.fn(() => Promise.reject(new Error('network disabled in test'))),
  });
  win.document.body.innerHTML = html;
  if (setup) setup(win);
  return win;
}

function runEngine(win: Window): { api: EngineApi; promise: Promise<HealthSnapshot | undefined> } {
  const promise = win.eval(RUNTIME_JS) as Promise<HealthSnapshot | undefined>;
  const api = (win as unknown as { __antigravityThemeEngine: EngineApi }).__antigravityThemeEngine;
  return { api, promise };
}

afterEach(async () => {
  while (activeWindows.length > 0) {
    const win = activeWindows.pop();
    if (!win) continue;
    const api = (win as unknown as { __antigravityThemeEngine?: EngineApi }).__antigravityThemeEngine;
    api?.dispose();
    await win.happyDOM.close();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('engine', () => {
  it('runs in full mode when 1/1 static selector matches and mounts in pane toolbar even without toggle-maximize-pane (TS-11)', () => {
    const win = createWindow('<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>');
    const { api } = runEngine(win);
    expect(api.health?.staticMatched).toBe(1);
    expect(api.health?.staticTotal).toBe(1);
    expect(api.health?.staticMissing).toEqual([]);
    expect(api.health?.mode).toBe('full');
    const selectorEl = win.document.getElementById('antigravity-theme-selector');
    expect(selectorEl).not.toBeNull();
    expect(selectorEl?.getAttribute('data-ag-fallback-capsule')).toBeNull();
  });

  it('runs in degraded mode (1/2) and keeps toolbar switcher when toolbar is present (TS-11)', () => {
    const win = createWindow('<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>', (w) => {
      Object.defineProperty(w, '__AGT_TEST_HOST_SELECTORS__', {
        configurable: true,
        value: [
          { id: 'pane.toolbar', selector: '[data-testid="pane-titlebar-toolbar"]', kind: 'static', fragile: false },
          { id: 'pane.maximize', selector: '[data-testid="toggle-maximize-pane"]', kind: 'static', fragile: false },
        ],
      });
    });
    const { api } = runEngine(win);
    expect(api.health?.staticMatched).toBe(1);
    expect(api.health?.staticTotal).toBe(2);
    expect(api.health?.staticMissing).toEqual(['pane.maximize']);
    expect(api.health?.mode).toBe('degraded');
    const toolbar = win.document.querySelector('[data-testid="pane-titlebar-toolbar"]');
    const selectorEl = win.document.getElementById('antigravity-theme-selector');
    expect(toolbar).not.toBeNull();
    expect(selectorEl).not.toBeNull();
    if (!toolbar || !selectorEl) throw new Error('missing toolbar or selector');
    expect(toolbar.contains(selectorEl)).toBe(true);
    expect(win.document.documentElement.getAttribute('data-ag-custom-theme')).toBe('true');
  });

  it('mounts fixed top-right fallback capsule on macOS with inline styles when degraded with missing toolbar (TS-11)', () => {
    const win = createWindow('<button data-testid="toggle-maximize-pane" aria-label="Maximize Pane"></button>', (w) => {
      Object.defineProperty(w.navigator, 'platform', {
        configurable: true,
        value: 'MacIntel',
      });
      Object.defineProperty(w, '__AGT_TEST_HOST_SELECTORS__', {
        configurable: true,
        value: [
          { id: 'pane.toolbar', selector: '[data-testid="pane-titlebar-toolbar"]', kind: 'static', fragile: false },
          { id: 'pane.maximize', selector: '[data-testid="toggle-maximize-pane"]', kind: 'static', fragile: false },
        ],
      });
    });
    const { api } = runEngine(win);
    expect(api.health?.staticMatched).toBe(1);
    expect(api.health?.staticMissing).toEqual(['pane.toolbar']);
    expect(api.health?.mode).toBe('degraded');
    const capsule = win.document.getElementById('antigravity-theme-selector') as {
      style: CSSStyleDeclaration;
      parentNode: unknown;
      getAttribute(n: string): string | null;
    } | null;
    expect(capsule).not.toBeNull();
    expect(capsule?.parentNode).toBe(win.document.body);
    expect(capsule?.getAttribute('data-ag-fallback-capsule')).toBe('true');
    expect(capsule?.style.position).toBe('fixed');
    expect(capsule?.style.top).toBe('10px');
    expect(capsule?.style.right).toBe('14px');
  });

  it('enters fallback mode (0/1), preserves L1 without removing CSS, mounts fallback capsule, exposes setTheme, and logs event (TS-11)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const win = createWindow('<div class="unknown-shell"></div>', (w) => {
      Object.defineProperty(w.console, 'warn', {
        configurable: true,
        writable: true,
        value: warnSpy,
      });
    });
    const { api } = runEngine(win);
    expect(api.health?.staticMatched).toBe(0);
    expect(api.health?.staticTotal).toBe(1);
    expect(api.health?.mode).toBe('fallback');
    expect(win.document.documentElement.getAttribute('data-ag-custom-theme')).toBe('true');
    const baseStyle = win.document.getElementById('antigravity-theme-base') as { disabled?: boolean } | null;
    expect(baseStyle).not.toBeNull();
    expect(baseStyle?.disabled).toBe(false);

    const capsule = win.document.getElementById('antigravity-theme-selector');
    expect(capsule?.parentNode).toBe(win.document.body);
    expect(capsule?.getAttribute('data-ag-fallback-capsule')).toBe('true');
    expect(warnSpy).toHaveBeenCalledWith('event=engine.fallback reason=selector-ratio');

    expect(typeof api.setTheme).toBe('function');
    expect(api.setTheme('stock')).toBe(true);
    expect(win.document.documentElement.hasAttribute('data-ag-custom-theme')).toBe(false);
    expect(win.document.getElementById('antigravity-theme-base')).not.toBeNull();
    expect(api.setTheme('nonexistent-theme')).toBe(false);
  });

  it('classifies mock 7-static ratios: 7/7 and 5/7 enter full mode (TS-11)', () => {
    const makeMockRegistry = () =>
      Array.from({ length: 7 }, (_, i) => ({
        id: `s.${i}`,
        selector: `[data-testid="s-${i}"]`,
        kind: 'static',
        fragile: false,
      }));
    const mountN = (matchedCount: number): EngineApi => {
      const divs = Array.from({ length: matchedCount }, (_, i) => `<div data-testid="s-${i}"></div>`).join('');
      const win = createWindow(divs, (w) => {
        Object.defineProperty(w, '__AGT_TEST_HOST_SELECTORS__', {
          configurable: true,
          value: makeMockRegistry(),
        });
      });
      return runEngine(win).api;
    };

    const sevenOfSeven = mountN(7);
    expect(sevenOfSeven.health?.mode).toBe('full');
    expect(sevenOfSeven.health?.staticRatio).toBe(1);

    const fiveOfSeven = mountN(5);
    expect(fiveOfSeven.health?.mode).toBe('full');
    expect(fiveOfSeven.health?.staticRatio).toBe(0.71);
  });

  it('classifies mock 7-static ratios: 4/7 and 3/7 enter degraded, 2/7 enters fallback (TS-11)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const makeMockRegistry = () =>
      Array.from({ length: 7 }, (_, i) => ({
        id: `m.${i}`,
        selector: `[data-testid="m-${i}"]`,
        kind: 'static',
        fragile: false,
      }));
    const mountN = (matchedCount: number): EngineApi => {
      const divs = Array.from({ length: matchedCount }, (_, i) => `<div data-testid="m-${i}"></div>`).join('');
      const win = createWindow(divs, (w) => {
        Object.defineProperty(w.console, 'warn', { configurable: true, value: warnSpy });
        Object.defineProperty(w, '__AGT_TEST_HOST_SELECTORS__', {
          configurable: true,
          value: makeMockRegistry(),
        });
      });
      return runEngine(win).api;
    };

    expect(mountN(4).health?.mode).toBe('degraded');
    expect(mountN(3).health?.mode).toBe('degraded');
    expect(mountN(2).health?.mode).toBe('fallback');
  });

  it('closes observation window 2 frames after pane.toolbar hits and locks health snapshot (TS-12)', async () => {
    vi.useFakeTimers();
    const win = createWindow('<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>', (w) => {
      syncFakeTimers(w);
      Object.defineProperty(w, '__AGT_TEST_HOST_SELECTORS__', {
        configurable: true,
        value: [
          { id: 'pane.toolbar', selector: '[data-testid="pane-titlebar-toolbar"]', kind: 'static', fragile: false },
          { id: 'pane.maximize', selector: '[data-testid="toggle-maximize-pane"]', kind: 'static', fragile: false },
        ],
      });
    });
    const { api, promise } = runEngine(win);

    await vi.advanceTimersByTimeAsync(40);
    const snap = await promise;
    expect(snap?.mode).toBe('degraded');
    expect(snap?.staticMatched).toBe(1);

    const maxBtn = win.document.createElement('button');
    maxBtn.setAttribute('data-testid', 'toggle-maximize-pane');
    win.document.body.appendChild(maxBtn);
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.health?.staticMatched).toBe(1);
    expect(api.health?.mode).toBe('degraded');
  });

  it('polls every 500ms after readyState complete, picks up delayed toolbar, and locks after 3000ms (TS-12)', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const win = createWindow('<div class="booting"></div>', (w) => {
      syncFakeTimers(w);
      Object.defineProperty(w.console, 'warn', { configurable: true, value: vi.fn() });
      Object.defineProperty(w.document, 'readyState', { configurable: true, value: 'complete' });
    });
    const { api, promise } = runEngine(win);
    expect(api.health?.mode).toBe('fallback');

    await vi.advanceTimersByTimeAsync(2950);
    expect(api.health?.mode).toBe('fallback');

    await vi.advanceTimersByTimeAsync(100);
    const locked = await promise;
    expect(locked?.mode).toBe('fallback');

    const tb = win.document.createElement('div');
    tb.setAttribute('data-testid', 'pane-titlebar-toolbar');
    win.document.body.appendChild(tb);
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.health?.mode).toBe('fallback');

    // Second run checking 500ms poll picks up toolbar arriving at 600ms
    const win2 = createWindow('<div class="booting"></div>', (w) => {
      syncFakeTimers(w);
      Object.defineProperty(w.console, 'warn', { configurable: true, value: vi.fn() });
      Object.defineProperty(w.document, 'readyState', { configurable: true, value: 'complete' });
    });
    const run2 = runEngine(win2);
    await vi.advanceTimersByTimeAsync(600);
    const lateTb = win2.document.createElement('div');
    lateTb.setAttribute('data-testid', 'pane-titlebar-toolbar');
    lateTb.innerHTML = '<button data-testid="toggle-maximize-pane"></button>';
    win2.document.body.appendChild(lateTb);
    await vi.advanceTimersByTimeAsync(500);
    const snap2 = await run2.promise;
    expect(snap2?.mode).toBe('full');
    expect(snap2?.staticMatched).toBe(1);
  });

  it('ignores throwing selectors during health probe without blocking theme injection (TS-13)', async () => {
    vi.useFakeTimers();
    const win = createWindow('<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>', (w) => {
      syncFakeTimers(w);
      Object.defineProperty(w, '__AGT_TEST_HOST_SELECTORS__', {
        configurable: true,
        value: [
          { id: 'pane.toolbar', selector: '[data-testid="pane-titlebar-toolbar"]', kind: 'static', fragile: false },
          { id: 'broken.selector', selector: '[[invalid:::selector', kind: 'static', fragile: false },
        ],
      });
    });
    const { api, promise } = runEngine(win);
    await vi.advanceTimersByTimeAsync(50);
    const snap = await promise;
    expect(snap?.staticTotal).toBe(2);
    expect(snap?.staticMatched).toBe(1);
    expect(snap?.staticMissing).toEqual(['broken.selector']);
    expect(api.health?.mode).toBe('degraded');
    expect(win.document.documentElement.getAttribute('data-ag-custom-theme')).toBe('true');
  });

  it('resolves health promise cleanly at 8000ms hard timeout when window load never completes (TS-13)', async () => {
    vi.useFakeTimers();
    const win = createWindow('<div class="booting"></div>', (w) => {
      syncFakeTimers(w);
      Object.defineProperty(w.console, 'warn', { configurable: true, value: vi.fn() });
      Object.defineProperty(w.document, 'readyState', { configurable: true, value: 'loading' });
      const origAdd = w.addEventListener.bind(w);
      Object.defineProperty(w, 'addEventListener', {
        configurable: true,
        writable: true,
        value: (...args: Parameters<typeof w.addEventListener>) => {
          if (args[0] === 'load') return;
          return origAdd(...args);
        },
      });
    });
    let resolvedSnap: HealthSnapshot | undefined;
    const { promise } = runEngine(win);
    void promise.then((s) => {
      resolvedSnap = s;
    });

    await vi.advanceTimersByTimeAsync(7900);
    expect(resolvedSnap).toBeUndefined();

    await vi.advanceTimersByTimeAsync(200);
    expect(resolvedSnap?.mode).toBe('fallback');
  });

  it('clears observation timers and resolves pending health promise to undefined on dispose without unhandledRejection (TS-13)', async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const win = createWindow('<div class="booting"></div>', (w) => {
        syncFakeTimers(w);
        Object.defineProperty(w.console, 'warn', { configurable: true, value: vi.fn() });
        Object.defineProperty(w.document, 'readyState', { configurable: true, value: 'loading' });
      });
      const { api, promise } = runEngine(win);
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      api.dispose();
      const settled = await promise;
      expect(settled).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('returns undefined on same-version re-injection for idempotency (TS-10)', () => {
    const win = createWindow(
      '<div data-testid="pane-titlebar-toolbar"><div class="flex"><button data-testid="toggle-maximize-pane"></button></div></div>',
    );
    const first = runEngine(win);
    expect(first.promise).toBeInstanceOf(win.Promise);
    const secondResult = win.eval(RUNTIME_JS);
    expect(secondResult).toBeUndefined();
  });

  it('does not leak fallback capsule styles into dist/runtime/current.css (AC-03.6/03.7)', () => {
    expect(RUNTIME_CSS).not.toContain('data-ag-fallback-capsule');
  });

  it('mounts Windows fallback capsule at bottom-right and opens dropdown upward near bottom edge', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const win = createWindow('<div class="unknown-shell"></div>', (w) => {
      Object.defineProperty(w.console, 'warn', { configurable: true, value: vi.fn() });
      Object.defineProperty(w.navigator, 'platform', {
        configurable: true,
        value: 'Win32',
      });
      Object.defineProperty(w.navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      });
      Object.defineProperty(w, 'innerHeight', {
        configurable: true,
        writable: true,
        value: 800,
      });
    });
    runEngine(win);

    const capsule = win.document.getElementById('antigravity-theme-selector') as {
      style: CSSStyleDeclaration;
      getAttribute(n: string): string | null;
    } | null;
    expect(capsule).not.toBeNull();
    expect(capsule?.getAttribute('data-ag-fallback-capsule')).toBe('true');
    expect(capsule?.style.position).toBe('fixed');
    expect(capsule?.style.bottom).toBe('14px');
    expect(capsule?.style.right).toBe('14px');
    expect(capsule?.style.top).toBe('');

    const btn = win.document.getElementById('antigravity-theme-btn') as {
      getBoundingClientRect(): DOMRect;
      click(): void;
    } | null;
    const dropdown = win.document.getElementById('antigravity-theme-dropdown') as {
      style: CSSStyleDeclaration;
    } | null;
    expect(btn).not.toBeNull();
    expect(dropdown).not.toBeNull();
    if (!btn || !dropdown) throw new Error('missing switcher button or dropdown');

    Object.defineProperty(btn, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 754, bottom: 780, left: 1160, right: 1186, width: 26, height: 26 }),
    });
    btn.click();

    expect(dropdown.style.display).toBe('block');
    expect(dropdown.style.top).toBe('auto');
    expect(dropdown.style.bottom).toBe('52px');
  });

  it('auto-migrates fallback switcher into late-mounted pane toolbar while preserving locked health mode', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const win = createWindow('<div class="booting"></div>', (w) => {
      syncFakeTimers(w);
      Object.defineProperty(w.console, 'warn', { configurable: true, value: vi.fn() });
      Object.defineProperty(w.document, 'readyState', { configurable: true, value: 'complete' });
    });
    const { api, promise } = runEngine(win);

    await vi.advanceTimersByTimeAsync(3100);
    const locked = await promise;
    expect(locked?.mode).toBe('fallback');
    expect(win.document.getElementById('antigravity-theme-selector')?.getAttribute('data-ag-fallback-capsule')).toBe(
      'true',
    );

    const tb = win.document.createElement('div');
    tb.setAttribute('data-testid', 'pane-titlebar-toolbar');
    tb.innerHTML = '<div class="flex"></div>';
    win.document.body.appendChild(tb);

    await vi.advanceTimersByTimeAsync(100);

    const selectorEl = win.document.getElementById('antigravity-theme-selector');
    expect(selectorEl).not.toBeNull();
    if (!selectorEl) throw new Error('missing selector');
    expect(tb.contains(selectorEl)).toBe(true);
    expect(selectorEl?.getAttribute('data-ag-fallback-capsule')).toBeNull();
    expect(api.health?.mode).toBe('fallback');
  });
});
