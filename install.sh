#!/usr/bin/env bash
# =====================================================================
#  Antigravity Theme - macOS One-Click Installer & Manager
#  Copyright (c) 2026 Django9944, licensed under the MIT License.
# =====================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALLER_SELF="${BASH_SOURCE[0]}"

# Pre-flight submodule check (must execute before select_asar_runtime)
verify_submodules_present() {
    if [ ! -f "${SCRIPT_DIR}/lib/engine-files.sh" ]; then
        printf '[X] MISSING_SUBMODULE: %s\n' "lib/engine-files.sh" >&2
        exit 1
    fi
    source "${SCRIPT_DIR}/lib/engine-files.sh"
    local req_rel
    while IFS= read -r req_rel; do
        [ -n "$req_rel" ] || continue
        if [ ! -f "${SCRIPT_DIR}/${req_rel}" ]; then
            printf '[X] MISSING_SUBMODULE: %s\n' "$req_rel" >&2
            exit 1
        fi
    done < <(engine_files_list)
}

verify_submodules_present

source "${SCRIPT_DIR}/i18n/en.sh"
source "${SCRIPT_DIR}/i18n/zh.sh"
source "${SCRIPT_DIR}/lib/i18n.sh"
source "${SCRIPT_DIR}/lib/paths.sh"
source "${SCRIPT_DIR}/lib/manifest.sh"
source "${SCRIPT_DIR}/lib/lock.sh"
source "${SCRIPT_DIR}/lib/runtime.sh"
source "${SCRIPT_DIR}/lib/backup.sh"
source "${SCRIPT_DIR}/lib/engine.sh"
source "${SCRIPT_DIR}/lib/launch-agent.sh"
source "${SCRIPT_DIR}/lib/autoheal-helper.sh"
source "${SCRIPT_DIR}/lib/autoheal.sh"
source "${SCRIPT_DIR}/lib/maintenance-ops.sh"
source "${SCRIPT_DIR}/lib/install-ops.sh"

MANIFEST_PATH="${SCRIPT_DIR}/manifest.json"
PATCHER_SCRIPT="${SCRIPT_DIR}/core/asar-patcher.js"
PY_PATCHER_SCRIPT="${SCRIPT_DIR}/core/asar_patcher.py"
UPDATER_SCRIPT="${SCRIPT_DIR}/core/updater.js"
LAUNCH_AGENT_HELPER_LABEL="com.django9944.antigravity-theme.autoheal-helper"
LAUNCH_AGENT_LABEL="com.django9944.antigravity-theme.autoheal"
LEGACY_LAUNCH_AGENT_LABEL="com.django9944.antigravity-custom-themes.autoheal"

CURRENT_VERSION="$(read_manifest_field "version" "v0.2.0")"
REPO="$(read_manifest_field "repo" "Django9944/antigravity-theme")"
HOOK_VERSION="$(read_manifest_field "hookVersion" "v4")"
EXPECTED_PATCH_STATE="PATCHED_$(printf '%s' "$HOOK_VERSION" | tr '[:lower:]' '[:upper:]')"
PAYLOAD_DIR="$(read_manifest_field "payloadDir" "dist/runtime")"
RELEASES_URL="https://github.com/${REPO}/releases/latest"

MODE="install"
CUSTOM_APP_PATH=""
NON_INTERACTIVE=0
PAYLOAD_POLICY_ARG=""
IS_LOCK_OWNER=0
LOCK_DIR_PATH=""
LOCK_OWNER_TOKEN=""
TMP_UPD_DIR=""
NODE_BIN=""
NODE_ENV_ARGS=()

ORIG_ARGS=("$@")
while [ $# -gt 0 ]; do
    case "$1" in
        --install)
            MODE="install"
            shift
            ;;
        --uninstall|-u|-Uninstall)
            MODE="uninstall"
            shift
            ;;
        --check-update|-CheckUpdate)
            MODE="check-update"
            shift
            ;;
        --update|-Update)
            MODE="update"
            shift
            ;;
        --doctor|-Doctor)
            MODE="doctor"
            shift
            ;;
        --enable-auto-heal|-EnableAutoHeal)
            MODE="enable-auto-heal"
            shift
            ;;
        --disable-auto-heal|-DisableAutoHeal)
            MODE="disable-auto-heal"
            shift
            ;;
        --rebuild-auto-heal-helper)
            MODE="rebuild-auto-heal-helper"
            shift
            ;;
        --auto-heal|-AutoHeal)
            MODE="auto-heal"
            NON_INTERACTIVE=1
            shift
            ;;
        --app-path)
            [ $# -ge 2 ] || die "$(msg err_app_path_missing)"
            CUSTOM_APP_PATH="$2"
            shift 2
            ;;
        --app-path=*)
            CUSTOM_APP_PATH="${1#*=}"
            shift
            ;;
        --payload-policy|-PayloadPolicy)
            [ $# -ge 2 ] || die "$(msg err_payload_policy_missing)"
            PAYLOAD_POLICY_ARG="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
            case "$PAYLOAD_POLICY_ARG" in
                record|block) ;;
                *) die "$(msg err_invalid_payload_policy "$2")" ;;
            esac
            shift 2
            ;;
        --payload-policy=*)
            PAYLOAD_POLICY_ARG="$(printf '%s' "${1#*=}" | tr '[:upper:]' '[:lower:]')"
            case "$PAYLOAD_POLICY_ARG" in
                record|block) ;;
                *) die "$(msg err_invalid_payload_policy "${1#*=}")" ;;
            esac
            shift
            ;;
        --strict-payload|-StrictPayload)
            PAYLOAD_POLICY_ARG="block"
            shift
            ;;
        --non-interactive|-y)
            NON_INTERACTIVE=1
            shift
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            die "$(msg err_unknown_arg "$1")"
            ;;
    esac
done

AUTO_HEAL_RUN=0
if [ "$MODE" = "auto-heal" ]; then
    AUTO_HEAL_RUN=1
fi

USER_HOME="$(resolve_user_home)"
USER_DATA_DIR="${AG_USER_DATA_DIR:-${USER_HOME}/Library/Application Support/Antigravity}"
BACKUP_DIR="${AG_BACKUP_DIR:-${USER_DATA_DIR}/custom-theme-backup}"
BACKUP_PATH="${BACKUP_DIR}/app.asar.stock"
BACKUP_META_PATH="${BACKUP_PATH}.json"
ENGINE_DIR="${AG_ENGINE_DIR:-${USER_HOME}/Library/Application Support/antigravity-theme/engine}"
while [ "${#ENGINE_DIR}" -gt 1 ] && [ "${ENGINE_DIR%/}" != "$ENGINE_DIR" ]; do
    ENGINE_DIR="${ENGINE_DIR%/}"
done
ENGINE_SCRIPT="${ENGINE_DIR}/install.sh"
ENGINE_MARKER=".antigravity-theme-engine"
LAUNCH_AGENTS_DIR="${AG_LAUNCH_AGENTS_DIR:-${USER_HOME}/Library/LaunchAgents}"
LAUNCH_AGENT_HELPER_PLIST="${LAUNCH_AGENTS_DIR}/${LAUNCH_AGENT_HELPER_LABEL}.plist"
LAUNCH_AGENT_PLIST="${LAUNCH_AGENTS_DIR}/${LAUNCH_AGENT_LABEL}.plist"
LEGACY_LAUNCH_AGENT_PLIST="${LAUNCH_AGENTS_DIR}/${LEGACY_LAUNCH_AGENT_LABEL}.plist"
USER_THEME_DIR="${USER_DATA_DIR}/custom-theme"
AUTOHEAL_LOG="${USER_DATA_DIR}/custom-theme-autoheal.log"
AUTOHEAL_STATE="${USER_DATA_DIR}/custom-theme-autoheal.state"
APP_PATH=""
ASAR_PATH=""
APP_THEME_DIR=""

trap on_installer_exit EXIT

if [ "$MODE" = "check-update" ]; then
    cmd_check_update
fi

if [ "$MODE" = "auto-heal" ] && [ -z "$CUSTOM_APP_PATH" ]; then
    CUSTOM_APP_PATH="$(read_prefs_autoheal_field "appPath")"
fi

APP_PATH="$(find_antigravity_app)" || die "$(msg err_app_not_found)"
RES_DIR="${APP_PATH}/Contents/Resources"
ASAR_PATH="${RES_DIR}/app.asar"
APP_THEME_DIR="${RES_DIR}/custom-theme"

ok "$(msg ok_client_located "$APP_PATH")"

if [ ! -f "$MANIFEST_PATH" ]; then
    die "$(msg err_missing_manifest)"
fi
if [ "$MODE" = "install" ]; then
    for f in current.css current.js; do
        if ! resolve_payload_file "$f" >/dev/null; then
            die "$(msg err_missing_payload "$f")"
        fi
    done
fi

case "$MODE" in
    disable-auto-heal|enable-auto-heal|rebuild-auto-heal-helper) ;;
    *) select_asar_runtime ;;
esac

case "$MODE" in
    disable-auto-heal) cmd_disable_auto_heal ;;
    doctor) cmd_doctor ;;
    enable-auto-heal) cmd_enable_auto_heal ;;
    rebuild-auto-heal-helper) cmd_rebuild_auto_heal_helper ;;
    auto-heal) cmd_auto_heal ;;
    update) cmd_update ;;
    uninstall) cmd_uninstall ;;
    install) cmd_install ;;
esac
