#!/usr/bin/env bash
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ] && [ "${1:-}" = "--help" ]; then
    echo "Usage: source lib/i18n.sh (Localized logging, message rendering, and CLI usage helpers)"
    exit 0
fi

if [ -t 1 ]; then
    C_RED='\033[0;31m'
    C_GREEN='\033[0;32m'
    C_YELLOW='\033[0;33m'
    C_CYAN='\033[0;36m'
    C_GRAY='\033[0;90m'
    C_RESET='\033[0m'
else
    C_RED=''
    C_GREEN=''
    C_YELLOW=''
    C_CYAN=''
    C_GRAY=''
    C_RESET=''
fi

info() { printf '%b[*] %s%b\n' "$C_CYAN" "$*" "$C_RESET"; }
ok()   { printf '%b[OK] %s%b\n' "$C_GREEN" "$*" "$C_RESET"; }
warn() { printf '%b[!] %s%b\n' "$C_YELLOW" "$*" "$C_RESET"; }
die()  { printf '%b[X] %s%b\n' "$C_RED" "$*" "$C_RESET" >&2; exit 1; }
die_code() { local rc="$1"; shift; printf '%b[X] %s%b\n' "$C_RED" "$*" "$C_RESET" >&2; exit "$rc"; }
note_gray() { printf '%b%s%b\n' "$C_GRAY" "$*" "$C_RESET"; }
note_gray_indent() { printf '%b    %s%b\n' "$C_GRAY" "$*" "$C_RESET"; }
note_cyan() { printf '%b%s%b\n' "$C_CYAN" "$*" "$C_RESET"; }
note_yellow() { printf '%b%s%b\n' "$C_YELLOW" "$*" "$C_RESET"; }

resolve_installer_lang() {
    local raw="${AGT_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}"
    raw="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
    case "$raw" in
        zh|zh_*|zh-*) printf 'zh\n' ;;
        *) printf 'en\n' ;;
    esac
}

INSTALLER_LANG="$(resolve_installer_lang)"

msg_replace_token() {
    local text="$1"
    local token="$2"
    local value="$3"
    local out=""
    while [ "$text" != "${text#*"$token"}" ]; do
        out="${out}${text%%"$token"*}${value}"
        text="${text#*"$token"}"
    done
    printf '%s%s' "$out" "$text"
}

msg() {
    local key="$1"
    shift
    local fmt=""
    if [ "${INSTALLER_LANG:-en}" = "zh" ]; then
        fmt="$(msg_template_zh "$key" || true)"
    else
        fmt="$(msg_template_en "$key" || true)"
    fi
    if [ -z "$fmt" ]; then
        fmt="$key"
    fi
    local idx=0
    local arg=""
    for arg in "$@"; do
        fmt="$(msg_replace_token "$fmt" "{${idx}}" "$arg")"
        idx=$((idx + 1))
    done
    printf '%s' "$fmt"
}

usage() {
    printf '%s\n\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' \
        "$(msg usage_header "$(basename "$0")")" \
        "$(msg usage_options_title)" \
        "$(msg usage_opt_install)" \
        "$(msg usage_opt_uninstall)" \
        "$(msg usage_opt_check_update "${REPO:-Django9944/antigravity-theme}")" \
        "$(msg usage_opt_update)" \
        "$(msg usage_opt_doctor)" \
        "$(msg usage_opt_enable_ah)" \
        "$(msg usage_opt_disable_ah)" \
        "$(msg usage_opt_rebuild_helper)" \
        "$(msg usage_opt_auto_heal)" \
        "$(msg usage_opt_app_path)" \
        "$(msg usage_opt_payload_policy)" \
        "$(msg usage_opt_non_interactive)" \
        "$(msg usage_opt_help)"
}
