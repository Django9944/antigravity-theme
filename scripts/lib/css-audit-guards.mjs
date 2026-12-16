// @ts-check

export const DEFAULT_CSS_FILES = ['src/runtime/styles/host-surfaces.css', 'src/runtime/styles/host-dark-overrides.css'];
export const DEFAULT_FIXTURES_DIR = 'tests/runtime/fixtures';

// Critical host anchors present across our sanitized DOM fixtures that must remain targeted by host CSS
export const DEFAULT_CRITICAL_ANCHORS = [
  '[data-testid="pane-titlebar-toolbar"]',
  '[data-testid="toggle-maximize-pane"]',
  '.xterm',
  '[data-testid="media-modal"]',
  '.animate-backdropFadeIn',
  '.settings-modal-backdrop',
  '.settings-modal-container',
  '[data-base-ui-portal]',
  '[role="dialog"]',
  '[role="listbox"]',
];

// Sanitized DOM elements that host CSS rules must actively match (positive drift guard)
export const DEFAULT_STYLED_CRITICAL_TARGETS = [
  '[data-testid="media-modal"]',
  '.settings-modal-container',
  '[data-base-ui-portal]',
  '[role="dialog"]',
  '[role="listbox"]',
];

export const TRANSPARENT_GUARD_HTML = `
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

export const MUST_STAY_TRANSPARENT_IDS = [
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
  'inline-fullscreen-aria-modal-backdrop',
];

export const MUST_STAY_OPAQUE_IDS = [
  'settings-inline-listbox',
  'baseui-select-popup',
  'baseui-menu-popup',
  'baseui-submenu-popup',
  'baseui-tooltip-popup',
  'floating-ui-popover',
];
