#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/launch-agent.sh (macOS LaunchAgent plist rendering and launchctl helpers)"
    exit 0
fi

launchd_uid() {
    local uid_re='^[0-9]+$'
    if [ -n "${SUDO_UID:-}" ] && [[ $SUDO_UID =~ $uid_re ]]; then
        printf '%s\n' "$SUDO_UID"
    else
        id -u
    fi
}

xml_escape() {
    printf '%s' "$1" | LC_ALL=C sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
}

xml_unescape() {
    printf '%s' "$1" | LC_ALL=C sed -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&quot;/"/g' -e "s/&apos;/'/g" -e 's/&amp;/\&/g'
}

plist_program_argument() {
    local plist="$1" index="$2" raw
    [ -f "$plist" ] || return 1
    if command -v plutil >/dev/null 2>&1; then
        plutil -extract "ProgramArguments.${index}" raw -o - "$plist" 2>/dev/null
        return
    fi
    raw="$(sed -n '/<key>ProgramArguments<\/key>/,/<\/array>/p' "$plist" 2>/dev/null \
        | sed -n 's/.*<string>\(.*\)<\/string>.*/\1/p' \
        | sed -n "$((index + 1))p")" || return 1
    [ -n "$raw" ] || return 1
    xml_unescape "$raw"
}

has_any_autoheal_launch_agent() {
    [ -f "${LAUNCH_AGENT_HELPER_PLIST:-}" ] || [ -f "${LAUNCH_AGENT_PLIST:-}" ] || [ -f "${LEGACY_LAUNCH_AGENT_PLIST:-}" ]
}

helper_agent_targets_app() {
    local app target expected
    app="$(helper_app_path)"
    expected="$(helper_app_executable_path "$app" || true)"
    [ -n "$expected" ] || return 1
    target="$(plist_program_argument "${LAUNCH_AGENT_HELPER_PLIST:-}" 0 || true)"
    [ "$target" = "$expected" ]
}

render_helper_launch_agent_plist() {
    local exec_path="$1"
    local label asar log
    label="$(xml_escape "${LAUNCH_AGENT_HELPER_LABEL:-}")"
    exec_path="$(xml_escape "$exec_path")"
    asar="$(xml_escape "${ASAR_PATH:-}")"
    log="$(xml_escape "${AUTOHEAL_LOG:-}")"
    cat <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${exec_path}</string>
    </array>
    <key>WatchPaths</key>
    <array>
        <string>${asar}</string>
    </array>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>StandardOutPath</key>
    <string>${log}</string>
    <key>StandardErrorPath</key>
    <string>${log}</string>
</dict>
</plist>
PLIST_EOF
}

write_launch_agent_plist_to() {
    local llabel="$1" lplist="$2" exec_path="$3"
    local ldir="${LAUNCH_AGENTS_DIR:-}" tmp
    if ! ensure_user_dir "$ldir" || ! ensure_user_dir "${USER_DATA_DIR:-}"; then
        return 1
    fi
    tmp="$(mktemp "${ldir}/.${llabel}.plist.XXXXXX")" || return 1
    if ! render_helper_launch_agent_plist "$exec_path" > "$tmp"; then
        rm -f "$tmp"
        return 1
    fi
    if command -v plutil >/dev/null 2>&1 && ! plutil -lint "$tmp" >/dev/null 2>&1; then
        rm -f "$tmp"
        warn "$(msg warn_plist_lint)"
        return 1
    fi
    if ! chmod 644 "$tmp" || ! mv -f "$tmp" "$lplist"; then
        rm -f "$tmp"
        return 1
    fi
    fix_user_ownership "$lplist"
}

load_launch_agent_label() {
    local llabel="$1" lplist="$2"
    local lctl="${AG_LAUNCHCTL_BIN:-launchctl}" uid out="" attempt
    uid="$(launchd_uid)"
    "$lctl" bootout "gui/${uid}/${llabel}" >/dev/null 2>&1 || true
    "$lctl" enable "gui/${uid}/${llabel}" >/dev/null 2>&1 || true
    for attempt in 1 2 3; do
        if out="$("$lctl" bootstrap "gui/${uid}" "$lplist" 2>&1)"; then
            return 0
        fi
        if [ "$attempt" -lt 3 ]; then
            sleep 1
        fi
    done
    warn "$(msg warn_bootstrap_failed "$uid" "${out:-none}")"
    return 1
}

unload_launch_agent() {
    local lctl="${AG_LAUNCHCTL_BIN:-launchctl}"
    "$lctl" bootout "gui/$(launchd_uid)/$1" >/dev/null 2>&1 || true
}

install_launch_agent() {
    local exec_path
    exec_path="$(helper_app_executable_path "$(helper_app_path)")" || return 1
    write_launch_agent_plist_to "${LAUNCH_AGENT_HELPER_LABEL:-}" "${LAUNCH_AGENT_HELPER_PLIST:-}" "$exec_path" || return 1
    load_launch_agent_label "${LAUNCH_AGENT_HELPER_LABEL:-}" "${LAUNCH_AGENT_HELPER_PLIST:-}" || true
}

cleanup_legacy_launch_agent() {
    local cleaned=1
    if [ -f "${LAUNCH_AGENT_PLIST:-}" ]; then
        unload_launch_agent "${LAUNCH_AGENT_LABEL:-}"
        rm -f "${LAUNCH_AGENT_PLIST:-}"
        cleaned=0
    fi
    if [ -f "${LEGACY_LAUNCH_AGENT_PLIST:-}" ]; then
        unload_launch_agent "${LEGACY_LAUNCH_AGENT_LABEL:-}"
        rm -f "${LEGACY_LAUNCH_AGENT_PLIST:-}"
        cleaned=0
    fi
    return "$cleaned"
}

remove_launch_agents() {
    local removed=1
    local hplist="${LAUNCH_AGENT_HELPER_PLIST:-}" lplist="${LAUNCH_AGENT_PLIST:-}" leg_plist="${LEGACY_LAUNCH_AGENT_PLIST:-}"
    unload_launch_agent "${LAUNCH_AGENT_HELPER_LABEL:-}"
    if [ -f "$hplist" ]; then
        rm -f "$hplist"
        ok "$(msg ok_agent_removed "$hplist")"
        removed=0
    fi
    unload_launch_agent "${LAUNCH_AGENT_LABEL:-}"
    if [ -f "$lplist" ]; then
        rm -f "$lplist"
        ok "$(msg ok_agent_removed "$lplist")"
        removed=0
    fi
    unload_launch_agent "${LEGACY_LAUNCH_AGENT_LABEL:-}"
    if [ -f "$leg_plist" ]; then
        rm -f "$leg_plist"
        ok "$(msg ok_legacy_agent_removed "${LEGACY_LAUNCH_AGENT_LABEL:-}")"
        removed=0
    fi
    return "$removed"
}

migrate_launch_agents() {
    if ! has_any_autoheal_launch_agent; then
        return 0
    fi
    if ensure_autoheal_helper_app 0 && [ -f "${LAUNCH_AGENT_HELPER_PLIST:-}" ] && helper_agent_targets_app && [ ! -f "${LAUNCH_AGENT_PLIST:-}" ] && [ ! -f "${LEGACY_LAUNCH_AGENT_PLIST:-}" ]; then
        return 0
    fi
    if ensure_autoheal_helper_app 0 && install_launch_agent; then
        cleanup_legacy_launch_agent || true
        ok "$(msg ok_agent_migrated "${ENGINE_SCRIPT:-}")"
    else
        warn "$(msg warn_agent_migrate_failed)"
    fi
}

launchd_last_exit_code() {
    local lctl="${AG_LAUNCHCTL_BIN:-launchctl}"
    local code
    code="$("$lctl" print "gui/$(launchd_uid)/$1" 2>/dev/null \
        | sed -n -E 's/^[[:space:]]*last exit code = (.*)$/\1/p' | head -n 1)" || code=""
    printf '%s\n' "${code:-unavailable}"
}

print_agent_status() {
    local title="$1" script_title="$2" exit_title="$3" label="$4" plist="$5" arg_index="${6:-1}" target
    if [ ! -f "$plist" ]; then
        printf '%-15s: %s (not installed)\n' "$title" "$label"
    else
        printf '%-15s: %s (%s)\n' "$title" "$label" "$plist"
        if target="$(plist_program_argument "$plist" "$arg_index")" && [ -n "$target" ]; then
            if [ -e "$target" ]; then
                printf '%-15s: %s (exists)\n' "$script_title" "$target"
            else
                printf '%-15s: %s (missing)\n' "$script_title" "$target"
            fi
        else
            printf '%-15s: <unreadable ProgramArguments>\n' "$script_title"
        fi
    fi
    printf '%-15s: %s\n' "$exit_title" "$(launchd_last_exit_code "$label")"
}
