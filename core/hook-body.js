try {
    const path_ = require('path');
    const fs_ = require('fs');
    let crypto_ = null;
    try {
        crypto_ = require('crypto');
    } catch (_e) {}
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
    const _ctJsonCache = Object.create(null);
    const _ctReadEntry = (name) => {
        for (const _d of _ctCandidates) {
            try {
                const _f = path_.join(_d, name);
                const _st = fs_.statSync(_f);
                const _prev = _ctFileCache[name];
                if (_prev && _prev.path === _f && _prev.mtimeMs === _st.mtimeMs && _prev.size === _st.size) {
                    return _prev;
                }
                const _raw = fs_.readFileSync(_f);
                const _buf = Buffer.isBuffer(_raw) ? _raw : Buffer.from(String(_raw), 'utf8');
                const _content = Buffer.isBuffer(_raw) ? _raw.toString('utf8') : String(_raw);
                const _sha256 = crypto_ ? crypto_.createHash('sha256').update(_buf).digest('hex') : '';
                const _entry = { dir: _d, path: _f, mtimeMs: _st.mtimeMs, size: _st.size, content: _content, sha256: _sha256 };
                _ctFileCache[name] = _entry;
                return _entry;
            } catch (e) {}
        }
        delete _ctFileCache[name];
        return null;
    };
    const _ctReadJson = (filePath) => {
        try {
            const _st = fs_.statSync(filePath);
            const _prev = _ctJsonCache[filePath];
            if (_prev && _prev.mtimeMs === _st.mtimeMs && _prev.size === _st.size) {
                return _prev.data;
            }
            const _parsed = JSON.parse(fs_.readFileSync(filePath, 'utf8'));
            _ctJsonCache[filePath] = { mtimeMs: _st.mtimeMs, size: _st.size, data: _parsed };
            return _parsed;
        } catch (e) {
            delete _ctJsonCache[filePath];
            return null;
        }
    };
    const _ctLog = (themeDir, line) => {
        try {
            if (!themeDir || typeof fs_.appendFileSync !== 'function') return;
            const _logPath = path_.join(path_.dirname(themeDir), 'custom-theme-runtime.log');
            fs_.appendFileSync(_logPath, `${new Date().toISOString()} ${line}\n`, 'utf8');
        } catch (e) {}
    };
    let _ctIntegrityNotified = false;
    const _ctNotifyOnce = (message, detail) => {
        if (_ctIntegrityNotified) return;
        _ctIntegrityNotified = true;
        try {
            const _dlg = typeof electron_1 !== 'undefined' && electron_1 && electron_1.dialog;
            if (_dlg && typeof _dlg.showMessageBox === 'function') {
                const _p = _dlg.showMessageBox(win, {
                    type: 'warning',
                    title: 'Antigravity Theme',
                    message,
                    detail
                });
                if (_p && typeof _p.catch === 'function') _p.catch(() => {});
            }
        } catch (e) {}
    };
    const _ctVerifyPayloads = (themeDir, cssEntry, jsEntry) => {
        if (!themeDir || (!cssEntry && !jsEntry)) return true;
        const _prefs = _ctReadJson(path_.join(themeDir, 'prefs.json'));
        const _policy = _prefs && _prefs.payload && _prefs.payload.policy === 'block' ? 'block' : 'record';
        const _integ = _ctReadJson(path_.join(themeDir, 'integrity.json'));
        const _files = _integ && typeof _integ === 'object' && _integ.files && typeof _integ.files === 'object' ? _integ.files : null;
        if (!_files) {
            if (_policy === 'block') {
                _ctLog(themeDir, 'event=payload.integrity.absent action=skip-inject');
                return false;
            }
            _ctLog(themeDir, 'event=payload.integrity.absent action=continue');
            return true;
        }
        const _checks = [
            ['current.css', cssEntry],
            ['current.js', jsEntry]
        ];
        for (const [_name, _entry] of _checks) {
            const _rawExp = _files[_name];
            if (!_entry && !_rawExp) continue;
            const _expHex = typeof _rawExp === 'string' ? _rawExp.replace(/^sha256:/i, '').toLowerCase() : '';
            const _validHex = /^[0-9a-f]{64}$/.test(_expHex);
            const _matched = Boolean(_entry && _validHex && _entry.sha256 && _entry.sha256.toLowerCase() === _expHex);
            if (!_matched) {
                const _expPrefix = _expHex ? _expHex.slice(0, 12) : 'missing';
                const _actPrefix = _entry && _entry.sha256 ? _entry.sha256.slice(0, 12) : 'missing';
                if (_policy === 'block') {
                    _ctLog(
                        themeDir,
                        `event=payload.integrity.mismatch file=${_name} expected=${_expPrefix} actual=${_actPrefix} action=skip-inject`
                    );
                    _ctNotifyOnce(
                        'Antigravity Theme payload integrity check failed',
                        `Mismatched or tampered payload (${_name}); injection skipped under block policy.`
                    );
                    return false;
                }
                _ctLog(
                    themeDir,
                    `event=payload.integrity.mismatch file=${_name} expected=${_expPrefix} actual=${_actPrefix} action=continue`
                );
                _ctNotifyOnce(
                    'Antigravity Theme payload integrity warning',
                    `Mismatched payload (${_name}); continuing under record policy.`
                );
            }
        }
        return true;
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
            const _cssEntry = _ctReadEntry('current.css');
            const _jsEntry = _ctReadEntry('current.js');
            const _themeDir = (_cssEntry && _cssEntry.dir) || (_jsEntry && _jsEntry.dir) || null;
            if (!_ctVerifyPayloads(_themeDir, _cssEntry, _jsEntry)) return;
            const _css = _cssEntry ? _cssEntry.content : null;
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
            const _js = _jsEntry ? _jsEntry.content : null;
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
