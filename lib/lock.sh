#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/lock.sh (Write lock, exit trap, and permission probe helpers)"
    exit 0
fi

generate_lock_token() {
    local tok=""
    if [ -r /dev/urandom ] && command -v od >/dev/null 2>&1; then
        tok="$(od -An -tx1 -N16 /dev/urandom 2>/dev/null | tr -d ' \n' || true)"
    fi
    if [ -z "$tok" ]; then
        tok="$(date +%s 2>/dev/null || echo 0)-$$-${RANDOM:-0}"
    fi
    printf '%s\n' "$tok"
}

acquire_write_lock() {
    local entry="${1:-install.sh}"
    local udata="${USER_DATA_DIR:-}"
    local lock_dir="${udata}/custom-theme.lock"
    local owner_file="${lock_dir}/owner.json"
    LOCK_DIR_PATH="$lock_dir"

    if [ -n "${AGT_LOCK_TOKEN:-}" ] && [ -f "$owner_file" ]; then
        local cur_tok
        cur_tok="$(read_json_string_field "$owner_file" token)"
        if [ "$cur_tok" = "$AGT_LOCK_TOKEN" ]; then
            IS_LOCK_OWNER=0
            LOCK_OWNER_TOKEN="$cur_tok"
            return 0
        fi
    fi

    ensure_user_dir "$udata" || die "$(msg err_write_lock_timeout "$lock_dir")"
    local timeout_sec="${AG_LOCK_TIMEOUT_SEC:-30}"
    if ! [[ $timeout_sec =~ ^[0-9]+([.][0-9]+)?$ ]]; then
        timeout_sec=30
    fi
    local max_ticks
    max_ticks="$(awk -v t="$timeout_sec" 'BEGIN { v = int(t * 10); if (v < 1) v = 1; printf "%d", v }')"
    local ticks=0
    local token
    token="$(generate_lock_token)"

    while true; do
        if mkdir "$lock_dir" 2>/dev/null; then
            local tmp_owner="${lock_dir}/.owner.$$.tmp"
            {
                printf '{\n'
                printf '  "pid": %s,\n' "$$"
                printf '  "token": "%s",\n' "$token"
                printf '  "createdAt": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
                printf '  "entry": "%s"\n' "$entry"
                printf '}\n'
            } > "$tmp_owner" && mv -f "$tmp_owner" "$owner_file"
            fix_user_ownership "$lock_dir"
            IS_LOCK_OWNER=1
            LOCK_OWNER_TOKEN="$token"
            export AGT_LOCK_TOKEN="$token"
            return 0
        fi

        local should_reclaim=0
        local stale_pid="unknown"
        if [ -f "$owner_file" ]; then
            local opid ocreated now_s created_s age_s
            opid="$(read_json_number_field "$owner_file" pid)"
            ocreated="$(read_json_string_field "$owner_file" createdAt)"
            if [ -n "$opid" ]; then
                stale_pid="$opid"
                if ! kill -0 "$opid" 2>/dev/null; then
                    should_reclaim=1
                else
                    now_s="$(date -u '+%s')"
                    created_s="$(iso_to_epoch "$ocreated")"
                    age_s=$((now_s - created_s))
                    if [ "$created_s" -gt 0 ] && [ "$age_s" -gt 600 ] && ! kill -0 "$opid" 2>/dev/null; then
                        should_reclaim=1
                    fi
                fi
            fi
        elif [ -d "$lock_dir" ]; then
            local dir_m now_m
            dir_m="$(path_mtime_epoch "$lock_dir")"
            now_m="$(date -u '+%s')"
            if [ "$dir_m" -gt 0 ] && [ $((now_m - dir_m)) -gt 5 ]; then
                should_reclaim=1
            fi
        fi

        if [ "$should_reclaim" -eq 1 ]; then
            local stale_tmp
            stale_tmp="${lock_dir}.stale.$$.$(date -u '+%s')"
            if mv "$lock_dir" "$stale_tmp" 2>/dev/null; then
                rm -rf "$stale_tmp" 2>/dev/null || true
                printf '%s event=lock.stale.reclaimed pid=%s entry=%s\n' \
                    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$stale_pid" "$entry" \
                    >> "${udata}/custom-theme-runtime.log" 2>/dev/null || true
                continue
            fi
        fi

        if [ "$ticks" -ge "$max_ticks" ]; then
            die "$(msg err_write_lock_timeout "$lock_dir")"
        fi
        sleep 0.1 2>/dev/null || sleep 1
        ticks=$((ticks + 1))
    done
}

release_write_lock() {
    if [ "${IS_LOCK_OWNER:-0}" -ne 1 ] || [ -z "${LOCK_OWNER_TOKEN:-}" ] || [ -z "${LOCK_DIR_PATH:-}" ]; then
        return 0
    fi
    if [ -d "$LOCK_DIR_PATH" ]; then
        local owner_file="${LOCK_DIR_PATH}/owner.json"
        local cur_tok=""
        if [ -f "$owner_file" ]; then
            cur_tok="$(read_json_string_field "$owner_file" token)"
        fi
        if [ -z "$cur_tok" ] || [ "$cur_tok" = "$LOCK_OWNER_TOKEN" ]; then
            rm -rf "$LOCK_DIR_PATH" 2>/dev/null || true
        fi
    fi
    IS_LOCK_OWNER=0
    LOCK_OWNER_TOKEN=""
    unset AGT_LOCK_TOKEN 2>/dev/null || true
}

ensure_write_lock_for_session() {
    if [ "${IS_LOCK_OWNER:-0}" -eq 1 ] && [ -n "${LOCK_OWNER_TOKEN:-}" ]; then
        return 0
    fi
    acquire_write_lock "$1"
}

on_installer_exit() {
    local rc=$?
    set +eu
    if [ -n "${TMP_UPD_DIR:-}" ] && [ -d "$TMP_UPD_DIR" ]; then
        rm -rf "$TMP_UPD_DIR" 2>/dev/null || true
    fi
    if [ "${AUTO_HEAL_RUN:-0}" -eq 1 ]; then
        autoheal_on_exit_record "$rc"
    fi
    release_write_lock
    exit "$rc"
}

#region WritePermissionHelpers
classify_write_error_code() {
    local err_msg="${1:-}"
    case "$err_msg" in
        *EPERM*|*"Operation not permitted"*|*"operation not permitted"*) printf 'EPERM\n' ;;
        *EROFS*|*"Read-only file system"*|*"read-only file system"*) printf 'EROFS\n' ;;
        *EACCES*|*"Permission denied"*|*"permission denied"*) printf 'EACCES\n' ;;
        *) printf 'EACCES\n' ;;
    esac
}

format_write_permission_hint() {
    local code="${1:-EACCES}"
    local target="${2:-${RES_DIR:-}}"
    case "$code" in
        EPERM) msg hint_eperm "$target"; printf '\n' ;;
        EROFS) msg hint_erofs "$target"; printf '\n' ;;
        EACCES) msg hint_eacces "$target"; printf '\n' ;;
        *) msg hint_perm_generic "$target" "$code"; printf '\n' ;;
    esac
}

die_permission() {
    local code="${1:-EACCES}"
    local target="${2:-${RES_DIR:-}}"
    local hint
    hint="$(format_write_permission_hint "$code" "$target")"
    die_code 3 "$hint"
}

WRITE_PROBE_ERR="${WRITE_PROBE_ERR:-}"
probe_dir_write_error() {
    local dir="$1"
    local probe_out=""
    WRITE_PROBE_ERR=""
    if probe_out="$(mktemp "${dir}/.agt-write-probe.XXXXXX" 2>&1)"; then
        rm -f "$probe_out"
        return 0
    fi
    WRITE_PROBE_ERR="$(classify_write_error_code "$probe_out")"
    return 1
}

probe_dir_writable() {
    probe_dir_write_error "$1"
}

ensure_dir_writable_for_update() {
    local target="$1"
    local probe_dir="$target"
    while [ ! -d "$probe_dir" ]; do
        local parent
        parent="$(dirname "$probe_dir")"
        if [ "$parent" = "$probe_dir" ]; then
            break
        fi
        probe_dir="$parent"
    done
    if [ ! -d "$probe_dir" ] || ! probe_dir_write_error "$probe_dir"; then
        die_permission "${WRITE_PROBE_ERR:-EACCES}" "$target"
    fi
}
#endregion WritePermissionHelpers
