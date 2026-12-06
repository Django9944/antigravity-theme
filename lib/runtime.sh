#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/runtime.sh (JS/Python runtime probing, ASAR invocation, and app lifecycle)"
    exit 0
fi

probe_timeout_seconds() {
    local t="${AG_PROBE_TIMEOUT_SEC:-10}"
    if [[ $t =~ ^[1-9][0-9]*$ ]]; then
        printf '%s\n' "$t"
    else
        printf '10\n'
    fi
}

probe_js_binary() {
    local bin="$1"
    shift
    [ -x "$bin" ] && [ ! -d "$bin" ] || return 1
    local timeout_sec max_ticks out_file pid rc ticks out
    timeout_sec="$(probe_timeout_seconds)"
    max_ticks=$((timeout_sec * 10))
    out_file="$(mktemp "${TMPDIR:-/tmp}/agt-probe.XXXXXX" 2>/dev/null)" || return 1
    env "$@" "$bin" -e "process.stdout.write('AGT_NODE_OK')" </dev/null >"$out_file" 2>/dev/null &
    pid=$!
    ticks=0
    while kill -0 "$pid" 2>/dev/null; do
        if [ "$ticks" -ge "$max_ticks" ]; then
            kill -TERM "$pid" 2>/dev/null || true
            sleep 0.1 2>/dev/null || true
            kill -KILL "$pid" 2>/dev/null || true
            wait "$pid" 2>/dev/null || true
            rm -f "$out_file"
            return 5
        fi
        sleep 0.1 2>/dev/null || sleep 1
        ticks=$((ticks + 1))
    done
    rc=0
    wait "$pid" 2>/dev/null || rc=$?
    out="$(cat "$out_file" 2>/dev/null || true)"
    rm -f "$out_file"
    [ "$rc" -eq 0 ] && [ "$out" = "AGT_NODE_OK" ]
}

collect_node_candidates() {
    local old_ifs="$IFS" dir cand
    local seen="|"
    IFS=':'
    for dir in ${PATH:-}; do
        [ -n "$dir" ] || continue
        cand="${dir%/}/node"
        if [ -x "$cand" ] && [ ! -d "$cand" ] && [[ "$seen" != *"|${cand}|"* ]]; then
            seen="${seen}${cand}|"
            printf '%s\n' "$cand"
        fi
    done
    IFS="$old_ifs"
    for cand in "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
        if [ -x "$cand" ] && [ ! -d "$cand" ] && [[ "$seen" != *"|${cand}|"* ]]; then
            seen="${seen}${cand}|"
            printf '%s\n' "$cand"
        fi
    done
}

probe_optional_js_runtime() {
    OPT_NODE_BIN=""
    OPT_NODE_ENV=()
    local electron_candidates=()
    local skip_default_electron=0
    if [ -n "${CUSTOM_APP_PATH:-}" ]; then
        local cclean="${CUSTOM_APP_PATH%/}"
        electron_candidates+=("${cclean}/Contents/MacOS/Antigravity")
        case "$cclean" in
            /tmp/*|/private/tmp/*|/var/folders/*|/private/var/folders/*) skip_default_electron=1 ;;
        esac
    fi
    if [ "$skip_default_electron" -eq 0 ]; then
        electron_candidates+=(
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity"
            "${USER_HOME:-$HOME}/Applications/Antigravity.app/Contents/MacOS/Antigravity"
        )
    fi
    local bin
    for bin in "${electron_candidates[@]}"; do
        if probe_js_binary "$bin" "ELECTRON_RUN_AS_NODE=1" "ELECTRON_NO_ASAR=1"; then
            OPT_NODE_BIN="$bin"
            OPT_NODE_ENV=("ELECTRON_RUN_AS_NODE=1" "ELECTRON_NO_ASAR=1")
            return 0
        fi
    done
    while IFS= read -r bin; do
        [ -n "$bin" ] || continue
        if probe_js_binary "$bin" "ELECTRON_NO_ASAR=1"; then
            OPT_NODE_BIN="$bin"
            OPT_NODE_ENV=("ELECTRON_NO_ASAR=1")
            return 0
        fi
    done < <(collect_node_candidates)
    return 1
}

run_optional_updater() {
    env "${OPT_NODE_ENV[@]}" "$OPT_NODE_BIN" "${UPDATER_SCRIPT:-}" "$@"
}

select_asar_runtime() {
    local app="${APP_PATH:-}"
    local patcher="${PATCHER_SCRIPT:-}"
    local py_patcher="${PY_PATCHER_SCRIPT:-}"
    if [ -f "$patcher" ]; then
        local electron_candidates=("${app}/Contents/MacOS/Antigravity")
        if ! is_sandbox_app_path; then
            electron_candidates+=(
                "/Applications/Antigravity.app/Contents/MacOS/Antigravity"
                "${USER_HOME:-$HOME}/Applications/Antigravity.app/Contents/MacOS/Antigravity"
            )
        fi
        local bin
        for bin in "${electron_candidates[@]}"; do
            if probe_js_binary "$bin" "ELECTRON_RUN_AS_NODE=1" "ELECTRON_NO_ASAR=1"; then
                NODE_BIN="$bin"
                NODE_ENV_ARGS=("ELECTRON_RUN_AS_NODE=1" "ELECTRON_NO_ASAR=1")
                return 0
            fi
        done

        while IFS= read -r bin; do
            [ -n "$bin" ] || continue
            if probe_js_binary "$bin" "ELECTRON_NO_ASAR=1"; then
                NODE_BIN="$bin"
                NODE_ENV_ARGS=("ELECTRON_NO_ASAR=1")
                return 0
            fi
        done < <(collect_node_candidates)
    fi

    local py_bin
    py_bin="$(command -v python3 2>/dev/null || true)"
    if [ -n "$py_bin" ] && [ -f "$py_patcher" ]; then
        if [ "$(uname -s 2>/dev/null || echo '')" != "Darwin" ] \
            || [ "$py_bin" != "/usr/bin/python3" ] \
            || xcode-select -p >/dev/null 2>&1; then
            if "$py_bin" --version >/dev/null 2>&1; then
                NODE_BIN="PYTHON3_FALLBACK"
                return 0
            fi
        fi
    fi

    die "$(msg err_no_runtime)"
}

run_asar_engine() {
    local action="$1"
    shift
    local patcher="${PATCHER_SCRIPT:-}"
    local py_patcher="${PY_PATCHER_SCRIPT:-}"
    local mpath="${MANIFEST_PATH:-}"

    if [ "${NODE_BIN:-}" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$patcher" "$action" "$@"
    else
        [ -f "$py_patcher" ] || die "$(msg err_missing_py_patcher "$py_patcher")"
        python3 "$py_patcher" "$mpath" "$action" "$@"
    fi
}

run_updater_node() {
    if [ "${1:-}" = "--policy" ]; then
        local pol="$2"
        shift 2
        env "${NODE_ENV_ARGS[@]}" "AGT_PAYLOAD_POLICY=${pol}" "$NODE_BIN" "${UPDATER_SCRIPT:-}" "$@"
    else
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "${UPDATER_SCRIPT:-}" "$@"
    fi
}

ensure_target_writable_or_sudo() {
    local rdir="${RES_DIR:-}"
    local apath="${ASAR_PATH:-}"
    if [ "${AUTO_HEAL_RUN:-0}" -eq 1 ] && { ! probe_dir_write_error "$rdir" || [ ! -w "$apath" ]; }; then
        set_autoheal_result "PERMISSION_DENIED"
        warn "$(format_write_permission_hint "${WRITE_PROBE_ERR:-EACCES}" "$rdir")"
        warn "$(msg warn_ah_keep_asar)"
        exit 3
    fi
    if ! probe_dir_write_error "$rdir" || [ ! -w "$apath" ]; then
        local perm_err="${WRITE_PROBE_ERR:-EACCES}"
        if [ "$perm_err" = "EPERM" ] || [ "$perm_err" = "EROFS" ]; then
            die_permission "$perm_err" "$rdir"
        fi
        if [ "${EUID:-$(id -u)}" -ne 0 ]; then
            if [ "${NON_INTERACTIVE:-0}" -eq 1 ]; then
                die_permission "EACCES" "$rdir"
            fi
            warn "$(msg warn_need_sudo "$rdir")"
            release_write_lock
            exec sudo -E bash "${INSTALLER_SELF:-$0}" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
        else
            die_permission "$perm_err" "$apath"
        fi
    fi
}

check_and_quit_running_app() {
    WAS_RUNNING=0
    local app="${APP_PATH:-}"
    local pids=()
    local p
    while IFS= read -r p; do
        [ -n "$p" ] && pids+=("$p")
    done < <(pgrep -f "${app}/Contents/MacOS/Antigravity" 2>/dev/null || true)

    if [ "${#pids[@]}" -eq 0 ]; then
        return 0
    fi

    WAS_RUNNING=1
    if [ "${NON_INTERACTIVE:-0}" -eq 1 ]; then
        info "$(msg info_noninteractive_running)"
        return 0
    fi

    warn "$(msg warn_app_running "${#pids[@]}")"
    local quit_ans=""
    read -r -p "$(msg prompt_quit_app)" quit_ans || quit_ans="Y"
    if [ -z "$quit_ans" ] || [[ "$quit_ans" =~ ^[Yy] ]]; then
        info "$(msg info_quitting_app)"
        osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
        for _ in {1..20}; do
            if ! pgrep -f "${app}/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
                break
            fi
            sleep 0.25
        done
        if pgrep -f "${app}/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
            pkill -TERM -f "${app}/Contents/MacOS/Antigravity" 2>/dev/null || true
            for _ in {1..12}; do
                if ! pgrep -f "${app}/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
                    break
                fi
                sleep 0.25
            done
        fi
        ok "$(msg ok_app_closed)"
    else
        die "$(msg err_quit_manual)"
    fi
}

prompt_relaunch_app() {
    if [ "${NON_INTERACTIVE:-0}" -eq 0 ] && [ "${WAS_RUNNING:-0}" -eq 1 ]; then
        local relaunch_ans=""
        read -r -p "$(msg prompt_relaunch)" relaunch_ans || relaunch_ans="Y"
        if [ -z "$relaunch_ans" ] || [[ "$relaunch_ans" =~ ^[Yy] ]]; then
            open "${APP_PATH:-}" >/dev/null 2>&1 || true
            ok "$(msg ok_app_launched)"
        fi
    fi
}
