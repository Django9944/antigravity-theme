#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/autoheal.sh (Auto-heal logging, notifications, and diagnostic reporting)"
    exit 0
fi

AUTOHEAL_RESULT="${AUTOHEAL_RESULT:-}"

set_autoheal_result() {
    AUTOHEAL_RESULT="$1"
}

autoheal_timestamp() {
    local raw
    raw="$(date '+%Y-%m-%dT%H:%M:%S%z')"
    printf '%s:%s\n' "${raw%??}" "${raw#"${raw%??}"}"
}

rotate_autoheal_log() {
    local alog="${AUTOHEAL_LOG:-}"
    if [ -f "$alog" ]; then
        local sz
        sz="$(wc -c < "$alog" 2>/dev/null | tr -d ' ' || echo 0)"
        if [ "${sz:-0}" -gt 262144 ]; then
            local tmp_log="${alog}.tmp"
            if tail -n 200 "$alog" > "$tmp_log" 2>/dev/null; then
                mv -f "$tmp_log" "$alog" || rm -f "$tmp_log"
            else
                rm -f "$tmp_log"
            fi
        fi
    fi
}

notify_autoheal_failure() {
    local result="$1" host="$2" pair body
    local astate="${AUTOHEAL_STATE:-}"
    pair="${result} host=${host}"
    if [ -f "$astate" ] && [ "$(cat "$astate" 2>/dev/null)" = "$pair" ]; then
        return 0
    fi
    case "$result" in
        ANCHOR_MISSING) body="$(msg notify_autoheal_anchor_missing "$host")" ;;
        PERMISSION_DENIED) body="$(msg notify_autoheal_perm_denied)" ;;
        *) body="$(msg notify_autoheal_generic)" ;;
    esac
    if [ "${AG_NO_NOTIFY:-}" != "1" ] && command -v osascript >/dev/null 2>&1; then
        osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Antigravity Theme"' -e 'end run' "$body" >/dev/null 2>&1 || true
    fi
    if printf '%s\n' "$pair" > "${astate}.tmp" 2>/dev/null && mv -f "${astate}.tmp" "$astate" 2>/dev/null; then
        fix_user_ownership "$astate"
    else
        rm -f "${astate}.tmp" 2>/dev/null || true
    fi
}

record_autoheal_result() {
    local result="$1" host line
    local udata="${USER_DATA_DIR:-}"
    local alog="${AUTOHEAL_LOG:-}"
    local astate="${AUTOHEAL_STATE:-}"
    host="$(read_host_version)"
    line="$(autoheal_timestamp) ${result} host=${host} hook=$(version_token_or_unknown "${HOOK_VERSION:-}") theme=$(version_token_or_unknown "${CURRENT_VERSION:-}")"
    if ensure_user_dir "$udata" 2>/dev/null; then
        rotate_autoheal_log
        printf '%s\n' "$line" >> "$alog" 2>/dev/null || true
        fix_user_ownership "$alog"
    fi
    case "$result" in
        ANCHOR_MISSING|PERMISSION_DENIED|ERROR) notify_autoheal_failure "$result" "$host" ;;
        OK|HEALED) rm -f "$astate" "${udata}/custom-theme-autoheal.state" 2>/dev/null || true ;;
    esac
}

autoheal_on_exit_record() {
    local rc="$1"
    local result="${AUTOHEAL_RESULT:-}"
    case "$result" in
        PENDING_NOTIFY|UNSAFE_ENGINE_DIR) return 0 ;;
    esac
    if [ "$rc" -ne 0 ]; then
        case "$result" in
            ANCHOR_MISSING|PERMISSION_DENIED) ;;
            *) result="ERROR" ;;
        esac
    elif [ -z "$result" ]; then
        result="ERROR"
    fi
    record_autoheal_result "$result"
}

effective_autoheal_mode() {
    local pref_mode
    pref_mode="$(read_prefs_autoheal_field "mode")"
    if [ "$pref_mode" = "auto" ] || [ "$pref_mode" = "notify" ]; then
        printf '%s\n' "$pref_mode"
        return 0
    fi
    if has_any_autoheal_launch_agent; then
        printf 'auto\n'
    else
        printf 'notify\n'
    fi
}

display_autoheal_mode() {
    local pref_mode disabled_flag
    pref_mode="$(read_prefs_autoheal_field "mode")"
    disabled_flag="$(read_prefs_autoheal_field "disabledByUser")"
    if [ "$pref_mode" = "auto" ]; then
        printf 'auto\n'
    elif [ "$pref_mode" = "notify" ]; then
        if [ "$disabled_flag" = "true" ]; then
            printf 'notify (legacy-off)\n'
        else
            printf 'notify\n'
        fi
    elif has_any_autoheal_launch_agent; then
        printf 'auto\n'
    else
        printf 'notify (on-demand)\n'
    fi
}

engine_dir_mode_summary() {
    local edir="${ENGINE_DIR:-}" mode="unknown"
    if [ ! -e "$edir" ]; then
        printf '%s (missing)\n' "$edir"
        return 0
    elif [ -L "$edir" ]; then
        printf 'symlink (expected 0700)\n'
        return 0
    fi
    if stat -f '%Lp' "$edir" >/dev/null 2>&1; then
        mode="$(stat -f '%Lp' "$edir" 2>/dev/null || echo unknown)"
    else
        mode="$(stat -c '%a' "$edir" 2>/dev/null || echo unknown)"
    fi
    if [[ $mode =~ ^[0-7]{3}$ ]]; then
        mode="0${mode}"
    fi
    printf '%s (expected 0700)\n' "$mode"
}

helper_app_status_summary() {
    local app
    app="$(helper_app_path)"
    if [ ! -e "$app" ]; then
        printf '%s (not installed)\n' "$app"
    elif ! helper_app_is_valid "$app"; then
        printf '%s (codesign invalid)\n' "$app"
    elif helper_app_is_legacy "$app"; then
        printf '%s (legacy; rebuild needed)\n' "$app"
    else
        printf '%s (codesign valid)\n' "$app"
    fi
}

record_autoheal_pending() {
    local state="$1" trigger="$2" host="" line=""
    host="$(read_host_version)"
    line="$(autoheal_timestamp) event=autoheal.pending state=${state} trigger=${trigger} host=${host} hook=$(version_token_or_unknown "${HOOK_VERSION:-}") theme=$(version_token_or_unknown "${CURRENT_VERSION:-}")"
    if ensure_user_dir "${USER_DATA_DIR:-}" 2>/dev/null; then
        rotate_autoheal_log
        printf '%s\n' "$line" >> "${AUTOHEAL_LOG:-}" 2>/dev/null || true
        fix_user_ownership "${AUTOHEAL_LOG:-}"
    fi
    set_autoheal_result "PENDING_NOTIFY"
    warn "$(msg warn_ah_pending_notify "$state")"
}

check_and_log_notify_pending() {
    local trigger="$1"
    [ "$(effective_autoheal_mode)" = "notify" ] || return 0
    if [ -z "${ASAR_PATH:-}" ]; then
        local saved_ni="${NON_INTERACTIVE:-0}" found_app=""
        NON_INTERACTIVE=1
        found_app="$(find_antigravity_app 2>/dev/null || true)"
        NON_INTERACTIVE="$saved_ni"
        [ -n "$found_app" ] || return 0
        APP_PATH="$found_app"
        ASAR_PATH="${found_app}/Contents/Resources/app.asar"
    fi
    [ -f "${ASAR_PATH:-}" ] || return 0
    if [ -z "${NODE_BIN:-}" ]; then
        (select_asar_runtime) >/dev/null 2>&1 || return 0
        select_asar_runtime >/dev/null 2>&1 || return 0
    fi
    local asar_state=""
    asar_state="$(run_asar_engine inspect "${ASAR_PATH:-}" 2>/dev/null || true)"
    case "$asar_state" in
        CLEAN|PATCHED_LEGACY)
            record_autoheal_pending "$asar_state" "$trigger"
            ;;
    esac
}

print_autoheal_report() {
    local asar_state="${1:-}"
    local escript="${ENGINE_SCRIPT:-}"
    local edir="${ENGINE_DIR:-}"
    local llabel="${LAUNCH_AGENT_LABEL:-}"
    local lplist="${LAUNCH_AGENT_PLIST:-}"
    local hlabel="${LAUNCH_AGENT_HELPER_LABEL:-}"
    local hplist="${LAUNCH_AGENT_HELPER_PLIST:-}"
    local leg_label="${LEGACY_LAUNCH_AGENT_LABEL:-}"
    local leg_plist="${LEGACY_LAUNCH_AGENT_PLIST:-}"
    local alog="${AUTOHEAL_LOG:-}"
    echo "--- Auto-Heal Status ---"
    if [ -f "$escript" ]; then
        printf '%-15s: %s (install.sh present)\n' "Engine Dir" "$edir"
    else
        printf '%-15s: %s (install.sh missing)\n' "Engine Dir" "$edir"
    fi
    printf '%-15s: %s\n' "Engine Dir Mode" "$(engine_dir_mode_summary)"
    printf '%-15s: %s\n' "Auto-Heal Mode" "$(display_autoheal_mode)"
    printf '%-15s: %s\n' "Helper App" "$(helper_app_status_summary)"
    if [ "$(effective_autoheal_mode)" = "notify" ]; then
        case "$asar_state" in
            CLEAN|PATCHED_LEGACY)
                printf '%-15s: yes (%s; run ./install.sh --install)\n' "Pending Heal" "$asar_state"
                ;;
        esac
    fi
    print_agent_status "Helper Agent" "Helper Binary" "Helper Exit" "$hlabel" "$hplist" 0
    print_agent_status "LaunchAgent" "Agent Script" "Last Exit Code" "$llabel" "$lplist" 1
    if [ -f "$leg_plist" ]; then
        print_agent_status "Legacy Agent" "Legacy Script" "Legacy Exit" "$leg_label" "$leg_plist" 1
    else
        printf '%-15s: %s (not installed)\n' "Legacy Agent" "$leg_label"
    fi
    if [ -f "$alog" ]; then
        printf '%-15s: %s (last 5 lines)\n' "Auto-Heal Log" "$alog"
        tail -n 5 "$alog" 2>/dev/null | sed 's/^/    /'
    else
        printf '%-15s: %s (not found)\n' "Auto-Heal Log" "$alog"
    fi
    local last_ah="" astate_val=""
    [ -f "$alog" ] && last_ah="$(tail -n 1 "$alog" 2>/dev/null || true)"
    [ -f "${AUTOHEAL_STATE:-}" ] && astate_val="$(cat "${AUTOHEAL_STATE:-}" 2>/dev/null || true)"
    [ -z "$astate_val" ] && [ -f "${USER_DATA_DIR:-}/custom-theme-autoheal.state" ] && astate_val="$(cat "${USER_DATA_DIR:-}/custom-theme-autoheal.state" 2>/dev/null || true)"
    if [[ "$last_ah" == *" PERMISSION_DENIED "* ]] || [[ "$astate_val" == PERMISSION_DENIED* ]]; then
        printf '%-15s: %s\n' "TCC Action" "$(msg label_tcc_app_management_hint)"
    fi
    echo "------------------------"
}

autoheal_retry_delay() {
    local delay_re='^[0-9]+$'
    if [[ ${AG_AUTOHEAL_RETRY_DELAY:-} =~ $delay_re ]]; then
        printf '%s\n' "$AG_AUTOHEAL_RETRY_DELAY"
    else
        printf '10\n'
    fi
}

cmd_disable_auto_heal() {
    ensure_write_lock_for_session "disable-auto-heal"
    persist_prefs_autoheal "notify" "true" "keep" || die "$(msg err_persist_prefs)"
    if ! agent_ops_allowed; then
        ok "$(msg ok_sandbox_skip_disable)"
        exit 0
    fi
    if ! remove_launch_agents; then
        ok "$(msg ok_agent_not_enabled)"
    fi
    exit 0
}

cmd_enable_auto_heal() {
    ensure_write_lock_for_session "enable-auto-heal"
    local app_mode="clear" app_val=""
    if [ -n "${CUSTOM_APP_PATH:-}" ] && [ "${APP_PATH:-}" != "/Applications/Antigravity.app" ]; then
        app_mode="set"
        app_val="${APP_PATH:-}"
    fi
    persist_prefs_autoheal "auto" "false" "$app_mode" "$app_val" || die "$(msg err_persist_prefs)"
    if engine_ops_allowed; then
        sync_engine_dir || die "$(msg err_engine_sync_abort)"
    fi
    if ! agent_ops_allowed; then
        ok "$(msg ok_sandbox_skip_enable)"
        exit 0
    fi
    local escript="${ENGINE_SCRIPT:-}"
    [ -f "$escript" ] || die "$(msg err_engine_script_missing "$escript")"
    ensure_autoheal_helper_app 0 || die "$(msg err_helper_app_build)"
    install_launch_agent || die "$(msg err_plist_write_abort "${LAUNCH_AGENT_HELPER_PLIST:-}")"
    if cleanup_legacy_launch_agent; then
        ok "$(msg ok_agent_migrated_short "${LEGACY_LAUNCH_AGENT_LABEL:-}")"
    fi
    ok "$(msg ok_autoheal_enabled "${LAUNCH_AGENT_HELPER_LABEL:-}")"
    note_gray_indent "$(msg label_watch_target "${ASAR_PATH:-}")"
    note_gray_indent "$(msg label_helper_app "$(helper_app_path)")"
    note_gray_indent "$(msg label_tcc_app_management_hint)"
    note_gray_indent "$(msg label_disable_cmd)"
    exit 0
}
