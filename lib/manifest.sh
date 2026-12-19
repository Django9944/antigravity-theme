#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/manifest.sh (JSON helpers, SHA-256, prefs.json, and payload transactions)"
    exit 0
fi

read_json_number_field() {
    grep -Eo "\"$2\"[[:space:]]*:[[:space:]]*[0-9]+" "$1" 2>/dev/null | head -n 1 | sed -E 's/.*:[[:space:]]*//' || true
}

read_json_string_field() {
    grep -Eo "\"$2\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" "$1" 2>/dev/null | head -n 1 | sed -E 's/^[^:]*:[[:space:]]*"(.*)"$/\1/' || true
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

run_prefs_js_or_py() {
    local js_code="$1" py_code="$2"
    shift 2
    if command -v python3 >/dev/null 2>&1 && python3 -c 'import json' >/dev/null 2>&1; then
        python3 -c "$py_code" "$@"
        return $?
    elif [ -n "${NODE_BIN:-}" ] && [ "${NODE_BIN:-}" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "$js_code" "$@"
        return $?
    elif probe_optional_js_runtime >/dev/null 2>&1; then
        env "${OPT_NODE_ENV[@]}" "$OPT_NODE_BIN" -e "$js_code" "$@"
        return $?
    fi
    return 1
}

commit_prefs_tmp() {
    local tmp_prefs="$1" prefs_path="$2"
    chmod 600 "$tmp_prefs" 2>/dev/null || true
    mv -f "$tmp_prefs" "$prefs_path"
    chmod 600 "$prefs_path" 2>/dev/null || true
    fix_user_ownership "$prefs_path"
}

read_prefs_payload_policy() {
    local prefs_path="${USER_THEME_DIR:-}/prefs.json" pol=""
    [ -f "$prefs_path" ] || { printf 'record\n'; return 0; }
    pol="$(run_prefs_js_or_py \
        "try{const p=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log(p&&p.payload&&p.payload.policy==='block'?'block':'record')}catch{console.log('record')}" \
        "import json,sys
try:
 d=json.load(open(sys.argv[1],encoding='utf-8'))
 print('block' if isinstance(d,dict) and isinstance(d.get('payload'),dict) and d['payload'].get('policy')=='block' else 'record')
except Exception:
 print('record')" "$prefs_path" 2>/dev/null || true)"
    [ "$pol" = "block" ] && printf 'block\n' || printf 'record\n'
}

persist_prefs_payload_policy() {
    local policy="$1" utdir="${USER_THEME_DIR:-}"
    local prefs_path="${utdir}/prefs.json" tmp_prefs="${utdir}/.prefs.$$.tmp"
    ensure_user_dir "$utdir" || return 1
    fix_user_ownership "$utdir"
    chmod 700 "$utdir" 2>/dev/null || true
    if ! run_prefs_js_or_py \
        "const fs=require('fs'),[p,pol,t]=process.argv.slice(1);let d={};try{const r=JSON.parse(fs.readFileSync(p,'utf8'));if(r&&typeof r==='object'&&!Array.isArray(r))d=r;}catch{}if(typeof d.schema!=='number')d.schema=1;const pl=(d.payload&&typeof d.payload==='object'&&!Array.isArray(d.payload))?d.payload:{};d.payload={...pl,policy:pol};fs.writeFileSync(t,JSON.stringify(d,null,2)+'\n',{encoding:'utf8',mode:0o600});" \
        "import json,sys
p,pol,t=sys.argv[1:4]
d={}
try:
 r=json.load(open(p,encoding='utf-8'))
 if isinstance(r,dict): d=r
except Exception: pass
if not isinstance(d.get('schema'),int): d['schema']=1
pl=d.get('payload') if isinstance(d.get('payload'),dict) else {}
pl['policy']=pol; d['payload']=pl
with open(t,'w',encoding='utf-8') as f: json.dump(d,f,indent=2,ensure_ascii=False); f.write('\n')" \
        "$prefs_path" "$policy" "$tmp_prefs" 2>/dev/null; then
        printf '{\n  "schema": 1,\n  "payload": {\n    "policy": "%s"\n  }\n}\n' "$policy" > "$tmp_prefs"
    fi
    commit_prefs_tmp "$tmp_prefs" "$prefs_path"
}

read_prefs_autoheal_field() {
    local field="$1" prefs_path="${USER_THEME_DIR:-}/prefs.json"
    [ -f "$prefs_path" ] || return 0
    if run_prefs_js_or_py \
        "try{const p=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const a=p&&p.autoheal&&typeof p.autoheal==='object'?p.autoheal:{};const k=process.argv[2],v=a[k];if(k==='disabledByUser')console.log(v===true?'true':(v===false?'false':''));else if(k==='mode')console.log(v==='auto'||v==='notify'?v:'');else console.log(typeof v==='string'&&v?v:'');}catch{}" \
        "import json,sys
try:
 d=json.load(open(sys.argv[1],encoding='utf-8'))
 a=d.get('autoheal') if isinstance(d,dict) and isinstance(d.get('autoheal'),dict) else {}
 k=sys.argv[2]; v=a.get(k)
 print(('true' if v is True else ('false' if v is False else '')) if k=='disabledByUser' else (v if k=='mode' and v in ('auto','notify') else (v if isinstance(v,str) and v else '')))
except Exception: pass" "$prefs_path" "$field" 2>/dev/null; then
        return 0
    fi
    case "$field" in
        mode) sed -n -E 's/.*"mode"[[:space:]]*:[[:space:]]*"(auto|notify)".*/\1/p' "$prefs_path" | head -n 1 ;;
        disabledByUser) sed -n -E 's/.*"disabledByUser"[[:space:]]*:[[:space:]]*(true|false).*/\1/p' "$prefs_path" | head -n 1 ;;
        appPath) sed -n -E 's/.*"appPath"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$prefs_path" | head -n 1 ;;
    esac
}

persist_prefs_autoheal() {
    local mode="$1" disabled_flag="${2:-}" app_path_mode="${3:-keep}" app_path_val="${4:-}"
    local utdir="${USER_THEME_DIR:-}"
    local prefs_path="${utdir}/prefs.json" tmp_prefs="${utdir}/.prefs.$$.tmp"
    ensure_user_dir "$utdir" || return 1
    fix_user_ownership "$utdir"
    chmod 700 "$utdir" 2>/dev/null || true
    if ! run_prefs_js_or_py \
        "const fs=require('fs'),[p,m,dis,apm,apv,t]=process.argv.slice(1);let d={};try{const r=JSON.parse(fs.readFileSync(p,'utf8'));if(r&&typeof r==='object'&&!Array.isArray(r))d=r;}catch{}if(typeof d.schema!=='number')d.schema=1;const ah=(d.autoheal&&typeof d.autoheal==='object'&&!Array.isArray(d.autoheal))?{...d.autoheal}:{};if(m)ah.mode=m;if(dis==='true')ah.disabledByUser=true;else if(dis==='false')ah.disabledByUser=false;if(apm==='set'&&apv)ah.appPath=apv;else if(apm==='clear')ah.appPath=null;d.autoheal=ah;fs.writeFileSync(t,JSON.stringify(d,null,2)+'\n',{encoding:'utf8',mode:0o600});" \
        "import json,sys
p,m,dis,apm,apv,t=sys.argv[1:7]
d={}
try:
 r=json.load(open(p,encoding='utf-8'))
 if isinstance(r,dict): d=r
except Exception: pass
if not isinstance(d.get('schema'),int): d['schema']=1
ah=dict(d['autoheal']) if isinstance(d.get('autoheal'),dict) else {}
if m: ah['mode']=m
if dis=='true': ah['disabledByUser']=True
elif dis=='false': ah['disabledByUser']=False
if apm=='set' and apv: ah['appPath']=apv
elif apm=='clear': ah['appPath']=None
d['autoheal']=ah
with open(t,'w',encoding='utf-8') as f: json.dump(d,f,indent=2,ensure_ascii=False); f.write('\n')" \
        "$prefs_path" "$mode" "$disabled_flag" "$app_path_mode" "$app_path_val" "$tmp_prefs" 2>/dev/null; then
        printf '{\n  "schema": 1,\n  "autoheal": {\n    "mode": "%s"\n  }\n}\n' "${mode:-notify}" > "$tmp_prefs"
    fi
    commit_prefs_tmp "$tmp_prefs" "$prefs_path"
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

read_prefs_appearance_field() {
    local field="$1" prefs_path="${USER_THEME_DIR:-}/prefs.json" def_val="unset"
    [ -f "$prefs_path" ] || { printf '%s\n' "$def_val"; return 0; }
    if run_prefs_js_or_py \
        "try{const p=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const a=p&&p.appearance&&typeof p.appearance==='object'?p.appearance:null;if(!a){console.log('unset');process.exit(0);}const k=process.argv[2],v=a[k];console.log(k==='followSystemColorScheme'?(v===true?'true':'false'):(v==='subtle'||v==='solid'?v:'default'));}catch{console.log(process.argv[3])}" \
        "import json,sys
try:
 d=json.load(open(sys.argv[1],encoding='utf-8'))
 a=d.get('appearance') if isinstance(d,dict) and isinstance(d.get('appearance'),dict) else None
 if a is None: print('unset'); sys.exit(0)
 k=sys.argv[2]; v=a.get(k)
 print(('true' if v is True else 'false') if k=='followSystemColorScheme' else (v if v in ('subtle','solid') else 'default'))
except Exception: print(sys.argv[3])" "$prefs_path" "$field" "$def_val" 2>/dev/null; then
        return 0
    fi
    printf '%s\n' "$def_val"
}
