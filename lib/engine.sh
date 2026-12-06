#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/engine.sh (Engine directory sync, verification, and orphan quarantine)"
    exit 0
fi

engine_ops_allowed() {
    [ -n "${AG_ENGINE_DIR:-}" ] || ! is_sandbox_app_path
}

agent_ops_allowed() {
    [ -n "${AG_LAUNCH_AGENTS_DIR:-}" ] || ! is_sandbox_app_path
}

engine_dir_is_ours() {
    local edir="${ENGINE_DIR:-}"
    local marker="${ENGINE_MARKER:-.antigravity-theme-engine}"
    if [ ! -d "$edir" ] || [ -L "$edir" ]; then
        return 1
    fi
    [ -f "${edir}/${marker}" ] || [ -z "$(ls -A "$edir" 2>/dev/null)" ]
}

is_engine_sync_rel() {
    local rel="$1"
    local declared
    while IFS= read -r declared; do
        [ -n "$declared" ] || continue
        if [ "$rel" = "$declared" ]; then
            return 0
        fi
    done < <(engine_sync_files_list)
    return 1
}

is_engine_exempt_rel() {
    local rel="$1"
    local base
    base="$(basename "$rel")"
    local rule
    while IFS= read -r rule; do
        [ -n "$rule" ] || continue
        case "$rule" in
            */)
                local prefix="${rule%/}"
                if [ "$rel" = "$prefix" ] || [[ "$rel" == "${prefix}/"* ]]; then
                    return 0
                fi
                ;;
            *'*'*)
                # Wildcard prefix match on basename
                local pat_prefix="${rule%\*}"
                if [[ "$base" == "${pat_prefix}"* ]]; then
                    return 0
                fi
                ;;
            *)
                if [ "$rel" = "$rule" ] || [ "$base" = "$rule" ]; then
                    return 0
                fi
                ;;
        esac
    done < <(engine_runtime_exempt_list)
    return 1
}

quarantine_orphaned_engine_entries() {
    local src_dir="$1"
    local dest_dir="$2"
    local stamp="$3"
    [ -d "$src_dir" ] || return 0
    if [ -d "${src_dir}/.orphaned" ]; then
        mkdir -p "${dest_dir}/.orphaned" || return 1
        local prior
        while IFS= read -r prior; do
            [ -n "$prior" ] || continue
            mv "$prior" "${dest_dir}/.orphaned/" || return 1
        done < <(find "${src_dir}/.orphaned" -mindepth 1 -maxdepth 1 2>/dev/null || true)
    fi
    local abs_item rel
    while IFS= read -r abs_item; do
        [ -n "$abs_item" ] || continue
        rel="${abs_item#"${src_dir}/"}"
        if is_engine_exempt_rel "$rel" || is_engine_sync_rel "$rel"; then
            continue
        fi
        local target="${dest_dir}/.orphaned/${stamp}/${rel}"
        mkdir -p "$(dirname "$target")" || return 1
        mv "$abs_item" "$target" || return 1
    done < <(find "$src_dir" \( -type f -o -type l \) 2>/dev/null || true)
    return 0
}

copy_engine_files() {
    local dest="$1"
    local sdir="${SCRIPT_DIR:-}"
    local marker="${ENGINE_MARKER:-.antigravity-theme-engine}"
    local rel src
    while IFS= read -r rel; do
        [ -n "$rel" ] || continue
        mkdir -p "$(dirname "${dest}/${rel}")" || return 1
        if [ -f "${sdir}/${rel}" ]; then
            src="${sdir}/${rel}"
        elif [[ "$rel" == dist/runtime/* ]]; then
            src="$(resolve_payload_file "$(basename "$rel")")" || return 1
        else
            return 1
        fi
        cp -f "$src" "${dest}/${rel}" || return 1
        case "$rel" in
            *.sh) chmod 755 "${dest}/${rel}" || return 1 ;;
        esac
    done < <(engine_sync_files_list)
    printf '%s\n' "${CURRENT_VERSION:-v0.2.0}" > "${dest}/${marker}" || return 1
    while IFS= read -r rel; do
        [ -n "$rel" ] || continue
        [ -f "${dest}/${rel}" ] || return 1
        case "$rel" in
            *.sh) "${BASH:-bash}" -n "${dest}/${rel}" || return 1 ;;
        esac
    done < <(engine_sync_files_list)
}

sync_engine_dir() {
    local sdir="${SCRIPT_DIR:-}"
    local edir="${ENGINE_DIR:-}"
    local stamp
    stamp="$(date -u '+%Y%m%d-%H%M%S')"
    if same_dir "$sdir" "$edir"; then
        if engine_dir_is_ours; then
            quarantine_orphaned_engine_entries "$edir" "$edir" "$stamp" || true
        fi
        return 0
    fi
    if { [ -e "$edir" ] || [ -L "$edir" ]; } && ! engine_dir_is_ours; then
        warn "$(msg warn_engine_foreign "$edir")"
        return 1
    fi
    local parent leaf tmp old=""
    parent="$(dirname "$edir")"
    leaf="$(basename "$edir")"
    if ! ensure_user_dir "$parent" || ! tmp="$(mktemp -d "${parent}/.${leaf}.tmp.XXXXXX")"; then
        warn "$(msg warn_engine_tmpdir "$parent")"
        return 1
    fi
    if ! copy_engine_files "$tmp"; then
        rm -rf "$tmp"
        warn "$(msg warn_engine_verify)"
        return 1
    fi
    if [ -e "$edir" ]; then
        old="${parent}/.${leaf}.old.$$"
        rm -rf "$old"
        if ! mv "$edir" "$old"; then
            rm -rf "$tmp"
            warn "$(msg warn_engine_replace "$edir")"
            return 1
        fi
    fi
    if ! mv "$tmp" "$edir"; then
        if [ -n "$old" ]; then
            mv "$old" "$edir" || true
        fi
        rm -rf "$tmp"
        warn "$(msg warn_engine_restore "$edir")"
        return 1
    fi
    if [ -n "$old" ]; then
        quarantine_orphaned_engine_entries "$old" "$edir" "$stamp" || true
        rm -rf "$old"
    fi
    fix_user_ownership "$edir"
    chmod 700 "$edir" 2>/dev/null || true
    ok "$(msg ok_engine_synced "$edir")"
}

remove_engine_dir() {
    local edir="${ENGINE_DIR:-}"
    if [ ! -e "$edir" ] && [ ! -L "$edir" ]; then
        return 1
    fi
    if ! engine_dir_is_ours; then
        warn "$(msg warn_engine_delete_foreign "$edir")"
        return 1
    fi
    rm -rf "$edir"
    if [ -z "${AG_ENGINE_DIR:-}" ]; then
        rmdir "$(dirname "$edir")" 2>/dev/null || true
    fi
}

refresh_engine_and_agents() {
    local ah_mode="${1:-$(effective_autoheal_mode)}"
    engine_ops_allowed || return 0
    sync_engine_dir || return 0
    if [ "$ah_mode" = "auto" ] && agent_ops_allowed; then
        migrate_launch_agents
    fi
}
