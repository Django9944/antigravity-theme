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
        OK|HEALED) rm -f "$astate" 2>/dev/null || true ;;
    esac
}

autoheal_on_exit_record() {
    local rc="$1"
    local result="${AUTOHEAL_RESULT:-}"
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

print_autoheal_report() {
    local escript="${ENGINE_SCRIPT:-}"
    local edir="${ENGINE_DIR:-}"
    local llabel="${LAUNCH_AGENT_LABEL:-}"
    local lplist="${LAUNCH_AGENT_PLIST:-}"
    local leg_label="${LEGACY_LAUNCH_AGENT_LABEL:-}"
    local leg_plist="${LEGACY_LAUNCH_AGENT_PLIST:-}"
    local alog="${AUTOHEAL_LOG:-}"
    echo "--- Auto-Heal Status ---"
    if [ -f "$escript" ]; then
        printf '%-15s: %s (install.sh present)\n' "Engine Dir" "$edir"
    else
        printf '%-15s: %s (install.sh missing)\n' "Engine Dir" "$edir"
    fi
    print_agent_status "LaunchAgent" "Agent Script" "Last Exit Code" "$llabel" "$lplist"
    if [ -f "$leg_plist" ]; then
        print_agent_status "Legacy Agent" "Legacy Script" "Legacy Exit" "$leg_label" "$leg_plist"
    else
        printf '%-15s: %s (not installed)\n' "Legacy Agent" "$leg_label"
    fi
    if [ -f "$alog" ]; then
        printf '%-15s: %s (last 5 lines)\n' "Auto-Heal Log" "$alog"
        tail -n 5 "$alog" 2>/dev/null | sed 's/^/    /'
    else
        printf '%-15s: %s (not found)\n' "Auto-Heal Log" "$alog"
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
