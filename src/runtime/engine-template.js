// Antigravity Theme — Compiled Runtime Engine
// Copyright (c) 2026 Django9944, licensed under the MIT License.
// 自动注入顶栏主题胶囊切换器 + 下拉菜单选择（深浅自适应交由 Antigravity 宿主原生控制）
(() => {
    'use strict';
    const THEME_PACK_VERSION = __THEME_PACK_VERSION__;
    const existingEngine = window.__antigravityThemeEngine;
    if (existingEngine && existingEngine.version === THEME_PACK_VERSION) return;
    if (existingEngine && typeof existingEngine.dispose === 'function') {
        try {
            existingEngine.dispose();
        } catch (e) {}
    } else if (!existingEngine && window.__antigravityThemeEngineLoaded) {
        return;
    }
    window.__antigravityThemeEngineLoaded = true;

    /* __ENGINE_MODULES__ */

    rt.themePackVersion = THEME_PACK_VERSION;
    return startEngineLifecycle();
})();
