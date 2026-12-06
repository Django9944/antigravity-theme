#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/paths.sh (Path resolution, manifest reading, and ownership helpers)"
    exit 0
fi

read_manifest_field() {
    local key="$1"
    local fallback="$2"
    local mpath="${MANIFEST_PATH:-}"
    if [ -n "$mpath" ] && [ -f "$mpath" ]; then
        local val
        val="$(grep -m1 "\"${key}\"[[:space:]]*:" "$mpath" | sed -E "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"([^\"]+)\".*/\1/" || true)"
        if [ -n "$val" ]; then
            echo "$val"
            return 0
        fi
    fi
    echo "$fallback"
}

resolve_payload_file() {
    local fname="$1"
    local sdir="${SCRIPT_DIR:-}"
    local pdir="${PAYLOAD_DIR:-dist/runtime}"
    local candidates=(
        "${sdir}/${pdir}/${fname}"
        "${sdir}/dist/runtime/${fname}"
        "${sdir}/${fname}"
    )
    local p
    for p in "${candidates[@]}"; do
        if [ -f "$p" ]; then
            echo "$p"
            return 0
        fi
    done
    return 1
}

resolve_user_home() {
    if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
        local shome
        shome="$(dscl . -read "/Users/${SUDO_USER}" NFSHomeDirectory 2>/dev/null | awk '{print $2}' || true)"
        if [ -n "$shome" ] && [ -d "$shome" ]; then
            echo "$shome"
            return
        fi
    fi
    echo "${HOME}"
}

fix_user_ownership() {
    local target="$1"
    if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ] && [ -e "$target" ]; then
        chown -R "${SUDO_USER}" "$target" 2>/dev/null || true
    fi
}

first_missing_ancestor() {
    local p="$1" missing=""
    while [ -n "$p" ] && [ ! -e "$p" ] && [ ! -L "$p" ]; do
        missing="$p"
        p="$(dirname "$p")"
    done
    printf '%s\n' "$missing"
}

ensure_user_dir() {
    local created
    created="$(first_missing_ancestor "$1")"
    mkdir -p "$1" || return 1
    if [ -n "$created" ]; then
        fix_user_ownership "$created"
    fi
}

version_token_or_unknown() {
    local token_re='^[0-9A-Za-z.+-]+$'
    if [[ $1 =~ $token_re ]]; then
        printf '%s\n' "$1"
    else
        printf 'unknown\n'
    fi
}

read_host_version() {
    local app="${APP_PATH:-}"
    local plist="${app}/Contents/Info.plist"
    local ver=""
    if [ -n "$app" ] && [ -f "$plist" ] && command -v plutil >/dev/null 2>&1; then
        ver="$(plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null || true)"
    fi
    version_token_or_unknown "$ver"
}

is_sandbox_app_path() {
    case "${APP_PATH:-}" in
        /tmp/*|/private/tmp/*|/var/folders/*|/private/var/folders/*) return 0 ;;
    esac
    return 1
}

same_dir() {
    local a b
    a="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
    b="$(cd "$2" 2>/dev/null && pwd -P)" || return 1
    [ "$a" = "$b" ]
}

normalize_app_path() {
    local input="$1"
    input="${input%/}"
    if [ -f "$input" ] && [ "$(basename "$input")" = "app.asar" ]; then
        (cd "$(dirname "$input")/../.." && pwd)
        return 0
    elif [ -d "$input" ] && [ -f "$input/app.asar" ]; then
        (cd "$input/../.." && pwd)
        return 0
    elif [ -d "$input" ] && [ -f "$input/Contents/Resources/app.asar" ]; then
        (cd "$input" && pwd)
        return 0
    fi
    return 1
}

find_antigravity_app() {
    if [ -n "${CUSTOM_APP_PATH:-}" ]; then
        if normalize_app_path "$CUSTOM_APP_PATH"; then
            return 0
        fi
        die "$(msg err_custom_path_missing "$CUSTOM_APP_PATH")"
    fi

    local candidates=(
        "/Applications/Antigravity.app"
        "${USER_HOME:-$HOME}/Applications/Antigravity.app"
    )
    local c
    for c in "${candidates[@]}"; do
        if [ -f "$c/Contents/Resources/app.asar" ]; then
            echo "$c"
            return 0
        fi
    done

    if command -v mdfind >/dev/null 2>&1; then
        local spot
        spot="$(mdfind "kMDItemCFBundleIdentifier == 'com.google.antigravity'" 2>/dev/null | head -n 1 || true)"
        if [ -n "$spot" ] && [ -f "$spot/Contents/Resources/app.asar" ]; then
            echo "$spot"
            return 0
        fi
    fi

    if [ "${NON_INTERACTIVE:-0}" -eq 0 ]; then
        warn "$(msg warn_app_not_found_default)"
        read -r -p "$(msg prompt_drag_app)" USER_INPUT_PATH || USER_INPUT_PATH=""
        USER_INPUT_PATH="${USER_INPUT_PATH//\\ / }"
        USER_INPUT_PATH="${USER_INPUT_PATH#\'}"
        USER_INPUT_PATH="${USER_INPUT_PATH%\'}"
        USER_INPUT_PATH="${USER_INPUT_PATH#\"}"
        USER_INPUT_PATH="${USER_INPUT_PATH%\"}"
        if [ -n "$USER_INPUT_PATH" ] && normalize_app_path "$USER_INPUT_PATH"; then
            return 0
        fi
    fi

    return 1
}
