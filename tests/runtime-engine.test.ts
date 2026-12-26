import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compactEmbeddedCss } from '../src/adapters/runtime-bundle.js';
import { assertDefined } from './helpers/assert.js';

function drainRafQueue(queue: Array<() => void>): void {
  while (queue.length > 0) {
    queue.shift()?.();
  }
}

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_JS = readFileSync(resolve(ROOT_DIR, 'dist/runtime/current.js'), 'utf8');
const ROOT_MANIFEST = JSON.parse(readFileSync(resolve(ROOT_DIR, 'manifest.json'), 'utf8')) as {
  version: string;
};

const activeWindows: Window[] = [];

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function mockBox(el: object, rect: { left: number; top: number; width: number; height: number }): void {
  const fullRect = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON() {
      return this;
    },
  };
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => fullRect,
  });
  Object.defineProperty(el, 'offsetWidth', {
    configurable: true,
    get: () => rect.width,
  });
  Object.defineProperty(el, 'offsetHeight', {
    configurable: true,
    get: () => rect.height,
  });
}

function createWindow(setup?: (win: Window) => void): Window {
  const win = new Window({ url: 'https://127.0.0.1/', width: 1200, height: 800 });
  activeWindows.push(win);
  Object.defineProperty(win, 'fetch', {
    configurable: true,
    writable: true,
    value: vi.fn(() => Promise.reject(new Error('network disabled in test'))),
  });
  if (setup) setup(win);
  return win;
}

afterEach(async () => {
  while (activeWindows.length > 0) {
    const win = activeWindows.pop();
    if (win) {
      try {
        (
          win as unknown as { __antigravityThemeEngine?: { dispose?: () => void } }
        ).__antigravityThemeEngine?.dispose?.();
      } catch (_e) {}
      await win.happyDOM.close();
    }
  }
  vi.restoreAllMocks();
});

describe('Desktop Runtime Engine (dist/runtime/current.js)', () => {
  it('mounts vars -> base -> dark layers in order and avoids rewriting base/dark on theme or mode switches (F5)', async () => {
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);

    expect(win.document.getElementById('antigravity-active-theme')).toBeNull();

    const varsEl = assertDefined(
      win.document.getElementById('antigravity-theme-vars') as {
        nextElementSibling: unknown;
        textContent: string | null;
        disabled: boolean;
        media: string;
      } | null,
      'antigravity-theme-vars',
    );
    const baseEl = assertDefined(
      win.document.getElementById('antigravity-theme-base') as {
        nextElementSibling: unknown;
        textContent: string | null;
        disabled: boolean;
        media: string;
      } | null,
      'antigravity-theme-base',
    );
    const darkEl = assertDefined(
      win.document.getElementById('antigravity-theme-dark') as {
        nextElementSibling: unknown;
        textContent: string | null;
        disabled: boolean;
        media: string;
      } | null,
      'antigravity-theme-dark',
    );
    expect(varsEl.nextElementSibling).toBe(baseEl);
    expect(baseEl.nextElementSibling).toBe(darkEl);
    expect(assertDefined(baseEl.textContent, 'baseEl.textContent').length).toBeGreaterThan(50_000);
    expect(darkEl.textContent).toBe('');
    expect(baseEl.disabled).toBe(false);
    expect(baseEl.media).toBe('all');
    expect(darkEl.disabled).toBe(true);
    expect(darkEl.media).toBe('not all');

    const elemTextProtoDesc = assertDefined(
      Object.getOwnPropertyDescriptor(win.Element.prototype, 'textContent'),
      'Element.prototype.textContent',
    );
    const textGet = assertDefined(elemTextProtoDesc.get, 'textContent getter');
    const textSet = assertDefined(elemTextProtoDesc.set, 'textContent setter');
    let baseTextWrites = 0;
    let darkTextWrites = 0;
    Object.defineProperty(baseEl, 'textContent', {
      configurable: true,
      get() {
        return textGet.call(this);
      },
      set(v: string) {
        baseTextWrites++;
        textSet.call(this, v);
      },
    });
    Object.defineProperty(darkEl, 'textContent', {
      configurable: true,
      get() {
        return textGet.call(this);
      },
      set(v: string) {
        darkTextWrites++;
        textSet.call(this, v);
      },
    });

    const clickTheme = (id: string) => {
      const item = assertDefined(
        win.document.querySelector(`.antigravity-theme-item[data-theme-id="${id}"]`) as {
          click(): void;
        } | null,
        `theme item ${id}`,
      );
      item.click();
    };

    clickTheme('prism');
    expect(win.document.documentElement.getAttribute('data-ag-theme-id')).toBe('prism');
    expect(varsEl.textContent).toContain('--primary:');
    expect(baseEl.disabled).toBe(false);
    expect(darkEl.disabled).toBe(true);

    clickTheme('stock');
    expect(win.document.documentElement.hasAttribute('data-ag-custom-theme')).toBe(false);
    expect(varsEl.textContent).toBe('');
    expect(varsEl.disabled).toBe(true);
    expect(varsEl.media).toBe('not all');
    expect(baseEl.disabled).toBe(true);
    expect(baseEl.media).toBe('not all');
    expect(darkEl.disabled).toBe(true);
    expect(darkEl.media).toBe('not all');

    clickTheme('orbital');
    expect(win.document.documentElement.getAttribute('data-ag-theme-id')).toBe('orbital');
    expect(baseEl.disabled).toBe(false);
    expect(baseEl.media).toBe('all');
    expect(darkEl.disabled).toBe(true);

    win.document.documentElement.classList.add('dark');
    await flushMicrotasks();
    expect(win.document.documentElement.getAttribute('data-ag-color-scheme')).toBe('dark');
    expect(darkEl.disabled).toBe(false);
    expect(darkEl.media).toBe('all');
    expect(assertDefined(darkEl.textContent, 'darkEl.textContent').length).toBeGreaterThan(10_000);
    expect(darkTextWrites).toBe(1);

    win.document.documentElement.classList.remove('dark');
    await flushMicrotasks();
    expect(win.document.documentElement.getAttribute('data-ag-color-scheme')).toBe('light');
    expect(darkEl.disabled).toBe(true);
    expect(darkEl.media).toBe('not all');

    win.document.documentElement.classList.add('dark');
    await flushMicrotasks();
    expect(darkEl.disabled).toBe(false);

    expect(baseTextWrites).toBe(0);
    expect(darkTextWrites).toBe(1);
  });

  it('fills base stylesheet lazily on first custom theme and dark stylesheet lazily on first dark entry (Task 30)', async () => {
    const win = createWindow((w) => {
      w.localStorage.setItem('antigravity_selected_theme', 'stock');
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);

    const varsEl = assertDefined(
      win.document.getElementById('antigravity-theme-vars') as {
        textContent: string | null;
        disabled: boolean;
      } | null,
      'antigravity-theme-vars',
    );
    const baseEl = assertDefined(
      win.document.getElementById('antigravity-theme-base') as {
        textContent: string | null;
        disabled: boolean;
      } | null,
      'antigravity-theme-base',
    );
    const darkEl = assertDefined(
      win.document.getElementById('antigravity-theme-dark') as {
        textContent: string | null;
        disabled: boolean;
      } | null,
      'antigravity-theme-dark',
    );
    expect(varsEl).not.toBeNull();
    expect(baseEl.textContent).toBe('');
    expect(darkEl.textContent).toBe('');
    expect(baseEl.disabled).toBe(true);
    expect(darkEl.disabled).toBe(true);

    const orbitalItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="orbital"]') as {
        click(): void;
      } | null,
      'orbital item',
    );
    orbitalItem.click();
    expect(assertDefined(baseEl.textContent, 'baseEl.textContent').length).toBeGreaterThan(50_000);
    expect(baseEl.disabled).toBe(false);
    expect(darkEl.textContent).toBe('');
    expect(darkEl.disabled).toBe(true);

    win.document.documentElement.classList.add('dark');
    await flushMicrotasks();
    expect(assertDefined(darkEl.textContent, 'darkEl.textContent').length).toBeGreaterThan(10_000);
    expect(darkEl.disabled).toBe(false);
  });

  it('coalesces streaming DOM mutations to 1 rAF with 0 getBoundingClientRect calls and ignores .xterm (F1)', async () => {
    let rafQueue: Array<() => void> = [];
    let rafScheduleCount = 0;

    const win = createWindow((w) => {
      w.document.body.innerHTML = [
        '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>',
        '<div id="chat"></div>',
        '<div class="xterm"><div class="xterm-rows"></div></div>',
      ].join('');
      const tb1 = assertDefined(w.document.getElementById('tb1'), 'tb1');
      mockBox(tb1, { left: 600, top: 0, width: 200, height: 30 });
      Object.defineProperty(w, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (cb: () => void) => {
          rafScheduleCount++;
          rafQueue.push(cb);
          return rafScheduleCount;
        },
      });
    });

    win.eval(RUNTIME_JS);
    rafQueue = [];
    rafScheduleCount = 0;

    let rectCalls = 0;
    const origGetRect = win.Element.prototype.getBoundingClientRect;
    Object.defineProperty(win.Element.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: function (this: Element) {
        rectCalls++;
        return origGetRect.call(this);
      },
    });
    const tb1El = assertDefined(win.document.getElementById('tb1'), 'tb1-after-eval');
    const tb1OrigGetRect = tb1El.getBoundingClientRect.bind(tb1El);
    Object.defineProperty(tb1El, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        rectCalls++;
        return tb1OrigGetRect();
      },
    });

    const chat = assertDefined(win.document.getElementById('chat'), 'chat');
    for (let i = 0; i < 20; i++) {
      const msg = win.document.createElement('div');
      msg.textContent = `token-${i}`;
      chat.appendChild(msg);
    }
    await flushMicrotasks();

    expect(rafScheduleCount).toBe(0);
    expect(rafQueue.length).toBe(0);
    expect(rectCalls).toBe(0);

    // Coalesces multiple toolbar-relevant mutations into a single rAF
    for (let i = 0; i < 5; i++) {
      const tbProbe = win.document.createElement('div');
      tbProbe.setAttribute('data-testid', 'pane-titlebar-toolbar');
      tb1El.appendChild(tbProbe);
      tbProbe.remove();
    }
    await flushMicrotasks();
    expect(rafScheduleCount).toBe(1);
    expect(rafQueue.length).toBe(1);
    const pending = rafQueue.splice(0);
    for (const cb of pending) cb();
    expect(rectCalls).toBe(0);

    rafScheduleCount = 0;
    rectCalls = 0;
    const xtermRows = assertDefined(win.document.querySelector('.xterm-rows'), 'xterm-rows');
    for (let i = 0; i < 20; i++) {
      const span = win.document.createElement('span');
      span.textContent = `row-${i}`;
      xtermRows.appendChild(span);
    }
    await flushMicrotasks();

    expect(rafScheduleCount).toBe(0);
    expect(rafQueue.length).toBe(0);
    expect(rectCalls).toBe(0);
  });

  it('relocates theme selector to rightmost toolbar when split pane opens (F1 regression guard)', async () => {
    const rafQueue: Array<() => void> = [];
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      const tb1 = assertDefined(w.document.getElementById('tb1'), 'tb1');
      mockBox(tb1, { left: 0, top: 0, width: 500, height: 30 });
      Object.defineProperty(w, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
      });
    });

    win.eval(RUNTIME_JS);
    const tb1 = assertDefined(win.document.getElementById('tb1'), 'tb1');
    expect(tb1.querySelector('#antigravity-theme-selector')).not.toBeNull();

    const tb2 = win.document.createElement('div');
    tb2.id = 'tb2';
    tb2.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const flex2 = win.document.createElement('div');
    flex2.className = 'flex';
    tb2.appendChild(flex2);
    mockBox(tb2, { left: 500, top: 0, width: 500, height: 30 });
    win.document.body.appendChild(tb2);

    await flushMicrotasks();
    drainRafQueue(rafQueue);

    expect(tb1.querySelector('#antigravity-theme-selector')).toBeNull();
    expect(tb2.querySelector('#antigravity-theme-selector')).not.toBeNull();
  });

  it('skips SETTINGS_WRAP_SELECTOR query when modal chrome is already active (F8)', async () => {
    const rafQueue: Array<() => void> = [];
    const setOverlayCalls: unknown[] = [];
    const win = createWindow((w) => {
      (w as unknown as { electronNative: unknown }).electronNative = {
        setTitleBarOverlay: (overlay: unknown) => {
          setOverlayCalls.push(overlay);
        },
      };
      w.document.body.style.backgroundColor = 'rgb(255, 255, 255)';
      w.document.body.innerHTML = [
        '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>',
        '<div id="settings-wrap" style="background-color: rgba(0, 0, 0, 0.5)"><div id="settings-dialog" role="dialog" aria-label="Settings">Settings</div></div>',
        '<div id="chat"></div>',
      ].join('');
      mockBox(assertDefined(w.document.getElementById('tb1'), 'tb1'), { left: 600, top: 0, width: 200, height: 30 });
      mockBox(assertDefined(w.document.getElementById('settings-wrap'), 'settings-wrap'), {
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
      });
      mockBox(assertDefined(w.document.getElementById('settings-dialog'), 'settings-dialog'), {
        left: 100,
        top: 100,
        width: 800,
        height: 600,
      });
      Object.defineProperty(w, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
      });
    });

    win.eval(RUNTIME_JS);
    expect(setOverlayCalls.length).toBeGreaterThanOrEqual(2);

    const queriedSelectors: string[] = [];
    const origQsa = win.document.querySelectorAll.bind(win.document);
    Object.defineProperty(win.document, 'querySelectorAll', {
      configurable: true,
      value: (selector: string) => {
        queriedSelectors.push(selector);
        return origQsa(selector);
      },
    });

    const node = win.document.createElement('div');
    node.textContent = 'stream';
    assertDefined(win.document.getElementById('chat'), 'chat').appendChild(node);
    await flushMicrotasks();
    drainRafQueue(rafQueue);

    expect(queriedSelectors.some((s) => s.includes('div:has(> [role="dialog"][aria-label="Settings"])'))).toBe(false);
  });

  it('skips modal and maximize full-document queries during streaming frames and combines maximize queries (Task 29)', async () => {
    const rafQueue: Array<() => void> = [];
    const setOverlayCalls: unknown[] = [];
    const win = createWindow((w) => {
      (w as unknown as { electronNative: unknown }).electronNative = {
        setTitleBarOverlay: (overlay: unknown) => {
          setOverlayCalls.push(overlay);
        },
      };
      w.document.body.innerHTML = [
        '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>',
        '<div id="chat"></div>',
      ].join('');
      mockBox(assertDefined(w.document.getElementById('tb1'), 'tb1'), { left: 600, top: 0, width: 200, height: 30 });
      Object.defineProperty(w, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
      });
    });

    win.eval(RUNTIME_JS);
    drainRafQueue(rafQueue);

    const queriedSelectors: string[] = [];
    const origQsa = win.document.querySelectorAll.bind(win.document);
    Object.defineProperty(win.document, 'querySelectorAll', {
      configurable: true,
      value: (selector: string) => {
        queriedSelectors.push(selector);
        return origQsa(selector);
      },
    });

    // 1) Pure streaming chunk appends in chat -> 0 modal or maximize queries.
    const chat = assertDefined(win.document.getElementById('chat'), 'chat');
    for (let i = 0; i < 10; i++) {
      const chunk = win.document.createElement('div');
      chunk.textContent = `stream-${i}`;
      chat.appendChild(chunk);
    }
    await flushMicrotasks();
    drainRafQueue(rafQueue);

    expect(queriedSelectors.some((s) => s.includes('settings-modal-backdrop'))).toBe(false);
    expect(queriedSelectors.some((s) => s.includes('toggle-maximize-pane'))).toBe(false);

    // 2) Adding a toggle-maximize-pane button triggers at most ONE querySelectorAll for it per frame.
    queriedSelectors.length = 0;
    const maxBtn = win.document.createElement('button');
    maxBtn.setAttribute('data-testid', 'toggle-maximize-pane');
    maxBtn.setAttribute('aria-label', 'Maximize Pane');
    win.document.body.appendChild(maxBtn);
    await flushMicrotasks();
    drainRafQueue(rafQueue);

    const maximizeQueries = queriedSelectors.filter((s) => s.includes('toggle-maximize-pane'));
    expect(maximizeQueries.length).toBe(1);
    expect(queriedSelectors.some((s) => s.includes('settings-modal-backdrop'))).toBe(false);

    // 3) Adding a modal element DOES sync modal chrome.
    queriedSelectors.length = 0;
    const modal = win.document.createElement('div');
    modal.setAttribute('data-testid', 'media-modal');
    modal.style.backgroundColor = 'rgb(20, 30, 40)';
    mockBox(modal, { left: 0, top: 0, width: 1200, height: 800 });
    win.document.body.appendChild(modal);
    await flushMicrotasks();
    drainRafQueue(rafQueue);

    expect(queriedSelectors.some((s) => s.includes('settings-modal-backdrop'))).toBe(true);
    expect(queriedSelectors.some((s) => s.includes('toggle-maximize-pane'))).toBe(false);
  });

  it('avoids redundant root writes in selfHealTick, skips when hidden, and heals on visibilitychange (F4)', () => {
    let capturedTick: (() => void) | null = null;
    let capturedDelay: number | null = null;
    let hiddenFlag = false;

    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w.document, 'hidden', {
        configurable: true,
        get: () => hiddenFlag,
      });
      const origSetInterval = w.setInterval.bind(w);
      Object.defineProperty(w, 'setInterval', {
        configurable: true,
        writable: true,
        value: (fn: () => void, ms: number) => {
          if (ms >= 1000) {
            capturedTick = fn;
            capturedDelay = ms;
          }
          return origSetInterval(fn, ms);
        },
      });
    });

    win.eval(RUNTIME_JS);
    expect(capturedTick).not.toBeNull();
    expect(capturedDelay).toBe(4000);

    const root = win.document.documentElement;
    const setAttrSpy = vi.spyOn(root, 'setAttribute');
    const removeAttrSpy = vi.spyOn(root, 'removeAttribute');
    const setPropSpy = vi.spyOn(root.style, 'setProperty');

    const runTick = assertDefined(capturedTick as (() => void) | null, 'capturedTick');
    runTick();
    runTick();
    runTick();
    expect(setAttrSpy).not.toHaveBeenCalled();
    expect(removeAttrSpy).not.toHaveBeenCalled();
    expect(setPropSpy).not.toHaveBeenCalled();

    const qsaSpy = vi.spyOn(win.document, 'querySelectorAll');
    hiddenFlag = true;
    runTick();
    runTick();
    expect(qsaSpy).not.toHaveBeenCalled();

    hiddenFlag = false;
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    expect(qsaSpy).toHaveBeenCalled();
  });

  it('caches failed update checks for 1h and skips fetch when opt-out flag is set (F17)', async () => {
    const fetchFail = vi.fn(() => Promise.reject(new Error('offline')));
    const win1 = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, 'fetch', {
        configurable: true,
        writable: true,
        value: fetchFail,
      });
    });

    win1.eval(RUNTIME_JS);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchFail).toHaveBeenCalledTimes(1);
    const cachedRaw = assertDefined(win1.localStorage.getItem('ag_custom_theme_update_cache_v1'), 'update cache');
    const cached = JSON.parse(cachedRaw) as {
      failed?: boolean;
      hasUpdate?: boolean;
      localVersion?: string;
    };
    expect(cached.failed).toBe(true);
    expect(cached.hasUpdate).toBe(false);
    expect(cached.localVersion).toBe(ROOT_MANIFEST.version);

    const fetchCached = vi.fn(() => Promise.reject(new Error('should not fetch')));
    const win2 = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now() - 10 * 60 * 1000,
          localVersion: ROOT_MANIFEST.version,
          failed: true,
          hasUpdate: false,
        }),
      );
      Object.defineProperty(w, 'fetch', {
        configurable: true,
        writable: true,
        value: fetchCached,
      });
    });
    win2.eval(RUNTIME_JS);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchCached).not.toHaveBeenCalled();

    const fetchOptOut = vi.fn(() => Promise.reject(new Error('should not fetch')));
    const win3 = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem('ag_custom_theme_disable_update_check', '1');
      Object.defineProperty(w, 'fetch', {
        configurable: true,
        writable: true,
        value: fetchOptOut,
      });
    });
    win3.eval(RUNTIME_JS);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchOptOut).not.toHaveBeenCalled();
  });

  it('fast-paths non---background properties while bridging root --background to --terminal-bg for xterm (F9)', () => {
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);

    const rootStyle = win.document.documentElement.style;
    rootStyle.setProperty('--background', 'transparent');
    rootStyle.setProperty('--terminal-bg', '#112233');
    rootStyle.setProperty('--foreground', '#abcdef');

    expect(rootStyle.getPropertyValue('--foreground')).toBe('#abcdef');
    expect(rootStyle.getPropertyValue('--background')).toBe('#112233');

    const stockItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="stock"]') as {
        click(): void;
      } | null,
      'stock item',
    );
    stockItem.click();

    expect(rootStyle.getPropertyValue('--background')).toBe('transparent');
  });

  it('injects --shell token for custom themes, clears it on stock reset, and includes browser-hole Aurora Mesh overrides', () => {
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);

    const varsEl = win.document.getElementById('antigravity-theme-vars') as {
      textContent: string | null;
    } | null;
    const baseEl = win.document.getElementById('antigravity-theme-base') as {
      textContent: string | null;
    } | null;
    expect(varsEl?.textContent).toContain('--shell:');
    expect(baseEl?.textContent).toContain(
      'body[data-has-browser-hole="true"] .browser-hole-opaque:not([data-has-browser-hole="true"])',
    );
    expect(baseEl?.textContent).toContain('html:has(> body[data-has-browser-hole="true"])');

    const stockItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="stock"]') as {
        click(): void;
      } | null,
      'stock item',
    );
    stockItem.click();

    expect(varsEl?.textContent).toBe('');
  });

  it('supports WAI-ARIA menu roles, keyboard navigation (ArrowDown/ArrowUp/Home/End/Enter), and Escape focus restoration (P1-4)', () => {
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);

    const btn = win.document.getElementById('antigravity-theme-btn') as unknown as {
      getAttribute(name: string): string | null;
      dispatchEvent(ev: unknown): boolean;
      click(): void;
      focus(): void;
    };
    const dropdown = win.document.getElementById('antigravity-theme-dropdown') as unknown as {
      getAttribute(name: string): string | null;
      style: { display: string };
      dispatchEvent(ev: unknown): boolean;
    };
    const items = Array.from(win.document.querySelectorAll('.antigravity-theme-item')) as unknown as Array<{
      dataset: { themeId?: string };
      getAttribute(name: string): string | null;
    }>;

    expect(btn.getAttribute('aria-haspopup')).toBe('menu');
    expect(btn.getAttribute('aria-controls')).toBe('antigravity-theme-dropdown');
    expect(dropdown.getAttribute('role')).toBe('menu');
    expect(items.length).toBeGreaterThanOrEqual(8);
    for (const item of items) {
      expect(item.getAttribute('role')).toBe('menuitemradio');
      expect(item.getAttribute('aria-checked')).toBe(item.dataset.themeId === 'orbital' ? 'true' : 'false');
    }

    btn.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(dropdown.style.display).toBe('block');

    dropdown.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const activeEl = win.document.activeElement as { dataset?: { themeId?: string } } | null;
    expect(activeEl?.dataset?.themeId).toBe('prism');

    dropdown.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(win.document.documentElement.getAttribute('data-ag-theme-id')).toBe('prism');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(win.document.activeElement).toBe(btn);

    btn.click();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(win.document.activeElement).toBe(btn);
  });

  it('skips setTitleBarOverlay when booting directly in stock mode, and restores once when switching from custom theme to stock (P2-1)', () => {
    const setOverlayCalls: unknown[] = [];
    const win = createWindow((w) => {
      (w as unknown as { electronNative: unknown }).electronNative = {
        setTitleBarOverlay: (overlay: unknown) => {
          setOverlayCalls.push(overlay);
        },
      };
      w.localStorage.setItem('antigravity_selected_theme', 'stock');
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);
    expect(setOverlayCalls.length).toBe(0);

    const prismItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="prism"]') as {
        click(): void;
      } | null,
      'prism item',
    );
    prismItem.click();
    const afterCustomCount = setOverlayCalls.length;
    expect(afterCustomCount).toBeGreaterThanOrEqual(1);

    const stockItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="stock"]') as {
        click(): void;
      } | null,
      'stock item',
    );
    stockItem.click();
    expect(setOverlayCalls.length).toBeGreaterThan(afterCustomCount);
  });

  it('leaves native titlebar, themeColor, and modals untouched when booting in Stock and across dark toggles, and restores once when switching to Stock (Task 25)', async () => {
    const rafQueue: Array<() => void> = [];
    const setOverlayCalls: Array<{ color?: string; symbolColor?: string; height?: number }> = [];
    const setThemeColorCalls: string[] = [];

    const win = createWindow((w) => {
      (w as unknown as { electronNative: unknown }).electronNative = {
        setTitleBarOverlay: (overlay: { color?: string; symbolColor?: string; height?: number }) => {
          setOverlayCalls.push(overlay);
        },
        wcvBrowser: {
          setThemeColor: (hex: string) => {
            setThemeColorCalls.push(hex);
          },
        },
      };
      w.localStorage.setItem('antigravity_selected_theme', 'stock');
      w.document.body.innerHTML = [
        '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>',
        '<div id="host"></div>',
      ].join('');
      mockBox(assertDefined(w.document.getElementById('tb1'), 'tb1'), { left: 600, top: 0, width: 200, height: 30 });
      Object.defineProperty(w, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
      });
    });

    win.eval(RUNTIME_JS);
    expect(setOverlayCalls.length).toBe(0);
    expect(setThemeColorCalls.length).toBe(0);

    // Toggle dark mode while staying in Stock
    win.document.documentElement.classList.add('dark');
    await flushMicrotasks();
    win.document.documentElement.classList.remove('dark');
    await flushMicrotasks();

    // Insert a fake visible Settings modal while staying in Stock
    const modalWrap = win.document.createElement('div');
    modalWrap.id = 'settings-wrap';
    modalWrap.setAttribute('style', 'background-color: rgba(0, 0, 0, 0.5)');
    modalWrap.innerHTML = '<div id="settings-dialog" role="dialog" aria-label="Settings">Settings</div>';
    assertDefined(win.document.getElementById('host'), 'host').appendChild(modalWrap);
    mockBox(modalWrap, { left: 0, top: 0, width: 1200, height: 800 });
    mockBox(assertDefined(win.document.getElementById('settings-dialog'), 'settings-dialog'), {
      left: 100,
      top: 100,
      width: 800,
      height: 600,
    });

    await flushMicrotasks();
    drainRafQueue(rafQueue);

    expect(setOverlayCalls.length).toBe(0);
    expect(setThemeColorCalls.length).toBe(0);

    // Switch to custom theme, then back to Stock while the Settings modal is visible
    const prismItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="prism"]') as {
        click(): void;
      } | null,
      'prism item',
    );
    prismItem.click();
    await flushMicrotasks();
    drainRafQueue(rafQueue);
    const overlayBeforeStock = setOverlayCalls.length;
    const themeColorBeforeStock = setThemeColorCalls.length;
    expect(overlayBeforeStock).toBeGreaterThanOrEqual(1);

    const stockItem = assertDefined(
      win.document.querySelector('.antigravity-theme-item[data-theme-id="stock"]') as {
        click(): void;
      } | null,
      'stock item',
    );
    stockItem.click();
    await flushMicrotasks();
    drainRafQueue(rafQueue);

    // Restores native chrome once (not twice) even with a visible modal in the DOM
    expect(setOverlayCalls.length - overlayBeforeStock).toBe(1);
    expect(setThemeColorCalls.length - themeColorBeforeStock).toBeLessThanOrEqual(1);

    const overlayAfterStock = setOverlayCalls.length;
    const themeColorAfterStock = setThemeColorCalls.length;
    win.document.documentElement.classList.add('dark');
    await flushMicrotasks();
    drainRafQueue(rafQueue);
    expect(setOverlayCalls.length).toBe(overlayAfterStock);
    expect(setThemeColorCalls.length).toBe(themeColorAfterStock);
  });

  it('parses oklch() and lab() CSS colors when restoring Stock titlebar colors (Task 25)', () => {
    const parseOverlayChannel = (hex: string) => Number.parseInt(hex.slice(1, 3), 16);

    const runWithSidebar = (sidebarValue: string) => {
      const setOverlayCalls: Array<{ color?: string }> = [];
      const win = createWindow((w) => {
        (w as unknown as { electronNative: unknown }).electronNative = {
          setTitleBarOverlay: (overlay: { color?: string }) => {
            setOverlayCalls.push(overlay);
          },
        };
        w.document.documentElement.style.setProperty('--sidebar', sidebarValue);
        w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      });
      win.eval(RUNTIME_JS);
      setOverlayCalls.length = 0;
      const stockItem = assertDefined(
        win.document.querySelector('.antigravity-theme-item[data-theme-id="stock"]') as {
          click(): void;
        } | null,
        'stock item',
      );
      stockItem.click();
      return setOverlayCalls[0]?.color || '';
    };

    const oklchHex = runWithSidebar('oklch(0.2 0 0)');
    expect(oklchHex).toMatch(/^#[0-9A-F]{6}$/);
    expect(Math.abs(parseOverlayChannel(oklchHex) - 23)).toBeLessThanOrEqual(1);

    const labHex = runWithSidebar('lab(20% 0 0)');
    expect(labHex).toMatch(/^#[0-9A-F]{6}$/);
    expect(Math.abs(parseOverlayChannel(labHex) - 48)).toBeLessThanOrEqual(1);
  });

  it('does not add duplicate selectors, MutationObservers, or intervals when current.js executes twice (CP-12)', () => {
    let observerConstructCount = 0;
    let intervalCount = 0;

    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      const OrigMO = w.MutationObserver;
      Object.defineProperty(w, 'MutationObserver', {
        configurable: true,
        writable: true,
        value: class CountingObserver extends OrigMO {
          constructor(cb: ConstructorParameters<typeof w.MutationObserver>[0]) {
            observerConstructCount++;
            super(cb);
          }
        },
      });
      const origSetInterval = w.setInterval.bind(w);
      Object.defineProperty(w, 'setInterval', {
        configurable: true,
        writable: true,
        value: (fn: Parameters<typeof w.setInterval>[0], ms?: number) => {
          intervalCount++;
          return origSetInterval(fn, ms);
        },
      });
    });

    win.eval(RUNTIME_JS);
    const selectorsAfterFirst = win.document.querySelectorAll('#antigravity-theme-selector').length;
    const observersAfterFirst = observerConstructCount;
    const intervalsAfterFirst = intervalCount;
    expect(selectorsAfterFirst).toBe(1);
    expect(observersAfterFirst).toBeGreaterThan(0);
    expect(intervalsAfterFirst).toBeGreaterThan(0);

    win.eval(RUNTIME_JS);
    expect(win.document.querySelectorAll('#antigravity-theme-selector').length).toBe(selectorsAfterFirst);
    expect(observerConstructCount).toBe(observersAfterFirst);
    expect(intervalCount).toBe(intervalsAfterFirst);
  });

  it('disposes older runtime version and cleans up observers, timers, listeners, and DOM on version change or pagehide (Task 31)', () => {
    const activeIntervals = new Set<number>();
    let nextIntervalId = 100;
    let disconnectCount = 0;

    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      const OrigMO = w.MutationObserver;
      Object.defineProperty(w, 'MutationObserver', {
        configurable: true,
        writable: true,
        value: class TrackingObserver extends OrigMO {
          override disconnect(): void {
            disconnectCount++;
            super.disconnect();
          }
        },
      });
      Object.defineProperty(w, 'setInterval', {
        configurable: true,
        writable: true,
        value: (_fn: unknown, _ms?: number) => {
          const id = ++nextIntervalId;
          activeIntervals.add(id);
          return id;
        },
      });
      Object.defineProperty(w, 'clearInterval', {
        configurable: true,
        writable: true,
        value: (id: number) => {
          activeIntervals.delete(id);
        },
      });
    });

    const olderRuntimeJs = RUNTIME_JS.replace(
      /const THEME_PACK_VERSION = ['"][^'"]+['"];/,
      'const THEME_PACK_VERSION = "v0.2.9";',
    );
    expect(olderRuntimeJs).not.toBe(RUNTIME_JS);

    win.eval(olderRuntimeJs);
    expect(win.document.querySelectorAll('#antigravity-theme-selector').length).toBe(1);
    expect(activeIntervals.size).toBe(1);
    const engineAfterOld = (win as unknown as { __antigravityThemeEngine?: { version: string } })
      .__antigravityThemeEngine;
    expect(engineAfterOld?.version).toBe('v0.2.9');

    // Executing newer runtime disposes the old instance first without duplicating timers/selectors.
    win.eval(RUNTIME_JS);
    expect(win.document.querySelectorAll('#antigravity-theme-selector').length).toBe(1);
    expect(activeIntervals.size).toBe(1);
    expect(disconnectCount).toBeGreaterThanOrEqual(3);
    const engineAfterNew = (win as unknown as { __antigravityThemeEngine?: { version: string } })
      .__antigravityThemeEngine;
    expect(engineAfterNew?.version).not.toBe('v0.2.9');

    // pagehide disposes cleanly (not relying on unload).
    const disconnectsBeforeHide = disconnectCount;
    win.dispatchEvent(new win.Event('pagehide'));
    expect(activeIntervals.size).toBe(0);
    expect(disconnectCount).toBeGreaterThan(disconnectsBeforeHide);
    expect(win.document.querySelectorAll('#antigravity-theme-selector').length).toBe(0);
  });

  it('includes visible update banner in keyboard menu navigation and skips it when hidden (Task 27)', () => {
    const releaseUrl = 'https://github.com/Django9944/antigravity-theme/releases/tag/v9.9.9';
    const openCalls: unknown[][] = [];
    const winWithUpdate = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now(),
          localVersion: ROOT_MANIFEST.version,
          tag: 'v9.9.9',
          url: releaseUrl,
          hasUpdate: true,
        }),
      );
      Object.defineProperty(w, 'open', {
        configurable: true,
        writable: true,
        value: (...args: unknown[]) => {
          openCalls.push(args);
          return null;
        },
      });
    });

    winWithUpdate.eval(RUNTIME_JS);

    const btn = winWithUpdate.document.getElementById('antigravity-theme-btn') as unknown as {
      getAttribute(name: string): string | null;
      dispatchEvent(ev: unknown): boolean;
    };
    const dropdown = winWithUpdate.document.getElementById('antigravity-theme-dropdown') as unknown as {
      style: { display: string };
      dispatchEvent(ev: unknown): boolean;
    };
    const banner = winWithUpdate.document.getElementById('antigravity-theme-update-banner') as unknown as {
      id: string;
      getAttribute(name: string): string | null;
      style: { display: string };
    };
    const themeItems = Array.from(
      winWithUpdate.document.querySelectorAll('.antigravity-theme-item'),
    ) as unknown as Array<{ dataset: { themeId?: string } }>;

    expect(banner.getAttribute('role')).toBe('menuitem');
    expect(banner.getAttribute('tabindex')).toBe('-1');
    expect(banner.style.display).toBe('flex');

    btn.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(btn.getAttribute('aria-expanded')).toBe('true');

    dropdown.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(winWithUpdate.document.activeElement).toBe(banner);
    expect(banner.getAttribute('tabindex')).toBe('0');

    dropdown.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(winWithUpdate.document.activeElement).toBe(themeItems[0]);

    dropdown.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(winWithUpdate.document.activeElement).toBe(banner);

    dropdown.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(openCalls).toEqual([[releaseUrl, '_blank', 'noopener,noreferrer']]);
    expect(dropdown.style.display).toBe('none');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(winWithUpdate.document.activeElement).toBe(btn);

    btn.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    dropdown.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(winWithUpdate.document.activeElement).toBe(banner);
    dropdown.dispatchEvent(new winWithUpdate.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(openCalls).toEqual([
      [releaseUrl, '_blank', 'noopener,noreferrer'],
      [releaseUrl, '_blank', 'noopener,noreferrer'],
    ]);
    expect(dropdown.style.display).toBe('none');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(winWithUpdate.document.activeElement).toBe(btn);

    const winWithoutUpdate = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now(),
          localVersion: ROOT_MANIFEST.version,
          tag: ROOT_MANIFEST.version,
          url: releaseUrl,
          hasUpdate: false,
        }),
      );
    });
    winWithoutUpdate.eval(RUNTIME_JS);
    const btn2 = winWithoutUpdate.document.getElementById('antigravity-theme-btn') as unknown as {
      dispatchEvent(ev: unknown): boolean;
    };
    const dd2 = winWithoutUpdate.document.getElementById('antigravity-theme-dropdown') as unknown as {
      dispatchEvent(ev: unknown): boolean;
    };
    const items2 = Array.from(winWithoutUpdate.document.querySelectorAll('.antigravity-theme-item'));
    btn2.dispatchEvent(new winWithoutUpdate.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    dd2.dispatchEvent(new winWithoutUpdate.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(winWithoutUpdate.document.activeElement).toBe(items2[items2.length - 1]);
  });

  it('revalidates cached and dataset release URLs and falls back to the repository releases page (Task 28)', () => {
    const defaultReleaseUrl = 'https://github.com/Django9944/antigravity-theme/releases/latest';
    const openCalls: unknown[][] = [];
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now(),
          localVersion: ROOT_MANIFEST.version,
          tag: 'v9.9.9',
          url: 'javascript:alert(1)',
          hasUpdate: true,
        }),
      );
      Object.defineProperty(w, 'open', {
        configurable: true,
        writable: true,
        value: (...args: unknown[]) => {
          openCalls.push(args);
          return null;
        },
      });
    });

    win.eval(RUNTIME_JS);

    const banner = win.document.getElementById('antigravity-theme-update-banner') as unknown as {
      dataset: { releaseUrl?: string };
      click(): void;
    };

    expect(banner.dataset.releaseUrl).toBe(defaultReleaseUrl);
    banner.click();
    expect(openCalls[0]).toEqual([defaultReleaseUrl, '_blank', 'noopener,noreferrer']);

    for (const tampered of [
      'https://evil.example/phish',
      'https://github.com/other/repo/releases/tag/v1.0.0',
      'https://github.com/Django9944/antigravity-theme/releases-evil',
    ]) {
      banner.dataset.releaseUrl = tampered;
      banner.click();
      expect(openCalls[openCalls.length - 1]).toEqual([defaultReleaseUrl, '_blank', 'noopener,noreferrer']);
    }

    const validReleaseUrl = 'https://github.com/Django9944/antigravity-theme/releases/tag/v9.9.9';
    banner.dataset.releaseUrl = validReleaseUrl;
    banner.click();
    expect(openCalls[openCalls.length - 1]).toEqual([validReleaseUrl, '_blank', 'noopener,noreferrer']);
  });

  it('follows OS prefers-color-scheme live when followSystemColorScheme is enabled, stays silent on Stock, and detaches on dispose (OPT-15)', async () => {
    let osDark = true;
    const changeListeners = new Set<() => void>();
    const nativeUpdates: Record<string, unknown>[] = [];
    const win = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'zh-CN' });
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (query: string) => {
          const isScheme = query.includes('prefers-color-scheme: dark');
          return {
            media: query,
            get matches() {
              return isScheme ? osDark : false;
            },
            addEventListener: (_type: string, fn: () => void) => {
              if (isScheme) changeListeners.add(fn);
            },
            removeEventListener: (_type: string, fn: () => void) => {
              if (isScheme) changeListeners.delete(fn);
            },
          };
        },
      });
      Object.defineProperty(w, 'nativeStorage', {
        configurable: true,
        writable: true,
        value: {
          getItems: async () => ({}),
          updateItems: async (patch: Record<string, unknown>) => {
            nativeUpdates.push(patch);
          },
        },
      });
    });

    win.eval(RUNTIME_JS);
    await flushMicrotasks();

    const engine = (
      win as unknown as {
        __antigravityThemeEngine: {
          dispose(): void;
          setTheme(id: string): boolean;
          getAppearance(): { followSystemColorScheme: boolean; glassIntensity: string };
          setAppearance(patch: Record<string, unknown>): boolean;
        };
      }
    ).__antigravityThemeEngine;

    const root = win.document.documentElement;
    expect(engine.getAppearance()).toEqual({ followSystemColorScheme: false, glassIntensity: 'default' });
    expect(root.getAttribute('data-ag-color-scheme')).toBe('light');
    expect(root.getAttribute('data-antigravity-theme')).toBe('antigravity-light');

    // Toggle followSystemColorScheme via switcher button; host classList must stay untouched
    const followBtn = win.document.getElementById('antigravity-theme-follow-system') as unknown as {
      click(): void;
      getAttribute(name: string): string | null;
    };
    followBtn.click();
    await flushMicrotasks();

    expect(engine.getAppearance()).toEqual({ followSystemColorScheme: true, glassIntensity: 'default' });
    expect(followBtn.getAttribute('aria-pressed')).toBe('true');
    expect(root.getAttribute('data-ag-color-scheme')).toBe('dark');
    expect(root.getAttribute('data-antigravity-theme')).toBe('antigravity-dark');
    expect(root.classList.contains('dark')).toBe(false);
    expect(win.document.body.classList.contains('dark')).toBe(false);
    expect(JSON.parse(win.localStorage.getItem('antigravity_theme_appearance') || '{}')).toEqual({
      followSystemColorScheme: true,
      glassIntensity: 'default',
    });
    expect(nativeUpdates[nativeUpdates.length - 1]).toEqual({
      'custom-theme-appearance': { followSystemColorScheme: true, glassIntensity: 'default' },
    });

    // Live OS switch dark -> light updates custom theme seamlessly
    osDark = false;
    for (const listener of [...changeListeners]) listener();
    expect(root.getAttribute('data-ag-color-scheme')).toBe('light');
    expect(root.getAttribute('data-antigravity-theme')).toBe('antigravity-light');

    // Glass button cycles default -> subtle -> solid -> default, and invalid patches fail closed
    const glassBtn = win.document.getElementById('antigravity-theme-glass-mode') as unknown as {
      click(): void;
      textContent: string | null;
    };
    glassBtn.click();
    expect(root.getAttribute('data-ag-glass')).toBe('subtle');
    expect(glassBtn.textContent).toContain('柔和');
    glassBtn.click();
    expect(root.getAttribute('data-ag-glass')).toBe('solid');
    expect(glassBtn.textContent).toContain('纯色');
    expect(engine.setAppearance({ glassIntensity: 'invalid-mode' })).toBe(false);
    expect(root.getAttribute('data-ag-glass')).toBe('solid');

    // Stock stays strictly silent even when followSystemColorScheme is enabled & OS switches back to dark
    expect(engine.setTheme('stock')).toBe(true);
    expect(root.hasAttribute('data-ag-custom-theme')).toBe(false);
    expect(root.hasAttribute('data-ag-glass')).toBe(false);
    osDark = true;
    for (const listener of [...changeListeners]) listener();
    expect(root.hasAttribute('data-ag-custom-theme')).toBe(false);
    expect(root.hasAttribute('data-ag-glass')).toBe(false);
    expect((win.document.getElementById('antigravity-theme-vars') as unknown as { disabled: boolean }).disabled).toBe(
      true,
    );

    // dispose detaches matchMedia listener cleanly
    expect(changeListeners.size).toBeGreaterThan(0);
    engine.dispose();
    expect(changeListeners.size).toBe(0);
  });

  it('reconciles custom-theme-appearance from nativeStorage and persists into CSS runtime (OPT-15)', async () => {
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (query: string) => ({
          media: query,
          matches: query.includes('prefers-color-scheme: dark'),
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      });
      Object.defineProperty(w, 'nativeStorage', {
        configurable: true,
        writable: true,
        value: {
          getItems: async () => ({
            'custom-theme-id': 'zenith',
            'custom-theme-appearance': { followSystemColorScheme: true, glassIntensity: 'subtle' },
          }),
          updateItems: async () => {},
        },
      });
    });

    win.eval(RUNTIME_JS);
    await flushMicrotasks(8);

    const root = win.document.documentElement;
    expect(root.getAttribute('data-ag-theme-id')).toBe('zenith');
    expect(root.getAttribute('data-ag-color-scheme')).toBe('dark');
    expect(root.getAttribute('data-antigravity-theme')).toBe('antigravity-zenith-dark');
    expect(root.getAttribute('data-ag-glass')).toBe('subtle');
  });

  it('keeps dist/runtime/current.js <= 235 KB and expands embedded CSS losslessly (OPT-18)', () => {
    const jsBytes = Buffer.byteLength(RUNTIME_JS, 'utf8');
    expect(jsBytes).toBeLessThanOrEqual(235_000);

    const expectedBase = compactEmbeddedCss(
      readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-surfaces.css'), 'utf8'),
    );
    const expectedDark = compactEmbeddedCss(
      readFileSync(resolve(ROOT_DIR, 'src/runtime/styles/host-dark-overrides.css'), 'utf8'),
    );

    const win = createWindow((w) => {
      w.document.documentElement.classList.add('dark');
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
    });

    win.eval(RUNTIME_JS);

    const baseEl = win.document.getElementById('antigravity-theme-base');
    const darkEl = win.document.getElementById('antigravity-theme-dark');
    expect(baseEl?.textContent).toBe(expectedBase);
    expect(darkEl?.textContent).toBe(expectedDark);
    expect(baseEl?.textContent).not.toContain('§');
    expect(darkEl?.textContent).not.toContain('§');
  });

  it('surfaces macOS auto-heal TCC permission and anchor alerts with amber dot and inline guidance', () => {
    interface UiNode {
      style: { display: string; background: string };
      textContent: string | null;
      click(): void;
      getAttribute(name: string): string | null;
    }

    const winPerm = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'zh-CN' });
      Object.defineProperty(w.navigator, 'platform', { configurable: true, value: 'MacIntel' });
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, '__antigravityThemeAutoHealAlert', {
        configurable: true,
        writable: true,
        value: { code: 'PERMISSION_DENIED', host: '2.40.1' },
      });
    });
    winPerm.eval(RUNTIME_JS);

    const dot = assertDefined(
      winPerm.document.getElementById('antigravity-theme-update-dot') as unknown as UiNode | null,
      'update-dot',
    );
    const dropdown = assertDefined(
      winPerm.document.getElementById('antigravity-theme-dropdown') as unknown as UiNode | null,
      'dropdown',
    );
    const banner = assertDefined(
      winPerm.document.getElementById('antigravity-theme-autoheal-banner') as unknown as UiNode | null,
      'autoheal-banner',
    );
    const detail = assertDefined(
      winPerm.document.getElementById('antigravity-theme-autoheal-detail') as unknown as UiNode | null,
      'autoheal-detail',
    );
    const btn = assertDefined(
      winPerm.document.getElementById('antigravity-theme-btn') as unknown as UiNode | null,
      'btn',
    );

    expect(dot.style.display).toBe('block');
    expect(dot.style.background).toBe('#F59E0B');
    expect(banner.style.display).toBe('flex');
    expect(banner.textContent).toContain('自动自愈受限（需授予 App 管理权限）');
    expect(detail.style.display).toBe('none');
    expect(detail.textContent).toContain('App 管理');

    btn.click();
    expect(dropdown.style.display).toBe('block');
    banner.click();
    expect(dropdown.style.display).toBe('block');
    expect(detail.style.display).toBe('block');
    expect(banner.getAttribute('aria-expanded')).toBe('true');

    banner.click();
    expect(detail.style.display).toBe('none');
    expect(banner.getAttribute('aria-expanded')).toBe('false');

    const winAnchor = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'zh-CN' });
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now(),
          localVersion: ROOT_MANIFEST.version,
          tag: 'v9.9.9',
          url: 'https://github.com/Django9944/antigravity-theme/releases/latest',
          hasUpdate: true,
        }),
      );
      Object.defineProperty(w, '__antigravityThemeAutoHealAlert', {
        configurable: true,
        writable: true,
        value: { code: 'ANCHOR_MISSING', host: '2.40.2' },
      });
    });
    winAnchor.eval(RUNTIME_JS);
    const anchorDot = assertDefined(
      winAnchor.document.getElementById('antigravity-theme-update-dot') as unknown as UiNode | null,
      'anchor-dot',
    );
    const anchorBanner = assertDefined(
      winAnchor.document.getElementById('antigravity-theme-autoheal-banner') as unknown as UiNode | null,
      'anchor-banner',
    );
    const anchorDetail = assertDefined(
      winAnchor.document.getElementById('antigravity-theme-autoheal-detail') as unknown as UiNode | null,
      'anchor-detail',
    );
    expect(anchorDot.style.display).toBe('block');
    expect(anchorDot.style.background).toBe('#3B82F6');
    expect(anchorBanner.style.display).toBe('flex');
    expect(anchorBanner.textContent).toContain('宿主更新导致锚点变更');
    expect(anchorDetail.textContent).toContain('Antigravity 2.40.2');

    const winNone = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, '__antigravityThemeAutoHealAlert', {
        configurable: true,
        writable: true,
        value: null,
      });
    });
    winNone.eval(RUNTIME_JS);
    expect(
      (winNone.document.getElementById('antigravity-theme-update-dot') as unknown as UiNode | null)?.style.display,
    ).toBe('none');
    expect(
      (winNone.document.getElementById('antigravity-theme-autoheal-banner') as unknown as UiNode | null)?.style.display,
    ).toBe('none');
    expect(
      (winNone.document.getElementById('antigravity-theme-autoheal-detail') as unknown as UiNode | null)?.style.display,
    ).toBe('none');
  });

  it('aborts update check fetch on dispose without writing failed cache (OPT-22)', async () => {
    let capturedSignal: AbortSignal | null | undefined;
    const win = createWindow((w) => {
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, 'fetch', {
        configurable: true,
        writable: true,
        value: (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            capturedSignal = init?.signal;
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('Aborted'));
            });
          }),
      });
    });

    win.eval(RUNTIME_JS);
    const engine = (win as unknown as { __antigravityThemeEngine: { dispose(): void } }).__antigravityThemeEngine;
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
    engine.dispose();
    expect(capturedSignal?.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(win.localStorage.getItem('ag_custom_theme_update_cache_v1')).toBeNull();
  });

  it('clamps downward dropdown maxHeight to available spaceBelow on short viewports (OPT-22)', () => {
    const win = createWindow((w) => {
      Object.defineProperty(w, 'innerHeight', { configurable: true, writable: true, value: 300 });
      w.document.body.innerHTML = '<div id="tb1" data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      const tb1 = assertDefined(w.document.getElementById('tb1'), 'tb1');
      mockBox(tb1, { left: 0, top: 8, width: 400, height: 30 });
    });

    win.eval(RUNTIME_JS);
    const btn = assertDefined(
      win.document.getElementById('antigravity-theme-btn') as unknown as {
        getBoundingClientRect: () => DOMRect;
        click: () => void;
      } | null,
      'btn',
    );
    const dropdown = assertDefined(
      win.document.getElementById('antigravity-theme-dropdown') as unknown as {
        style: CSSStyleDeclaration;
      } | null,
      'dropdown',
    );
    Object.defineProperty(btn, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 40, bottom: 66, left: 340, right: 366, width: 26, height: 26 }),
    });
    btn.click();
    expect(dropdown.style.display).toBe('block');
    expect(dropdown.style.top).toBe('72px');
    expect(dropdown.style.bottom).toBe('auto');
    expect(dropdown.style.maxHeight).toBe('220px');
  });

  it('localizes switcher UI to English and adapts alert commands for Windows (OPT-24 & OPT-25)', () => {
    const win = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'en-US' });
      Object.defineProperty(w.navigator, 'platform', { configurable: true, value: 'Win32' });
      Object.defineProperty(w.navigator, 'userAgent', { configurable: true, value: 'Windows NT 10.0; Win64; x64' });
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now(),
          localVersion: ROOT_MANIFEST.version,
          tag: 'v9.9.9',
          url: 'https://github.com/Django9944/antigravity-theme/releases/latest',
          hasUpdate: true,
        }),
      );
      Object.defineProperty(w, '__antigravityThemeAutoHealAlert', {
        configurable: true,
        writable: true,
        value: { code: 'ANCHOR_MISSING', host: '2.42.0' },
      });
    });

    win.eval(RUNTIME_JS);
    const btn = assertDefined(win.document.getElementById('antigravity-theme-btn'), 'btn');
    const dropdown = assertDefined(win.document.getElementById('antigravity-theme-dropdown'), 'dropdown');
    const followBtn = assertDefined(win.document.getElementById('antigravity-theme-follow-system'), 'follow');
    const glassBtn = assertDefined(win.document.getElementById('antigravity-theme-glass-mode'), 'glass');
    const modeHint = assertDefined(win.document.getElementById('antigravity-theme-mode-hint'), 'hint');
    const updateBanner = assertDefined(win.document.getElementById('antigravity-theme-update-banner'), 'update');
    const ahBanner = assertDefined(win.document.getElementById('antigravity-theme-autoheal-banner'), 'ah-banner');
    const ahDetail = assertDefined(win.document.getElementById('antigravity-theme-autoheal-detail'), 'ah-detail');
    const firstItem = assertDefined(win.document.querySelector('.antigravity-theme-item'), 'first-item');

    expect(btn.getAttribute('title')).toContain('Theme:');
    expect(followBtn.textContent).toBe('Mode: Host');
    expect(glassBtn.textContent).toBe('Glass: Default');
    expect(glassBtn.getAttribute('data-glass-active')).toBe('false');
    expect(modeHint.textContent).toContain('Host');
    expect(updateBanner.textContent).toBe('New version v9.9.9 · View');
    expect(ahBanner.textContent).toBe('Host update changed anchor · Guide');
    expect(ahDetail.textContent).toContain('.\\install.ps1 -Update');
    expect(ahDetail.textContent).toContain('.\\install.ps1 -Doctor');
    expect(ahDetail.textContent).not.toContain('./install.sh');

    expect(dropdown.getAttribute('data-theme-mode')).toBeTruthy();
    expect(dropdown.getAttribute('data-theme-stock')).toBe('false');
    expect((firstItem as unknown as { onmouseenter: unknown }).onmouseenter).toBeNull();
    expect((firstItem as unknown as { onmouseleave: unknown }).onmouseleave).toBeNull();
    expect(btn.getAttribute('title')).toBe('Theme: Orbital Light · Update v9.9.9');
    expect(btn.getAttribute('aria-label')).toBe('Switch theme (Orbital Light)');
    const itemLabels = Array.from(win.document.querySelectorAll('.antigravity-theme-item')).map(
      (el) => el.textContent?.trim() ?? '',
    );
    expect(itemLabels).toContain('Orbital Light');
    expect(itemLabels).toContain('Official Stock');
    expect(itemLabels.some((txt) => /[\u4e00-\u9fff]/.test(txt))).toBe(false);

    const winPerm = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'en-US' });
      Object.defineProperty(w.navigator, 'platform', { configurable: true, value: 'Win32' });
      Object.defineProperty(w.navigator, 'userAgent', { configurable: true, value: 'Windows NT 10.0; Win64; x64' });
      w.document.body.innerHTML = '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>';
      Object.defineProperty(w, '__antigravityThemeAutoHealAlert', {
        configurable: true,
        writable: true,
        value: { code: 'PERMISSION_DENIED', host: '2.42.0' },
      });
    });
    winPerm.eval(RUNTIME_JS);
    const winPermBanner = assertDefined(
      winPerm.document.getElementById('antigravity-theme-autoheal-banner'),
      'win-perm-banner',
    );
    expect(winPermBanner.textContent).not.toContain('App Management');
    expect(winPermBanner.textContent).toContain('write permission');
  });

  it('skips requestAnimationFrame wakeups during non-toolbar streaming DOM mutations once mounted (OPT-27)', async () => {
    const rafQueue: Array<() => void> = [];
    const win = createWindow((w) => {
      Object.defineProperty(w, 'requestAnimationFrame', {
        configurable: true,
        writable: true,
        value: (cb: () => void) => {
          rafQueue.push(cb);
          return rafQueue.length;
        },
      });
      w.document.body.innerHTML =
        '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div><main id="chat-stream"></main>';
    });

    win.eval(RUNTIME_JS);
    drainRafQueue(rafQueue);
    await flushMicrotasks();
    drainRafQueue(rafQueue);
    expect(win.document.getElementById('antigravity-theme-selector')).not.toBeNull();

    const rafBeforeStream = rafQueue.length;
    const chatStream = assertDefined(win.document.getElementById('chat-stream'), 'chat-stream');
    for (let i = 0; i < 20; i++) {
      const p = win.document.createElement('p');
      p.textContent = `streaming markdown token ${i}`;
      chatStream.appendChild(p);
      p.appendChild(win.document.createTextNode(' extra delta'));
    }
    await flushMicrotasks();
    expect(rafQueue.length).toBe(rafBeforeStream);

    // Removing the mounted capsule triggers an immediate rAF self-remount
    win.document.getElementById('antigravity-theme-selector')?.remove();
    await flushMicrotasks();
    expect(rafQueue.length).toBeGreaterThan(rafBeforeStream);
    drainRafQueue(rafQueue);
    expect(win.document.getElementById('antigravity-theme-selector')).not.toBeNull();
  });

  it('restores prototypes, removes probe and html theme attributes, and resets update flag on dispose() hot-reload (OPT-27)', () => {
    const win = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'en-US' });
      w.document.documentElement.style.setProperty('--sidebar', 'rebeccapurple');
      w.document.body.innerHTML =
        '<div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div><button aria-label="Restore pane size">Max</button>';
      w.localStorage.setItem(
        'ag_custom_theme_update_cache_v1',
        JSON.stringify({
          checkedAt: Date.now(),
          localVersion: ROOT_MANIFEST.version,
          tag: 'v9.9.9',
          url: 'https://github.com/Django9944/antigravity-theme/releases/latest',
          hasUpdate: true,
        }),
      );
    });

    const protoBefore = (win as unknown as { CSSStyleDeclaration: { prototype: CSSStyleDeclaration } })
      .CSSStyleDeclaration.prototype.getPropertyValue;
    const gcsBefore = win.getComputedStyle;

    win.eval(RUNTIME_JS);
    const root = win.document.documentElement;
    expect(root.getAttribute('data-ag-custom-theme')).toBe('true');
    expect(root.hasAttribute('data-ag-theme-id')).toBe(true);
    expect(
      (win as unknown as { CSSStyleDeclaration: { prototype: CSSStyleDeclaration } }).CSSStyleDeclaration.prototype
        .getPropertyValue,
    ).not.toBe(protoBefore);

    // Trigger Stock titlebar read so cssVarProbeEl is exercised if fallback color parsing runs, then switch back
    const engine = (
      win as unknown as {
        __antigravityThemeEngine: { setTheme(id: string): boolean; dispose(): void };
        __antigravityThemeUpdateChecked?: boolean;
      }
    ).__antigravityThemeEngine;
    engine.setTheme('stock');
    engine.setTheme('orbital');
    expect((win as unknown as { __antigravityThemeUpdateChecked?: boolean }).__antigravityThemeUpdateChecked).toBe(
      true,
    );

    engine.dispose();
    expect(
      (win as unknown as { CSSStyleDeclaration: { prototype: CSSStyleDeclaration } }).CSSStyleDeclaration.prototype
        .getPropertyValue,
    ).toBe(protoBefore);
    expect(win.getComputedStyle).toBe(gcsBefore);
    expect(root.hasAttribute('data-ag-custom-theme')).toBe(false);
    expect(root.hasAttribute('data-ag-theme-id')).toBe(false);
    expect(root.hasAttribute('data-ag-color-scheme')).toBe(false);
    expect(root.hasAttribute('data-antigravity-theme')).toBe(false);
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);
    expect(root.style.getPropertyValue('--antigravity-active-theme-id')).toBe('');
    expect(
      (win as unknown as { __antigravityThemeUpdateChecked?: boolean }).__antigravityThemeUpdateChecked,
    ).toBeUndefined();

    // Hot-reloading the runtime bundle must re-read cached update info and show the update badge again
    win.eval(RUNTIME_JS);
    const hotUpdateBanner = assertDefined(
      win.document.getElementById('antigravity-theme-update-banner') as unknown as { style: CSSStyleDeclaration },
      'hot-update-banner',
    );
    expect(hotUpdateBanner.style.display).toBe('flex');
  });

  it('detects localized Chinese, attribute, SVG icon, and tiling maximized side panes and cleans up markers', async () => {
    const win = createWindow((w) => {
      Object.defineProperty(w.navigator, 'language', { configurable: true, value: 'zh-CN' });
      w.document.body.innerHTML = `
        <div class="agy-sheet" data-sheet-inset="true">
          <div class="relative flex w-full h-full outline-none">
            <div id="main-pane" class="flex flex-1" data-pane-id="main">Main</div>
            <div id="aux-wrapper" data-tiling-pane="">
              <div id="aux-pane" data-pane-id="aux">
                <div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>
                <button id="max-btn" type="button" data-testid="toggle-maximize-pane" aria-label="最大化窗格">
                  <svg class="lucide lucide-maximize-2"></svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    });

    win.eval(RUNTIME_JS);
    const root = win.document.documentElement;
    const sheet = assertDefined(win.document.querySelector('.agy-sheet'), 'sheet');
    const auxWrapper = assertDefined(win.document.getElementById('aux-wrapper'), 'aux-wrapper');
    const mainPane = assertDefined(win.document.getElementById('main-pane'), 'main-pane');
    const maxBtn = assertDefined(win.document.getElementById('max-btn'), 'max-btn');

    // Initial state: maximize label means not maximized
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);
    expect(auxWrapper.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);
    expect(sheet.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);
    expect(mainPane.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);

    // 1) Localized Chinese aria-label
    maxBtn.setAttribute('aria-label', '还原窗格');
    await flushMicrotasks();
    expect(root.getAttribute('data-aux-pane-maximized')).toBe('true');
    expect(auxWrapper.getAttribute('data-ag-aux-maximized-pane')).toBe('true');
    expect(sheet.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);
    expect(mainPane.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);

    // Restore back to non-maximized
    maxBtn.setAttribute('aria-label', '最大化窗格');
    await flushMicrotasks();
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);
    expect(auxWrapper.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);

    // 2) Localized title attribute
    maxBtn.removeAttribute('aria-label');
    maxBtn.setAttribute('title', '退出全屏');
    await flushMicrotasks();
    expect(root.getAttribute('data-aux-pane-maximized')).toBe('true');
    expect(auxWrapper.getAttribute('data-ag-aux-maximized-pane')).toBe('true');

    // 3) Explicit aria-pressed state attribute
    maxBtn.removeAttribute('title');
    await flushMicrotasks();
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);

    maxBtn.setAttribute('aria-pressed', 'true');
    await flushMicrotasks();
    expect(root.getAttribute('data-aux-pane-maximized')).toBe('true');
    expect(auxWrapper.getAttribute('data-ag-aux-maximized-pane')).toBe('true');

    // 4) SVG icon swap (childList)
    maxBtn.removeAttribute('aria-pressed');
    await flushMicrotasks();
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);

    maxBtn.innerHTML = '<svg class="lucide lucide-minimize-2"></svg>';
    await flushMicrotasks();
    expect(root.getAttribute('data-aux-pane-maximized')).toBe('true');
    expect(auxWrapper.getAttribute('data-ag-aux-maximized-pane')).toBe('true');

    // Switching to stock removes both markers
    const engine = (
      win as unknown as {
        __antigravityThemeEngine: { setTheme(id: string): boolean; dispose(): void };
      }
    ).__antigravityThemeEngine;
    engine.setTheme('stock');
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);
    expect(auxWrapper.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);

    // Re-enabling custom theme restores markers, and dispose() cleans them up
    engine.setTheme('orbital');
    expect(root.getAttribute('data-aux-pane-maximized')).toBe('true');
    expect(auxWrapper.getAttribute('data-ag-aux-maximized-pane')).toBe('true');

    engine.dispose();
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);
    expect(auxWrapper.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);
  });

  it('marks only the auxiliary pane in legacy .agy-sheet layout and falls back to geometry when label is unknown', async () => {
    const win = createWindow((w) => {
      w.document.body.innerHTML = `
        <div id="legacy-sheet" class="agy-sheet" data-sheet-inset="true">
          <div class="relative flex w-full h-full outline-none">
            <div id="legacy-main" class="flex flex-1">Main</div>
            <div id="legacy-aux" class="flex absolute inset-0" style="position: absolute;">
              <div data-testid="pane-titlebar-toolbar"><div class="flex"></div></div>
              <button id="legacy-max-btn" type="button" data-testid="toggle-maximize-pane" aria-label="Toggle"></button>
            </div>
          </div>
        </div>
      `;
    });

    const sheet = assertDefined(win.document.getElementById('legacy-sheet'), 'legacy-sheet');
    const mainPane = assertDefined(win.document.getElementById('legacy-main'), 'legacy-main');
    const auxPane = assertDefined(win.document.getElementById('legacy-aux'), 'legacy-aux');

    const setMockRect = (el: typeof sheet, left: number, top: number, width: number, height: number) => {
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          x: left,
          y: top,
          left,
          top,
          right: left + width,
          bottom: top + height,
          width,
          height,
          toJSON: () => ({}),
        }),
      });
    };
    setMockRect(sheet, 0, 0, 1200, 800);
    setMockRect(mainPane, 0, 0, 1200, 800);
    setMockRect(auxPane, 0, 0, 1200, 800);

    win.eval(RUNTIME_JS);
    const root = win.document.documentElement;
    expect(root.getAttribute('data-aux-pane-maximized')).toBe('true');
    expect(auxPane.getAttribute('data-ag-aux-maximized-pane')).toBe('true');
    expect(sheet.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);
    expect(mainPane.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);

    // Restoring geometry removes markers
    auxPane.setAttribute('style', 'position: relative;');
    auxPane.className = 'flex';
    setMockRect(auxPane, 800, 0, 400, 800);
    const maxBtn = assertDefined(win.document.getElementById('legacy-max-btn'), 'legacy-max-btn');
    maxBtn.setAttribute('data-state', 'normal');
    await flushMicrotasks();
    expect(root.hasAttribute('data-aux-pane-maximized')).toBe(false);
    expect(auxPane.hasAttribute('data-ag-aux-maximized-pane')).toBe(false);
  });
});
