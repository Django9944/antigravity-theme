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
PY_PATCHER_SCRIPT="${SCRIPT_DIR}/core/asar_patcher.py"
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
HOOK_VERSION="$(read_manifest_field "hookVersion" "v3")"
EXPECTED_PATCH_STATE="PATCHED_$(printf '%s' "$HOOK_VERSION" | tr '[:lower:]' '[:upper:]')"
PAYLOAD_DIR="$(read_manifest_field "payloadDir" "dist/runtime")"
RELEASES_URL="https://github.com/${REPO}/releases/latest"
PAYLOADS=("current.css" "current.js")

MODE="install"
CUSTOM_APP_PATH=""
NON_INTERACTIVE=0
PAYLOAD_POLICY_ARG=""
IS_LOCK_OWNER=0
LOCK_DIR_PATH=""
LOCK_OWNER_TOKEN=""
TMP_UPD_DIR=""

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

resolve_installer_lang() {
    local raw="${AGT_LANG:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}"
    raw="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
    case "$raw" in
        zh|zh_*|zh-*) printf 'zh\n' ;;
        *) printf 'en\n' ;;
    esac
}

INSTALLER_LANG="$(resolve_installer_lang)"

#region I18nEn
msg_template_en() {
    case "$1" in
        usage_header) printf '%s' 'Usage: {0} [options]' ;;
        usage_options_title) printf '%s' 'Options:' ;;
        usage_opt_install) printf '%s' '  --install              Install or repair Antigravity theme patch (default)' ;;
        usage_opt_uninstall) printf '%s' '  --uninstall, -u        Uninstall theme patch and restore stock app.asar' ;;
        usage_opt_check_update) printf '%s' '  --check-update         Check latest GitHub release ({0}) and offer update' ;;
        usage_opt_update) printf '%s' '  --update               Download, verify, and hot-patch or reinstall latest release' ;;
        usage_opt_doctor) printf '%s' '  --doctor               Read-only ASAR compatibility, anchor, and integrity check' ;;
        usage_opt_enable_ah) printf '%s' '  --enable-auto-heal     Enable macOS LaunchAgent to re-apply hook after host updates' ;;
        usage_opt_disable_ah) printf '%s' '  --disable-auto-heal    Disable and remove the auto-heal LaunchAgent' ;;
        usage_opt_auto_heal) printf '%s' '  --auto-heal            Silently inspect and heal after host update (LaunchAgent use)' ;;
        usage_opt_app_path) printf '%s' '  --app-path <path>      Specify Antigravity.app path (auto-detected by default)' ;;
        usage_opt_payload_policy) printf '%s' '  --payload-policy=<val> Set payload integrity policy: record (default) or block (--strict-payload)' ;;
        usage_opt_non_interactive) printf '%s' '  --non-interactive, -y  Skip interactive prompts; do not quit or relaunch running app' ;;
        usage_opt_help) printf '%s' '  --help, -h             Show this help message' ;;
        err_app_path_missing) printf '%s' '--app-path requires a path argument' ;;
        err_payload_policy_missing) printf '%s' '--payload-policy requires record or block' ;;
        err_invalid_payload_policy) printf '%s' 'Invalid payload policy: {0} (expected record or block)' ;;
        err_write_lock_timeout) printf '%s' 'Timed out waiting for write lock: {0}' ;;
        err_payload_block_verify) printf '%s' 'Payload integrity verification failed under block policy; aborted before patching app.asar.' ;;
        err_protocol_mismatch) printf '%s' 'ASAR hook protocol is newer than this installer supports; install from a newer release of antigravity-theme.' ;;
        err_payload_stage_fail) printf '%s' 'Failed to stage or verify theme payloads; rolled back previous files.' ;;
        err_unknown_arg) printf '%s' 'Unknown option: {0} (run --help for usage)' ;;
        warn_engine_foreign) printf '%s' 'Engine directory exists and was not created by this theme; skipped sync: {0}' ;;
        warn_engine_tmpdir) printf '%s' 'Failed to create temporary directory under {0}; skipped engine sync.' ;;
        warn_engine_verify) printf '%s' 'Engine directory copy verification failed (missing files or shell syntax error); kept existing directory.' ;;
        warn_engine_replace) printf '%s' 'Failed to replace engine directory {0}; kept existing content.' ;;
        warn_engine_restore) printf '%s' 'Failed to replace engine directory {0}; restored previous content.' ;;
        ok_engine_synced) printf '%s' 'Synced auto-heal engine directory -> {0}' ;;
        warn_engine_delete_foreign) printf '%s' 'Engine directory was not created by this theme; skipped removal: {0}' ;;
        warn_plist_lint) printf '%s' 'Generated LaunchAgent plist failed plutil -lint validation; kept existing configuration.' ;;
        warn_bootstrap_failed) printf '%s' 'launchctl bootstrap gui/{0} failed ({1}); LaunchAgent will take effect on next login.' ;;
        ok_agent_removed) printf '%s' 'Disabled and removed auto-heal LaunchAgent ({0})' ;;
        ok_legacy_agent_removed) printf '%s' 'Also removed legacy LaunchAgent ({0})' ;;
        ok_agent_migrated) printf '%s' 'Updated auto-heal LaunchAgent to run engine script ({0})' ;;
        warn_agent_migrate_failed) printf '%s' 'Failed to update auto-heal LaunchAgent; run ./install.sh --enable-auto-heal to retry.' ;;
        info_checking_update) printf '%s' 'Checking latest GitHub release ({0})...' ;;
        label_recent) printf '%s' 'recent' ;;
        err_missing_curl) printf '%s' 'curl not found; please open directly: {0}' ;;
        warn_check_update_failed) printf '%s' 'Update check failed (unable to reach remote release info or no published release yet).' ;;
        hint_open_browser) printf '%s' 'You can open the releases page directly in your browser:' ;;
        ok_new_version) printf '%s' 'Update available: {0} (current: {1})' ;;
        label_published_at) printf '%s' 'Published: {0}' ;;
        label_release_notes) printf '%s' 'Release notes:' ;;
        prompt_update_choice) printf '%s' 'Download, verify, and update now? (Y=Update / B=Open browser / N=Cancel) [default Y]: ' ;;
        ok_browser_opened) printf '%s' 'Opened releases page in default browser.' ;;
        ok_up_to_date) printf '%s' 'Already on the latest version ({0}).' ;;
        err_custom_path_missing) printf '%s' 'Contents/Resources/app.asar not found under specified path: {0}' ;;
        warn_app_not_found_default) printf '%s' 'Antigravity client not found at default location (/Applications/Antigravity.app).' ;;
        prompt_drag_app) printf '%s' 'Drag Antigravity.app here and press Enter (or press Enter to exit): ' ;;
        err_app_not_found) printf '%s' 'Antigravity.app not found. Verify the official Antigravity client is installed.' ;;
        ok_client_located) printf '%s' 'Located client: {0}' ;;
        err_missing_manifest) printf '%s' 'Missing manifest.json — run this script from the complete theme package directory.' ;;
        err_missing_payload) printf '%s' 'Missing theme payload {0} (run pnpm build first or use the full release bundle).' ;;
        err_no_runtime) printf '%s' 'No usable Node.js runtime or Python 3 found to process app.asar.' ;;
        err_missing_py_patcher) printf '%s' 'Missing Python fallback engine: {0}' ;;
        warn_meta_skip) printf '%s' 'Unable to hash stock backup; skipped backup metadata (uninstall will rely on hook stripping).' ;;
        err_sha_backup) printf '%s' 'Unable to compute SHA-256 of {0}; cancelled writing stock backup (existing backup unchanged).' ;;
        err_bak_tmp_write) printf '%s' 'Failed to write temporary stock backup; kept existing backup unchanged ({0}).' ;;
        err_bak_sha_mismatch) printf '%s' 'Temporary stock backup SHA-256 mismatch; aborted replacement (existing backup unchanged).' ;;
        err_bak_replace) printf '%s' 'Failed to atomically replace stock backup; existing backup unchanged ({0}).' ;;
        warn_bak_missing) printf '%s' 'Stock backup not found ({0}).' ;;
        warn_bak_meta_missing) printf '%s' 'Stock backup metadata missing ({0}); cannot confirm host version match.' ;;
        warn_bak_ver_mismatch) printf '%s' 'Stock backup host version ({0}) does not match current host ({1}).' ;;
        warn_bak_sha_mismatch) printf '%s' 'Stock backup SHA-256 does not match its metadata.' ;;
        warn_bak_verify_clean) printf '%s' 'Stock backup failed verify-clean check.' ;;
        err_replace_asar) printf '%s' 'Failed to replace app.asar; original file remains unchanged.' ;;
        ok_sandbox_skip_disable) printf '%s' 'Sandbox mode: skipped disabling real LaunchAgent.' ;;
        ok_agent_not_enabled) printf '%s' 'Auto-heal LaunchAgent is not currently enabled.' ;;
        err_engine_sync_abort) printf '%s' 'Failed to sync auto-heal engine directory; aborted enabling auto-heal.' ;;
        ok_sandbox_skip_enable) printf '%s' 'Sandbox mode: skipped creating real LaunchAgent.' ;;
        err_engine_script_missing) printf '%s' 'Missing install.sh in engine directory ({0}); aborted enabling auto-heal.' ;;
        err_plist_write_abort) printf '%s' 'Failed to write LaunchAgent plist ({0}); aborted enabling auto-heal.' ;;
        ok_agent_migrated_short) printf '%s' 'Migrated and removed legacy LaunchAgent ({0})' ;;
        ok_autoheal_enabled) printf '%s' 'Enabled host-update auto-heal LaunchAgent ({0})' ;;
        label_watch_target) printf '%s' 'Watch target : {0}' ;;
        label_engine_script) printf '%s' 'Engine script: {0}' ;;
        label_disable_cmd) printf '%s' 'Disable cmd  : ./install.sh --disable-auto-heal' ;;
        notify_autoheal_anchor_missing) printf '%s' 'Antigravity {0} anchor changed; auto-heal skipped. Run check-update.command or ./install.sh --update.' ;;
        notify_autoheal_perm_denied) printf '%s' 'Auto-heal cannot write Antigravity.app (App Management or read-only volume); double-click install.command to reinstall.' ;;
        notify_autoheal_generic) printf '%s' 'Auto-heal failed; run ./install.sh --doctor for diagnostics.' ;;
        hint_eperm) printf '%s' 'Cannot write {0} (EPERM / Operation not permitted): macOS may be missing App Management permission. Enable access under System Settings -> Privacy & Security -> App Management for your terminal app and retry.' ;;
        hint_erofs) printf '%s' 'Cannot write {0} (EROFS / Read-only file system): target is on a read-only volume (e.g., running directly from a DMG) or protected by SIP. Move Antigravity.app into /Applications first.' ;;
        hint_eacces) printf '%s' 'Cannot write {0} (EACCES / Permission denied): insufficient permissions. Run with sudo (e.g., sudo ./install.sh --install) or check directory permissions.' ;;
        hint_perm_generic) printf '%s' 'Cannot write {0} ({1}): insufficient permissions or write rejected by OS. Check App Management permission, directory permissions, or read-only volume state.' ;;
        reason_anchor_missing) printf '%s' 'Injection anchor not found' ;;
        reason_asar_unparseable) printf '%s' 'Unable to parse app.asar' ;;
        warn_ah_retry) printf '%s' '{0} (inspect {1}/3); host may still be writing app.asar, retrying in {2}s...' ;;
        warn_ah_retry_done) printf '%s' '{0} (inspect {1}/3); stopped retrying.' ;;
        warn_ah_anchor_skip) printf '%s' 'Antigravity updated with a changed anchor; safely skipped auto-heal. Run ./install.sh --update to update the theme pack.' ;;
        err_ah_unparseable) printf '%s' 'Unable to parse current app.asar; skipped auto-heal. Run ./install.sh --doctor for diagnostics.' ;;
        info_ah_restoring) printf '%s' 'Detected host update overwrote app.asar ({0}); silently restoring theme hook...' ;;
        err_update_needs_node) printf '%s' 'Self-update requires Node.js / built-in Antigravity runtime.' ;;
        err_missing_updater) printf '%s' 'Missing updater engine core/updater.js — run from the complete theme package directory.' ;;
        info_upd_checking) printf '%s' 'Checking and fetching latest release ({0})...' ;;
        err_upd_check_failed) printf '%s' 'Update check failed; check your network connection.' ;;
        label_upd_notes) printf '%s' 'Release notes ({0}):' ;;
        info_upd_downloading) printf '%s' 'Found new version {0}; downloading and verifying signature & SHA256SUMS.txt...' ;;
        err_upd_dl_failed) printf '%s' 'Download, Ed25519 signature, or SHA256 verification failed; update aborted.' ;;
        err_upd_sig_failed) printf '%s' 'Downloaded bundle failed Ed25519 signature or SHA256SUMS.txt verification; update aborted.' ;;
        ok_upd_verified) printf '%s' 'Verified Ed25519 signature (key={0}) and ZIP checksums (SHA256SUMS.txt)' ;;
        info_upd_hot) printf '%s' 'Hook unchanged; performing zero-restart hot update...' ;;
        ok_upd_hot_done) printf '%s' 'Hot update complete: {0} -> {1}! Press Cmd + R in Antigravity to reload immediately.' ;;
        info_upd_reinject) printf '%s' 'app.asar re-injection required (hookChanged={0}, state={1}); syncing files and reinstalling...' ;;
        warn_ah_keep_asar) printf '%s' 'Kept app.asar untouched. Double-click install.command or run ./install.sh --install to reinstall.' ;;
        warn_need_sudo) printf '%s' 'Target app directory ({0}) requires administrator privileges; requesting sudo...' ;;
        info_noninteractive_running) printf '%s' 'Non-interactive mode (--non-interactive): leaving running Antigravity open; restart client to apply.' ;;
        warn_app_running) printf '%s' 'Detected Antigravity running in target location ({0} processes).' ;;
        prompt_quit_app) printf '%s' 'Quit Antigravity automatically and continue? (Y/N) [default Y]: ' ;;
        info_quitting_app) printf '%s' 'Requesting Antigravity to quit gracefully...' ;;
        ok_app_closed) printf '%s' 'Closed Antigravity' ;;
        err_quit_manual) printf '%s' 'Please close Antigravity manually and rerun this script.' ;;
        info_uninstalling) printf '%s' 'Uninstalling theme and restoring original state...' ;;
        err_uninst_unparseable) printf '%s' 'Unable to parse current app.asar; left untouched. Run ./install.sh --doctor for diagnostics.' ;;
        err_uninst_bad_inspect) printf '%s' 'Unrecognized app.asar inspect result; left untouched. Run ./install.sh --doctor for diagnostics.' ;;
        ok_uninst_stripped) printf '%s' 'Stripped theme hook from app.asar (kept current client version) and cleaned stock backup' ;;
        warn_uninst_strip_failed) printf '%s' 'Failed to strip hook from current app.asar; checking whether stock backup matches current host version...' ;;
        err_uninst_no_safe_bak) printf '%s' 'Cannot safely restore app.asar: strip failed and no stock backup matches current host version. Left app.asar untouched; reinstall Antigravity.' ;;
        ok_uninst_restored_bak) printf '%s' 'Restored app.asar from matching stock backup and cleaned backup' ;;
        err_uninst_bak_corrupt) printf '%s' 'Copied stock backup failed verification; left app.asar untouched. Reinstall Antigravity.' ;;
        warn_uninst_no_hook_stale) printf '%s' 'No theme hook found in app.asar (client may have updated); skipped restore to prevent downgrade and removed stale backup.' ;;
        ok_uninst_already_clean) printf '%s' 'Current app.asar is already clean stock' ;;
        ok_deleted_path) printf '%s' 'Removed {0}' ;;
        ok_deleted_engine) printf '%s' 'Removed auto-heal engine directory {0}' ;;
        ok_uninst_done) printf '%s' 'Uninstall complete. Restart Antigravity to restore native appearance.' ;;
        err_inst_unparseable) printf '%s' 'Failed to parse app.asar or anchor not found (host structure may have changed; run ./install.sh --doctor); no changes made.' ;;
        ok_bak_refreshed) printf '%s' 'Host client updated; refreshed stock backup -> {0}' ;;
        ok_bak_verified) printf '%s' 'Stock backup exists and hash matches -> {0}' ;;
        ok_bak_created) printf '%s' 'Backed up stock app.asar -> {0}' ;;
        info_bak_healing) printf '%s' 'Patched app.asar found without stock backup; rebuilding clean backup via hook strip...' ;;
        err_bak_heal_replace) printf '%s' 'Failed to atomically store rebuilt stock backup; existing backup unchanged ({0}).' ;;
        ok_bak_healed) printf '%s' 'Rebuilt clean stock backup -> {0}' ;;
        err_bak_heal_failed) printf '%s' 'Failed to rebuild stock backup via strip; existing backup unchanged ({0}).' ;;
        ok_bak_ok) printf '%s' 'Stock backup integrity verified -> {0}' ;;
        err_payload_locate) printf '%s' 'Unable to locate payload file: {0}' ;;
        ok_legacy_app_theme_cleaned) printf '%s' 'Cleaned legacy app-bundle theme directory: {0}' ;;
        ok_payloads_deployed) printf '%s' 'Deployed theme payloads to user data directory: {0}' ;;
        ok_injected) printf '%s' 'app.asar patched (+{0} bytes net; original Info.plist & Mach-O signature preserved)' ;;
        err_inject_replace) printf '%s' 'Failed to replace app.asar (original app.asar untouched, no rollback needed).' ;;
        err_inject_tmp_verify) printf '%s' 'Temporary ASAR failed integrity verification; aborted (original app.asar untouched, no rollback needed).' ;;
        err_inject_build) printf '%s' 'Failed to build patched app.asar (original app.asar untouched, no rollback needed).' ;;
        ok_final_verify) printf '%s' 'Final self-check passed: cross-platform hook active with valid whole-file & 4MB integrity hashes' ;;
        warn_rolled_back) printf '%s' 'Automatically rolled back app.asar from stock backup.' ;;
        err_final_rolled_back) printf '%s' 'Final self-check failed; changes have been rolled back.' ;;
        err_final_rollback_failed) printf '%s' 'Final self-check failed and auto-rollback failed. Run manually: cp "{0}" "{1}"' ;;
        err_final_no_backup) printf '%s' 'Final self-check failed (no stock backup found; restore app.asar manually or reinstall Antigravity).' ;;
        banner_done_title) printf '%s' '================ Installation Complete ================' ;;
        banner_done_body) printf '%s' ' Launch or restart Antigravity and click the top-right theme capsule to switch 7 celestial families (14 Dark/Light variants) or Stock.' ;;
        banner_done_uninstall) printf '%s' ' Uninstall: double-click uninstall.command or run ./install.sh --uninstall' ;;
        banner_done_footer) printf '%s' '=======================================================' ;;
        prompt_relaunch) printf '%s' 'Relaunch Antigravity now? (Y/N) [default Y]: ' ;;
        ok_app_launched) printf '%s' 'Launched Antigravity' ;;
        *) return 1 ;;
    esac
}
#endregion I18nEn

#region I18nZh
msg_template_zh() {
    case "$1" in
        usage_header) printf '%s' '用法: {0} [选项]' ;;
        usage_options_title) printf '%s' '选项:' ;;
        usage_opt_install) printf '%s' '  --install              安装或修复 Antigravity 主题补丁 (默认)' ;;
        usage_opt_uninstall) printf '%s' '  --uninstall, -u        卸载主题补丁并还原原厂 app.asar' ;;
        usage_opt_check_update) printf '%s' '  --check-update         检查 GitHub 最新发行版 ({0})，支持一键在线更新' ;;
        usage_opt_update) printf '%s' '  --update               自动下载校验最新 Release 并智能热更新/重注入' ;;
        usage_opt_doctor) printf '%s' '  --doctor               只读诊断当前 Antigravity 的 app.asar 兼容性与注入状态' ;;
        usage_opt_enable_ah) printf '%s' '  --enable-auto-heal     启用 macOS LaunchAgent 监听 app.asar，宿主升级后自动恢复主题' ;;
        usage_opt_disable_ah) printf '%s' '  --disable-auto-heal    停用并移除宿主升级自动恢复监听' ;;
        usage_opt_auto_heal) printf '%s' '  --auto-heal            静默执行一次宿主升级检测与自愈重注入 (供 LaunchAgent 调用)' ;;
        usage_opt_app_path) printf '%s' '  --app-path <path>      指定 Antigravity.app 路径 (默认自动探测)' ;;
        usage_opt_payload_policy) printf '%s' '  --payload-policy=<val> 设置载荷完整性策略：record (默认) 或 block (--strict-payload)' ;;
        usage_opt_non_interactive) printf '%s' '  --non-interactive, -y  非交互静默模式 (跳过确认、不关闭或重启正在运行的客户端)' ;;
        usage_opt_help) printf '%s' '  --help, -h             显示帮助信息' ;;
        err_app_path_missing) printf '%s' '--app-path 需要指定路径参数' ;;
        err_payload_policy_missing) printf '%s' '--payload-policy 需要指定 record 或 block' ;;
        err_invalid_payload_policy) printf '%s' '无效的载荷策略: {0} (仅支持 record 或 block)' ;;
        err_write_lock_timeout) printf '%s' '等待写锁超时: {0}' ;;
        err_payload_block_verify) printf '%s' 'block 策略下写后载荷完整性校验失败，已在修改 app.asar 前终止并回滚。' ;;
        err_protocol_mismatch) printf '%s' '检测到 app.asar 内置 Hook 协议版本高于当前安装器支持上限，请使用最新版 antigravity-theme 重新安装或卸载。' ;;
        err_payload_stage_fail) printf '%s' '暂存或替换载荷文件失败，已回滚原有文件。' ;;
        err_unknown_arg) printf '%s' '未知参数: {0} (使用 --help 查看用法)' ;;
        warn_engine_foreign) printf '%s' '引擎目录已存在且不是本主题创建的，已跳过同步：{0}' ;;
        warn_engine_tmpdir) printf '%s' '无法在 {0} 中创建临时目录，已跳过引擎目录同步。' ;;
        warn_engine_verify) printf '%s' '引擎目录副本校验失败（文件缺失或 install.sh 语法错误），已保留原有引擎目录。' ;;
        warn_engine_replace) printf '%s' '无法替换引擎目录 {0}，已保留原有内容。' ;;
        warn_engine_restore) printf '%s' '无法替换引擎目录 {0}，已恢复原有内容。' ;;
        ok_engine_synced) printf '%s' '已同步自动恢复引擎目录 -> {0}' ;;
        warn_engine_delete_foreign) printf '%s' '引擎目录不是本主题创建的，已跳过删除：{0}' ;;
        warn_plist_lint) printf '%s' '生成的 LaunchAgent plist 未通过 plutil -lint 校验，已保留原有配置。' ;;
        warn_bootstrap_failed) printf '%s' 'launchctl bootstrap gui/{0} 失败（{1}），LaunchAgent 将在下次登录时生效。' ;;
        ok_agent_removed) printf '%s' '已停用并移除宿主升级自动恢复监听 ({0})' ;;
        ok_legacy_agent_removed) printf '%s' '已同时清理旧版 LaunchAgent ({0})' ;;
        ok_agent_migrated) printf '%s' '自动恢复 LaunchAgent 已改为运行引擎目录中的脚本 ({0})' ;;
        warn_agent_migrate_failed) printf '%s' '改写自动恢复 LaunchAgent 失败，请运行 ./install.sh --enable-auto-heal 重试。' ;;
        info_checking_update) printf '%s' '正在检测 GitHub 最新发行版 ({0})...' ;;
        label_recent) printf '%s' '近期' ;;
        err_missing_curl) printf '%s' '未找到 curl 命令，请直接访问: {0}' ;;
        warn_check_update_failed) printf '%s' '检查更新失败（无法获取远端版本信息，或仓库尚未发布正式 Release）。' ;;
        hint_open_browser) printf '%s' '您也可以随时直接在浏览器中访问：' ;;
        ok_new_version) printf '%s' '发现新版本：{0} （当前版本：{1}）' ;;
        label_published_at) printf '%s' '发布时间：{0}' ;;
        label_release_notes) printf '%s' '更新内容描述：' ;;
        prompt_update_choice) printf '%s' '是否立即自动下载校验并更新？(Y=自动更新 / B=仅打开浏览器 / N=取消) [默认 Y]: ' ;;
        ok_browser_opened) printf '%s' '已调起默认浏览器打开发布页面。' ;;
        ok_up_to_date) printf '%s' '当前已是最新版本 ({0})，无需更新。' ;;
        err_custom_path_missing) printf '%s' '指定的路径下未找到 Contents/Resources/app.asar: {0}' ;;
        warn_app_not_found_default) printf '%s' '未在默认位置 (/Applications/Antigravity.app) 找到 Antigravity 客户端。' ;;
        prompt_drag_app) printf '%s' '请将 Antigravity.app 拖入终端窗口后按回车（或直接回车退出）: ' ;;
        err_app_not_found) printf '%s' '未找到 Antigravity.app。请确认已安装官方 Antigravity 客户端。' ;;
        ok_client_located) printf '%s' '已定位客户端：{0}' ;;
        err_missing_manifest) printf '%s' '缺少清单文件 manifest.json —— 请在完整的主题包目录内运行本脚本。' ;;
        err_missing_payload) printf '%s' '缺少主题文件 {0}（请先运行 pnpm build 或在完整的发行包目录内运行本脚本）。' ;;
        err_no_runtime) printf '%s' '未找到可用的 Node.js 运行时或 Python 3，无法处理 app.asar。' ;;
        err_missing_py_patcher) printf '%s' '缺少 Python 补丁引擎: {0}' ;;
        warn_meta_skip) printf '%s' '无法计算原厂备份的 SHA-256 或大小，已跳过写入备份元数据（卸载时只依赖逆向剥离）。' ;;
        err_sha_backup) printf '%s' '无法计算 {0} 的 SHA-256，已取消写入原厂备份（原备份保持不变）。' ;;
        err_bak_tmp_write) printf '%s' '写入原厂备份临时文件失败，原备份保持不变 ({0})。' ;;
        err_bak_sha_mismatch) printf '%s' '原厂备份临时文件 SHA-256 校验不一致，已放弃替换（原备份保持不变）。' ;;
        err_bak_replace) printf '%s' '原子替换原厂备份失败，原备份保持不变 ({0})。' ;;
        warn_bak_missing) printf '%s' '未找到原厂备份 ({0})。' ;;
        warn_bak_meta_missing) printf '%s' '原厂备份缺少版本元数据 ({0})，无法确认它属于当前客户端版本。' ;;
        warn_bak_ver_mismatch) printf '%s' '原厂备份记录的客户端版本 ({0}) 与当前客户端版本 ({1}) 不一致或无法确认。' ;;
        warn_bak_sha_mismatch) printf '%s' '原厂备份的 SHA-256 与元数据记录不一致。' ;;
        warn_bak_verify_clean) printf '%s' '原厂备份未通过纯净校验 (verify-clean)。' ;;
        err_replace_asar) printf '%s' '替换 app.asar 失败，原文件保持不变。' ;;
        ok_sandbox_skip_disable) printf '%s' '沙盒测试模式：跳过真实 LaunchAgent 停用。' ;;
        ok_agent_not_enabled) printf '%s' '当前未启用宿主升级自动恢复监听。' ;;
        err_engine_sync_abort) printf '%s' '同步自动恢复引擎目录失败，已取消启用自动恢复。' ;;
        ok_sandbox_skip_enable) printf '%s' '沙盒测试模式：跳过真实 LaunchAgent 创建。' ;;
        err_engine_script_missing) printf '%s' '引擎目录中缺少 install.sh ({0})，已取消启用自动恢复。' ;;
        err_plist_write_abort) printf '%s' '写入 LaunchAgent 失败 ({0})，已取消启用自动恢复。' ;;
        ok_agent_migrated_short) printf '%s' '已迁移并移除旧版 LaunchAgent ({0})' ;;
        ok_autoheal_enabled) printf '%s' '已启用宿主升级自动恢复监听 (LaunchAgent: {0})' ;;
        label_watch_target) printf '%s' '监听目标: {0}' ;;
        label_engine_script) printf '%s' '引擎脚本: {0}' ;;
        label_disable_cmd) printf '%s' '停用命令: ./install.sh --disable-auto-heal' ;;
        notify_autoheal_anchor_missing) printf '%s' 'Antigravity {0} 的注入锚点已变化，已跳过自动恢复。请运行 check-update.command 或 install.sh --update 更新主题包' ;;
        notify_autoheal_perm_denied) printf '%s' '自动恢复无法写入 Antigravity.app（「App 管理」权限或只读卷），请双击 install.command 重新安装主题' ;;
        notify_autoheal_generic) printf '%s' '自动恢复主题失败，请运行 install.sh --doctor 查看诊断信息' ;;
        hint_eperm) printf '%s' '无法写入 {0} (EPERM / Operation not permitted)：可能是 macOS 缺少「App 管理」权限。请打开「系统设置 → 隐私与安全性 → App 管理」，为您使用的终端应用开启权限后重试；若仍被拦截，请检查文件锁定标志或 SIP 状态。' ;;
        hint_erofs) printf '%s' '无法写入 {0} (EROFS / Read-only file system)：目标位于只读卷（如直接从 DMG 镜像运行）或受系统完整性保护 (SIP) 限制。请先将 Antigravity.app 拖入「应用程序」(/Applications) 目录后再重试。' ;;
        hint_eacces) printf '%s' '无法写入 {0} (EACCES / Permission denied)：当前用户缺少写权限。请使用 sudo 运行（例如 sudo ./install.sh --install）或检查目标目录权限。' ;;
        hint_perm_generic) printf '%s' '无法写入 {0} ({1})：权限不足或文件系统拒绝写入，请检查「App 管理」权限、目录权限或只读卷状态。' ;;
        reason_anchor_missing) printf '%s' '未找到注入锚点' ;;
        reason_asar_unparseable) printf '%s' '无法解析 app.asar' ;;
        warn_ah_retry) printf '%s' '{0} (inspect {1}/3)，宿主可能仍在写入 app.asar，{2} 秒后重试...' ;;
        warn_ah_retry_done) printf '%s' '{0} (inspect {1}/3)，已停止重试。' ;;
        warn_ah_anchor_skip) printf '%s' '检测到 Antigravity 已升级且注入锚点发生变化，已安全跳过自动恢复。请运行 ./install.sh --update 更新主题包。' ;;
        err_ah_unparseable) printf '%s' '无法解析当前 app.asar，已跳过自动恢复。请运行 ./install.sh --doctor 查看诊断信息。' ;;
        info_ah_restoring) printf '%s' '检测到宿主升级覆盖了 app.asar ({0})，正在静默恢复主题注入...' ;;
        err_update_needs_node) printf '%s' '在线自动更新需要 Node.js / Antigravity 内置运行时。' ;;
        err_missing_updater) printf '%s' '缺少更新引擎 core/updater.js —— 请在完整目录内运行。' ;;
        info_upd_checking) printf '%s' '正在检查并拉取最新发行版 ({0})...' ;;
        err_upd_check_failed) printf '%s' '检查更新失败，请检查网络连接。' ;;
        label_upd_notes) printf '%s' '本次版本更新描述 ({0})：' ;;
        info_upd_downloading) printf '%s' '发现新版本 {0}，正在下载并校验签名与 SHA256SUMS.txt...' ;;
        err_upd_dl_failed) printf '%s' '下载、Ed25519 签名或 SHA256 校验失败，已终止更新。' ;;
        err_upd_sig_failed) printf '%s' '下载包未通过 Ed25519 签名或 SHA256SUMS.txt 完整性校验，已终止更新。' ;;
        ok_upd_verified) printf '%s' 'Ed25519 签名 (key={0}) 与 ZIP 完整性校验通过 (SHA256SUMS.txt)' ;;
        info_upd_hot) printf '%s' 'Hook 无需变动，执行零中断热更新...' ;;
        ok_upd_hot_done) printf '%s' '热更新完成：{0} -> {1}！在 Antigravity 窗口按 Cmd + R 即可秒级生效。' ;;
        info_upd_reinject) printf '%s' '检测到需要重新注入 app.asar (hookChanged={0}, state={1})，正在同步文件并重新安装...' ;;
        warn_ah_keep_asar) printf '%s' '已保持 app.asar 不变。请双击 install.command 或在终端运行 ./install.sh --install 重新安装。' ;;
        warn_need_sudo) printf '%s' '目标应用目录 ({0}) 需要管理员权限写入，正在请求 sudo 授权...' ;;
        info_noninteractive_running) printf '%s' '非交互模式 (--non-interactive)：保持当前运行中的 Antigravity 会话不中断，下次重启客户端即生效。' ;;
        warn_app_running) printf '%s' '检测到目标 Antigravity 正在运行（{0} 个关联进程）。' ;;
        prompt_quit_app) printf '%s' '是否自动关闭它并继续？(Y/N) [默认 Y]: ' ;;
        info_quitting_app) printf '%s' '正在请求 Antigravity 优雅退出...' ;;
        ok_app_closed) printf '%s' '已关闭 Antigravity' ;;
        err_quit_manual) printf '%s' '请手动关闭 Antigravity 后重新运行本脚本。' ;;
        info_uninstalling) printf '%s' '正在执行卸载与原厂状态还原...' ;;
        err_uninst_unparseable) printf '%s' '无法解析当前 app.asar，已保持原文件不变。请运行 ./install.sh --doctor 查看诊断信息。' ;;
        err_uninst_bad_inspect) printf '%s' '无法识别 app.asar 的检测结果，已保持原文件不变。请运行 ./install.sh --doctor 查看诊断信息。' ;;
        ok_uninst_stripped) printf '%s' '已从当前 app.asar 无损剥离主题钩子（保留当前客户端版本），并清理原厂备份' ;;
        warn_uninst_strip_failed) printf '%s' '逆向剥离当前 app.asar 失败，正在检查原厂备份是否属于当前客户端版本...' ;;
        err_uninst_no_safe_bak) printf '%s' '无法安全还原 app.asar：剥离失败，且没有与当前客户端版本一致的原厂备份。已保持 app.asar 不变，请重新安装 Antigravity 客户端。' ;;
        ok_uninst_restored_bak) printf '%s' '已从同版本原厂备份还原 app.asar 并清理备份' ;;
        err_uninst_bak_corrupt) printf '%s' '原厂备份复制后校验失败，已保持 app.asar 不变。请重新安装 Antigravity 客户端。' ;;
        warn_uninst_no_hook_stale) printf '%s' '当前 app.asar 未检测到主题钩子（客户端可能已升级），已跳过还原以避免版本降级，并清理过期的原厂备份。' ;;
        ok_uninst_already_clean) printf '%s' '当前 app.asar 已是原厂纯净状态' ;;
        ok_deleted_path) printf '%s' '已删除 {0}' ;;
        ok_deleted_engine) printf '%s' '已删除自动恢复引擎目录 {0}' ;;
        ok_uninst_done) printf '%s' '卸载完成。重启 Antigravity 即恢复原版外观。' ;;
        err_inst_unparseable) printf '%s' '解析 app.asar 失败或未找到注入锚点（客户端结构可能已变化，可运行 ./install.sh --doctor 查看诊断信息），已取消修改。' ;;
        ok_bak_refreshed) printf '%s' '检测到客户端版本已更新，已同步刷新原厂备份 -> {0}' ;;
        ok_bak_verified) printf '%s' '原厂备份已存在且哈希一致 -> {0}' ;;
        ok_bak_created) printf '%s' '已备份原版 app.asar -> {0}' ;;
        info_bak_healing) printf '%s' '检测到 app.asar 已注入但原厂备份缺失，正在执行逆向剥离自愈重建备份...' ;;
        err_bak_heal_replace) printf '%s' '原子替换重建的原厂备份失败，原备份保持不变 ({0})。' ;;
        ok_bak_healed) printf '%s' '已通过自愈引擎重建原厂纯净备份 -> {0}' ;;
        err_bak_heal_failed) printf '%s' '逆向剥离重建原厂备份失败，已保持现有备份不变 ({0})。' ;;
        ok_bak_ok) printf '%s' '原厂纯净备份校验正常 -> {0}' ;;
        err_payload_locate) printf '%s' '无法定位主题载荷文件: {0}' ;;
        ok_legacy_app_theme_cleaned) printf '%s' '已清理旧版应用包主题目录: {0}' ;;
        ok_payloads_deployed) printf '%s' '主题文件已分发至用户数据目录: {0}' ;;
        ok_injected) printf '%s' 'app.asar 注入完成（净增 {0} 字节，保留原始 Info.plist 与 Mach-O 签名）' ;;
        err_inject_replace) printf '%s' '替换 app.asar 失败（原 app.asar 未被改动，无需回滚）。' ;;
        err_inject_tmp_verify) printf '%s' '临时文件完整性自检失败，已取消替换（原 app.asar 未被改动，无需回滚）。' ;;
        err_inject_build) printf '%s' '构建 app.asar 补丁失败（原 app.asar 未被改动，无需回滚）。' ;;
        ok_final_verify) printf '%s' '最终自检通过：跨平台 Hook 已就绪且 SHA256 整包与 4MB 分块哈希一致' ;;
        warn_rolled_back) printf '%s' '已从原厂备份自动回滚 app.asar。' ;;
        err_final_rolled_back) printf '%s' '最终自检未通过，已回滚修改。' ;;
        err_final_rollback_failed) printf '%s' '最终自检未通过，且自动回滚失败。请手动执行: cp "{0}" "{1}"' ;;
        err_final_no_backup) printf '%s' '最终自检未通过（未找到原厂备份，请手动恢复 app.asar 或重新安装 Antigravity）。' ;;
        banner_done_title) printf '%s' '================ 安装完成 ================' ;;
        banner_done_body) printf '%s' ' 启动或重启 Antigravity，点击右上角主题按钮即可切换 7 大天体系列（Orbital / Prism / Zenith / Lagoon / Solar / Nova / Nebula）× 深浅共 14 款毛玻璃主题。' ;;
        banner_done_uninstall) printf '%s' ' 卸载方式：双击 uninstall.command 或运行 ./install.sh --uninstall' ;;
        banner_done_footer) printf '%s' '==========================================' ;;
        prompt_relaunch) printf '%s' '是否立即重新启动 Antigravity？(Y/N) [默认 Y]: ' ;;
        ok_app_launched) printf '%s' '已启动 Antigravity' ;;
        *) return 1 ;;
    esac
}
#endregion I18nZh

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
    if [ "$INSTALLER_LANG" = "zh" ]; then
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
    printf '%s\n\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n' \
        "$(msg usage_header "$(basename "$0")")" \
        "$(msg usage_options_title)" \
        "$(msg usage_opt_install)" \
        "$(msg usage_opt_uninstall)" \
        "$(msg usage_opt_check_update "$REPO")" \
        "$(msg usage_opt_update)" \
        "$(msg usage_opt_doctor)" \
        "$(msg usage_opt_enable_ah)" \
        "$(msg usage_opt_disable_ah)" \
        "$(msg usage_opt_auto_heal)" \
        "$(msg usage_opt_app_path)" \
        "$(msg usage_opt_payload_policy)" \
        "$(msg usage_opt_non_interactive)" \
        "$(msg usage_opt_help)"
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
ENGINE_FILES=("install.sh" "manifest.json" "core/asar-patcher.js" "core/asar_patcher.py" "core/hook-body.js" "core/updater.js" "core/package.json")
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
        warn "$(msg warn_engine_foreign "$ENGINE_DIR")"
        return 1
    fi
    local parent leaf tmp old=""
    parent="$(dirname "$ENGINE_DIR")"
    leaf="$(basename "$ENGINE_DIR")"
    if ! ensure_user_dir "$parent" || ! tmp="$(mktemp -d "${parent}/.${leaf}.tmp.XXXXXX")"; then
        warn "$(msg warn_engine_tmpdir "$parent")"
        return 1
    fi
    if ! copy_engine_files "$tmp"; then
        rm -rf "$tmp"
        warn "$(msg warn_engine_verify)"
        return 1
    fi
    if [ -e "$ENGINE_DIR" ]; then
        old="${parent}/.${leaf}.old.$$"
        rm -rf "$old"
        if ! mv "$ENGINE_DIR" "$old"; then
            rm -rf "$tmp"
            warn "$(msg warn_engine_replace "$ENGINE_DIR")"
            return 1
        fi
    fi
    if ! mv "$tmp" "$ENGINE_DIR"; then
        if [ -n "$old" ]; then
            mv "$old" "$ENGINE_DIR" || true
        fi
        rm -rf "$tmp"
        warn "$(msg warn_engine_restore "$ENGINE_DIR")"
        return 1
    fi
    if [ -n "$old" ]; then
        rm -rf "$old"
    fi
    fix_user_ownership "$ENGINE_DIR"
    chmod 700 "$ENGINE_DIR" 2>/dev/null || true
    ok "$(msg ok_engine_synced "$ENGINE_DIR")"
}

remove_engine_dir() {
    if [ ! -e "$ENGINE_DIR" ] && [ ! -L "$ENGINE_DIR" ]; then
        return 1
    fi
    if ! engine_dir_is_ours; then
        warn "$(msg warn_engine_delete_foreign "$ENGINE_DIR")"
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
        warn "$(msg warn_plist_lint)"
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
    warn "$(msg warn_bootstrap_failed "$uid" "${out:-none}")"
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
        ok "$(msg ok_agent_removed "$LAUNCH_AGENT_PLIST")"
        removed=0
    fi
    if cleanup_legacy_launch_agent; then
        ok "$(msg ok_legacy_agent_removed "$LEGACY_LAUNCH_AGENT_LABEL")"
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
        ok "$(msg ok_agent_migrated "$ENGINE_SCRIPT")"
    else
        warn "$(msg warn_agent_migrate_failed)"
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
            if tail -n 200 "$AUTOHEAL_LOG" > "$tmp_log" 2>/dev/null; then
                mv -f "$tmp_log" "$AUTOHEAL_LOG" || rm -f "$tmp_log"
            else
                rm -f "$tmp_log"
            fi
        fi
    fi
}

# Notify once per distinct "<RESULT> host=<version>" pair; the last notified pair lives in custom-theme-autoheal.state.
notify_autoheal_failure() {
    local result="$1" host="$2" pair body
    pair="${result} host=${host}"
    if [ -f "$AUTOHEAL_STATE" ] && [ "$(cat "$AUTOHEAL_STATE" 2>/dev/null)" = "$pair" ]; then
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
autoheal_on_exit_record() {
    local rc="$1"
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

trap on_installer_exit EXIT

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
    info "$(msg info_checking_update "$REPO")"
    REMOTE_TAG=""
    PUBLISHED_AT=""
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
            die "$(msg err_missing_curl "$RELEASES_URL")"
        fi
        API_URL="https://api.github.com/repos/${REPO}/releases/latest"
        RESP="$(curl -sL --max-time 10 -H "User-Agent: Antigravity-Theme-Updater" "$API_URL" || true)"
        REMOTE_TAG="$(printf "%s" "$RESP" | grep -m1 '"tag_name"' | sed -E 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
        PUBLISHED_AT="$(printf "%s" "$RESP" | grep -m1 '"published_at"' | sed -E 's/.*"published_at"[[:space:]]*:[[:space:]]*"([^T"]+)".*/\1/' || true)"
        HTML_URL="$(printf "%s" "$RESP" | grep -m1 '"html_url"' | sed -E 's/.*"html_url"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
        [ -n "$HTML_URL" ] || HTML_URL="$RELEASES_URL"
        [ -n "$PUBLISHED_AT" ] || PUBLISHED_AT="$(msg label_recent)"
        if [ -n "$REMOTE_TAG" ]; then
            R_CLEAN="${REMOTE_TAG#v}"; R_CLEAN="${R_CLEAN#V}"
            C_CLEAN="${CURRENT_VERSION#v}"; C_CLEAN="${C_CLEAN#V}"
            if [ "$R_CLEAN" != "$C_CLEAN" ] && [ "$(printf "%s\n%s\n" "$C_CLEAN" "$R_CLEAN" | sort -V | tail -n1)" = "$R_CLEAN" ]; then
                HAS_UPDATE=1
            fi
        fi
    fi

    if [ -z "$REMOTE_TAG" ]; then
        warn "$(msg warn_check_update_failed)"
        printf '%s    %s%s\n' "$C_GRAY" "$(msg hint_open_browser)" "$C_RESET"
        printf '%s    %s%s\n' "$C_CYAN" "$RELEASES_URL" "$C_RESET"
        exit 0
    fi

    if [ "$HAS_UPDATE" = "1" ]; then
        echo ""
        ok "$(msg ok_new_version "$REMOTE_TAG" "$CURRENT_VERSION")"
        printf '%s    %s%s\n' "$C_GRAY" "$(msg label_published_at "${PUBLISHED_AT:-$(msg label_recent)}")" "$C_RESET"
        if [ -n "$SUMMARY_TEXT" ]; then
            printf '\n%s%s%s\n' "$C_YELLOW" "$(msg label_release_notes)" "$C_RESET"
            printf '%s%s%s\n' "$C_GRAY" "$SUMMARY_TEXT" "$C_RESET"
        fi
        echo ""
        if [ "$NON_INTERACTIVE" -eq 0 ]; then
            read -r -p "$(msg prompt_update_choice)" OPEN_ANS || OPEN_ANS="Y"
            if [ -z "$OPEN_ANS" ] || [[ "$OPEN_ANS" =~ ^[Yy] ]]; then
                exec bash "$0" --update ${CUSTOM_APP_PATH:+--app-path "$CUSTOM_APP_PATH"}
            elif [[ "$OPEN_ANS" =~ ^[Bb] ]]; then
                open "$HTML_URL" >/dev/null 2>&1 || true
                ok "$(msg ok_browser_opened)"
            fi
        fi
    else
        ok "$(msg ok_up_to_date "$CURRENT_VERSION")"
    fi
    exit 0
fi

# ---------- 定位 Antigravity.app ----------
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
    if [ -n "$CUSTOM_APP_PATH" ]; then
        if normalize_app_path "$CUSTOM_APP_PATH"; then
            return 0
        fi
        die "$(msg err_custom_path_missing "$CUSTOM_APP_PATH")"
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

APP_PATH="$(find_antigravity_app)" || die "$(msg err_app_not_found)"
RES_DIR="${APP_PATH}/Contents/Resources"
ASAR_PATH="${RES_DIR}/app.asar"
APP_THEME_DIR="${RES_DIR}/custom-theme"
USER_THEME_DIR="${USER_DATA_DIR}/custom-theme"

ok "$(msg ok_client_located "$APP_PATH")"

# ---------- 载荷与核心引擎校验 (Fail-Fast) ----------
if [ ! -f "$MANIFEST_PATH" ]; then
    die "$(msg err_missing_manifest)"
fi
if [ "$MODE" = "install" ]; then
    for f in "${PAYLOADS[@]}"; do
        if ! resolve_payload_file "$f" >/dev/null; then
            die "$(msg err_missing_payload "$f")"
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

    local py_bin
    py_bin="$(command -v python3 2>/dev/null || true)"
    if [ -n "$py_bin" ] && [ -f "$PY_PATCHER_SCRIPT" ]; then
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

case "$MODE" in
    disable-auto-heal|enable-auto-heal) ;;
    *) select_asar_runtime ;;
esac

# ---------- 核心 ASAR 处理引擎 (统一调用 core/asar-patcher.js，core/asar_patcher.py 读取 manifest.json 与 hook-body.js 兜底) ----------
run_asar_engine() {
    local action="$1"
    shift

    if [ "$NODE_BIN" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$PATCHER_SCRIPT" "$action" "$@"
    else
        [ -f "$PY_PATCHER_SCRIPT" ] || die "$(msg err_missing_py_patcher "$PY_PATCHER_SCRIPT")"
        python3 "$PY_PATCHER_SCRIPT" "$MANIFEST_PATH" "$action" "$@"
    fi
}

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

read_json_number_field() {
    sed -n -E "s/^[[:space:]]*\"$2\"[[:space:]]*:[[:space:]]*([0-9]+)[[:space:]]*,?[[:space:]]*\$/\1/p" "$1" 2>/dev/null || true
}

path_mtime_epoch() {
    local p="$1"
    if stat -f %m "$p" >/dev/null 2>&1; then
        stat -f %m "$p" 2>/dev/null || echo 0
    else
        stat -c %Y "$p" 2>/dev/null || echo 0
    fi
}

iso_to_epoch() {
    local iso="$1"
    if [ -z "$iso" ]; then
        printf '0\n'
        return 0
    fi
    if command -v python3 >/dev/null 2>&1; then
        python3 -c 'import sys, datetime; raw = sys.argv[1].strip(); raw = raw[:-1] + "+00:00" if raw.endswith("Z") else raw; print(int(datetime.datetime.fromisoformat(raw).timestamp()))' "$iso" 2>/dev/null || printf '0\n'
        return 0
    fi
    if date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$iso" '+%s' >/dev/null 2>&1; then
        date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$iso" '+%s' 2>/dev/null || printf '0\n'
        return 0
    fi
    printf '0\n'
}

acquire_write_lock() {
    local entry="${1:-install.sh}"
    local lock_dir="${USER_DATA_DIR}/custom-theme.lock"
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

    ensure_user_dir "$USER_DATA_DIR" || die "$(msg err_write_lock_timeout "$lock_dir")"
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
                    >> "${USER_DATA_DIR}/custom-theme-runtime.log" 2>/dev/null || true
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

read_prefs_payload_policy() {
    local prefs_path="${USER_THEME_DIR}/prefs.json"
    if [ ! -f "$prefs_path" ]; then
        printf 'record\n'
        return 0
    fi
    local pol=""
    if [ -n "${NODE_BIN:-}" ] && [ "$NODE_BIN" != "PYTHON3_FALLBACK" ]; then
        pol="$(env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "try{const p=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log(p&&p.payload&&p.payload.policy==='block'?'block':'record')}catch{console.log('record')}" "$prefs_path" 2>/dev/null || true)"
    elif command -v python3 >/dev/null 2>&1; then
        pol="$(python3 -c "import json,sys
try:
 d=json.load(open(sys.argv[1],encoding='utf-8'))
 print('block' if isinstance(d,dict) and isinstance(d.get('payload'),dict) and d['payload'].get('policy')=='block' else 'record')
except Exception:
 print('record')" "$prefs_path" 2>/dev/null || true)"
    fi
    if [ "$pol" = "block" ]; then
        printf 'block\n'
    else
        printf 'record\n'
    fi
}

persist_prefs_payload_policy() {
    local policy="$1"
    local prefs_path="${USER_THEME_DIR}/prefs.json"
    local tmp_prefs="${USER_THEME_DIR}/.prefs.$$.tmp"
    ensure_user_dir "$USER_THEME_DIR" || return 1
    fix_user_ownership "$USER_THEME_DIR"
    chmod 700 "$USER_THEME_DIR" 2>/dev/null || true

    if [ -n "${NODE_BIN:-}" ] && [ "$NODE_BIN" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "
const fs = require('fs');
const p = process.argv[1], pol = process.argv[2], tmp = process.argv[3];
let data = {};
try { const raw = JSON.parse(fs.readFileSync(p, 'utf8')); if (raw && typeof raw === 'object' && !Array.isArray(raw)) data = raw; } catch {}
if (typeof data.schema !== 'number') data.schema = 1;
const payload = (data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)) ? data.payload : {};
data.payload = { ...payload, policy: pol };
fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
" "$prefs_path" "$policy" "$tmp_prefs"
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import json,sys
p,pol,tmp=sys.argv[1],sys.argv[2],sys.argv[3]
data={}
try:
 raw=json.load(open(p,encoding='utf-8'))
 if isinstance(raw,dict): data=raw
except Exception: pass
if not isinstance(data.get('schema'),int): data['schema']=1
pl=data.get('payload') if isinstance(data.get('payload'),dict) else {}
pl['policy']=pol
data['payload']=pl
with open(tmp,'w',encoding='utf-8') as f: json.dump(data,f,indent=2,ensure_ascii=False); f.write('\n')
" "$prefs_path" "$policy" "$tmp_prefs"
    else
        printf '{\n  "schema": 1,\n  "payload": {\n    "policy": "%s"\n  }\n}\n' "$policy" > "$tmp_prefs"
    fi
    chmod 600 "$tmp_prefs" 2>/dev/null || true
    mv -f "$tmp_prefs" "$prefs_path"
    chmod 600 "$prefs_path" 2>/dev/null || true
    fix_user_ownership "$prefs_path"
}

verify_deployed_payloads() {
    local integ_path="${USER_THEME_DIR}/integrity.json"
    if [ ! -f "$integ_path" ]; then
        return 1
    fi
    if [ -n "${NODE_BIN:-}" ] && [ "$NODE_BIN" != "PYTHON3_FALLBACK" ]; then
        env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" -e "
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const dir = process.argv[1];
const integ = JSON.parse(fs.readFileSync(path.join(dir, 'integrity.json'), 'utf8'));
const files = integ && integ.files;
if (!files || typeof files !== 'object') process.exit(1);
for (const name of ['current.css', 'current.js']) {
  const exp = String(files[name] || '').replace(/^sha256:/i, '').toLowerCase();
  const fp = path.join(dir, name);
  if (!exp || !fs.existsSync(fp)) process.exit(1);
  const act = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex').toLowerCase();
  if (act !== exp) process.exit(1);
}
" "$USER_THEME_DIR" 2>/dev/null
        return $?
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c "import hashlib,json,os,sys
d=sys.argv[1]
integ=json.load(open(os.path.join(d,'integrity.json'),encoding='utf-8'))
files=integ.get('files') or {}
for n in ('current.css','current.js'):
 exp=str(files.get(n,'')).lower().removeprefix('sha256:')
 fp=os.path.join(d,n)
 if not exp or not os.path.isfile(fp): sys.exit(1)
 act=hashlib.sha256(open(fp,'rb').read()).hexdigest().lower()
 if act!=exp: sys.exit(1)
" "$USER_THEME_DIR" 2>/dev/null
        return $?
    fi
    return 0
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
        warn "$(msg warn_meta_skip)"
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
        warn "$(msg warn_meta_skip)"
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
        die "$(msg err_sha_backup "$src")"
    fi
    tmp_bak="${BACKUP_PATH}.tmp.$$"
    rm -f "$tmp_bak"
    if ! cp -f "$src" "$tmp_bak" 2>/dev/null; then
        rm -f "$tmp_bak"
        die "$(msg err_bak_tmp_write "$BACKUP_PATH")"
    fi
    tmp_hash="$(file_sha256 "$tmp_bak" 2>/dev/null || true)"
    if [ "$tmp_hash" != "$src_hash" ]; then
        rm -f "$tmp_bak"
        die "$(msg err_bak_sha_mismatch)"
    fi
    if ! mv -f "$tmp_bak" "$BACKUP_PATH"; then
        rm -f "$tmp_bak"
        die "$(msg err_bak_replace "$BACKUP_PATH")"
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
        warn "$(msg warn_bak_missing "$BACKUP_PATH")"
        return 1
    fi
    if [ ! -f "$BACKUP_META_PATH" ]; then
        warn "$(msg warn_bak_meta_missing "$BACKUP_META_PATH")"
        return 1
    fi
    meta_ver="$(read_json_string_field "$BACKUP_META_PATH" hostVersion)"
    meta_sha="$(read_json_string_field "$BACKUP_META_PATH" asarSha256)"
    host_ver="$(read_host_version)"
    if ! [[ $meta_ver =~ $ver_re ]] || [ "$meta_ver" = "unknown" ] || [ "$meta_ver" != "$host_ver" ]; then
        warn "$(msg warn_bak_ver_mismatch "${meta_ver:-unknown}" "$host_ver")"
        return 1
    fi
    backup_sha="$(file_sha256 "$BACKUP_PATH")" || backup_sha=""
    if ! [[ $meta_sha =~ $sha_re ]] || [ "$backup_sha" != "$meta_sha" ]; then
        warn "$(msg warn_bak_sha_mismatch)"
        return 1
    fi
    if ! run_asar_engine verify-clean "$BACKUP_PATH" >/dev/null; then
        warn "$(msg warn_bak_verify_clean)"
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
        die "$(msg err_replace_asar)"
    fi
}

# Inside same shell (e.g. auto-heal -> install), skip re-acquiring owned lock.
ensure_write_lock_for_session() {
    if [ "${IS_LOCK_OWNER:-0}" -eq 1 ] && [ -n "${LOCK_OWNER_TOKEN:-}" ]; then
        return 0
    fi
    acquire_write_lock "$1"
}

# ---------- 停用宿主升级自动恢复 (--disable-auto-heal) ----------
if [ "$MODE" = "disable-auto-heal" ]; then
    ensure_write_lock_for_session "disable-auto-heal"
    if ! agent_ops_allowed; then
        ok "$(msg ok_sandbox_skip_disable)"
        exit 0
    fi
    if ! remove_launch_agents; then
        ok "$(msg ok_agent_not_enabled)"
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
    run_asar_engine doctor "$ASAR_PATH" --user-data-dir "$USER_DATA_DIR" || DOCTOR_RC=$?
    # The exit code still comes from the engine doctor alone.
    print_autoheal_report || true
    exit "$DOCTOR_RC"
fi

# ---------- 启用宿主升级自动恢复 (--enable-auto-heal) ----------
if [ "$MODE" = "enable-auto-heal" ]; then
    ensure_write_lock_for_session "enable-auto-heal"
    if engine_ops_allowed; then
        sync_engine_dir || die "$(msg err_engine_sync_abort)"
    fi
    if ! agent_ops_allowed; then
        ok "$(msg ok_sandbox_skip_enable)"
        exit 0
    fi
    [ -f "$ENGINE_SCRIPT" ] || die "$(msg err_engine_script_missing "$ENGINE_SCRIPT")"
    install_launch_agent || die "$(msg err_plist_write_abort "$LAUNCH_AGENT_PLIST")"
    if cleanup_legacy_launch_agent; then
        ok "$(msg ok_agent_migrated_short "$LEGACY_LAUNCH_AGENT_LABEL")"
    fi
    ok "$(msg ok_autoheal_enabled "$LAUNCH_AGENT_LABEL")"
    printf '%s    %s%s\n' "$C_GRAY" "$(msg label_watch_target "$ASAR_PATH")" "$C_RESET"
    printf '%s    %s%s\n' "$C_GRAY" "$(msg label_engine_script "$ENGINE_SCRIPT")" "$C_RESET"
    printf '%s    %s%s\n' "$C_GRAY" "$(msg label_disable_cmd)" "$C_RESET"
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
    if declare -F msg >/dev/null 2>&1; then
        case "$code" in
            EPERM) msg hint_eperm "$target"; printf '\n' ;;
            EROFS) msg hint_erofs "$target"; printf '\n' ;;
            EACCES) msg hint_eacces "$target"; printf '\n' ;;
            *) msg hint_perm_generic "$target" "$code"; printf '\n' ;;
        esac
        return 0
    fi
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

if [ "$MODE" = "auto-heal" ]; then
    ensure_write_lock_for_session "auto-heal"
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
            INSPECT_REASON="$(msg reason_anchor_missing)"
        else
            INSPECT_REASON="$(msg reason_asar_unparseable)"
        fi
        if [ "$INSPECT_ATTEMPT" -lt 3 ]; then
            warn "$(msg warn_ah_retry "$INSPECT_REASON" "$INSPECT_ATTEMPT" "$RETRY_DELAY")"
            sleep "$RETRY_DELAY"
        else
            warn "$(msg warn_ah_retry_done "$INSPECT_REASON" "$INSPECT_ATTEMPT")"
        fi
    done
    if [ "$INSPECT_RC" -eq 0 ] && [ "$ASAR_STATE" = "$EXPECTED_PATCH_STATE" ]; then
        AUTOHEAL_RESULT="OK"
        exit 0
    fi
    if [ "$INSPECT_RC" -eq 2 ]; then
        AUTOHEAL_RESULT="ANCHOR_MISSING"
        warn "$(msg warn_ah_anchor_skip)"
        exit 2
    fi
    if [ "$INSPECT_RC" -ne 0 ]; then
        die "$(msg err_ah_unparseable)"
    fi
    info "$(msg info_ah_restoring "$ASAR_STATE")"
    MODE="install"
    NON_INTERACTIVE=1
fi

# ---------- 一键在线自动更新 (--update) ----------
if [ "$MODE" = "update" ]; then
    [ "$NODE_BIN" != "PYTHON3_FALLBACK" ] || die "$(msg err_update_needs_node)"
    [ -f "$UPDATER_SCRIPT" ] || die "$(msg err_missing_updater)"
    ensure_write_lock_for_session "update"
    if [ -n "$PAYLOAD_POLICY_ARG" ]; then
        persist_prefs_payload_policy "$PAYLOAD_POLICY_ARG" || true
    fi
    EFFECTIVE_UPD_POLICY="${PAYLOAD_POLICY_ARG:-$(read_prefs_payload_policy)}"
    info "$(msg info_upd_checking "$REPO")"
    CHECK_ENV="$(env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$UPDATER_SCRIPT" check --platform macos --format env)" || die "$(msg err_upd_check_failed)"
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
        ok "$(msg ok_up_to_date "$CURRENT_VERSION")"
        exit 0
    fi

    if [ -n "$SUMMARY_TEXT" ]; then
        printf '\n%s%s%s\n' "$C_YELLOW" "$(msg label_upd_notes "$REMOTE_TAG")" "$C_RESET"
        printf '%s%s%s\n\n' "$C_GRAY" "$SUMMARY_TEXT" "$C_RESET"
    fi

    # Pre-download write check on user/package/engine targets (no app bundle check required before knowing hookChanged).
    ensure_dir_writable_for_update "$SCRIPT_DIR"
    ensure_dir_writable_for_update "$USER_THEME_DIR"
    if engine_ops_allowed; then
        ensure_dir_writable_for_update "$ENGINE_DIR"
    fi

    info "$(msg info_upd_downloading "$REMOTE_TAG")"
    TMP_UPD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ag-theme-update.XXXXXX")"
    DL_RC=0
    DL_ENV="$(env "${NODE_ENV_ARGS[@]}" "$NODE_BIN" "$UPDATER_SCRIPT" download "$TMP_UPD_DIR" --platform macos --format env)" || DL_RC=$?
    if [ "$DL_RC" -ne 0 ]; then
        if [ "$DL_RC" -eq 4 ]; then
            printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_upd_dl_failed)" "${C_RESET:-}" >&2
            exit 4
        fi
        die "$(msg err_upd_dl_failed)"
    fi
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
        printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_upd_sig_failed)" "${C_RESET:-}" >&2
        exit 4
    fi
    ok "$(msg ok_upd_verified "${SIG_KEY_ID:-unknown}")"

    ASAR_STATE="$(run_asar_engine inspect "$ASAR_PATH" 2>/dev/null || echo "UNKNOWN")"
    if [ "$HOOK_CHANGED" = "0" ] && [ "$ASAR_STATE" = "$EXPECTED_PATCH_STATE" ]; then
        info "$(msg info_upd_hot)"
        UPD_APPLY_RC=0
        env "${NODE_ENV_ARGS[@]}" "AGT_PAYLOAD_POLICY=${EFFECTIVE_UPD_POLICY}" "$NODE_BIN" "$UPDATER_SCRIPT" apply --platform macos "$STAGING_DIR" "$SCRIPT_DIR" "$USER_THEME_DIR" >/dev/null || UPD_APPLY_RC=$?
        if [ "$UPD_APPLY_RC" -ne 0 ]; then
            if [ "$UPD_APPLY_RC" -eq 4 ] || [ "$UPD_APPLY_RC" -eq 6 ]; then
                printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_payload_block_verify)" "${C_RESET:-}" >&2
                exit "$UPD_APPLY_RC"
            fi
            exit "$UPD_APPLY_RC"
        fi
        fix_user_ownership "$USER_DATA_DIR"
        if [ -d "$USER_THEME_DIR" ]; then
            chmod 700 "$USER_THEME_DIR" 2>/dev/null || true
            [ -f "${USER_THEME_DIR}/integrity.json" ] && chmod 600 "${USER_THEME_DIR}/integrity.json" 2>/dev/null || true
            [ -f "${USER_THEME_DIR}/prefs.json" ] && chmod 600 "${USER_THEME_DIR}/prefs.json" 2>/dev/null || true
        fi
        # The update lands next to this script first; syncing the engine makes auto-heal use it too.
        refresh_engine_and_agents
        ok "$(msg ok_upd_hot_done "$CURRENT_VERSION" "$REMOTE_TAG")"
        exit 0
    else
        info "$(msg info_upd_reinject "$HOOK_CHANGED" "$ASAR_STATE")"
        UPD_APPLY_RC=0
        env "${NODE_ENV_ARGS[@]}" "AGT_PAYLOAD_POLICY=${EFFECTIVE_UPD_POLICY}" "$NODE_BIN" "$UPDATER_SCRIPT" apply --platform macos "$STAGING_DIR" "$SCRIPT_DIR" >/dev/null || UPD_APPLY_RC=$?
        if [ "$UPD_APPLY_RC" -ne 0 ]; then
            exit "$UPD_APPLY_RC"
        fi
        rm -rf "$TMP_UPD_DIR"
        TMP_UPD_DIR=""
        release_write_lock
        REEXEC_ARGS=("--install" "--app-path" "$APP_PATH" "--payload-policy=${EFFECTIVE_UPD_POLICY}")
        if [ "$NON_INTERACTIVE" -eq 1 ]; then
            REEXEC_ARGS+=("--non-interactive")
        fi
        exec bash "${SCRIPT_DIR}/install.sh" "${REEXEC_ARGS[@]}"
    fi
fi

# ---------- 目录写权限检查与按需 sudo 提权 ----------
# Auto-heal cannot prompt for sudo: a failed write probe is PERMISSION_DENIED (exit 3) and app.asar stays untouched.
if [ "$AUTO_HEAL_RUN" -eq 1 ] && { ! probe_dir_write_error "$RES_DIR" || [ ! -w "$ASAR_PATH" ]; }; then
    AUTOHEAL_RESULT="PERMISSION_DENIED"
    warn "$(format_write_permission_hint "${WRITE_PROBE_ERR:-EACCES}" "$RES_DIR")"
    warn "$(msg warn_ah_keep_asar)"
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
        warn "$(msg warn_need_sudo "$RES_DIR")"
        release_write_lock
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
        info "$(msg info_noninteractive_running)"
        return 0
    fi

    warn "$(msg warn_app_running "${#pids[@]}")"
    read -r -p "$(msg prompt_quit_app)" QUIT_ANS || QUIT_ANS="Y"
    if [ -z "$QUIT_ANS" ] || [[ "$QUIT_ANS" =~ ^[Yy] ]]; then
        info "$(msg info_quitting_app)"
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
        ok "$(msg ok_app_closed)"
    else
        die "$(msg err_quit_manual)"
    fi
}

check_and_quit_running_app

# ---------- 卸载流程 ----------
# 只依据 hook 标记决定是否改写 app.asar：找不到锚点通常说明宿主已升级，绝不能用旧备份覆盖新版客户端。
if [ "$MODE" = "uninstall" ]; then
    ensure_write_lock_for_session "uninstall"
    info "$(msg info_uninstalling)"
    ASAR_INSPECT_JSON="$(run_asar_engine inspect "$ASAR_PATH" --json)" \
        || die "$(msg err_uninst_unparseable)"
    ASAR_HAS_HOOK=0
    for HOOK_FLAG in hasCurrentHook hasOutdatedHook hasLegacyHook; do
        HOOK_FLAG_VALUE="$(json_bool_field "$ASAR_INSPECT_JSON" "$HOOK_FLAG")" \
            || die "$(msg err_uninst_bad_inspect)"
        if [ "$HOOK_FLAG_VALUE" = "true" ]; then
            ASAR_HAS_HOOK=1
        fi
    done

    if [ "$ASAR_HAS_HOOK" -eq 1 ]; then
        TMP_RESTORE="${ASAR_PATH}.restore.tmp"
        rm -f "$TMP_RESTORE"
        STRIP_RC=0
        run_asar_engine strip "$ASAR_PATH" "$TMP_RESTORE" >/dev/null || STRIP_RC=$?
        if [ "$STRIP_RC" -eq 5 ]; then
            rm -f "$TMP_RESTORE"
            printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_protocol_mismatch)" "${C_RESET:-}" >&2
            exit 5
        fi
        if [ "$STRIP_RC" -eq 0 ] \
            && run_asar_engine verify-clean "$TMP_RESTORE" >/dev/null; then
            replace_asar_atomically "$TMP_RESTORE"
            remove_stock_backup
            ok "$(msg ok_uninst_stripped)"
        else
            rm -f "$TMP_RESTORE"
            warn "$(msg warn_uninst_strip_failed)"
            if ! stock_backup_matches_host; then
                die "$(msg err_uninst_no_safe_bak)"
            fi
            if cp -f "$BACKUP_PATH" "$TMP_RESTORE" \
                && run_asar_engine verify-clean "$TMP_RESTORE" >/dev/null \
                && [ "$(file_sha256 "$TMP_RESTORE")" = "$STOCK_META_SHA" ]; then
                replace_asar_atomically "$TMP_RESTORE"
                remove_stock_backup
                ok "$(msg ok_uninst_restored_bak)"
            else
                rm -f "$TMP_RESTORE"
                die "$(msg err_uninst_bak_corrupt)"
            fi
        fi
    elif [ -f "$BACKUP_PATH" ] || [ -f "$BACKUP_META_PATH" ]; then
        remove_stock_backup
        warn "$(msg warn_uninst_no_hook_stale)"
    else
        ok "$(msg ok_uninst_already_clean)"
    fi

    if [ -d "$APP_THEME_DIR" ]; then
        rm -rf "$APP_THEME_DIR"
        ok "$(msg ok_deleted_path "$APP_THEME_DIR")"
    fi

    # Real (non-sandbox) apps and tests that explicitly set AG_USER_DATA_DIR lose deployed payloads/integrity/health,
    # while preserving prefs.json and runtime/autoheal logs (§5.2.10).
    if { ! is_sandbox_app_path || [ -n "${AG_USER_DATA_DIR:-}" ]; }; then
        rm -f "${USER_DATA_DIR}/custom-theme-health.json" 2>/dev/null || true
        if [ -d "$USER_THEME_DIR" ]; then
            rm -f "${USER_THEME_DIR}/current.css" "${USER_THEME_DIR}/current.js" "${USER_THEME_DIR}/integrity.json" 2>/dev/null || true
            rm -rf "${USER_THEME_DIR}"/.staging.* "${USER_THEME_DIR}"/.rollback.* 2>/dev/null || true
            rmdir "$USER_THEME_DIR" 2>/dev/null || true
            ok "$(msg ok_deleted_path "$USER_THEME_DIR")"
        fi
    fi
    if agent_ops_allowed; then
        remove_launch_agents || true
    fi
    if engine_ops_allowed && remove_engine_dir; then
        ok "$(msg ok_deleted_engine "$ENGINE_DIR")"
    fi

    echo ""
    ok "$(msg ok_uninst_done)"
    exit 0
fi

# ---------- 安装流程：0) 获取写锁与 PREFS ----------
ensure_write_lock_for_session "install"
if [ -n "$PAYLOAD_POLICY_ARG" ]; then
    persist_prefs_payload_policy "$PAYLOAD_POLICY_ARG" || die "Failed to persist prefs.json"
fi
EFFECTIVE_PAYLOAD_POLICY="${PAYLOAD_POLICY_ARG:-$(read_prefs_payload_policy)}"

# ---------- 安装流程：1) 预检 app.asar ----------
ASAR_STATE="$(run_asar_engine inspect "$ASAR_PATH")" || die "$(msg err_inst_unparseable)"

# ---------- 安装流程：2) 原厂备份与逆向剥离自愈 ----------
mkdir -p "$BACKUP_DIR"
fix_user_ownership "$BACKUP_DIR"

if [ "$ASAR_STATE" = "CLEAN" ]; then
    if [ -f "$BACKUP_PATH" ]; then
        CUR_HASH="$(file_sha256 "$ASAR_PATH")"
        BAK_HASH="$(file_sha256 "$BACKUP_PATH")"
        if [ "$CUR_HASH" != "$BAK_HASH" ]; then
            write_stock_backup_atomically "$ASAR_PATH"
            ok "$(msg ok_bak_refreshed "$BACKUP_PATH")"
        else
            if [ ! -f "$BACKUP_META_PATH" ]; then
                write_stock_backup_metadata
            fi
            ok "$(msg ok_bak_verified "$BACKUP_PATH")"
        fi
    else
        write_stock_backup_atomically "$ASAR_PATH"
        ok "$(msg ok_bak_created "$BACKUP_PATH")"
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
        info "$(msg info_bak_healing)"
        TMP_STOCK="${BACKUP_PATH}.tmp.$$"
        rm -f "$TMP_STOCK"
        HEAL_STRIP_RC=0
        run_asar_engine strip "$ASAR_PATH" "$TMP_STOCK" >/dev/null || HEAL_STRIP_RC=$?
        if [ "$HEAL_STRIP_RC" -eq 5 ]; then
            rm -f "$TMP_STOCK"
            printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_protocol_mismatch)" "${C_RESET:-}" >&2
            exit 5
        fi
        if [ "$HEAL_STRIP_RC" -eq 0 ] \
            && run_asar_engine verify-clean "$TMP_STOCK" >/dev/null; then
            if ! mv -f "$TMP_STOCK" "$BACKUP_PATH"; then
                rm -f "$TMP_STOCK"
                die "$(msg err_bak_heal_replace "$BACKUP_PATH")"
            fi
            fix_user_ownership "$BACKUP_PATH"
            write_stock_backup_metadata
            ok "$(msg ok_bak_healed "$BACKUP_PATH")"
        else
            rm -f "$TMP_STOCK"
            die "$(msg err_bak_heal_failed "$BACKUP_PATH")"
        fi
    else
        if [ ! -f "$BACKUP_META_PATH" ]; then
            write_stock_backup_metadata
        fi
        ok "$(msg ok_bak_ok "$BACKUP_PATH")"
    fi
fi

# ---------- 安装流程：3) 分发主题文件到用户目录（.staging.<pid> 事务 + integrity.json + block 前置核验） ----------
ensure_user_dir "$USER_THEME_DIR" || die "$(msg err_payload_stage_fail)"
fix_user_ownership "$USER_DATA_DIR"
chmod 700 "$USER_THEME_DIR" 2>/dev/null || true

STAGING_PAYLOAD_DIR="${USER_THEME_DIR}/.staging.$$"
ROLLBACK_PAYLOAD_DIR="${USER_THEME_DIR}/.rollback.$$"
rm -rf "$STAGING_PAYLOAD_DIR" "$ROLLBACK_PAYLOAD_DIR"

rollback_deployed_payloads() {
    local name
    for name in "${PAYLOADS[@]}" "integrity.json"; do
        if [ -f "${ROLLBACK_PAYLOAD_DIR}/${name}" ]; then
            mv -f "${ROLLBACK_PAYLOAD_DIR}/${name}" "${USER_THEME_DIR}/${name}" 2>/dev/null || true
        else
            rm -f "${USER_THEME_DIR}/${name}" 2>/dev/null || true
        fi
    done
    rm -rf "$STAGING_PAYLOAD_DIR" "$ROLLBACK_PAYLOAD_DIR" 2>/dev/null || true
}

stage_and_deploy_payloads() {
    mkdir -p "$STAGING_PAYLOAD_DIR" "$ROLLBACK_PAYLOAD_DIR" || return 1
    local f src sha_css="" sha_js="" cur_sha
    for f in "${PAYLOADS[@]}"; do
        src="$(resolve_payload_file "$f")" || {
            warn "$(msg err_payload_locate "$f")"
            return 1
        }
        if is_sandbox_app_path && [ "${AG_SIMULATE_PAYLOAD_FAIL:-}" = "$f" ]; then
            return 1
        fi
        cp -f "$src" "${STAGING_PAYLOAD_DIR}/${f}" || return 1
        cur_sha="$(file_sha256 "${STAGING_PAYLOAD_DIR}/${f}")" || return 1
        if [ "$f" = "current.css" ]; then sha_css="$cur_sha"; fi
        if [ "$f" = "current.js" ]; then sha_js="$cur_sha"; fi
    done

    local pure_ver="${CURRENT_VERSION#v}"
    pure_ver="${pure_ver#V}"
    local integ_tmp="${STAGING_PAYLOAD_DIR}/integrity.json"
    {
        printf '{\n'
        printf '  "schema": 1,\n'
        printf '  "themeVersion": "%s",\n' "$(version_token_or_unknown "$pure_ver")"
        printf '  "writtenAt": "%s",\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
        printf '  "files": {\n'
        printf '    "current.js": "sha256:%s",\n' "$sha_js"
        printf '    "current.css": "sha256:%s"\n' "$sha_css"
        printf '  }\n'
        printf '}\n'
    } > "$integ_tmp" || return 1
    chmod 600 "$integ_tmp" 2>/dev/null || true
    touch "$integ_tmp" 2>/dev/null || true

    local item
    for item in "${PAYLOADS[@]}" "integrity.json"; do
        if [ -f "${USER_THEME_DIR}/${item}" ]; then
            mv -f "${USER_THEME_DIR}/${item}" "${ROLLBACK_PAYLOAD_DIR}/${item}" || return 1
        fi
    done
    for item in "${PAYLOADS[@]}" "integrity.json"; do
        if is_sandbox_app_path && [ "${AG_SIMULATE_COMMIT_FAIL:-}" = "$item" ]; then
            return 1
        fi
        mv -f "${STAGING_PAYLOAD_DIR}/${item}" "${USER_THEME_DIR}/${item}" || return 1
    done
    rm -rf "$STAGING_PAYLOAD_DIR"
    return 0
}

if ! stage_and_deploy_payloads; then
    rollback_deployed_payloads
    die "$(msg err_payload_stage_fail)"
fi

fix_user_ownership "$USER_THEME_DIR"
chmod 700 "$USER_THEME_DIR" 2>/dev/null || true
chmod 600 "${USER_THEME_DIR}/integrity.json" 2>/dev/null || true
[ -f "${USER_THEME_DIR}/prefs.json" ] && chmod 600 "${USER_THEME_DIR}/prefs.json" 2>/dev/null || true

if [ "$EFFECTIVE_PAYLOAD_POLICY" = "block" ]; then
    if is_sandbox_app_path && [ "${AG_TEST_SIMULATE_TAMPER:-0}" = "1" ]; then
        printf '\n/* tampered */\n' >> "${USER_THEME_DIR}/current.js" 2>/dev/null || true
    fi
    if ! verify_deployed_payloads; then
        rollback_deployed_payloads
        printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_payload_block_verify)" "${C_RESET:-}" >&2
        exit 6
    fi
fi

rm -rf "$ROLLBACK_PAYLOAD_DIR" 2>/dev/null || true

if [ -d "$APP_THEME_DIR" ]; then
    rm -rf "$APP_THEME_DIR"
    ok "$(msg ok_legacy_app_theme_cleaned "$APP_THEME_DIR")"
fi
ok "$(msg ok_payloads_deployed "$USER_THEME_DIR")"

# ---------- 安装流程：4) 注入跨平台 Hook 到 app.asar (保留 Info.plist 与签名不动) ----------
TMP_ASAR="${ASAR_PATH}.tmp.$$"
rm -f "$TMP_ASAR"

INJECT_RC=0
INJECT_OUT="$(run_asar_engine inject "$ASAR_PATH" "$TMP_ASAR")" || INJECT_RC=$?
if [ "$INJECT_RC" -eq 5 ]; then
    rm -f "$TMP_ASAR"
    printf '%b[X] %s%b\n' "${C_RED:-}" "$(msg err_protocol_mismatch)" "${C_RESET:-}" >&2
    exit 5
fi
if [ "$INJECT_RC" -eq 0 ]; then
    if run_asar_engine verify-patched "$TMP_ASAR" >/dev/null 2>&1; then
        if mv -f "$TMP_ASAR" "$ASAR_PATH"; then
            DELTA_BYTES="${INJECT_OUT#INJECT_OK:}"
            ok "$(msg ok_injected "$DELTA_BYTES")"
        else
            rm -f "$TMP_ASAR"
            die "$(msg err_inject_replace)"
        fi
    else
        rm -f "$TMP_ASAR"
        die "$(msg err_inject_tmp_verify)"
    fi
else
    rm -f "$TMP_ASAR"
    die "$(msg err_inject_build)"
fi

# ---------- 安装流程：5) 最终线上只读自检 ----------
if run_asar_engine verify-patched "$ASAR_PATH" >/dev/null 2>&1; then
    ok "$(msg ok_final_verify)"
else
    if [ -f "$BACKUP_PATH" ]; then
        TMP_ROLLBACK="${ASAR_PATH}.rollback.tmp.$$"
        BAK_HASH="$(file_sha256 "$BACKUP_PATH" 2>/dev/null || true)"
        rm -f "$TMP_ROLLBACK"
        if cp -f "$BACKUP_PATH" "$TMP_ROLLBACK" \
            && [ -n "$BAK_HASH" ] \
            && [ "$(file_sha256 "$TMP_ROLLBACK" 2>/dev/null || true)" = "$BAK_HASH" ] \
            && mv -f "$TMP_ROLLBACK" "$ASAR_PATH"; then
            warn "$(msg warn_rolled_back)"
            die "$(msg err_final_rolled_back)"
        else
            rm -f "$TMP_ROLLBACK"
            die "$(msg err_final_rollback_failed "$BACKUP_PATH" "$ASAR_PATH")"
        fi
    fi
    die "$(msg err_final_no_backup)"
fi

# ---------- Install step 6: refresh the engine dir and repoint auto-heal agents at it ----------
# Auto-heal itself never syncs: it may run from an old extracted folder and would downgrade the engine.
if [ "$AUTO_HEAL_RUN" -eq 0 ]; then
    refresh_engine_and_agents
fi
AUTOHEAL_RESULT="HEALED"

echo ""
printf '%s%s%s\n' "$C_CYAN" "$(msg banner_done_title)" "$C_RESET"
printf '%s\n' "$(msg banner_done_body)"
printf '%s\n' "$(msg banner_done_uninstall)"
printf '%s%s%s\n' "$C_CYAN" "$(msg banner_done_footer)" "$C_RESET"

if [ "$NON_INTERACTIVE" -eq 0 ] && [ "$WAS_RUNNING" -eq 1 ]; then
    read -r -p "$(msg prompt_relaunch)" RELAUNCH_ANS || RELAUNCH_ANS="Y"
    if [ -z "$RELAUNCH_ANS" ] || [[ "$RELAUNCH_ANS" =~ ^[Yy] ]]; then
        open "$APP_PATH" >/dev/null 2>&1 || true
        ok "$(msg ok_app_launched)"
    fi
fi
