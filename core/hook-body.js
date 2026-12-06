try {
    const path_ = require('path');
    const fs_ = require('fs');
    const _ctCandidates = [];
    const _ctPush = (base) => {
        if (typeof base !== 'string' || !path_.isAbsolute(base)) return;
        const dir = path_.join(base, 'custom-theme');
        if (!_ctCandidates.includes(dir)) _ctCandidates.push(dir);
    };
    try {
        if (typeof electron_1 !== 'undefined' && electron_1.app && typeof electron_1.app.getPath === 'function') {
            _ctPush(electron_1.app.getPath('userData'));
        }
    } catch (e) {}
    const _home = process.env.HOME || '';
    const _appData = process.env.APPDATA || '';
    if (process.platform === 'darwin' && path_.isAbsolute(_home)) {
        _ctPush(path_.join(_home, 'Library', 'Application Support', 'Antigravity'));
    }
    if (process.platform === 'win32' && path_.isAbsolute(_appData)) {
        _ctPush(path_.join(_appData, 'Antigravity'));
    }
    const _ctFileCache = Object.create(null);
    const _ctRead = (name) => {
        for (const _d of _ctCandidates) {
            try {
                const _f = path_.join(_d, name);
                const _st = fs_.statSync(_f);
                const _prev = _ctFileCache[name];
                if (_prev && _prev.path === _f && _prev.mtimeMs === _st.mtimeMs && _prev.size === _st.size) {
                    return _prev.content;
                }
                const _content = fs_.readFileSync(_f, 'utf8');
                _ctFileCache[name] = { path: _f, mtimeMs: _st.mtimeMs, size: _st.size, content: _content };
                return _content;
            } catch (e) {}
        }
        delete _ctFileCache[name];
        return null;
    };
    let _ctNavSeq = 1;
    let _ctInjectedNav = 0;
    let _ctCssKey = null;
    const _ctInject = () => {
        try {
            if (win.isDestroyed?.() || win.webContents?.isDestroyed?.()) return;
            if (_ctInjectedNav === _ctNavSeq) return;
            _ctInjectedNav = _ctNavSeq;
            const _nav = _ctNavSeq;
            const _css = _ctRead('current.css');
            if (_css && _css.trim()) {
                const _oldKey = _ctCssKey;
                _ctCssKey = null;
                if (_oldKey && typeof win.webContents.removeInsertedCSS === 'function') {
                    win.webContents.removeInsertedCSS(_oldKey).catch(() => {});
                }
                win.webContents
                    .insertCSS(_css)
                    .then((k) => {
                        if (_ctNavSeq === _nav) _ctCssKey = k;
                    })
                    .catch(() => {});
            }
            const _js = _ctRead('current.js');
            if (_js && _js.trim()) win.webContents.executeJavaScript(_js, true).catch(() => {});
        } catch (e) {}
    };
    win.webContents.on('did-start-navigation', (ev, _u, inPlace, isMain) => {
        const _isMain = ev && typeof ev === 'object' && 'isMainFrame' in ev ? ev.isMainFrame : isMain;
        const _isInPlace = ev && typeof ev === 'object' && 'isInPlace' in ev ? ev.isInPlace : inPlace;
        if (_isMain !== false && !_isInPlace) {
            _ctNavSeq++;
            _ctInjectedNav = 0;
            _ctCssKey = null;
        }
    });
    win.webContents.on('dom-ready', _ctInject);
} catch (e) {}
