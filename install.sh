#!/usr/bin/env bash
# =====================================================================
#  Antigravity Theme - macOS One-Click Installer & Manager
#  Copyright (c) 2026 Django9944, licensed under the MIT License.
#  功能:
#    1) 自动定位 Antigravity.app (/Applications, ~/Applications, Spotlight)
#    2) 原厂备份与逆向剥离自愈 (~/Library/Application Support/Antigravity/custom-theme-backup/app.asar.stock)
#    3) 调用跨平台共享引擎 core/asar-patcher.js (复用内置 ELECTRON_RUN_AS_NODE=1，Python 3 读取 manifest.json 兜底)
#    4) 保持 Contents/Info.plist 与 _CodeSignature 原始签名不动，不破坏 macOS TCC 权限
#    5) 双目录分发主题文件 (Contents/Resources/custom-theme 与 ~/Library/Application Support/Antigravity/custom-theme)
#
#  用法:
#    ./install.sh [--install] [--uninstall] [--check-update] [--update] [--doctor] [--enable-auto-heal] [--disable-auto-heal] [--app-path <path>] [--non-interactive|-y]
# =====================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MANIFEST_PATH="${SCRIPT_DIR}/manifest.json"
PATCHER_SCRIPT="${SCRIPT_DIR}/core/asar-patcher.js"
UPDATER_SCRIPT="${SCRIPT_DIR}/core/updater.js"
LAUNCH_AGENT_LABEL="com.django9944.antigravity-theme.autoheal"
LEGACY_LAUNCH_AGENT_LABEL="com.django9944.antigravity-custom-themes.autoheal"

read_manifest_field() {
    local key="$1"
    local fallback="$2"
    if [ -f "$MANIFEST_PATH" ]; then
        local val
        val="$(grep -m1 "\"${key}\"[[:space:]]*:" "$MANIFEST_PATH" | sed -E "s/.*\"${key}\"[[:space:]]*:[[:space:]]*\"([^\"]+)\".*/\1/" || true)"
        if [ -n "$val" ]; then
            echo "$val"
            return 0
        fi
    fi
    echo "$fallback"
}

CURRENT_VERSION="$(read_manifest_field "version" "v0.2.0")"
REPO="$(read_manifest_field "repo" "Django9944/antigravity-theme")"
HOOK_VERSION="$(read_manifest_field "hookVersion" "v2")"
EXPECTED_PATCH_STATE="PATCHED_$(printf '%s' "$HOOK_VERSION" | tr '[:lower:]' '[:upper:]')"
PAYLOAD_DIR="$(read_manifest_field "payloadDir" "dist/runtime")"
RELEASES_URL="https://github.com/${REPO}/releases/latest"
PAYLOADS=("current.css" "current.js")

MODE="install"
CUSTOM_APP_PATH=""
NON_INTERACTIVE=0

# ---------- 颜色与输出辅助 ----------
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

info() { printf "${C_CYAN}[*] %s${C_RESET}\n" "$*"; }
ok()   { printf "${C_GREEN}[OK] %s${C_RESET}\n" "$*"; }
warn() { printf "${C_YELLOW}[!] %s${C_RESET}\n" "$*"; }
die()  { printf "${C_RED}[X] %s${C_RESET}\n" "$*" >&2; exit 1; }

resolve_payload_file() {
    local fname="$1"
    local candidates=(
        "${SCRIPT_DIR}/${PAYLOAD_DIR}/${fname}"
        "${SCRIPT_DIR}/dist/runtime/${fname}"
        "${SCRIPT_DIR}/${fname}"
    )
    for p in "${candidates[@]}"; do
        if [ -f "$p" ]; then
            echo "$p"
            return 0
        fi
    done
    return 1
}

usage() {
    cat <<EOF
用法: $(basename "$0") [选项]

选项:
  --install              安装或修复 Antigravity 主题补丁 (默认)
  --uninstall, -u        卸载主题补丁并还原原厂 app.asar
  --check-update         检查 GitHub 最新发行版 (${REPO})，支持一键在线更新
  --update               自动下载校验最新 Release 并智能热更新/重注入
  --doctor               只读诊断当前 Antigravity 的 app.asar 兼容性与注入状态
  --enable-auto-heal     启用 macOS LaunchAgent 监听 app.asar，宿主升级后自动恢复主题
  --disable-auto-heal    停用并移除宿主升级自动恢复监听
  --auto-heal            静默执行一次宿主升级检测与自愈重注入 (供 LaunchAgent 调用)
  --app-path <path>      指定 Antigravity.app 路径 (默认自动探测)
  --non-interactive, -y  非交互静默模式 (跳过确认、不关闭或重启正在运行的客户端)
  --help, -h             显示帮助信息
EOF
}

# ---------- 参数解析 ----------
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
        --auto-heal|-AutoHeal)
            MODE="auto-heal"
            NON_INTERACTIVE=1
            shift
            ;;
        --app-path)
            [ $# -ge 2 ] || die "--app-path 需要指定路径参数"
            CUSTOM_APP_PATH="$2"
            shift 2
            ;;
        --app-path=*)
            CUSTOM_APP_PATH="${1#*=}"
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
            die "未知参数: $1 (使用 --help 查看用法)"
            ;;
    esac
done

# MODE is rewritten to "install" once auto-heal decides to heal, so remember the original intent.
AUTO_HEAL_RUN=0
if [ "$MODE" = "auto-heal" ]; then
    AUTO_HEAL_RUN=1
fi

# ---------- 解析真实用户 HOME 目录 (兼容 sudo 提权场景) ----------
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

USER_HOME="$(resolve_user_home)"
USER_DATA_DIR="${AG_USER_DATA_DIR:-${USER_HOME}/Library/Application Support/Antigravity}"
BACKUP_DIR="${AG_BACKUP_DIR:-${USER_DATA_DIR}/custom-theme-backup}"
BACKUP_PATH="${BACKUP_DIR}/app.asar.stock"
BACKUP_META_PATH="${BACKUP_PATH}.json"
# Auto-heal only ever runs this stable copy: launchd-spawned bash cannot read Documents/Downloads/Desktop (TCC),
# and an extracted folder can be moved, deleted or hold an older release.
ENGINE_DIR="${AG_ENGINE_DIR:-${USER_HOME}/Library/Application Support/antigravity-theme/engine}"
while [ "${#ENGINE_DIR}" -gt 1 ] && [ "${ENGINE_DIR%/}" != "$ENGINE_DIR" ]; do
    ENGINE_DIR="${ENGINE_DIR%/}"
done
ENGINE_SCRIPT="${ENGINE_DIR}/install.sh"
# Only directories carrying this marker (or empty ones) are ever replaced or deleted, so a mistaken
# AG_ENGINE_DIR can never take a repository or a home directory with it.
ENGINE_MARKER=".antigravity-theme-engine"
ENGINE_FILES=("install.sh" "manifest.json" "core/asar-patcher.js" "core/updater.js" "core/package.json")
LAUNCH_AGENTS_DIR="${AG_LAUNCH_AGENTS_DIR:-${USER_HOME}/Library/LaunchAgents}"
LAUNCH_AGENT_PLIST="${LAUNCH_AGENTS_DIR}/${LAUNCH_AGENT_LABEL}.plist"
LEGACY_LAUNCH_AGENT_PLIST="${LAUNCH_AGENTS_DIR}/${LEGACY_LAUNCH_AGENT_LABEL}.plist"
LAUNCHCTL="${AG_LAUNCHCTL_BIN:-launchctl}"
AUTOHEAL_LOG="${USER_DATA_DIR}/custom-theme-autoheal.log"
AUTOHEAL_STATE="${USER_DATA_DIR}/custom-theme-autoheal.state"
AUTOHEAL_RESULT=""
APP_PATH=""
ASAR_PATH=""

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

# mkdir -p that hands every directory it creates back to the invoking user under sudo.
ensure_user_dir() {
    local created
    created="$(first_missing_ancestor "$1")"
    mkdir -p "$1" || return 1
    if [ -n "$created" ]; then
        fix_user_ownership "$created"
    fi
}

# 只接受由 [0-9A-Za-z.+-] 组成的版本号，其他值记为 unknown（写入 JSON 时无需转义）
version_token_or_unknown() {
    local token_re='^[0-9A-Za-z.+-]+$'
    if [[ $1 =~ $token_re ]]; then
        printf '%s\n' "$1"
    else
        printf 'unknown\n'
    fi
}

read_host_version() {
    local plist="${APP_PATH}/Contents/Info.plist"
    local ver=""
    if [ -n "$APP_PATH" ] && [ -f "$plist" ] && command -v plutil >/dev/null 2>&1; then
        # raw + -o - 只输出到 stdout，绝不回写 Info.plist
        ver="$(plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null || true)"
    fi
    version_token_or_unknown "$ver"
}

# Sandbox apps (/tmp, /var/folders) never touch the real engine dir or LaunchAgents unless a test redirects
# them with AG_ENGINE_DIR / AG_LAUNCH_AGENTS_DIR.
is_sandbox_app_path() {
    case "$APP_PATH" in
        /tmp/*|/private/tmp/*|/var/folders/*|/private/var/folders/*) return 0 ;;
    esac
    return 1
}

engine_ops_allowed() {
    [ -n "${AG_ENGINE_DIR:-}" ] || ! is_sandbox_app_path
}

agent_ops_allowed() {
    [ -n "${AG_LAUNCH_AGENTS_DIR:-}" ] || ! is_sandbox_app_path
}

# ---------- Auto-heal engine dir (sibling temp dir -> verify -> swap) ----------
same_dir() {
    local a b
    a="$(cd "$1" 2>/dev/null && pwd -P)" || return 1
    b="$(cd "$2" 2>/dev/null && pwd -P)" || return 1
    [ "$a" = "$b" ]
}

engine_dir_is_ours() {
    if [ ! -d "$ENGINE_DIR" ] || [ -L "$ENGINE_DIR" ]; then
        return 1
    fi
    [ -f "${ENGINE_DIR}/${ENGINE_MARKER}" ] || [ -z "$(ls -A "$ENGINE_DIR" 2>/dev/null)" ]
}

copy_engine_files() {
    local dest="$1" rel f src
    mkdir -p "${dest}/core" "${dest}/dist/runtime" || return 1
    for rel in "${ENGINE_FILES[@]}"; do
        cp -f "${SCRIPT_DIR}/${rel}" "${dest}/${rel}" || return 1
    done
    for f in "${PAYLOADS[@]}"; do
        src="$(resolve_payload_file "$f")" || return 1
        cp -f "$src" "${dest}/dist/runtime/${f}" || return 1
    done
    chmod 755 "${dest}/install.sh" || return 1
    printf '%s\n' "$CURRENT_VERSION" > "${dest}/${ENGINE_MARKER}" || return 1
    for rel in "${ENGINE_FILES[@]}"; do
        [ -f "${dest}/${rel}" ] || return 1
    done
    for f in "${PAYLOADS[@]}"; do
        [ -f "${dest}/dist/runtime/${f}" ] || return 1
    done
    "${BASH:-bash}" -n "${dest}/install.sh"
}

sync_engine_dir() {
    if same_dir "$SCRIPT_DIR" "$ENGINE_DIR"; then
        return 0
    fi
    if { [ -e "$ENGINE_DIR" ] || [ -L "$ENGINE_DIR" ]; } && ! engine_dir_is_ours; then
        warn "引擎目录已存在且不是本主题创建的，已跳过同步：${ENGINE_DIR}"
        return 1
    fi
    local parent leaf tmp old=""
    parent="$(dirname "$ENGINE_DIR")"
    leaf="$(basename "$ENGINE_DIR")"
    if ! ensure_user_dir "$parent" || ! tmp="$(mktemp -d "${parent}/.${leaf}.tmp.XXXXXX")"; then
        warn "无法在 ${parent} 中创建临时目录，已跳过引擎目录同步。"
        return 1
    fi
    if ! copy_engine_files "$tmp"; then
        rm -rf "$tmp"
        warn "引擎目录副本校验失败（文件缺失或 install.sh 语法错误），已保留原有引擎目录。"
        return 1
    fi
    if [ -e "$ENGINE_DIR" ]; then
        old="${parent}/.${leaf}.old.$$"
        rm -rf "$old"
        if ! mv "$ENGINE_DIR" "$old"; then
            rm -rf "$tmp"
            warn "无法替换引擎目录 ${ENGINE_DIR}，已保留原有内容。"
            return 1
        fi
    fi
    if ! mv "$tmp" "$ENGINE_DIR"; then
        if [ -n "$old" ]; then
            mv "$old" "$ENGINE_DIR" || true
        fi
        rm -rf "$tmp"
        warn "无法替换引擎目录 ${ENGINE_DIR}，已恢复原有内容。"
        return 1
    fi
    if [ -n "$old" ]; then
        rm -rf "$old"
    fi
    fix_user_ownership "$ENGINE_DIR"
    ok "已同步自动恢复引擎目录 -> ${ENGINE_DIR}"
}

remove_engine_dir() {
    if [ ! -e "$ENGINE_DIR" ] && [ ! -L "$ENGINE_DIR" ]; then
        return 1
    fi
    if ! engine_dir_is_ours; then
        warn "引擎目录不是本主题创建的，已跳过删除：${ENGINE_DIR}"
        return 1
    fi
    rm -rf "$ENGINE_DIR"
    if [ -z "${AG_ENGINE_DIR:-}" ]; then
        rmdir "$(dirname "$ENGINE_DIR")" 2>/dev/null || true
    fi
}

# ---------- Auto-heal LaunchAgent (XML-escaped plist, bootstrapped into gui/<uid>) ----------
# Under sudo the agent still belongs to the invoking user's gui domain, never root's.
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

# ProgramArguments[<index>] of a plist: plutil when available, otherwise sed over the
# one-<string>-per-line XML that this script (and earlier releases) write.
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

agent_targets_engine() {
    local target
    target="$(plist_program_argument "$LAUNCH_AGENT_PLIST" 1)" || return 1
    [ "$target" = "$ENGINE_SCRIPT" ]
}

render_launch_agent_plist() {
    local label script app asar log
    label="$(xml_escape "$LAUNCH_AGENT_LABEL")"
    script="$(xml_escape "$ENGINE_SCRIPT")"
    app="$(xml_escape "$APP_PATH")"
    asar="$(xml_escape "$ASAR_PATH")"
    log="$(xml_escape "$AUTOHEAL_LOG")"
    cat <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>/bin/bash</string>
        <string>${script}</string>
        <string>--auto-heal</string>
        <string>--app-path</string>
        <string>${app}</string>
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

# Temp file -> plutil -lint (skipped where plutil is missing, e.g. Linux CI) -> mv into place.
write_launch_agent_plist() {
    local tmp
    if ! ensure_user_dir "$LAUNCH_AGENTS_DIR" || ! ensure_user_dir "$USER_DATA_DIR"; then
        return 1
    fi
    tmp="$(mktemp "${LAUNCH_AGENTS_DIR}/.${LAUNCH_AGENT_LABEL}.plist.XXXXXX")" || return 1
    if ! render_launch_agent_plist > "$tmp"; then
        rm -f "$tmp"
        return 1
    fi
    if command -v plutil >/dev/null 2>&1 && ! plutil -lint "$tmp" >/dev/null 2>&1; then
        rm -f "$tmp"
        warn "生成的 LaunchAgent plist 未通过 plutil -lint 校验，已保留原有配置。"
        return 1
    fi
    if ! chmod 644 "$tmp" || ! mv -f "$tmp" "$LAUNCH_AGENT_PLIST"; then
        rm -f "$tmp"
        return 1
    fi
    fix_user_ownership "$LAUNCH_AGENT_PLIST"
}

load_launch_agent() {
    local uid out="" attempt
    uid="$(launchd_uid)"
    "$LAUNCHCTL" bootout "gui/${uid}/${LAUNCH_AGENT_LABEL}" >/dev/null 2>&1 || true
    "$LAUNCHCTL" enable "gui/${uid}/${LAUNCH_AGENT_LABEL}" >/dev/null 2>&1 || true
    # The service can still be shutting down right after bootout, so retry bootstrap briefly.
    for attempt in 1 2 3; do
        if out="$("$LAUNCHCTL" bootstrap "gui/${uid}" "$LAUNCH_AGENT_PLIST" 2>&1)"; then
            return 0
        fi
        if [ "$attempt" -lt 3 ]; then
            sleep 1
        fi
    done
    warn "launchctl bootstrap gui/${uid} 失败（${out:-无输出}），LaunchAgent 将在下次登录时生效。"
    return 1
}

unload_launch_agent() {
    "$LAUNCHCTL" bootout "gui/$(launchd_uid)/$1" >/dev/null 2>&1 || true
}

install_launch_agent() {
    write_launch_agent_plist || return 1
    load_launch_agent || true
}

cleanup_legacy_launch_agent() {
    if [ -f "$LEGACY_LAUNCH_AGENT_PLIST" ]; then
        unload_launch_agent "$LEGACY_LAUNCH_AGENT_LABEL"
        rm -f "$LEGACY_LAUNCH_AGENT_PLIST"
        return 0
    fi
    return 1
}

# Boots out and deletes both labels; returns 0 when a plist was removed.
remove_launch_agents() {
    local removed=1
    unload_launch_agent "$LAUNCH_AGENT_LABEL"
    if [ -f "$LAUNCH_AGENT_PLIST" ]; then
        rm -f "$LAUNCH_AGENT_PLIST"
        ok "已停用并移除宿主升级自动恢复监听 (${LAUNCH_AGENT_PLIST})"
        removed=0
    fi
    if cleanup_legacy_launch_agent; then
        ok "已同时清理旧版 LaunchAgent (${LEGACY_LAUNCH_AGENT_LABEL})"
        removed=0
    fi
    return "$removed"
}

# Repoints agents (including the legacy label) that do not run the engine copy; never creates one nobody enabled.
migrate_launch_agents() {
    if [ ! -f "$LAUNCH_AGENT_PLIST" ] && [ ! -f "$LEGACY_LAUNCH_AGENT_PLIST" ]; then
        return 0
    fi
    if [ ! -f "$LEGACY_LAUNCH_AGENT_PLIST" ] && agent_targets_engine; then
        return 0
    fi
    if install_launch_agent; then
        cleanup_legacy_launch_agent || true
        ok "自动恢复 LaunchAgent 已改为运行引擎目录中的脚本 (${ENGINE_SCRIPT})"
    else
        warn "改写自动恢复 LaunchAgent 失败，请运行 ./install.sh --enable-auto-heal 重试。"
    fi
}

refresh_engine_and_agents() {
    engine_ops_allowed || return 0
    sync_engine_dir || return 0
    if agent_ops_allowed; then
        migrate_launch_agents
    fi
}

# ---------- Auto-heal result log: exactly one line per run, including die and unexpected exits ----------
autoheal_timestamp() {
    local raw
    raw="$(date '+%Y-%m-%dT%H:%M:%S%z')"
    printf '%s:%s\n' "${raw%??}" "${raw#"${raw%??}"}"
}

rotate_autoheal_log() {
    if [ -f "$AUTOHEAL_LOG" ]; then
        local sz
        sz="$(wc -c < "$AUTOHEAL_LOG" 2>/dev/null | tr -d ' ' || echo 0)"
        if [ "${sz:-0}" -gt 262144 ]; then
            local tmp_log="${AUTOHEAL_LOG}.tmp"
            tail -n 200 "$AUTOHEAL_LOG" > "$tmp_log" 2>/dev/null && mv -f "$tmp_log" "$AUTOHEAL_LOG" || rm -f "$tmp_log"
        fi
    fi
}

# Notify once per distinct "<RESULT> host=<version>" pair; the last notified pair lives in custom-theme-autoheal.state.
notify_autoheal_failure() {
    local result="$1" host="$2" pair msg
    pair="${result} host=${host}"
    if [ -f "$AUTOHEAL_STATE" ] && [ "$(cat "$AUTOHEAL_STATE" 2>/dev/null)" = "$pair" ]; then
        return 0
    fi
    case "$result" in
        ANCHOR_MISSING) msg="Antigravity ${host} 的注入锚点已变化，已跳过自动恢复。请运行 检查更新.command 或 install.sh --update 更新主题包" ;;
        PERMISSION_DENIED) msg="自动恢复无法写入 Antigravity.app（「App 管理」权限或只读卷），请双击 install.command 重新安装主题" ;;
        *) msg="自动恢复主题失败，请运行 install.sh --doctor 查看诊断信息" ;;
    esac
    if [ "${AG_NO_NOTIFY:-}" != "1" ] && command -v osascript >/dev/null 2>&1; then
        osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Antigravity Theme"' -e 'end run' "$msg" >/dev/null 2>&1 || true
    fi
    if printf '%s\n' "$pair" > "${AUTOHEAL_STATE}.tmp" 2>/dev/null && mv -f "${AUTOHEAL_STATE}.tmp" "$AUTOHEAL_STATE" 2>/dev/null; then
        fix_user_ownership "$AUTOHEAL_STATE"
    else
        rm -f "${AUTOHEAL_STATE}.tmp" 2>/dev/null || true
    fi
}

# <ISO-8601 local time with offset> <RESULT> host=<host version> hook=<hookVersion> theme=<theme version>
record_autoheal_result() {
    local result="$1" host line
    host="$(read_host_version)"
    line="$(autoheal_timestamp) ${result} host=${host} hook=$(version_token_or_unknown "$HOOK_VERSION") theme=$(version_token_or_unknown "$CURRENT_VERSION")"
    if ensure_user_dir "$USER_DATA_DIR" 2>/dev/null; then
        rotate_autoheal_log
        printf '%s\n' "$line" >> "$AUTOHEAL_LOG" 2>/dev/null || true
        fix_user_ownership "$AUTOHEAL_LOG"
    fi
    case "$result" in
        ANCHOR_MISSING|PERMISSION_DENIED|ERROR) notify_autoheal_failure "$result" "$host" ;;
        OK|HEALED) rm -f "$AUTOHEAL_STATE" 2>/dev/null || true ;;
    esac
}

# Exits without an explicit result (die, set -e aborts, ...) are recorded as ERROR.
autoheal_on_exit() {
    local rc=$?
    set +eu
    local result="$AUTOHEAL_RESULT"
    if [ "$rc" -ne 0 ]; then
        case "$result" in
            ANCHOR_MISSING|PERMISSION_DENIED) ;;
            *) result="ERROR" ;;
        esac
    elif [ -z "$result" ]; then
        result="ERROR"
    fi
    record_autoheal_result "$result"
    exit "$rc"
}

if [ "$AUTO_HEAL_RUN" -eq 1 ]; then
    trap autoheal_on_exit EXIT
fi

# ---------- 探测 JS 运行时 (必须输出 AGT_NODE_OK 且受超时保护) ----------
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

# ---------- 检查更新分支 ----------
probe_optional_js_runtime() {
    OPT_NODE_BIN=""
    OPT_NODE_ENV=()
    local electron_candidates=()
    local skip_default_electron=0
    if [ -n "$CUSTOM_APP_PATH" ]; then
        local cclean="${CUSTOM_APP_PATH%/}"
        electron_candidates+=("${cclean}/Contents/MacOS/Antigravity")
        case "$cclean" in
            /tmp/*|/private/tmp/*|/var/folders/*|/private/var/folders/*) skip_default_electron=1 ;;
        esac
    fi
    if [ "$skip_default_electron" -eq 0 ]; then
        electron_candidates+=(
            "/Applications/Antigravity.app/Contents/MacOS/Antigravity"
            "${USER_HOME}/Applications/Antigravity.app/Contents/MacOS/Antigravity"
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

if [ "$MODE" = "check-update" ]; then
    info "正在检测 GitHub 最新发行版 (${REPO})..."
    REMOTE_TAG=""
    PUBLISHED_AT="近期"
    HTML_URL="$RELEASES_URL"
    SUMMARY_TEXT=""
    HAS_UPDATE=0

    if [ -f "$UPDATER_SCRIPT" ] && probe_optional_js_runtime; then
        UPD_CHECK_ENV="$(env "${OPT_NODE_ENV[@]}" "$OPT_NODE_BIN" "$UPDATER_SCRIPT" check --platform macos --format env 2>/dev/null || true)"
        if [ -n "$UPD_CHECK_ENV" ]; then
            while IFS='=' read -r _k _v; do
                case "$_k" in
                    REMOTE_TAG) REMOTE_TAG="$_v" ;;
                    PUBLISHED_AT) [ -n "$_v" ] && PUBLISHED_AT="$_v" ;;
                    HTML_URL) [ -n "$_v" ] && HTML_URL="$_v" ;;
                    HAS_UPDATE) [ "$_v" = "1" ] && HAS_UPDATE=1 || HAS_UPDATE=0 ;;
                    SUMMARY_LINE) SUMMARY_TEXT="${SUMMARY_TEXT:+${SUMMARY_TEXT}$'\n'}${_v}" ;;
                esac
            done <<< "$UPD_CHECK_ENV"
            [ -n "$HTML_URL" ] || HTML_URL="$RELEASES_URL"
        fi
    fi

    if [ -z "$REMOTE_TAG" ]; then
        if ! command -v curl >/dev/null 2>&1; then
            die "未找到 curl 命令，请直接访问: ${RELEASES_URL}"
        fi
        API_URL="https://api.github.com/repos/${REPO}/releases/latest"
        RESP="$(curl -sL --max-time 10 -H "User-Agent: Antigravity-Theme-Updater" "$API_URL" || true)"
        REMOTE_TAG="$(printf "%s" "$RESP" | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
        PUBLISHED_AT="$(printf "%s" "$RESP" | grep -m1 '"published_at"' | sed -E 's/.*"published_at"[[:space:]]*:[[:space:]]*"([^T"]+)".*/\1/' || true)"
        HTML_URL="$(printf "%s" "$RESP" | grep -m1 '"html_url"' | sed -E 's/.*"html_url"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
        [ -n "$HTML_URL" ] || HTML_URL="$RELEASES_URL"
        [ -n "$PUBLISHED_AT" ] || PUBLISHED_AT="近期"
        if [ -n "$REMOTE_TAG" ]; then
            R_CLEAN="${REMOTE_TAG#v}"; R_CLEAN="${R_CLEAN#V}"
            C_CLEAN="${CURRENT_VERSION#v}"; C_CLEAN="${C_CLEAN#V}"
            if [ "$R_CLEAN" != "$C_CLEAN" ] && [ "$(printf "%s\n%s\n" "$C_CLEAN" "$R_CLEAN" | sort -V | tail -n1)" = "$R_CLEAN" ]; then
                HAS_UPDATE=1
            fi
        fi
    fi

    if [ -z "$REMOTE_TAG" ]; then
        warn "检查更新失败（无法获取远端版本信息，或仓库尚未发布正式 Release）。"
        printf "${C_GRAY}    您也可以随时直接在浏览器中访问：${C_RESET}\n"
        printf "${C_CYAN}    %s${C_RESET}\n" "$RELEASES_URL"
        exit 0
    fi

    if [ "$HAS_UPDATE" = "1" ]; then
        echo ""
        ok "发现新版本：${REMOTE_TAG} （当前版本：${CURRENT_VERSION}）"
        printf "${C_GRAY}    发布时间：%s${C_RESET}\n" "$PUBLISHED_AT"
        if [ -n "$SUMMARY_TEXT" ]; then
            printf "\n${C_YELLOW}更新内容描述：${C_RESET}\n"
            printf "${C_GRAY}%s${C_RESET}\n" "$SUMMARY_TEXT"
        fi
        echo ""
        if [ "$NON_INTERACTIVE" -eq 0 ]; then
            read -r -p "是否立即自动下载校验并更新？(Y=自动更新 / B=仅打开浏览器 / N=取消) [默认 Y]: " OPEN_ANS || OPEN_ANS="Y"
            if [ -z "$OPEN_ANS" ] || [[ "$OPEN_ANS" =~ ^[Yy] ]]; then
                exec bash "$0" --update ${CUSTOM_APP_PATH:+--app-path "$CUSTOM_APP_PATH"}
            elif [[ "$OPEN_ANS" =~ ^[Bb] ]]; then
                open "$HTML_URL" >/dev/null 2>&1 || true
                ok "已调起默认浏览器打开发布页面。"
            fi
        fi
    else
        ok "当前已是最新版本 (${CURRENT_VERSION})，无需更新。"
    fi
    exit 0
fi

# ---------- 定位 Antigravity.app ----------
normalize_app_path() {
    local input="$1"
    input="${input%/}"
    if [ -f "$input" ] && [ "$(basename "$input")" = "app.asar" ]; then
        echo "$(cd "$(dirname "$input")/../.." && pwd)"
        return 0
    elif [ -d "$input" ] && [ -f "$input/app.asar" ]; then
        echo "$(cd "$input/../.." && pwd)"
        return 0
    elif [ -d "$input" ] && [ -f "$input/Contents/Resources/app.asar" ]; then
        echo "$(cd "$input" && pwd)"
        return 0
    fi
    return 1
}

find_antigravity_app() {
    if [ -n "$CUSTOM_APP_PATH" ]; then
        if normalize_app_path "$CUSTOM_APP_PATH"; then
            return 0
        fi
        die "指定的路径下未找到 Contents/Resources/app.asar: $CUSTOM_APP_PATH"
    fi

    local candidates=(
        "/Applications/Antigravity.app"
        "${USER_HOME}/Applications/Antigravity.app"
    )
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

    if [ "$NON_INTERACTIVE" -eq 0 ]; then
        warn "未在默认位置 (/Applications/Antigravity.app) 找到 Antigravity 客户端。"
        read -r -p "请将 Antigravity.app 拖入终端窗口后按回车（或直接回车退出）: " USER_INPUT_PATH || USER_INPUT_PATH=""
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

APP_PATH="$(find_antigravity_app)" || die "未找到 Antigravity.app。请确认已安装官方 Antigravity 客户端。"
RES_DIR="${APP_PATH}/Contents/Resources"
ASAR_PATH="${RES_DIR}/app.asar"
APP_THEME_DIR="${RES_DIR}/custom-theme"
USER_THEME_DIR="${USER_DATA_DIR}/custom-theme"

ok "已定位客户端：${APP_PATH}"

# ---------- 载荷与核心引擎校验 (Fail-Fast) ----------
if [ ! -f "$MANIFEST_PATH" ]; then
    die "缺少清单文件 manifest.json —— 请在完整的主题包目录内运行本脚本。"
fi
if [ "$MODE" = "install" ]; then
    for f in "${PAYLOADS[@]}"; do
        if ! resolve_payload_file "$f" >/dev/null; then
            die "缺少主题文件 ${f}（请先运行 pnpm build 或在完整的发行包目录内运行本脚本）。"
        fi
    done
fi

# ---------- 选择零依赖 ASAR 处理运行时 (内置 Electron Node -> 系统 Node -> Python 3) ----------
NODE_BIN=""
NODE_ENV_ARGS=()

select_asar_runtime() {
    if [ -f "$PATCHER_SCRIPT" ]; then
        local electron_candidates=("${APP_PATH}/Contents/MacOS/Antigravity")
        if ! is_sandbox_app_path; then
            electron_candidates+=(
                "/Applications/Antigravity.app/Contents/MacOS/Antigravity"
                "${USER_HOME}/Applications/Antigravity.app/Contents/MacOS/Antigravity"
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

    if command -v python3 >/dev/null 2>&1; then
        NODE_BIN="PYTHON3_FALLBACK"
        return 0
    fi

    die "未找到可用的 Node.js 运行时或 Python 3，无法处理 app.asar。"
}

case "$MODE" in
    disable-auto-heal|enable-auto-heal) ;;
    *) select_asar_runtime ;;
esac

# ---------- 核心 ASAR 处理引擎 (统一调用 core/asar-patcher.js，Python 3 读取 manifest.json 兜底) ----------
run_asar_engine() {
    local action="$1"
    local target_asar="$2"
    local output_asar="${3:-}"

    if [ "$NODE_BIN" != "PYTHON3_FALLBACK" ]; then
        if [ -n "$output_asar" ]; then
            env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$PATCHER_SCRIPT" "$action" "$target_asar" "$output_asar"
        else
            env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$PATCHER_SCRIPT" "$action" "$target_asar"
        fi
    else
        python3 - "$MANIFEST_PATH" "$action" "$target_asar" "$output_asar" <<'PY_EOF'
import sys, os, json, struct, hashlib, re, platform

manifest_path = sys.argv[1]
action = sys.argv[2]
target_asar = sys.argv[3]
output_asar = sys.argv[4] if len(sys.argv) > 4 else ""

with open(manifest_path, "r", encoding="utf-8") as mf:
    MANIFEST = json.load(mf)

ANCHORS = MANIFEST.get("anchors", [])
FALLBACK_RE = MANIFEST.get("anchorFallbackRegex")
HOOK_VERSION = MANIFEST.get("hookVersion", "v2")
HOOK_START = MANIFEST.get("hookStartMarker", f"/* === Antigravity Custom Theme Hook {HOOK_VERSION} === */")
HOOK_END = MANIFEST.get("hookEndMarker", "/* === End Antigravity Custom Theme Hook === */")
LEGACY_MARKER = MANIFEST.get("legacyMarker", "custom-theme injection hook")
CURRENT_PATCH_STATUS = f"PATCHED_{str(HOOK_VERSION).upper()}"
OUTDATED_HOOK_RE = re.compile(r"/\* === Antigravity Custom Theme Hook v\d+ === \*/")
FUSE_SENTINEL = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"

def find_anchor(text):
    for a in ANCHORS:
        if a in text:
            return a
    if FALLBACK_RE:
        m = re.search(FALLBACK_RE, text)
        if m:
            return m.group(0)
    return None

HOOK_BLOCK = f"""
{HOOK_START}
try {{
    const path_ = require('path');
    const fs_ = require('fs');
    const _ctCandidates = [
        path_.join(process.resourcesPath || '', 'custom-theme'),
        (typeof electron_1 !== 'undefined' && electron_1.app && typeof electron_1.app.getPath === 'function')
            ? path_.join(electron_1.app.getPath('userData'), 'custom-theme') : '',
        path_.join(process.env.HOME || '', 'Library', 'Application Support', 'Antigravity', 'custom-theme'),
        path_.join(process.env.APPDATA || '', 'Antigravity', 'custom-theme')
    ].filter(Boolean);
    const _ctFileCache = Object.create(null);
    const _ctRead = (name) => {{
        for (const _d of _ctCandidates) {{
            try {{
                const _f = path_.join(_d, name);
                const _st = fs_.statSync(_f);
                const _prev = _ctFileCache[name];
                if (_prev && _prev.path === _f && _prev.mtimeMs === _st.mtimeMs && _prev.size === _st.size) {{
                    return _prev.content;
                }}
                const _content = fs_.readFileSync(_f, 'utf8');
                _ctFileCache[name] = {{ path: _f, mtimeMs: _st.mtimeMs, size: _st.size, content: _content }};
                return _content;
            }} catch (e) {{}}
        }}
        delete _ctFileCache[name];
        return null;
    }};
    let _ctNavSeq = 1;
    let _ctInjectedNav = 0;
    let _ctCssKey = null;
    const _ctInject = () => {{
        try {{
            if (win.isDestroyed?.() || win.webContents?.isDestroyed?.()) return;
            if (_ctInjectedNav === _ctNavSeq) return;
            _ctInjectedNav = _ctNavSeq;
            const _nav = _ctNavSeq;
            const _css = _ctRead('current.css');
            if (_css && _css.trim()) {{
                const _oldKey = _ctCssKey;
                _ctCssKey = null;
                if (_oldKey && typeof win.webContents.removeInsertedCSS === 'function') {{
                    win.webContents.removeInsertedCSS(_oldKey).catch(() => {{}});
                }}
                win.webContents.insertCSS(_css).then((k) => {{
                    if (_ctNavSeq === _nav) _ctCssKey = k;
                }}).catch(() => {{}});
            }}
            const _js = _ctRead('current.js');
            if (_js && _js.trim()) win.webContents.executeJavaScript(_js, true).catch(() => {{}});
        }} catch (e) {{}}
    }};
    win.webContents.on('did-start-navigation', (ev, _u, inPlace, isMain) => {{
        const _isMain = (ev && typeof ev === 'object' && 'isMainFrame' in ev) ? ev.isMainFrame : isMain;
        const _isInPlace = (ev && typeof ev === 'object' && 'isInPlace' in ev) ? ev.isInPlace : inPlace;
        if (_isMain !== false && !_isInPlace) {{
            _ctNavSeq++;
            _ctInjectedNav = 0;
            _ctCssKey = null;
        }}
    }});
    win.webContents.on('dom-ready', _ctInject);
}} catch (e) {{}}
{HOOK_END}"""

def collect_utils(root):
    found = []
    def walk(node, rel):
        files = node.get("files") if isinstance(node, dict) else None
        if not isinstance(files, dict):
            return
        for name, child in files.items():
            if not isinstance(child, dict):
                continue
            nxt = f"{rel}/{name}" if rel else name
            if "files" in child:
                walk(child, nxt)
            elif name == "utils.js" and "offset" in child and "size" in child:
                found.append((nxt, child))
    walk(root, "")
    found.sort(key=lambda item: (0 if item[0] == "dist/utils.js" else 1, item[0]))
    return found

def parse_asar(path):
    with open(path, "rb") as f:
        buf = f.read()
    u0, H, payload_size, json_len = struct.unpack("<IIII", buf[:16])
    data_start = 8 + H
    tree = json.loads(buf[16:16+json_len].decode("utf-8"))
    candidates = collect_utils(tree)
    if not candidates:
        raise RuntimeError("ASAR 头部未找到 utils.js 条目")
    selected = None
    for rel, node in candidates:
        off, sz = int(node["offset"]), int(node["size"])
        if off < 0 or sz <= 0 or data_start + off + sz > len(buf):
            continue
        content = buf[data_start+off:data_start+off+sz].decode("utf-8")
        if find_anchor(content) or HOOK_START in content or LEGACY_MARKER in content:
            selected = (rel, node, off, sz, content)
            break
        if selected is None:
            selected = (rel, node, off, sz, content)
    if selected is None:
        raise RuntimeError("ASAR 中的 utils.js 偏移或大小越界")
    return buf, data_start, json_len, tree, selected[0], selected[1], selected[2], selected[3], selected[4]

def read_fuse_wire_from_binary(bin_path):
    chunk_size = 4 * 1024 * 1024
    overlap = 128
    try:
        with open(bin_path, "rb") as f:
            f.seek(0, os.SEEK_END)
            total = f.tell()
            pos = 0
            while pos < total:
                f.seek(pos)
                chunk = f.read(chunk_size)
                if not chunk:
                    break
                hit = chunk.find(FUSE_SENTINEL)
                if hit != -1:
                    f.seek(pos + hit)
                    tail = f.read(128)
                    if len(tail) >= 34 and tail[:32] == FUSE_SENTINEL:
                        fuse_ver = tail[32]
                        fuse_cnt = tail[33]
                        def read_flag(idx):
                            if idx >= fuse_cnt or 34 + idx >= len(tail):
                                return None
                            b = tail[34 + idx]
                            if b == 0x31:
                                return True
                            if b == 0x30:
                                return False
                            return None
                        return {
                            "fuseVersion": fuse_ver,
                            "fuseCount": fuse_cnt,
                            "runAsNodeEnabled": read_flag(0),
                            "asarIntegrityValidationEnabled": read_flag(4),
                            "onlyLoadAppFromAsarEnabled": read_flag(5),
                        }
                if pos + len(chunk) >= total:
                    break
                pos += max(1, len(chunk) - overlap)
    except Exception:
        pass
    return None

def inspect_host_fuses(target_path, buf_bytes, jlen):
    abs_asar = os.path.abspath(target_path)
    res_dir = os.path.dirname(abs_asar)
    parent_dir = os.path.dirname(res_dir)
    is_mac_bundle = os.path.basename(res_dir) == "Resources" and os.path.basename(parent_dir) == "Contents"
    cands = (
        [
            os.path.join(parent_dir, "Frameworks", "Electron Framework.framework", "Versions", "A", "Electron Framework"),
            os.path.join(parent_dir, "Frameworks", "Electron Framework.framework", "Electron Framework"),
        ]
        if is_mac_bundle
        else [
            os.path.join(parent_dir, "Antigravity.exe"),
            os.path.join(parent_dir, "antigravity"),
            os.path.join(parent_dir, "Electron"),
        ]
    )
    bin_path = None
    wire = None
    for c in cands:
        if os.path.isfile(c):
            bin_path = c
            wire = read_fuse_wire_from_binary(c)
            if wire:
                break
    actual_hdr_sha = hashlib.sha256(buf_bytes[16:16+jlen]).hexdigest()
    plist_expected = None
    plist_match = None
    if is_mac_bundle:
        plist_path = os.path.join(parent_dir, "Info.plist")
        if os.path.isfile(plist_path):
            try:
                with open(plist_path, "r", encoding="utf-8", errors="ignore") as pf:
                    ptxt = pf.read()
                idx = ptxt.find("<key>ElectronAsarIntegrity</key>")
                if idx != -1:
                    asar_base = re.escape(os.path.basename(abs_asar))
                    m = re.search(rf"<key>Resources/{asar_base}</key>\s*<dict>(?:(?!</dict>)[\s\S])*?<key>hash</key>\s*<string>([a-fA-F0-9]{{64}})</string>", ptxt[idx:], re.I)
                    if m:
                        plist_expected = m.group(1).lower()
                        plist_match = (plist_expected == actual_hdr_sha)
            except Exception:
                pass
    return {
        "binaryFound": bool(bin_path),
        "binaryPath": bin_path,
        "fuseVersion": wire["fuseVersion"] if wire else None,
        "fuseCount": wire["fuseCount"] if wire else None,
        "runAsNodeEnabled": wire["runAsNodeEnabled"] if wire else None,
        "asarIntegrityValidationEnabled": wire["asarIntegrityValidationEnabled"] if wire else None,
        "onlyLoadAppFromAsarEnabled": wire["onlyLoadAppFromAsarEnabled"] if wire else None,
        "actualHeaderSha256": actual_hdr_sha,
        "plistExpectedHeaderSha256": plist_expected,
        "plistHeaderMatch": plist_match,
    }

def strip_hooks(text):
    out = re.sub(r"\r?\n/\* === Antigravity Custom Theme Hook v\d+ === \*/[\s\S]*?/\* === End Antigravity Custom Theme Hook === \*/", "", text)
    out = re.sub(r"/\* === Antigravity Custom Theme Hook v\d+ === \*/[\s\S]*?/\* === End Antigravity Custom Theme Hook === \*/\r?\n?", "", out)
    out = re.sub(r"[ \t]*// === Antigravity custom-theme injection hook(?: v\d+)? \(start\) ===[\s\S]*?// === Antigravity custom-theme injection hook(?: v\d+)? \(end\) ===\r?\n?", "", out)
    return out

def verify_integrity(buf, data_start, node):
    off, sz = int(node["offset"]), int(node["size"])
    if off < 0 or sz < 0 or data_start + off + sz > len(buf):
        return False
    integ = node.get("integrity")
    if not integ:
        return True
    data = buf[data_start+off:data_start+off+sz]
    if hashlib.sha256(data).hexdigest() != str(integ.get("hash", "")).lower():
        return False
    bs = int(integ.get("blockSize", 4194304)) or 4194304
    blocks = integ.get("blocks", [])
    expected = 0 if sz == 0 else (sz + bs - 1) // bs
    if len(blocks) != expected:
        return False
    for i, b in enumerate(blocks):
        if hashlib.sha256(data[i*bs:(i+1)*bs]).hexdigest() != str(b).lower():
            return False
    return True

def verify_all_bounds(buf, data_start, root):
    def walk(node):
        if not isinstance(node, dict):
            return True
        files = node.get("files")
        if not isinstance(files, dict):
            return True
        for v in files.values():
            if not isinstance(v, dict):
                continue
            if "files" in v:
                if not walk(v):
                    return False
            elif "offset" in v and "size" in v:
                v_off, v_sz = int(v["offset"]), int(v["size"])
                if v_off < 0 or v_sz < 0 or data_start + v_off + v_sz > len(buf):
                    return False
        return True
    return walk(root)

def rebuild_asar(buf, data_start, tree, u_node, old_off, old_sz, new_str):
    new_bytes = new_str.encode("utf-8")
    delta = len(new_bytes) - old_sz
    u_node["size"] = len(new_bytes)
    bs = int(u_node.get("integrity", {}).get("blockSize", 4194304)) or 4194304
    blocks = [hashlib.sha256(new_bytes[i:i+bs]).hexdigest() for i in range(0, len(new_bytes), bs)]
    u_node["integrity"] = {
        "algorithm": "SHA256",
        "hash": hashlib.sha256(new_bytes).hexdigest(),
        "blockSize": bs,
        "blocks": blocks
    }
    def shift(node):
        if "files" not in node:
            return
        for v in node["files"].values():
            if "files" in v:
                shift(v)
            elif "offset" in v and int(v["offset"]) > old_off:
                v["offset"] = str(int(v["offset"]) + delta)
    shift(tree)
    new_json = json.dumps(tree, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    pad = (4 - (len(new_json) % 4)) % 4
    new_payload = 4 + len(new_json) + pad
    new_H = 8 + len(new_json) + pad
    hdr = struct.pack("<IIII", 4, new_H, new_payload, len(new_json)) + new_json + (b"\x00" * pad)
    return hdr + buf[data_start:data_start+old_off] + new_bytes + buf[data_start+old_off+old_sz:]

buf, data_start, json_len, tree, u_path, u_node, off, sz, content = parse_asar(target_asar)
has_current = HOOK_START in content and HOOK_END in content
has_outdated = (not has_current) and bool(OUTDATED_HOOK_RE.search(content))
has_legacy = LEGACY_MARKER in content
matched_anchor = find_anchor(content)
has_anchor = matched_anchor is not None
status = "ANCHOR_MISSING" if not has_anchor else (CURRENT_PATCH_STATUS if has_current else ("PATCHED_LEGACY" if (has_outdated or has_legacy) else "CLEAN"))

if action == "inspect":
    if output_asar == "--json":
        # Keep byte-identical with core/asar-patcher.js: compact JSON, same key order, exit 0 whenever it parses.
        print(json.dumps({
            "status": status,
            "hasCurrentHook": has_current,
            "hasOutdatedHook": has_outdated,
            "hasLegacyHook": has_legacy,
            "hasAnchor": has_anchor,
        }, separators=(",", ":")))
        sys.exit(0)
    if not has_anchor:
        print("ANCHOR_MISSING", file=sys.stderr)
        sys.exit(2)
    print(CURRENT_PATCH_STATUS if has_current else ("PATCHED_LEGACY" if (has_outdated or has_legacy) else "CLEAN"))
elif action == "doctor":
    integ_ok = verify_integrity(buf, data_start, u_node)
    bounds_ok = verify_all_bounds(buf, data_start, tree)
    fuses = inspect_host_fuses(target_asar, buf, json_len)
    if output_asar == "--json":
        print(json.dumps({
            "manifestVersion": MANIFEST.get("version"),
            "repo": MANIFEST.get("repo"),
            "hookVersion": HOOK_VERSION,
            "platform": platform.system().lower(),
            "arch": platform.machine(),
            "pythonVersion": platform.python_version(),
            "asarSize": len(buf),
            "asarSha256": hashlib.sha256(buf).hexdigest()[:16],
            "utilsPath": u_path,
            "utilsSize": sz,
            "status": status,
            "matchedAnchor": matched_anchor,
            "hasCurrentHook": has_current,
            "hasOutdatedHook": has_outdated,
            "hasLegacyHook": has_legacy,
            "integrityOk": integ_ok,
            "boundsOk": bounds_ok,
            "fuses": fuses,
        }, indent=2))
    else:
        run_as_node_flag = fuses.get("runAsNodeEnabled")
        run_as_node_label = "Enabled" if run_as_node_flag is True else ("Disabled" if run_as_node_flag is False else "Unavailable")
        fuse_flag = fuses.get("asarIntegrityValidationEnabled")
        fuse_label = "Enabled (BLOCKED)" if fuse_flag is True else ("Disabled (safe)" if fuse_flag is False else "Unavailable")
        plist_match = fuses.get("plistHeaderMatch")
        plist_label = "Match" if plist_match is True else ("Mismatch" if plist_match is False else "N/A")
        print("--- Antigravity Theme Doctor (Python fallback) ---")
        print(f"Theme Version  : {MANIFEST.get('version')} ({MANIFEST.get('repo')})")
        print(f"Platform       : {platform.system()}/{platform.machine()} (Python {platform.python_version()})")
        print(f"ASAR Size      : {len(buf)} bytes (sha256:{hashlib.sha256(buf).hexdigest()[:16]}...)")
        print(f"Utils Entry    : {u_path} ({sz} bytes)")
        print(f"Patch Status   : {status}")
        print(f"Matched Anchor : {matched_anchor or '<NONE>'}")
        print(f"Integrity OK   : {integ_ok}")
        print(f"Bounds OK      : {bounds_ok}")
        print(f"Fuse RunAsNode : {run_as_node_label}")
        print(f"Fuse Integrity : {fuse_label}")
        print(f"Plist Hash     : {plist_label}")
        print("--------------------------------------------------")
    fuse_safe = (fuses.get("asarIntegrityValidationEnabled") is not True)
    sys.exit(0 if (has_anchor and integ_ok and bounds_ok and fuse_safe) else 2)
elif action == "verify-patched":
    if has_current and has_anchor and "_ctCandidates" in content and "require('path')" in content and "app.getPath('userData')" in content and verify_integrity(buf, data_start, u_node) and verify_all_bounds(buf, data_start, tree):
        print("VERIFY_OK")
        sys.exit(0)
    sys.exit(1)
elif action == "verify-clean":
    if not has_current and not has_outdated and not has_legacy and has_anchor and verify_integrity(buf, data_start, u_node) and verify_all_bounds(buf, data_start, tree):
        print("CLEAN_OK")
        sys.exit(0)
    sys.exit(1)
elif action == "strip":
    if not output_asar:
        raise RuntimeError("strip 需要提供输出文件路径")
    clean_u = strip_hooks(content)
    if HOOK_START in clean_u or OUTDATED_HOOK_RE.search(clean_u) or LEGACY_MARKER in clean_u:
        raise RuntimeError("剥离旧版钩子失败，内容仍有残留标记")
    out = rebuild_asar(buf, data_start, tree, u_node, off, sz, clean_u)
    with open(output_asar, "wb") as f:
        f.write(out)
        f.flush()
        os.fsync(f.fileno())
    c_buf, c_ds, _, c_tree, _, c_node, _, _, _ = parse_asar(output_asar)
    if not verify_integrity(c_buf, c_ds, c_node) or not verify_all_bounds(c_buf, c_ds, c_tree):
        raise RuntimeError("剥离后的 ASAR 完整性校验未通过")
    print("STRIP_OK")
elif action == "inject":
    if not output_asar:
        raise RuntimeError("inject 需要提供输出文件路径")
    fuses = inspect_host_fuses(target_asar, buf, json_len)
    if fuses.get("asarIntegrityValidationEnabled") is True:
        print("检测到宿主启用了 Electron EnableEmbeddedAsarIntegrityValidation Fuse，修改 app.asar 将导致应用无法启动，已安全拒绝注入。", file=sys.stderr)
        sys.exit(1)
    clean_u = strip_hooks(content)
    anchor_to_use = find_anchor(clean_u)
    if not anchor_to_use:
        raise RuntimeError("未找到注入锚点（loadHubWindowUrl / win.loadURL）")
    new_u = clean_u.replace(anchor_to_use, anchor_to_use + HOOK_BLOCK, 1)
    out = rebuild_asar(buf, data_start, tree, u_node, off, sz, new_u)
    with open(output_asar, "wb") as f:
        f.write(out)
        f.flush()
        os.fsync(f.fileno())
    c_buf, c_ds, _, c_tree, _, c_node, _, _, c_content = parse_asar(output_asar)
    if HOOK_START not in c_content or not verify_integrity(c_buf, c_ds, c_node) or not verify_all_bounds(c_buf, c_ds, c_tree):
        raise RuntimeError("注入后的临时 ASAR 完整性校验未通过")
    print(f"INJECT_OK:{len(out) - len(buf)}")
PY_EOF
    fi
}

# ---------- 原厂备份元数据 (app.asar.stock.json) 与卸载判定辅助函数 ----------
file_sha256() {
    if command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        sha256sum "$1" | awk '{print $1}'
    fi
}

# 读取本脚本写出的 JSON（每行一个键）中的字符串字段；重复或格式异常的值会在调用方校验时被拒绝
read_json_string_field() {
    sed -n -E "s/^[[:space:]]*\"$2\"[[:space:]]*:[[:space:]]*\"([^\"]*)\"[[:space:]]*,?[[:space:]]*\$/\1/p" "$1" 2>/dev/null || true
}

# 从 inspect --json 的单行输出中读取布尔字段 (true/false)；字段缺失时返回 1
json_bool_field() {
    case "$1" in
        *"\"$2\":true"*) printf 'true\n' ;;
        *"\"$2\":false"*) printf 'false\n' ;;
        *) return 1 ;;
    esac
}

write_stock_backup_metadata() {
    local sha_re='^[0-9a-f]{64}$'
    local size_re='^[0-9]+$'
    local sha size tmp_meta
    sha="$(file_sha256 "$BACKUP_PATH")" || sha=""
    size="$(wc -c < "$BACKUP_PATH" | tr -d '[:space:]')" || size=""
    if ! [[ $sha =~ $sha_re ]] || ! [[ $size =~ $size_re ]]; then
        rm -f "$BACKUP_META_PATH"
        warn "无法计算原厂备份的 SHA-256 或大小，已跳过写入备份元数据（卸载时只依赖逆向剥离）。"
        return 0
    fi
    tmp_meta="${BACKUP_META_PATH}.tmp"
    if {
        printf '{\n'
        printf '  "hostVersion": "%s",\n' "$(read_host_version)"
        printf '  "asarSha256": "%s",\n' "$sha"
        printf '  "sizeBytes": %s,\n' "$size"
        printf '  "createdAt": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
        printf '  "themeVersion": "%s",\n' "$(version_token_or_unknown "$CURRENT_VERSION")"
        printf '  "hookVersion": "%s"\n' "$(version_token_or_unknown "$HOOK_VERSION")"
        printf '}\n'
    } > "$tmp_meta" && mv -f "$tmp_meta" "$BACKUP_META_PATH"; then
        fix_user_ownership "$BACKUP_META_PATH"
    else
        rm -f "$tmp_meta" "$BACKUP_META_PATH"
        warn "写入原厂备份元数据失败 (${BACKUP_META_PATH})，卸载时只依赖逆向剥离。"
    fi
}

remove_stock_backup() {
    rm -f "$BACKUP_PATH" "$BACKUP_META_PATH"
}

write_stock_backup_atomically() {
    local src="${1:-$ASAR_PATH}"
    local sha_re='^[0-9a-f]{64}$'
    local src_hash tmp_bak tmp_hash
    src_hash="$(file_sha256 "$src" 2>/dev/null || true)"
    if ! [[ $src_hash =~ $sha_re ]]; then
        die "无法计算 ${src} 的 SHA-256，已取消写入原厂备份（原备份保持不变）。"
    fi
    tmp_bak="${BACKUP_PATH}.tmp.$$"
    rm -f "$tmp_bak"
    if ! cp -f "$src" "$tmp_bak" 2>/dev/null; then
        rm -f "$tmp_bak"
        die "写入原厂备份临时文件失败，原备份保持不变 (${BACKUP_PATH})。"
    fi
    tmp_hash="$(file_sha256 "$tmp_bak" 2>/dev/null || true)"
    if [ "$tmp_hash" != "$src_hash" ]; then
        rm -f "$tmp_bak"
        die "原厂备份临时文件 SHA-256 校验不一致，已放弃替换（原备份保持不变）。"
    fi
    if ! mv -f "$tmp_bak" "$BACKUP_PATH"; then
        rm -f "$tmp_bak"
        die "原子替换原厂备份失败，原备份保持不变 (${BACKUP_PATH})。"
    fi
    fix_user_ownership "$BACKUP_PATH"
    write_stock_backup_metadata
}

# strip 失败时，只有元数据确认属于当前客户端版本、SHA-256 一致且通过 verify-clean 的备份才可用于还原
stock_backup_matches_host() {
    local ver_re='^[0-9A-Za-z.+-]+$'
    local sha_re='^[0-9a-f]{64}$'
    local meta_ver meta_sha host_ver backup_sha
    STOCK_META_SHA=""
    if [ ! -f "$BACKUP_PATH" ]; then
        warn "未找到原厂备份 (${BACKUP_PATH})。"
        return 1
    fi
    if [ ! -f "$BACKUP_META_PATH" ]; then
        warn "原厂备份缺少版本元数据 (${BACKUP_META_PATH})，无法确认它属于当前客户端版本。"
        return 1
    fi
    meta_ver="$(read_json_string_field "$BACKUP_META_PATH" hostVersion)"
    meta_sha="$(read_json_string_field "$BACKUP_META_PATH" asarSha256)"
    host_ver="$(read_host_version)"
    if ! [[ $meta_ver =~ $ver_re ]] || [ "$meta_ver" = "unknown" ] || [ "$meta_ver" != "$host_ver" ]; then
        warn "原厂备份记录的客户端版本 (${meta_ver:-unknown}) 与当前客户端版本 (${host_ver}) 不一致或无法确认。"
        return 1
    fi
    backup_sha="$(file_sha256 "$BACKUP_PATH")" || backup_sha=""
    if ! [[ $meta_sha =~ $sha_re ]] || [ "$backup_sha" != "$meta_sha" ]; then
        warn "原厂备份的 SHA-256 与元数据记录不一致。"
        return 1
    fi
    if ! run_asar_engine verify-clean "$BACKUP_PATH" >/dev/null; then
        warn "原厂备份未通过纯净校验 (verify-clean)。"
        return 1
    fi
    STOCK_META_SHA="$meta_sha"
    return 0
}

# 临时文件与 app.asar 位于同一目录，mv 即同一文件系统内的原子 rename
replace_asar_atomically() {
    local src="$1"
    if ! mv -f "$src" "$ASAR_PATH"; then
        rm -f "$src"
        die "替换 app.asar 失败，原文件保持不变。"
    fi
}

# ---------- 停用宿主升级自动恢复 (--disable-auto-heal) ----------
if [ "$MODE" = "disable-auto-heal" ]; then
    if ! agent_ops_allowed; then
        ok "沙盒测试模式：跳过真实 LaunchAgent 停用。"
        exit 0
    fi
    if ! remove_launch_agents; then
        ok "当前未启用宿主升级自动恢复监听。"
    fi
    exit 0
fi

# ---------- Read-only doctor report: agents, their target script, last exit code, last 5 log lines ----------
launchd_last_exit_code() {
    local code
    code="$("$LAUNCHCTL" print "gui/$(launchd_uid)/$1" 2>/dev/null \
        | sed -n -E 's/^[[:space:]]*last exit code = (.*)$/\1/p' | head -n 1)" || code=""
    printf '%s\n' "${code:-unavailable}"
}

print_agent_status() {
    local title="$1" script_title="$2" exit_title="$3" label="$4" plist="$5" target
    if [ ! -f "$plist" ]; then
        printf '%-15s: %s (not installed)\n' "$title" "$label"
    else
        printf '%-15s: %s (%s)\n' "$title" "$label" "$plist"
        if target="$(plist_program_argument "$plist" 1)" && [ -n "$target" ]; then
            if [ -f "$target" ]; then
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

print_autoheal_report() {
    echo "--- Auto-Heal Status ---"
    if [ -f "$ENGINE_SCRIPT" ]; then
        printf '%-15s: %s (install.sh present)\n' "Engine Dir" "$ENGINE_DIR"
    else
        printf '%-15s: %s (install.sh missing)\n' "Engine Dir" "$ENGINE_DIR"
    fi
    print_agent_status "LaunchAgent" "Agent Script" "Last Exit Code" "$LAUNCH_AGENT_LABEL" "$LAUNCH_AGENT_PLIST"
    if [ -f "$LEGACY_LAUNCH_AGENT_PLIST" ]; then
        print_agent_status "Legacy Agent" "Legacy Script" "Legacy Exit" "$LEGACY_LAUNCH_AGENT_LABEL" "$LEGACY_LAUNCH_AGENT_PLIST"
    else
        printf '%-15s: %s (not installed)\n' "Legacy Agent" "$LEGACY_LAUNCH_AGENT_LABEL"
    fi
    if [ -f "$AUTOHEAL_LOG" ]; then
        printf '%-15s: %s (last 5 lines)\n' "Auto-Heal Log" "$AUTOHEAL_LOG"
        tail -n 5 "$AUTOHEAL_LOG" 2>/dev/null | sed 's/^/    /'
    else
        printf '%-15s: %s (not found)\n' "Auto-Heal Log" "$AUTOHEAL_LOG"
    fi
    echo "------------------------"
}

# ---------- 只读诊断模式 (--doctor) ----------
if [ "$MODE" = "doctor" ]; then
    APP_VER="unknown"
    PLIST_PATH="${APP_PATH}/Contents/Info.plist"
    if [ -f "$PLIST_PATH" ] && command -v defaults >/dev/null 2>&1; then
        APP_VER="$(defaults read "$PLIST_PATH" CFBundleShortVersionString 2>/dev/null || echo "unknown")"
    fi
    info "Antigravity Version: ${APP_VER} | Runtime: ${NODE_BIN}"
    DOCTOR_RC=0
    run_asar_engine doctor "$ASAR_PATH" || DOCTOR_RC=$?
    # The exit code still comes from the engine doctor alone.
    print_autoheal_report || true
    exit "$DOCTOR_RC"
fi

# ---------- 启用宿主升级自动恢复 (--enable-auto-heal) ----------
if [ "$MODE" = "enable-auto-heal" ]; then
    if engine_ops_allowed; then
        sync_engine_dir || die "同步自动恢复引擎目录失败，已取消启用自动恢复。"
    fi
    if ! agent_ops_allowed; then
        ok "沙盒测试模式：跳过真实 LaunchAgent 创建。"
        exit 0
    fi
    [ -f "$ENGINE_SCRIPT" ] || die "引擎目录中缺少 install.sh (${ENGINE_SCRIPT})，已取消启用自动恢复。"
    install_launch_agent || die "写入 LaunchAgent 失败 (${LAUNCH_AGENT_PLIST})，已取消启用自动恢复。"
    if cleanup_legacy_launch_agent; then
        ok "已迁移并移除旧版 LaunchAgent (${LEGACY_LAUNCH_AGENT_LABEL})"
    fi
    ok "已启用宿主升级自动恢复监听 (LaunchAgent: ${LAUNCH_AGENT_LABEL})"
    printf "${C_GRAY}    监听目标: %s${C_RESET}\n" "$ASAR_PATH"
    printf "${C_GRAY}    引擎脚本: %s${C_RESET}\n" "$ENGINE_SCRIPT"
    printf "${C_GRAY}    停用命令: ./install.sh --disable-auto-heal${C_RESET}\n"
    exit 0
fi

# ---------- 静默自愈模式 (--auto-heal，宿主更新覆盖 app.asar 后自动恢复) ----------
autoheal_retry_delay() {
    local delay_re='^[0-9]+$'
    if [[ ${AG_AUTOHEAL_RETRY_DELAY:-} =~ $delay_re ]]; then
        printf '%s\n' "$AG_AUTOHEAL_RETRY_DELAY"
    else
        printf '10\n'
    fi
}

#region WritePermissionHelpers
classify_write_error_code() {
    local err_msg="${1:-}"
    case "$err_msg" in
        *EPERM*|*"Operation not permitted"*|*"operation not permitted"*)
            printf 'EPERM\n'
            ;;
        *EROFS*|*"Read-only file system"*|*"read-only file system"*)
            printf 'EROFS\n'
            ;;
        *EACCES*|*"Permission denied"*|*"permission denied"*)
            printf 'EACCES\n'
            ;;
        *)
            printf 'EACCES\n'
            ;;
    esac
}

format_write_permission_hint() {
    local code="${1:-EACCES}"
    local target="${2:-${RES_DIR:-}}"
    case "$code" in
        EPERM)
            printf '无法写入 %s (EPERM / Operation not permitted)：可能是 macOS 缺少「App 管理」权限。请打开「系统设置 → 隐私与安全性 → App 管理」，为您使用的终端应用开启权限后重试；若仍被拦截，请检查文件锁定标志或 SIP 状态。\n' "$target"
            ;;
        EROFS)
            printf '无法写入 %s (EROFS / Read-only file system)：目标位于只读卷（如直接从 DMG 镜像运行）或受系统完整性保护 (SIP) 限制。请先将 Antigravity.app 拖入「应用程序」(/Applications) 目录后再重试。\n' "$target"
            ;;
        EACCES)
            printf '无法写入 %s (EACCES / Permission denied)：当前用户缺少写权限。请使用 sudo 运行（例如 sudo ./install.sh --install）或检查目标目录权限。\n' "$target"
            ;;
        *)
            printf '无法写入 %s (%s)：权限不足或文件系统拒绝写入，请检查「App 管理」权限、目录权限或只读卷状态。\n' "$target" "$code"
            ;;
    esac
}

die_permission() {
    local code="${1:-EACCES}"
    local target="${2:-${RES_DIR:-}}"
    local hint
    hint="$(format_write_permission_hint "$code" "$target")"
    printf '%b[X] %s%b\n' "${C_RED:-}" "$hint" "${C_RESET:-}" >&2
    exit 3
}

WRITE_PROBE_ERR=""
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

# test -w only checks permission bits; macOS App Management (TCC) denies the write itself, so create and delete a real file.
probe_dir_writable() {
    probe_dir_write_error "$1"
}
#endregion WritePermissionHelpers

if [ "$MODE" = "auto-heal" ]; then
    # A host update may still be writing app.asar: inspect up to 3 times before concluding.
    RETRY_DELAY="$(autoheal_retry_delay)"
    INSPECT_RC=0
    ASAR_STATE=""
    for INSPECT_ATTEMPT in 1 2 3; do
        INSPECT_RC=0
        ASAR_STATE="$(run_asar_engine inspect "$ASAR_PATH" 2>/dev/null)" || INSPECT_RC=$?
        if [ "$INSPECT_RC" -eq 0 ]; then
            break
        fi
        if [ "$INSPECT_RC" -eq 2 ]; then
            INSPECT_REASON="未找到注入锚点"
        else
            INSPECT_REASON="无法解析 app.asar"
        fi
        if [ "$INSPECT_ATTEMPT" -lt 3 ]; then
            warn "${INSPECT_REASON} (inspect ${INSPECT_ATTEMPT}/3)，宿主可能仍在写入 app.asar，${RETRY_DELAY} 秒后重试..."
            sleep "$RETRY_DELAY"
        else
            warn "${INSPECT_REASON} (inspect ${INSPECT_ATTEMPT}/3)，已停止重试。"
        fi
    done
    if [ "$INSPECT_RC" -eq 0 ] && [ "$ASAR_STATE" = "$EXPECTED_PATCH_STATE" ]; then
        AUTOHEAL_RESULT="OK"
        exit 0
    fi
    if [ "$INSPECT_RC" -eq 2 ]; then
        AUTOHEAL_RESULT="ANCHOR_MISSING"
        warn "检测到 Antigravity 已升级且注入锚点发生变化，已安全跳过自动恢复。请运行 ./install.sh --update 更新主题包。"
        exit 2
    fi
    if [ "$INSPECT_RC" -ne 0 ]; then
        die "无法解析当前 app.asar，已跳过自动恢复。请运行 ./install.sh --doctor 查看诊断信息。"
    fi
    info "检测到宿主升级覆盖了 app.asar (${ASAR_STATE})，正在静默恢复主题注入..."
    MODE="install"
    NON_INTERACTIVE=1
fi

# ---------- 一键在线自动更新 (--update) ----------
if [ "$MODE" = "update" ]; then
    [ "$NODE_BIN" != "PYTHON3_FALLBACK" ] || die "在线自动更新需要 Node.js / Antigravity 内置运行时。"
    [ -f "$UPDATER_SCRIPT" ] || die "缺少更新引擎 core/updater.js —— 请在完整目录内运行。"
    info "正在检查并拉取最新发行版 (${REPO})..."
    CHECK_ENV="$(env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$UPDATER_SCRIPT" check --platform macos --format env)" || die "检查更新失败，请检查网络连接。"
    HAS_UPDATE="0"
    REMOTE_TAG=""
    SUMMARY_TEXT=""
    while IFS='=' read -r _k _v; do
        case "$_k" in
            HAS_UPDATE) HAS_UPDATE="$_v" ;;
            REMOTE_TAG) REMOTE_TAG="$_v" ;;
            SUMMARY_LINE) SUMMARY_TEXT="${SUMMARY_TEXT:+${SUMMARY_TEXT}$'\n'}${_v}" ;;
        esac
    done <<< "$CHECK_ENV"
    if [ "$HAS_UPDATE" != "1" ]; then
        ok "当前已是最新版本 (${CURRENT_VERSION})，无需更新。"
        exit 0
    fi

    if [ -n "$SUMMARY_TEXT" ]; then
        printf "\n${C_YELLOW}本次版本更新描述 (${REMOTE_TAG})：${C_RESET}\n"
        printf "${C_GRAY}%s${C_RESET}\n\n" "$SUMMARY_TEXT"
    fi

    info "发现新版本 ${REMOTE_TAG}，正在下载并校验签名与 SHA256SUMS.txt..."
    TMP_UPD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ag-theme-update.XXXXXX")"
    trap 'rm -rf "$TMP_UPD_DIR"' EXIT
    DL_ENV="$(env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$UPDATER_SCRIPT" download "$TMP_UPD_DIR" --platform macos --format env)" || die "下载、Ed25519 签名或 SHA256 校验失败，已终止更新。"
    STAGING_DIR=""
    HOOK_CHANGED="0"
    SIG_OK="0"
    SIG_KEY_ID=""
    CHECKSUM_OK="0"
    while IFS='=' read -r _k _v; do
        case "$_k" in
            STAGING_DIR) STAGING_DIR="$_v" ;;
            HOOK_CHANGED) HOOK_CHANGED="$_v" ;;
            SIGNATURE_VERIFIED) SIG_OK="$_v" ;;
            SIGNING_KEY_ID) SIG_KEY_ID="$_v" ;;
            CHECKSUM_VERIFIED) CHECKSUM_OK="$_v" ;;
        esac
    done <<< "$DL_ENV"
    if [ "$SIG_OK" != "1" ] || [ "$CHECKSUM_OK" != "1" ]; then
        die "下载包未通过 Ed25519 签名或 SHA256SUMS.txt 完整性校验，已终止更新。"
    fi
    ok "Ed25519 签名 (key=${SIG_KEY_ID:-unknown}) 与 ZIP 完整性校验通过 (SHA256SUMS.txt)"

    ASAR_STATE="$(run_asar_engine inspect "$ASAR_PATH" 2>/dev/null || echo "UNKNOWN")"
    if [ "$HOOK_CHANGED" = "0" ] && [ "$ASAR_STATE" = "$EXPECTED_PATCH_STATE" ]; then
        info "Hook 无需变动，执行零中断热更新..."
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$UPDATER_SCRIPT" apply --platform macos "$STAGING_DIR" "$SCRIPT_DIR" "$APP_THEME_DIR" "$USER_THEME_DIR" >/dev/null
        fix_user_ownership "$USER_DATA_DIR"
        # The update lands next to this script first; syncing the engine makes auto-heal use it too.
        refresh_engine_and_agents
        ok "热更新完成：${CURRENT_VERSION} -> ${REMOTE_TAG}！在 Antigravity 窗口按 Cmd + R 即可秒级生效。"
        exit 0
    else
        info "检测到需要重新注入 app.asar (hookChanged=${HOOK_CHANGED}, state=${ASAR_STATE})，正在同步文件并重新安装..."
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$UPDATER_SCRIPT" apply --platform macos "$STAGING_DIR" "$SCRIPT_DIR" >/dev/null
        rm -rf "$TMP_UPD_DIR"
        trap - EXIT
        if [ "$NON_INTERACTIVE" -eq 1 ]; then
            exec bash "${SCRIPT_DIR}/install.sh" --install --app-path "$APP_PATH" --non-interactive
        else
            exec bash "${SCRIPT_DIR}/install.sh" --install --app-path "$APP_PATH"
        fi
    fi
fi

# ---------- 目录写权限检查与按需 sudo 提权 ----------
# Auto-heal cannot prompt for sudo: a failed write probe is PERMISSION_DENIED (exit 3) and app.asar stays untouched.
if [ "$AUTO_HEAL_RUN" -eq 1 ] && { ! probe_dir_write_error "$RES_DIR" || [ ! -w "$ASAR_PATH" ]; }; then
    AUTOHEAL_RESULT="PERMISSION_DENIED"
    warn "$(format_write_permission_hint "${WRITE_PROBE_ERR:-EACCES}" "$RES_DIR")"
    warn "已保持 app.asar 不变。请双击 install.command 或在终端运行 ./install.sh --install 重新安装。"
    exit 3
fi
if ! probe_dir_write_error "$RES_DIR" || [ ! -w "$ASAR_PATH" ]; then
    PERM_ERR="${WRITE_PROBE_ERR:-EACCES}"
    if [ "$PERM_ERR" = "EPERM" ] || [ "$PERM_ERR" = "EROFS" ]; then
        die_permission "$PERM_ERR" "$RES_DIR"
    fi
    if [ "${EUID:-$(id -u)}" -ne 0 ]; then
        if [ "$NON_INTERACTIVE" -eq 1 ]; then
            die_permission "EACCES" "$RES_DIR"
        fi
        warn "目标应用目录 (${RES_DIR}) 需要管理员权限写入，正在请求 sudo 授权..."
        exec sudo -E bash "$0" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
    else
        die_permission "$PERM_ERR" "$ASAR_PATH"
    fi
fi

# ---------- 检测并优雅关闭运行中的 Antigravity 进程 ----------
WAS_RUNNING=0
check_and_quit_running_app() {
    local pids=()
    while IFS= read -r p; do
        [ -n "$p" ] && pids+=("$p")
    done < <(pgrep -f "${APP_PATH}/Contents/MacOS/Antigravity" 2>/dev/null || true)

    if [ "${#pids[@]}" -eq 0 ]; then
        return 0
    fi

    WAS_RUNNING=1
    if [ "$NON_INTERACTIVE" -eq 1 ]; then
        info "非交互模式 (--non-interactive)：保持当前运行中的 Antigravity 会话不中断，下次重启客户端即生效。"
        return 0
    fi

    warn "检测到目标 Antigravity 正在运行（${#pids[@]} 个关联进程）。"
    read -r -p "是否自动关闭它并继续？(Y/N) [默认 Y]: " QUIT_ANS || QUIT_ANS="Y"
    if [ -z "$QUIT_ANS" ] || [[ "$QUIT_ANS" =~ ^[Yy] ]]; then
        info "正在请求 Antigravity 优雅退出..."
        osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
        for _ in {1..20}; do
            if ! pgrep -f "${APP_PATH}/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
                break
            fi
            sleep 0.25
        done
        if pgrep -f "${APP_PATH}/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
            pkill -TERM -f "${APP_PATH}/Contents/MacOS/Antigravity" 2>/dev/null || true
            for _ in {1..12}; do
                if ! pgrep -f "${APP_PATH}/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
                    break
                fi
                sleep 0.25
            done
        fi
        ok "已关闭 Antigravity"
    else
        die "请手动关闭 Antigravity 后重新运行本脚本。"
    fi
}

check_and_quit_running_app

# ---------- 卸载流程 ----------
# 只依据 hook 标记决定是否改写 app.asar：找不到锚点通常说明宿主已升级，绝不能用旧备份覆盖新版客户端。
if [ "$MODE" = "uninstall" ]; then
    info "正在执行卸载与原厂状态还原..."
    ASAR_INSPECT_JSON="$(run_asar_engine inspect "$ASAR_PATH" --json)" \
        || die "无法解析当前 app.asar，已保持原文件不变。请运行 ./install.sh --doctor 查看诊断信息。"
    ASAR_HAS_HOOK=0
    for HOOK_FLAG in hasCurrentHook hasOutdatedHook hasLegacyHook; do
        HOOK_FLAG_VALUE="$(json_bool_field "$ASAR_INSPECT_JSON" "$HOOK_FLAG")" \
            || die "无法识别 app.asar 的检测结果，已保持原文件不变。请运行 ./install.sh --doctor 查看诊断信息。"
        if [ "$HOOK_FLAG_VALUE" = "true" ]; then
            ASAR_HAS_HOOK=1
        fi
    done

    if [ "$ASAR_HAS_HOOK" -eq 1 ]; then
        TMP_RESTORE="${ASAR_PATH}.restore.tmp"
        rm -f "$TMP_RESTORE"
        if run_asar_engine strip "$ASAR_PATH" "$TMP_RESTORE" >/dev/null \
            && run_asar_engine verify-clean "$TMP_RESTORE" >/dev/null; then
            replace_asar_atomically "$TMP_RESTORE"
            remove_stock_backup
            ok "已从当前 app.asar 无损剥离主题钩子（保留当前客户端版本），并清理原厂备份"
        else
            rm -f "$TMP_RESTORE"
            warn "逆向剥离当前 app.asar 失败，正在检查原厂备份是否属于当前客户端版本..."
            if ! stock_backup_matches_host; then
                die "无法安全还原 app.asar：剥离失败，且没有与当前客户端版本一致的原厂备份。已保持 app.asar 不变，请重新安装 Antigravity 客户端。"
            fi
            if cp -f "$BACKUP_PATH" "$TMP_RESTORE" \
                && run_asar_engine verify-clean "$TMP_RESTORE" >/dev/null \
                && [ "$(file_sha256 "$TMP_RESTORE")" = "$STOCK_META_SHA" ]; then
                replace_asar_atomically "$TMP_RESTORE"
                remove_stock_backup
                ok "已从同版本原厂备份还原 app.asar 并清理备份"
            else
                rm -f "$TMP_RESTORE"
                die "原厂备份复制后校验失败，已保持 app.asar 不变。请重新安装 Antigravity 客户端。"
            fi
        fi
    elif [ -f "$BACKUP_PATH" ] || [ -f "$BACKUP_META_PATH" ]; then
        remove_stock_backup
        warn "当前 app.asar 未检测到主题钩子（客户端可能已升级），已跳过还原以避免版本降级，并清理过期的原厂备份。"
    else
        ok "当前 app.asar 已是原厂纯净状态"
    fi

    if [ -d "$APP_THEME_DIR" ]; then
        rm -rf "$APP_THEME_DIR"
        ok "已删除 ${APP_THEME_DIR}"
    fi

    # Real (non-sandbox) apps also lose the user theme dir. Agents are booted out before the engine
    # dir is deleted, so none is left pointing at a missing script.
    if ! is_sandbox_app_path && [ -d "$USER_THEME_DIR" ]; then
        rm -rf "$USER_THEME_DIR"
        ok "已删除 ${USER_THEME_DIR}"
    fi
    if agent_ops_allowed; then
        remove_launch_agents || true
    fi
    if engine_ops_allowed && remove_engine_dir; then
        ok "已删除自动恢复引擎目录 ${ENGINE_DIR}"
    fi

    echo ""
    ok "卸载完成。重启 Antigravity 即恢复原版外观。"
    exit 0
fi

# ---------- 安装流程：1) 预检 app.asar ----------
ASAR_STATE="$(run_asar_engine inspect "$ASAR_PATH")" || die "解析 app.asar 失败或未找到注入锚点（客户端结构可能已变化，可运行 ./install.sh --doctor 查看诊断信息），已取消修改。"

# ---------- 安装流程：2) 原厂备份与逆向剥离自愈 ----------
mkdir -p "$BACKUP_DIR"
fix_user_ownership "$BACKUP_DIR"

if [ "$ASAR_STATE" = "CLEAN" ]; then
    if [ -f "$BACKUP_PATH" ]; then
        CUR_HASH="$(file_sha256 "$ASAR_PATH")"
        BAK_HASH="$(file_sha256 "$BACKUP_PATH")"
        if [ "$CUR_HASH" != "$BAK_HASH" ]; then
            write_stock_backup_atomically "$ASAR_PATH"
            ok "检测到客户端版本已更新，已同步刷新原厂备份 -> ${BACKUP_PATH}"
        else
            if [ ! -f "$BACKUP_META_PATH" ]; then
                write_stock_backup_metadata
            fi
            ok "原厂备份已存在且哈希一致 -> ${BACKUP_PATH}"
        fi
    else
        write_stock_backup_atomically "$ASAR_PATH"
        ok "已备份原版 app.asar -> ${BACKUP_PATH}"
    fi
else
    NEED_HEAL=0
    if [ ! -f "$BACKUP_PATH" ]; then
        NEED_HEAL=1
    else
        BAK_STATE="$(run_asar_engine inspect "$BACKUP_PATH" 2>/dev/null || echo "ERROR")"
        if [ "$BAK_STATE" != "CLEAN" ]; then
            NEED_HEAL=1
        fi
    fi

    if [ "$NEED_HEAL" -eq 1 ]; then
        info "检测到 app.asar 已注入但原厂备份缺失，正在执行逆向剥离自愈重建备份..."
        TMP_STOCK="${BACKUP_PATH}.tmp.$$"
        rm -f "$TMP_STOCK"
        if run_asar_engine strip "$ASAR_PATH" "$TMP_STOCK" >/dev/null \
            && run_asar_engine verify-clean "$TMP_STOCK" >/dev/null; then
            if ! mv -f "$TMP_STOCK" "$BACKUP_PATH"; then
                rm -f "$TMP_STOCK"
                die "原子替换重建的原厂备份失败，原备份保持不变 (${BACKUP_PATH})。"
            fi
            fix_user_ownership "$BACKUP_PATH"
            write_stock_backup_metadata
            ok "已通过自愈引擎重建原厂纯净备份 -> ${BACKUP_PATH}"
        else
            rm -f "$TMP_STOCK"
            die "逆向剥离重建原厂备份失败，已保持现有备份不变 (${BACKUP_PATH})。"
        fi
    else
        if [ ! -f "$BACKUP_META_PATH" ]; then
            write_stock_backup_metadata
        fi
        ok "原厂纯净备份校验正常 -> ${BACKUP_PATH}"
    fi
fi

# ---------- 安装流程：3) 分发主题文件到双目录 ----------
mkdir -p "$APP_THEME_DIR"
mkdir -p "$USER_THEME_DIR"
for f in "${PAYLOADS[@]}"; do
    SRC_FILE="$(resolve_payload_file "$f")" || die "无法定位主题载荷文件: ${f}"
    cp -f "$SRC_FILE" "${APP_THEME_DIR}/${f}"
    cp -f "$SRC_FILE" "${USER_THEME_DIR}/${f}"
done
fix_user_ownership "$USER_DATA_DIR"
ok "主题文件已分发至双目录:"
printf "${C_GRAY}    1) %s${C_RESET}\n" "$APP_THEME_DIR"
printf "${C_GRAY}    2) %s${C_RESET}\n" "$USER_THEME_DIR"

# ---------- 安装流程：4) 注入跨平台 Hook 到 app.asar (保留 Info.plist 与签名不动) ----------
TMP_ASAR="${ASAR_PATH}.tmp.$$"
rm -f "$TMP_ASAR"

if INJECT_OUT="$(run_asar_engine inject "$ASAR_PATH" "$TMP_ASAR")"; then
    if run_asar_engine verify-patched "$TMP_ASAR" >/dev/null 2>&1; then
        if mv -f "$TMP_ASAR" "$ASAR_PATH"; then
            DELTA_BYTES="${INJECT_OUT#INJECT_OK:}"
            ok "app.asar 注入完成（净增 ${DELTA_BYTES} 字节，保留原始 Info.plist 与 Mach-O 签名）"
        else
            rm -f "$TMP_ASAR"
            die "替换 app.asar 失败（原 app.asar 未被改动，无需回滚）。"
        fi
    else
        rm -f "$TMP_ASAR"
        die "临时文件完整性自检失败，已取消替换（原 app.asar 未被改动，无需回滚）。"
    fi
else
    rm -f "$TMP_ASAR"
    die "构建 app.asar 补丁失败（原 app.asar 未被改动，无需回滚）。"
fi

# ---------- 安装流程：5) 最终线上只读自检 ----------
if run_asar_engine verify-patched "$ASAR_PATH" >/dev/null 2>&1; then
    ok "最终自检通过：跨平台 Hook 已就绪且 SHA256 整包与 4MB 分块哈希一致"
else
    if [ -f "$BACKUP_PATH" ]; then
        TMP_ROLLBACK="${ASAR_PATH}.rollback.tmp.$$"
        BAK_HASH="$(file_sha256 "$BACKUP_PATH" 2>/dev/null || true)"
        rm -f "$TMP_ROLLBACK"
        if cp -f "$BACKUP_PATH" "$TMP_ROLLBACK" \
            && [ -n "$BAK_HASH" ] \
            && [ "$(file_sha256 "$TMP_ROLLBACK" 2>/dev/null || true)" = "$BAK_HASH" ] \
            && mv -f "$TMP_ROLLBACK" "$ASAR_PATH"; then
            warn "已从原厂备份自动回滚 app.asar。"
            die "最终自检未通过，已回滚修改。"
        else
            rm -f "$TMP_ROLLBACK"
            die "最终自检未通过，且自动回滚失败。请手动执行: cp \"${BACKUP_PATH}\" \"${ASAR_PATH}\""
        fi
    fi
    die "最终自检未通过（未找到原厂备份，请手动恢复 app.asar 或重新安装 Antigravity）。"
fi

# ---------- Install step 6: refresh the engine dir and repoint auto-heal agents at it ----------
# Auto-heal itself never syncs: it may run from an old extracted folder and would downgrade the engine.
if [ "$AUTO_HEAL_RUN" -eq 0 ]; then
    refresh_engine_and_agents
fi
AUTOHEAL_RESULT="HEALED"

echo ""
printf "${C_CYAN}================ 安装完成 ================${C_RESET}\n"
echo " 启动或重启 Antigravity，点击右上角主题按钮即可切换 7 大天体系列（Orbital / Prism / Zenith / Lagoon / Solar / Nova / Nebula）× 深浅共 14 款毛玻璃主题。"
echo " 卸载方式：双击 uninstall.command 或运行 ./install.sh --uninstall"
printf "${C_CYAN}==========================================${C_RESET}\n"

if [ "$NON_INTERACTIVE" -eq 0 ] && [ "$WAS_RUNNING" -eq 1 ]; then
    read -r -p "是否立即重新启动 Antigravity？(Y/N) [默认 Y]: " RELAUNCH_ANS || RELAUNCH_ANS="Y"
    if [ -z "$RELAUNCH_ANS" ] || [[ "$RELAUNCH_ANS" =~ ^[Yy] ]]; then
        open "$APP_PATH" >/dev/null 2>&1 || true
        ok "已启动 Antigravity"
    fi
fi
