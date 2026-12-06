#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/manifest.sh (JSON helpers, SHA-256, prefs.json, and payload transactions)"
    exit 0
fi

read_json_number_field() {
    sed -n -E "s/^[[:space:]]*\"$2\"[[:space:]]*:[[:space:]]*([0-9]+)[[:space:]]*,?[[:space:]]*\$/\1/p" "$1" 2>/dev/null || true
}

read_json_string_field() {
    sed -n -E "s/^[[:space:]]*\"$2\"[[:space:]]*:[[:space:]]*\"([^\"]*)\"[[:space:]]*,?[[:space:]]*\$/\1/p" "$1" 2>/dev/null || true
}

json_bool_field() {
    case "$1" in
        *"\"$2\":true"*) printf 'true\n' ;;
        *"\"$2\":false"*) printf 'false\n' ;;
        *) return 1 ;;
    esac
}

file_sha256() {
    if command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        sha256sum "$1" | awk '{print $1}'
    fi
}

path_mtime_epoch() {
    local p="$1"
    if stat -f %m "$p" >/dev/null 2>&1; then
        stat -f %m "$p" 2>/dev/null || echo 0
    else
        stat -c %Y "$p" 2>/dev/null || echo 0
    fi
}

iso_to_epoch() {
    local iso="$1"
    if [ -z "$iso" ]; then
        printf '0\n'
        return 0
    fi
    if command -v python3 >/dev/null 2>&1; then
        python3 -c 'import sys, datetime; raw = sys.argv[1].strip(); raw = raw[:-1] + "+00:00" if raw.endswith("Z") else raw; print(int(datetime.datetime.fromisoformat(raw).timestamp()))' "$iso" 2>/dev/null || printf '0\n'
        return 0
    fi
    if date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$iso" '+%s' >/dev/null 2>&1; then
        date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$iso" '+%s' 2>/dev/null || printf '0\n'
        return 0
    fi
    printf '0\n'
}

read_prefs_payload_policy() {
    local prefs_path="${USER_THEME_DIR:-}/prefs.json"
    if [ ! -f "$prefs_path" ]; then
        printf 'record\n'
        return 0
    fi
    local pol=""
    if [ -n "${NODE_BIN:-}" ] && [ "${NODE_BIN:-}" != "PYTHON3_FALLBACK" ]; then
        pol="$(env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "try{const p=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log(p&&p.payload&&p.payload.policy==='block'?'block':'record')}catch{console.log('record')}" "$prefs_path" 2>/dev/null || true)"
    elif command -v python3 >/dev/null 2>&1; then
        pol="$(python3 -c "import json,sys
try:
 d=json.load(open(sys.argv[1],encoding='utf-8'))
 print('block' if isinstance(d,dict) and isinstance(d.get('payload'),dict) and d['payload'].get('policy')=='block' else 'record')
except Exception:
 print('record')" "$prefs_path" 2>/dev/null || true)"
    fi
    if [ "$pol" = "block" ]; then
        printf 'block\n'
    else
        printf 'record\n'
    fi
}

persist_prefs_payload_policy() {
    local policy="$1"
    local utdir="${USER_THEME_DIR:-}"
    local prefs_path="${utdir}/prefs.json"
    local tmp_prefs="${utdir}/.prefs.$$.tmp"
    ensure_user_dir "$utdir" || return 1
    fix_user_ownership "$utdir"
    chmod 700 "$utdir" 2>/dev/null || true

    if [ -n "${NODE_BIN:-}" ] && [ "${NODE_BIN:-}" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "
const fs = require('fs');
const p = process.argv[1], pol = process.argv[2], tmp = process.argv[3];
let data = {};
try { const raw = JSON.parse(fs.readFileSync(p, 'utf8')); if (raw && typeof raw === 'object' && !Array.isArray(raw)) data = raw; } catch {}
if (typeof data.schema !== 'number') data.schema = 1;
const payload = (data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)) ? data.payload : {};
data.payload = { ...payload, policy: pol };
fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
" "$prefs_path" "$policy" "$tmp_prefs"
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import json,sys
p,pol,tmp=sys.argv[1],sys.argv[2],sys.argv[3]
data={}
try:
 raw=json.load(open(p,encoding='utf-8'))
 if isinstance(raw,dict): data=raw
except Exception: pass
if not isinstance(data.get('schema'),int): data['schema']=1
pl=data.get('payload') if isinstance(data.get('payload'),dict) else {}
pl['policy']=pol
data['payload']=pl
with open(tmp,'w',encoding='utf-8') as f: json.dump(data,f,indent=2,ensure_ascii=False); f.write('\n')
" "$prefs_path" "$policy" "$tmp_prefs"
    else
        printf '{\n  "schema": 1,\n  "payload": {\n    "policy": "%s"\n  }\n}\n' "$policy" > "$tmp_prefs"
    fi
    chmod 600 "$tmp_prefs" 2>/dev/null || true
    mv -f "$tmp_prefs" "$prefs_path"
    chmod 600 "$prefs_path" 2>/dev/null || true
    fix_user_ownership "$prefs_path"
}

verify_deployed_payloads() {
    local utdir="${USER_THEME_DIR:-}"
    local integ_path="${utdir}/integrity.json"
    if [ ! -f "$integ_path" ]; then
        return 1
    fi
    if [ -n "${NODE_BIN:-}" ] && [ "${NODE_BIN:-}" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const dir = process.argv[1];
const integ = JSON.parse(fs.readFileSync(path.join(dir, 'integrity.json'), 'utf8'));
const files = integ && integ.files;
if (!files || typeof files !== 'object') process.exit(1);
for (const name of ['current.css', 'current.js']) {
  const exp = String(files[name] || '').replace(/^sha256:/i, '').toLowerCase();
  const fp = path.join(dir, name);
  if (!exp || !fs.existsSync(fp)) process.exit(1);
  const act = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toLowerCase();
  if (act !== exp) process.exit(1);
}
" "$utdir" 2>/dev/null
        return $?
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import hashlib,json,os,sys
d=sys.argv[1]
integ=json.load(open(os.path.join(d,'integrity.json'),encoding='utf-8'))
files=integ.get('files') or {}
for n in ('current.css','current.js'):
 exp=str(files.get(n,'')).lower().removeprefix('sha256:')
 fp=os.path.join(d,n)
 if not exp or not os.path.isfile(fp): sys.exit(1)
 act=hashlib.sha256(open(fp,'rb').read()).hexdigest().lower()
 if act!=exp: sys.exit(1)
" "$utdir" 2>/dev/null
        return $?
    fi
    return 0
}

rollback_deployed_payloads() {
    local utdir="${USER_THEME_DIR:-}"
    local sdir="${STAGING_PAYLOAD_DIR:-}"
    local rdir="${ROLLBACK_PAYLOAD_DIR:-}"
    local name
    for name in current.css current.js integrity.json; do
        if [ -f "${rdir}/${name}" ]; then
            mv -f "${rdir}/${name}" "${utdir}/${name}" 2>/dev/null || true
        else
            rm -f "${utdir}/${name}" 2>/dev/null || true
        fi
    done
    rm -rf "$sdir" "$rdir" 2>/dev/null || true
}

stage_and_deploy_payloads() {
    local utdir="${USER_THEME_DIR:-}"
    local sdir="${STAGING_PAYLOAD_DIR:-}"
    local rdir="${ROLLBACK_PAYLOAD_DIR:-}"
    local cver="${CURRENT_VERSION:-v0.2.0}"
    mkdir -p "$sdir" "$rdir" || return 1
    local f src sha_css="" sha_js="" cur_sha
    for f in current.css current.js; do
        src="$(resolve_payload_file "$f")" || {
            warn "$(msg err_payload_locate "$f")"
            return 1
        }
        if is_sandbox_app_path && [ "${AG_SIMULATE_PAYLOAD_FAIL:-}" = "$f" ]; then
            return 1
        fi
        cp -f "$src" "${sdir}/${f}" || return 1
        cur_sha="$(file_sha256 "${sdir}/${f}")" || return 1
        if [ "$f" = "current.css" ]; then sha_css="$cur_sha"; fi
        if [ "$f" = "current.js" ]; then sha_js="$cur_sha"; fi
    done

    local pure_ver="${cver#v}"
    pure_ver="${pure_ver#V}"
    local integ_tmp="${sdir}/integrity.json"
    {
        printf '{\n'
        printf '  "schema": 1,\n'
        printf '  "themeVersion": "%s",\n' "$(version_token_or_unknown "$pure_ver")"
        printf '  "writtenAt": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
        printf '  "files": {\n'
        printf '    "current.js": "sha256:%s",\n' "$sha_js"
        printf '    "current.css": "sha256:%s"\n' "$sha_css"
        printf '  }\n'
        printf '}\n'
    } > "$integ_tmp" || return 1
    chmod 600 "$integ_tmp" 2>/dev/null || true
    touch "$integ_tmp" 2>/dev/null || true

    local item
    for item in current.css current.js integrity.json; do
        if [ -f "${utdir}/${item}" ]; then
            mv -f "${utdir}/${item}" "${rdir}/${item}" || return 1
        fi
    done
    for item in current.css current.js integrity.json; do
        if is_sandbox_app_path && [ "${AG_SIMULATE_COMMIT_FAIL:-}" = "$item" ]; then
            return 1
        fi
        mv -f "${sdir}/${item}" "${utdir}/${item}" || return 1
    done
    rm -rf "$sdir"
    return 0
}
