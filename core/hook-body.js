try {
    const path_ = require('node:path');
    const fs_ = require('node:fs');
    let crypto_ = null;
    try {
        crypto_ = require('node:crypto');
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
    } catch (_e) {}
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
            } catch (_e) {}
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
        } catch (_e) {
            delete _ctJsonCache[filePath];
            return null;
        }
    };
    const _ctAlertCache = Object.create(null);
    const _ctReadAutoHealAlert = (themeDir) => {
        if (!themeDir) return null;
        const _statePath = path_.join(path_.dirname(themeDir), 'autoheal-notify.state');
        try {
            const _st = fs_.statSync(_statePath);
            const _prev = _ctAlertCache[_statePath];
            if (_prev && _prev.mtimeMs === _st.mtimeMs && _prev.size === _st.size) {
                return _prev.alert;
            }
            let _alert = null;
            if (_st.size > 0 && _st.size <= 256) {
                const _raw = fs_.readFileSync(_statePath, 'utf8').trim();
                const _m = /^(PERMISSION_DENIED|ANCHOR_MISSING)\s+host=([^\s\r\n]{1,64})/.exec(_raw);
                if (_m) _alert = { code: _m[1], host: _m[2] };
            }
            _ctAlertCache[_statePath] = { mtimeMs: _st.mtimeMs, size: _st.size, alert: _alert };
            return _alert;
        } catch (_e) {
            delete _ctAlertCache[_statePath];
            return null;
        }
    };
    const _ctLog = (themeDir, line) => {
        try {
            if (!themeDir || typeof fs_.appendFileSync !== 'function') return;
            const _logPath = path_.join(path_.dirname(themeDir), 'custom-theme-runtime.log');
            fs_.appendFileSync(_logPath, `${new Date().toISOString()} ${line}\n`, 'utf8');
            if (typeof fs_.statSync === 'function' && typeof fs_.readFileSync === 'function' && typeof fs_.writeFileSync === 'function') {
                const _st = fs_.statSync(_logPath);
                if (_st && _st.size > 262144) {
                    const _lines = fs_.readFileSync(_logPath, 'utf8').split(/\r?\n/).filter(Boolean);
                    const _tail = `${_lines.slice(-200).join('\n')}\n`;
                    fs_.writeFileSync(_logPath, _tail, 'utf8');
                }
            }
        } catch (_e) {}
    };
    const _ctAnchorSourceRaw = '__AGT_ANCHOR_SOURCE__';
    const _ctAnchorSource = _ctAnchorSourceRaw === 'fallback-regex' ? 'fallback-regex' : 'exact';
    const _ctGetHostVersion = () => {
        try {
            if (typeof electron_1 !== 'undefined' && electron_1 && electron_1.app && typeof electron_1.app.getVersion === 'function') {
                const _v = electron_1.app.getVersion();
                if (typeof _v === 'string' && _v.trim()) return _v.trim();
            }
        } catch (_e) {}
        return 'unknown';
    };
    const _ctWriteHealth = (themeDir, eh) => {
        if (!themeDir || !eh || typeof eh !== 'object') return;
        try {
            const _userDataDir = path_.dirname(themeDir);
            const _healthPath = path_.join(_userDataDir, 'custom-theme-health.json');
            const _themeVer = typeof eh.themeVersion === 'string' ? eh.themeVersion.replace(/^v/i, '') : '0.0.0';
            const _regVer = Number.isFinite(eh.registryVersion) ? eh.registryVersion : 2;
            const _hostVer = _ctGetHostVersion();
            const _staticMissing = Array.isArray(eh.staticMissing) ? eh.staticMissing.map(String) : [];
            const _ondemandMissing = Array.isArray(eh.ondemandMissing) ? eh.ondemandMissing.map(String) : [];
            const _total = Number.isFinite(eh.total) ? eh.total : 0;
            const _st = Number.isFinite(eh.staticTotal) ? eh.staticTotal : 0;
            const _sm = Number.isFinite(eh.staticMatched) ? eh.staticMatched : 0;
            const _ratio = Number.isFinite(eh.staticRatio) ? eh.staticRatio : 0;
            const _mode = typeof eh.mode === 'string' && eh.mode ? eh.mode : 'unknown';
            const _snap = {
                schema: Number.isFinite(eh.schema) ? eh.schema : 1,
                themeVersion: _themeVer,
                registryVersion: _regVer,
                hostVersion: _hostVer,
                anchorSource: _ctAnchorSource,
                total: _total,
                staticTotal: _st,
                staticMatched: _sm,
                staticRatio: _ratio,
                staticMissing: _staticMissing,
                ondemandMissing: _ondemandMissing,
                mode: _mode,
                measuredAt: typeof eh.measuredAt === 'string' && eh.measuredAt ? eh.measuredAt : new Date().toISOString()
            };
            const _payload = `${JSON.stringify(_snap, null, 2)}\n`;
            const _tmpPath = path_.join(_userDataDir, `.custom-theme-health.json.tmp.${process.pid}.${Date.now()}`);
            try {
                if (typeof fs_.renameSync === 'function') {
                    fs_.writeFileSync(_tmpPath, _payload, { encoding: 'utf8', mode: 0o600 });
                    fs_.renameSync(_tmpPath, _healthPath);
                } else {
                    fs_.writeFileSync(_healthPath, _payload, 'utf8');
                }
            } catch (writeErr) {
                try {
                    if (typeof fs_.unlinkSync === 'function') fs_.unlinkSync(_tmpPath);
                } catch (_e) {}
                throw writeErr;
            }
            const _missingStr = _staticMissing.length ? _staticMissing.join(',') : '-';
            _ctLog(
                themeDir,
                `event=engine.health version=${_themeVer} registry=${_regVer} host=${_hostVer} anchor=${_ctAnchorSource} static=${_sm}/${_st} ratio=${Number(_ratio).toFixed(2)} mode=${_mode} missing=${_missingStr}`
            );
        } catch (_e) {}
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
        } catch (_e) {}
    };
    const _ctVerifyPayloads = (themeDir, cssEntry, jsEntry) => {
        if (!themeDir || (!cssEntry && !jsEntry)) return true;
        const _prefs = _ctReadJson(path_.join(themeDir, 'prefs.json'));
        const _policy = _prefs?.payload && _prefs.payload.policy === 'block' ? 'block' : 'record';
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
                const _actPrefix = _entry?.sha256 ? _entry.sha256.slice(0, 12) : 'missing';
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
            const _themeDir = _cssEntry?.dir || _jsEntry?.dir || null;
            if (!_ctVerifyPayloads(_themeDir, _cssEntry, _jsEntry)) return;
            const _css = _cssEntry ? _cssEntry.content : null;
            if (_css?.trim()) {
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
            if (_js?.trim()) {
                const _ahAlert = _ctReadAutoHealAlert(_themeDir);
                const _jsWithAlert = `window.__antigravityThemeAutoHealAlert=${JSON.stringify(_ahAlert)};\n${_js}`;
                const _execPromise = win.webContents.executeJavaScript(_jsWithAlert, true);
                if (_execPromise && typeof _execPromise.then === 'function') {
                    let _timer = null;
                    let _settled = false;
                    if (typeof setTimeout === 'function') {
                        _timer = setTimeout(() => {
                            _settled = true;
                        }, 8000);
                        if (_timer && typeof _timer.unref === 'function') _timer.unref();
                    }
                    _execPromise
                        .then((_res) => {
                            if (_timer !== null && typeof clearTimeout === 'function') clearTimeout(_timer);
                            if (!_settled && _ctNavSeq === _nav && _res && typeof _res === 'object') {
                                _ctWriteHealth(_themeDir, _res);
                            }
                        })
                        .catch(() => {
                            if (_timer !== null && typeof clearTimeout === 'function') clearTimeout(_timer);
                        });
                }
            }
        } catch (_e) {}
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
} catch (_e) {}
