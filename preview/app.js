const htmlEl = document.documentElement;
const bodyEl = document.body;
const familySelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('family-select'));
const backdropSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('backdrop-select'));
const quickBackdropBtns = Array.from(document.querySelectorAll('[data-quick-backdrop]'));
const glassIntensitySelect = document.getElementById('glass-intensity-select');
const reducedToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('reduced-transparency-toggle'));
const browserHoleToggle = document.getElementById('browser-hole-toggle');
const browserHolePane = document.getElementById('browser-hole-pane');
const maximizePaneBtn = document.querySelector('[data-testid="toggle-maximize-pane"]');
const openSettingsBtn = document.getElementById('open-settings-btn');
const sidebarSettingsBtn = document.getElementById('sidebar-settings-btn');
const settingsOverlay = document.getElementById('preview-settings-overlay');
const closeSettingsBtn = document.getElementById('close-settings-btn');
const settingsModelTrigger = document.getElementById('settings-model-trigger');
const settingsModelValue = document.getElementById('settings-model-value');
const selectPortal = document.getElementById('preview-select-portal');
const selectOptions = Array.from(document.querySelectorAll('[data-model-opt]'));
const openNestedMenuBtn = document.getElementById('open-nested-menu-btn');
const nestedMenuPortal = document.getElementById('preview-nested-menu-portal');
const openSubmenuBtn = document.getElementById('open-submenu-btn');
const nestedSubmenu = document.getElementById('preview-nested-submenu');
const openAlertDialogBtn = document.getElementById('open-alertdialog-btn');
const alertDialogBackdrop = document.getElementById('preview-alertdialog-backdrop');
const alertCancelBtn = document.getElementById('alertdialog-cancel-btn');
const alertConfirmBtn = document.getElementById('alertdialog-confirm-btn');
const schemeButtons = document.querySelectorAll('[data-scheme-btn]');
const ghostSwitcherBtn = document.getElementById('ghost-switcher-btn');
const ghostSwitcherMenu = document.getElementById('ghost-switcher-menu');
const ghostSwitcherLabel = document.getElementById('ghost-switcher-label');
const ghostMenuItems = document.querySelectorAll('[data-ghost-family]');
const auxTabs = Array.from(document.querySelectorAll('.aux-tab'));
const tabPanels = Array.from(document.querySelectorAll('.tab-panel'));
const popoverBtn = document.getElementById('toggle-popover-btn');
const popover = document.getElementById('composer-popover');
const approveBtn = document.getElementById('btn-approve');
const rejectBtn = document.getElementById('btn-reject');
const approvalCard = document.getElementById('approval-card');
const approvalStatus = document.getElementById('approval-status');
const tabLinks = document.querySelectorAll('[data-activate-tab]');

/** @type {Record<string, string>} */
const FAMILY_LABELS = {
  orbital: 'Orbital',
  prism: 'Prism',
  zenith: 'Zenith',
  lagoon: 'Lagoon',
  solar: 'Solar',
  nova: 'Nova',
  nebula: 'Nebula',
  stock: 'Stock',
};

const themeState = {
  family: 'orbital',
  scheme: 'dark',
};

/**
 * @param {string} family
 * @param {string} scheme
 */
function resolveThemeAttribute(family, scheme) {
  if (family === 'stock') {
    return `stock-${scheme}`;
  }
  if (family === 'orbital') {
    return scheme === 'light' ? 'antigravity-light' : 'antigravity-dark';
  }
  return `antigravity-${family}-${scheme}`;
}

/** @param {string} backdropClass */
function setBackdrop(backdropClass) {
  bodyEl.classList.remove(
    'backdrop-aurora',
    'backdrop-orbital',
    'backdrop-daylight',
    'backdrop-white',
    'backdrop-black',
  );
  bodyEl.classList.add(backdropClass);
  if (backdropSelect) {
    backdropSelect.value = backdropClass;
  }
  quickBackdropBtns.forEach((btn) => {
    const active = btn.getAttribute('data-quick-backdrop') === backdropClass;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function applyThemeState() {
  const { family, scheme } = themeState;
  htmlEl.setAttribute('data-antigravity-theme', resolveThemeAttribute(family, scheme));

  if (familySelect) {
    familySelect.value = family;
  }
  if (ghostSwitcherLabel) {
    ghostSwitcherLabel.textContent = FAMILY_LABELS[family] || family;
  }

  schemeButtons.forEach((btn) => {
    const active = btn.getAttribute('data-scheme-btn') === scheme;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  ghostMenuItems.forEach((item) => {
    const active = item.getAttribute('data-ghost-family') === family;
    item.classList.toggle('is-active', active);
    item.setAttribute('aria-checked', String(active));
  });

  const currentBackdrop = backdropSelect ? backdropSelect.value : 'backdrop-aurora';
  if (currentBackdrop === 'backdrop-orbital' || currentBackdrop === 'backdrop-daylight') {
    setBackdrop(scheme === 'light' ? 'backdrop-daylight' : 'backdrop-orbital');
  }
}

/** @param {boolean} open */
function setGhostMenuOpen(open) {
  if (!ghostSwitcherMenu || !ghostSwitcherBtn) return;
  ghostSwitcherMenu.toggleAttribute('hidden', !open);
  ghostSwitcherBtn.setAttribute('aria-expanded', String(open));
}

if (familySelect) {
  familySelect.addEventListener('change', (e) => {
    const target = e.target;
    if (target instanceof HTMLSelectElement) {
      themeState.family = target.value;
      applyThemeState();
    }
  });
}

schemeButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const scheme = btn.getAttribute('data-scheme-btn');
    if (scheme !== 'dark' && scheme !== 'light') return;
    themeState.scheme = scheme;
    applyThemeState();
  });
});

if (ghostSwitcherBtn && ghostSwitcherMenu) {
  ghostSwitcherBtn.addEventListener('click', () => {
    const isHidden = ghostSwitcherMenu.hasAttribute('hidden');
    setGhostMenuOpen(isHidden);
  });

  ghostMenuItems.forEach((item) => {
    item.addEventListener('click', () => {
      const nextFamily = item.getAttribute('data-ghost-family');
      if (!nextFamily) return;
      themeState.family = nextFamily;
      applyThemeState();
      setGhostMenuOpen(false);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ghostSwitcherMenu.hasAttribute('hidden')) {
      setGhostMenuOpen(false);
      ghostSwitcherBtn.focus();
    }
  });

  document.addEventListener('click', (e) => {
    if (
      !ghostSwitcherMenu.hasAttribute('hidden') &&
      e.target instanceof Node &&
      !ghostSwitcherMenu.contains(e.target) &&
      !ghostSwitcherBtn.contains(e.target)
    ) {
      setGhostMenuOpen(false);
    }
  });
}

applyThemeState();

if (backdropSelect) {
  backdropSelect.addEventListener('change', (e) => {
    const target = e.target;
    if (target instanceof HTMLSelectElement) {
      setBackdrop(target.value);
    }
  });
}

if (glassIntensitySelect) {
  glassIntensitySelect.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.value === 'subtle' || target.value === 'solid') {
      htmlEl.setAttribute('data-ag-glass', target.value);
    } else {
      htmlEl.removeAttribute('data-ag-glass');
    }
  });
}

if (reducedToggle) {
  const prefersReduced = window.matchMedia?.('(prefers-reduced-transparency: reduce)');
  if (prefersReduced?.matches) {
    reducedToggle.checked = true;
    bodyEl.classList.add('reduced-transparency');
  }
  reducedToggle.addEventListener('change', () => {
    bodyEl.classList.toggle('reduced-transparency', reducedToggle.checked);
  });
}

/**
 * @param {string} targetName
 * @param {boolean} [focusTab]
 */
function activateTab(targetName, focusTab = false) {
  auxTabs.forEach((t) => {
    const active = t.getAttribute('data-tab') === targetName;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', String(active));
    t.setAttribute('tabindex', active ? '0' : '-1');
    if (active && focusTab && t instanceof HTMLElement) {
      t.focus();
    }
  });
  tabPanels.forEach((panel) => {
    const show = panel.getAttribute('data-panel') === targetName;
    panel.classList.toggle('is-active', show);
    panel.toggleAttribute('hidden', !show);
  });
}

auxTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => {
    const targetName = tab.getAttribute('data-tab');
    if (targetName) activateTab(targetName);
  });

  tab.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    let nextIndex = index;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % auxTabs.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + auxTabs.length) % auxTabs.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = auxTabs.length - 1;
    else return;

    e.preventDefault();
    const targetName = auxTabs[nextIndex]?.getAttribute('data-tab');
    if (targetName) activateTab(targetName, true);
  });
});

tabLinks.forEach((link) => {
  link.addEventListener('click', (e) => {
    const targetName = link.getAttribute('data-activate-tab');
    if (targetName) {
      e.preventDefault();
      activateTab(targetName, true);
    }
  });
});

/** @param {boolean} open */
function setPopoverOpen(open) {
  if (!popover || !popoverBtn) return;
  popover.toggleAttribute('hidden', !open);
  popoverBtn.setAttribute('aria-expanded', String(open));
}

if (popoverBtn && popover) {
  popoverBtn.addEventListener('click', () => {
    const isHidden = popover.hasAttribute('hidden');
    setPopoverOpen(isHidden);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !popover.hasAttribute('hidden')) {
      setPopoverOpen(false);
      popoverBtn.focus();
    }
  });

  document.addEventListener('click', (e) => {
    if (
      !popover.hasAttribute('hidden') &&
      e.target instanceof Node &&
      !popover.contains(e.target) &&
      !popoverBtn.contains(e.target)
    ) {
      setPopoverOpen(false);
    }
  });
}

if (approveBtn && approvalStatus && approvalCard) {
  approveBtn.addEventListener('click', () => {
    approvalStatus.textContent = 'Approved';
    approvalStatus.className = 'badge badge-done';
    approvalCard.classList.remove('is-approval', 'is-error');
    approvalCard.classList.add('is-done');
  });
}

if (rejectBtn && approvalStatus && approvalCard) {
  rejectBtn.addEventListener('click', () => {
    approvalStatus.textContent = 'Rejected';
    approvalStatus.className = 'badge badge-error-solid';
    approvalCard.classList.remove('is-approval', 'is-done');
    approvalCard.classList.add('is-error');
  });
}

quickBackdropBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextBackdrop = btn.getAttribute('data-quick-backdrop');
    if (nextBackdrop) setBackdrop(nextBackdrop);
  });
});

if (browserHoleToggle) {
  browserHoleToggle.addEventListener('change', () => {
    const active = browserHoleToggle instanceof HTMLInputElement && browserHoleToggle.checked;
    if (active) {
      htmlEl.setAttribute('data-has-browser-hole', 'true');
      bodyEl.setAttribute('data-has-browser-hole', 'true');
    } else {
      htmlEl.removeAttribute('data-has-browser-hole');
      bodyEl.removeAttribute('data-has-browser-hole');
    }
    if (browserHolePane) browserHolePane.toggleAttribute('hidden', !active);
  });
}

if (maximizePaneBtn) {
  maximizePaneBtn.addEventListener('click', () => {
    const isMax = htmlEl.getAttribute('data-aux-pane-maximized') === 'true';
    if (isMax) {
      htmlEl.removeAttribute('data-aux-pane-maximized');
      maximizePaneBtn.setAttribute('aria-label', 'Maximize Pane');
    } else {
      htmlEl.setAttribute('data-aux-pane-maximized', 'true');
      maximizePaneBtn.setAttribute('aria-label', 'Restore Pane');
    }
  });
}

/** @param {boolean} open */
function setSelectPortalOpen(open) {
  if (!selectPortal || !settingsModelTrigger) return;
  selectPortal.toggleAttribute('hidden', !open);
  settingsModelTrigger.setAttribute('aria-expanded', String(open));
}

/** @param {boolean} open */
function setSettingsOpen(open) {
  if (!settingsOverlay) return;
  settingsOverlay.toggleAttribute('hidden', !open);
  if (!open) setSelectPortalOpen(false);
}

if (openSettingsBtn) openSettingsBtn.addEventListener('click', () => setSettingsOpen(true));
if (sidebarSettingsBtn) sidebarSettingsBtn.addEventListener('click', () => setSettingsOpen(true));
if (closeSettingsBtn) closeSettingsBtn.addEventListener('click', () => setSettingsOpen(false));

if (settingsOverlay) {
  settingsOverlay.addEventListener('click', (e) => {
    if (e.target === settingsOverlay) setSettingsOpen(false);
  });
}

if (settingsModelTrigger && selectPortal) {
  settingsModelTrigger.addEventListener('click', () => {
    setSelectPortalOpen(selectPortal.hasAttribute('hidden'));
  });
  const selectBackdrop = selectPortal.querySelector('[data-select-backdrop]');
  if (selectBackdrop) selectBackdrop.addEventListener('click', () => setSelectPortalOpen(false));
  selectOptions.forEach((opt) => {
    opt.addEventListener('click', () => {
      const nextModel = opt.getAttribute('data-model-opt');
      if (nextModel && settingsModelValue) settingsModelValue.textContent = nextModel;
      selectOptions.forEach((other) => {
        const selected = other === opt;
        other.classList.toggle('is-selected', selected);
        other.setAttribute('aria-selected', String(selected));
        other.setAttribute('tabindex', selected ? '0' : '-1');
      });
      setSelectPortalOpen(false);
    });
  });
}

/** @param {boolean} open */
function setNestedMenuOpen(open) {
  if (!nestedMenuPortal) return;
  nestedMenuPortal.toggleAttribute('hidden', !open);
  if (!open && nestedSubmenu && openSubmenuBtn) {
    nestedSubmenu.setAttribute('hidden', '');
    openSubmenuBtn.setAttribute('aria-expanded', 'false');
  }
}

if (openNestedMenuBtn && nestedMenuPortal) {
  openNestedMenuBtn.addEventListener('click', () => {
    setNestedMenuOpen(nestedMenuPortal.hasAttribute('hidden'));
  });
  const menuBackdrop = nestedMenuPortal.querySelector('[data-menu-backdrop]');
  if (menuBackdrop) menuBackdrop.addEventListener('click', () => setNestedMenuOpen(false));
  if (openSubmenuBtn && nestedSubmenu) {
    openSubmenuBtn.addEventListener('click', () => {
      const nextOpen = nestedSubmenu.hasAttribute('hidden');
      nestedSubmenu.toggleAttribute('hidden', !nextOpen);
      openSubmenuBtn.setAttribute('aria-expanded', String(nextOpen));
    });
  }
  nestedMenuPortal.querySelectorAll('[data-nested-action]').forEach((item) => {
    item.addEventListener('click', () => setNestedMenuOpen(false));
  });
}

/** @param {boolean} open */
function setAlertDialogOpen(open) {
  if (alertDialogBackdrop) alertDialogBackdrop.toggleAttribute('hidden', !open);
}

if (openAlertDialogBtn) openAlertDialogBtn.addEventListener('click', () => setAlertDialogOpen(true));
if (alertCancelBtn) alertCancelBtn.addEventListener('click', () => setAlertDialogOpen(false));
if (alertConfirmBtn) alertConfirmBtn.addEventListener('click', () => setAlertDialogOpen(false));
if (alertDialogBackdrop) {
  alertDialogBackdrop.addEventListener('click', (e) => {
    if (e.target === alertDialogBackdrop) setAlertDialogOpen(false);
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (selectPortal && !selectPortal.hasAttribute('hidden')) setSelectPortalOpen(false);
  else if (nestedMenuPortal && !nestedMenuPortal.hasAttribute('hidden')) setNestedMenuOpen(false);
  else if (alertDialogBackdrop && !alertDialogBackdrop.hasAttribute('hidden')) setAlertDialogOpen(false);
  else if (settingsOverlay && !settingsOverlay.hasAttribute('hidden')) setSettingsOpen(false);
});
