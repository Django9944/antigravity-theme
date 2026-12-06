# =====================================================================
#  Antigravity Theme - One-Click Installer (Windows)
#  Copyright (c) 2026 Django9944, licensed under the MIT License.
#  1) 备份 app.asar  2) 调用共享引擎 core/asar-patcher.js 注入主题钩子（幂等）  3) 分发主题文件
#  用法:  右键"使用 PowerShell 运行" 或 双击 install.bat
#  卸载:  powershell -File install.ps1 -Uninstall
#  诊断:  powershell -File install.ps1 -Doctor
# =====================================================================
param(
    [switch]$Uninstall,
    [switch]$CheckUpdate,
    [switch]$Update,
    [switch]$Doctor,
    [switch]$EnableAutoHeal,
    [switch]$DisableAutoHeal,
    [switch]$AutoHeal,
    [string]$AppPath = '',
    [string]$PayloadPolicy = '',
    [switch]$StrictPayload,
    [switch]$NonInteractive
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ScriptDir            = Split-Path -Parent $MyInvocation.MyCommand.Path
$ManifestPath         = Join-Path $ScriptDir 'manifest.json'
$PatcherScript        = Join-Path $ScriptDir 'core\asar-patcher.js'
$UpdaterScript        = Join-Path $ScriptDir 'core\updater.js'
$AutoHealTaskName     = 'AntigravityTheme-AutoHeal'
$AutoHealPeriodicTask = 'AntigravityTheme-AutoHeal-Periodic'
$LegacyAutoHealTask   = 'AntigravityCustomThemes-AutoHeal'
$AutoHealMode         = [bool]$AutoHeal
$UserDataDir          = if ($env:AG_USER_DATA_DIR) { $env:AG_USER_DATA_DIR } else { Join-Path $env:APPDATA 'Antigravity' }
$AutoHealLog          = Join-Path $UserDataDir 'custom-theme-autoheal.log'
# Auto-heal only ever runs this stable copy: an extracted folder can be moved, deleted or hold an older
# release (an old task would copy old payloads back into the theme dirs).
$EngineDir            = if ($env:AG_ENGINE_DIR) { $env:AG_ENGINE_DIR.TrimEnd('\', '/') } else { Join-Path $env:LOCALAPPDATA 'antigravity-theme\engine' }
$EngineScript         = Join-Path $EngineDir 'install.ps1'
# Only directories carrying this marker (or empty ones) are ever replaced or deleted.
$EngineMarker         = '.antigravity-theme-engine'
$EngineFiles          = @('install.ps1', 'manifest.json', 'core\asar-patcher.js', 'core\hook-body.js', 'core\updater.js', 'core\package.json')
$ResDir               = $null
$CurrentVersion       = 'unknown'
$HookVersion          = 'unknown'
$script:AutoHealLogged = $false
$Script:IsLockOwner   = $false
$Script:LockDirPath   = ''
$Script:LockToken     = ''

function Resolve-InstallerLang {
    if (-not [string]::IsNullOrWhiteSpace($env:AGT_LANG)) {
        if ($env:AGT_LANG.Trim() -imatch '^zh') { return 'zh' }
        return 'en'
    }
    foreach ($loc in @($env:LC_ALL, $env:LC_MESSAGES, $env:LANG)) {
        if (-not [string]::IsNullOrWhiteSpace($loc)) {
            if ($loc.Trim() -imatch '^zh') { return 'zh' }
            if ($loc.Trim() -imatch '^(c|posix)(\.|$)|^en') { return 'en' }
        }
    }
    $uiCulture = [System.Globalization.CultureInfo]::CurrentUICulture.Name
    if ($uiCulture -imatch '^zh') { return 'zh' }
    return 'en'
}
$Script:InstallerLang = Resolve-InstallerLang

#region I18nEn
$Script:MessagesEn = @{
    err_missing_manifest = 'Missing manifest.json -- run this script from the complete theme package directory.'
    info_checking_update = 'Checking latest GitHub release ({0})...'
    label_recent = 'recent'
    ok_new_version = 'Update available: {0} (current: {1})'
    label_published_at = '    Published: {0}'
    label_release_notes = "`nRelease notes:"
    prompt_update_choice = 'Download, verify, and update now? (Y=Update / B=Open browser / N=Cancel) [default Y]'
    ok_browser_opened = 'Opened releases page in default browser.'
    ok_up_to_date = 'Already on the latest version ({0}).'
    warn_check_update_failed = 'Update check failed ({0}).'
    hint_open_browser = '    You can open the releases page directly in your browser:'
    err_missing_patcher = 'Missing shared patcher engine core\asar-patcher.js -- run from the complete theme package directory.'
    err_custom_path_missing = 'resources\app.asar not found under specified path: {0}'
    err_no_runtime = 'No usable Node.js runtime found (Antigravity.exe / node) to invoke core\asar-patcher.js.'
    err_app_not_found = 'Antigravity client not found. Verify the official Antigravity is installed (default: %LOCALAPPDATA%\Programs\Antigravity).'
    err_engine_foreign = 'Engine directory exists and was not created by this theme: {0}'
    err_missing_payload = 'Missing theme payload {0}'
    err_engine_copy_missing = 'Engine directory copy missing {0}'
    ok_engine_synced = 'Synced auto-heal engine directory -> {0}'
    warn_engine_delete_foreign = 'Engine directory was not created by this theme; skipped removal: {0}'
    warn_engine_delete_failed = 'Failed to remove auto-heal engine directory ({0}): {1}'
    err_create_task_failed = 'Failed to create scheduled task: {0}'
    ok_task_migrated = 'Migrated and repointed auto-heal scheduled task to engine script ({0})'
    warn_task_migrate_failed = 'Failed to update auto-heal scheduled task ({0}); run install.ps1 -EnableAutoHeal to retry.'
    ok_legacy_task_removed = 'Removed legacy scheduled task ({0})'
    warn_engine_sync_keep_existing = 'Failed to sync auto-heal engine directory ({0}); kept existing engine and tasks.'
    warn_meta_write_failed = 'Failed to write stock backup metadata ({0}); uninstall will rely on hook stripping.'
    warn_bak_missing = 'Stock backup not found ({0}).'
    warn_bak_meta_missing = 'Stock backup metadata missing ({0}); cannot confirm host version match.'
    warn_bak_ver_mismatch = 'Stock backup host version ({0}) does not match current host ({1}).'
    warn_bak_sha_mismatch = 'Stock backup SHA-256 does not match its metadata.'
    warn_bak_verify_clean = 'Stock backup failed verify-clean check: {0}'
    err_tmp_bak_sha_mismatch = 'Temporary backup SHA-256 verification mismatch'
    err_write_bak_failed = 'Failed to write stock backup (existing backup unchanged): {0}'
    err_rollback_tmp_sha_mismatch = 'Rollback temporary file SHA-256 mismatch'
    err_replace_asar_hash = 'Post-replace app.asar hash check failed'
    ok_client_located = 'Located client: {0}'
    ok_sandbox_skip_disable = 'Sandbox mode: skipped disabling real scheduled tasks.'
    ok_tasks_removed = 'Disabled and removed scheduled tasks ({0} / {1})'
    ok_tasks_not_enabled = 'Host-update auto-heal scheduled task is not currently enabled.'
    warn_doctor_autoheal_failed = 'Failed to read auto-heal status: {0}'
    err_engine_sync_failed = 'Failed to sync auto-heal engine directory: {0}'
    ok_sandbox_skip_enable = 'Sandbox mode: skipped creating real scheduled tasks.'
    err_engine_script_missing = 'Missing install.ps1 in engine directory ({0}); aborted enabling auto-heal.'
    ok_autoheal_enabled = 'Enabled host-update auto-heal scheduled tasks ({0} logon + 4h periodic)'
    label_engine_script = '    Engine script: {0}'
    label_disable_cmd = '    Disable cmd  : powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DisableAutoHeal'
    reason_anchor_missing = 'Injection anchor not found'
    reason_asar_unparseable = 'Unable to parse app.asar'
    warn_ah_retry = '{0} (inspect {1}/3); host may still be writing app.asar, retrying in {2}s...'
    warn_ah_retry_done = '{0} (inspect {1}/3); stopped retrying.'
    warn_ah_anchor_skip = 'Antigravity updated with a changed anchor; safely skipped auto-heal. Run install.ps1 -Update to update the theme pack.'
    err_ah_inspect_failed = 'Auto-heal inspect error: {0}'
    log_ah_deferred = 'Antigravity is running or app.asar is locked ({0}); deferred until next logon or idle check'
    info_ah_deferred = 'Detected Antigravity is running; logged and deferred auto-heal until next logon or idle window.'
    log_ah_perm_denied = 'Cannot write {0} ({1}); right-click install.bat and Run as administrator to reinstall'
    warn_ah_perm_denied = 'Auto-heal cannot write {0}; left app.asar untouched. Right-click install.bat -> Run as administrator to reinstall.'
    info_ah_restoring = 'Detected host update overwrote app.asar ({0}); silently restoring theme hook...'
    err_missing_updater = 'Missing updater engine core\updater.js -- run from the complete theme package directory.'
    info_upd_checking = 'Checking and fetching latest release ({0})...'
    err_upd_check_failed = 'Update check failed: {0}'
    label_upd_notes = "`nRelease notes ({0}):"
    err_upd_dir_readonly = '[X] Target directory is not writable; update aborted before download: {0}'
    info_upd_downloading = 'Found new version {0}; downloading and verifying signature & SHA256SUMS.txt...'
    err_upd_dl_failed = 'Download, Ed25519 signature, or SHA256 verification failed: {0}'
    err_upd_sig_failed = 'Downloaded bundle failed Ed25519 signature or SHA256SUMS.txt verification; update aborted.'
    ok_upd_verified = 'Verified Ed25519 signature (key={0}) and ZIP checksums (SHA256SUMS.txt)'
    info_upd_hot = 'Hook unchanged; performing zero-restart hot update...'
    err_upd_hot_apply = 'Hot update file sync failed: {0}'
    ok_upd_hot_done = 'Hot update complete: {0} -> {1}! Press Ctrl + R in Antigravity to reload immediately.'
    info_upd_reinject = 'app.asar re-injection required (hookChanged={0}, state={1}); syncing files and reinstalling...'
    err_upd_apply = 'Update file sync failed: {0}'
    err_missing_payload_build = 'Missing theme file {0} -- verify dist\runtime or package directory is complete (or run pnpm build).'
    err_program_files_admin = 'Target client is inside protected Program Files ({0}). Right-click {1} and choose Run as administrator.'
    err_running_noninteractive = 'Detected Antigravity running; cannot auto-close in non-interactive mode. Close the client and retry.'
    warn_app_running = 'Detected Antigravity running in target location ({0} processes).'
    prompt_quit_app = 'Close Antigravity automatically and continue? (Y/N) [default Y]'
    err_quit_failed = 'Failed to close Antigravity (processes still running, PID: {0}); close manually (or run as administrator) and retry.'
    err_asar_locked = 'app.asar file handle is still locked; wait a moment or close related processes and retry.'
    ok_app_closed = 'Closed Antigravity'
    err_quit_manual = 'Please close Antigravity manually and rerun this script.'
    err_uninst_unparseable = 'Unable to parse current app.asar; left untouched ({0}). Run install.ps1 -Doctor for diagnostics.'
    warn_uninst_strip_verify = 'Stripped result failed clean verification: {0}'
    warn_uninst_strip_failed = 'Failed to strip hook from current app.asar: {0}'
    err_replace_asar = 'Failed to replace app.asar: {0}'
    err_protocol_mismatch = 'ASAR hook protocol is newer than this installer supports; install from a newer release of antigravity-theme.'
    ok_uninst_stripped = 'Stripped theme hook from app.asar (kept current client version) and cleaned stock backup'
    warn_uninst_checking_bak = 'Checking whether stock backup matches current host version...'
    err_uninst_no_safe_bak = 'Cannot safely restore app.asar: strip failed and no stock backup matches current host version. Left app.asar untouched; reinstall Antigravity.'
    err_bak_copy_verify = 'Backup copy verification failed: {0}'
    err_bak_copy_hash = 'Copied backup hash mismatch against stock backup'
    err_uninst_restore_failed = 'Failed to restore app.asar from stock backup: {0}. Please reinstall Antigravity.'
    ok_uninst_restored_bak = 'Restored app.asar from matching stock backup and cleaned backup'
    warn_uninst_no_hook_stale = 'No theme hook found in app.asar (client may have updated).'
    warn_uninst_no_hook_detail = '    Skipped restore to prevent downgrading newer client; removed theme files and stale backup.'
    ok_uninst_already_clean = 'Current app.asar is already clean stock'
    ok_deleted_legacy_theme = 'Removed legacy app theme directory {0}'
    ok_deleted_path = 'Removed {0}'
    ok_uninst_task_removed = 'Disabled and removed scheduled task ({0})'
    ok_uninst_periodic_removed = 'Disabled and removed periodic inspection task ({0})'
    warn_delete_dir_failed = 'Failed to remove {0} ({1}); close any open files and remove leftovers manually if needed.'
    ok_deleted_engine = 'Removed auto-heal engine directory {0}'
    ok_uninst_done = "`nUninstall complete. Restart Antigravity to restore native appearance."
    err_inst_unparseable = 'Failed to parse app.asar or anchor not found (run install.ps1 -Doctor for diagnostics): {0}'
    ok_bak_refreshed = 'Host client updated; refreshed stock backup: {0}'
    ok_bak_verified = 'Stock backup exists and hash matches -> {0}'
    ok_bak_created = 'Backed up stock app.asar -> {0}'
    info_bak_healing = 'Patched app.asar found without stock backup; rebuilding clean backup via hook strip...'
    err_bak_heal_verify = 'Rebuilt stock backup failed clean verification (existing backup unchanged): {0}'
    err_bak_heal_replace = 'Failed to atomically store rebuilt stock backup (existing backup unchanged): {0}'
    ok_bak_healed = 'Rebuilt clean stock backup -> {0}'
    warn_bak_heal_skipped = 'Stock backup rebuild skipped ({0}); continuing theme update.'
    ok_bak_ok = 'Stock backup integrity verified -> {0}'
    err_payload_copy_missing = 'Missing theme payload {0} -- cannot copy.'
    ok_legacy_app_theme_cleaned = 'Cleaned legacy app theme directory: {0}'
    ok_payloads_deployed = 'Installed theme payloads to user data directory: {0}'
    err_inject_build = 'Failed to build patched app.asar: {0}'
    err_inject_tmp_verify = 'Temporary ASAR integrity check failed: {0}'
    ok_injected = 'app.asar patched (+{0} bytes net, hook version {1})'
    warn_rolled_back = 'Automatically rolled back app.asar from app.asar.stock.'
    err_auto_rollback_failed = "[X] Auto-rollback failed: {0}. Run manually: Copy-Item -LiteralPath `"{1}`" -Destination `"{2}`" -Force"
    err_no_backup_rollback = '[X] app.asar.stock backup not found; cannot roll back automatically. Restore app.asar manually or reinstall Antigravity.'
    info_no_rollback_needed = 'Original app.asar was not modified; no rollback needed.'
    note_no_rollback_needed = ' (original app.asar untouched, no rollback needed)'
    err_write_verify_asar = 'Failed to write or verify app.asar{0}: {1}'
    err_final_rolled_back = 'Self-check failed (rolled back to stock backup): {0}'
    err_final_rollback_failed = 'Self-check failed and auto-rollback failed: {0}'
    err_final_no_backup = 'Self-check failed (app.asar.stock backup not found; restore manually or reinstall Antigravity): {0}'
    ok_final_verify = 'Self-check passed: hook active with matching whole-file & chunk integrity hashes'
    banner_done_title = '================ Installation Complete ================'
    banner_done_body = ' Launch Antigravity and click the top-right theme capsule to switch 14 aurora themes (7 families x Dark/Light) or Stock.'
    banner_done_autoheal = ' Auto-heal: powershell -ExecutionPolicy Bypass -File install.ps1 -EnableAutoHeal'
    banner_done_uninstall = ' Uninstall: powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall'
    banner_done_doctor = ' Doctor   : powershell -ExecutionPolicy Bypass -File install.ps1 -Doctor'
    err_invalid_payload_policy = 'Invalid PayloadPolicy: {0} (expected record or block)'
    err_write_lock_timeout = 'Timed out waiting for write lock: {0}'
    err_payload_stage_fail = 'Failed to stage or deploy payloads ({0}); rolled back previous files.'
    err_payload_block_verify = 'Payload integrity check failed under block policy; rolled back without modifying app.asar.'
}
#endregion I18nEn

#region I18nZh
$Script:MessagesZh = @{
    err_missing_manifest = '缺少清单文件 manifest.json —— 请在完整的主题包目录内运行本脚本。'
    info_checking_update = '正在检测 GitHub 最新发行版 ({0})...'
    label_recent = '近期'
    ok_new_version = '发现新版本：{0} （当前版本：{1}）'
    label_published_at = '    发布时间：{0}'
    label_release_notes = "`n更新内容描述："
    prompt_update_choice = '是否立即自动下载校验并更新？(Y=自动更新 / B=仅打开浏览器 / N=取消) [默认 Y]'
    ok_browser_opened = '已调起默认浏览器打开发布页面。'
    ok_up_to_date = '当前已是最新版本 ({0})，无需更新。'
    warn_check_update_failed = '检查更新失败（{0}）。'
    hint_open_browser = '    您也可以随时直接在浏览器中访问：'
    err_missing_patcher = '缺少共享补丁引擎 core\asar-patcher.js —— 请在完整的主题包目录内运行本脚本。'
    err_custom_path_missing = '指定的路径下未找到 resources\app.asar: {0}'
    err_no_runtime = '未找到可用的 Node.js 运行时（Antigravity.exe / node），无法调用 core\asar-patcher.js。'
    err_app_not_found = '未找到 Antigravity 客户端。请确认已安装官方 Antigravity（默认位于 %LOCALAPPDATA%\Programs\Antigravity）。'
    err_engine_foreign = '引擎目录已存在且不是本主题创建的：{0}'
    err_missing_payload = '缺少主题文件 {0}'
    err_engine_copy_missing = '引擎目录副本缺少 {0}'
    ok_engine_synced = '已同步自动修复引擎目录 -> {0}'
    warn_engine_delete_foreign = '引擎目录不是本主题创建的，已跳过删除：{0}'
    warn_engine_delete_failed = '删除自动修复引擎目录失败（{0}）：{1}'
    err_create_task_failed = '创建计划任务失败：{0}'
    ok_task_migrated = '自动修复计划任务已迁移并指向引擎目录中的脚本 ({0})'
    warn_task_migrate_failed = '改写自动修复计划任务失败（{0}），请运行 install.ps1 -EnableAutoHeal 重试。'
    ok_legacy_task_removed = '已清理旧版计划任务 ({0})'
    warn_engine_sync_keep_existing = '同步自动修复引擎目录失败（{0}），已保留原有引擎目录与计划任务。'
    warn_meta_write_failed = '写入原厂备份元数据失败（{0}），卸载时只依赖逆向剥离。'
    warn_bak_missing = '未找到原厂备份 ({0})。'
    warn_bak_meta_missing = '原厂备份缺少版本元数据 ({0})，无法确认它属于当前客户端版本。'
    warn_bak_ver_mismatch = '原厂备份记录的客户端版本 ({0}) 与当前客户端版本 ({1}) 不一致或无法确认。'
    warn_bak_sha_mismatch = '原厂备份的 SHA-256 与元数据记录不一致。'
    warn_bak_verify_clean = '原厂备份未通过纯净校验 (verify-clean)：{0}'
    err_tmp_bak_sha_mismatch = '临时备份文件哈希校验不一致'
    err_write_bak_failed = '写入原厂备份失败（原备份保持不变）：{0}'
    err_rollback_tmp_sha_mismatch = '回滚临时文件哈希校验不一致'
    err_replace_asar_hash = '替换后 app.asar 哈希校验失败'
    ok_client_located = '已定位客户端：{0}'
    ok_sandbox_skip_disable = '沙盒测试模式：跳过真实计划任务停用。'
    ok_tasks_removed = '已停用并删除计划任务 ({0} / {1})'
    ok_tasks_not_enabled = '当前未启用宿主升级自动恢复计划任务。'
    warn_doctor_autoheal_failed = '自动修复状态读取失败：{0}'
    err_engine_sync_failed = '同步自动修复引擎目录失败：{0}'
    ok_sandbox_skip_enable = '沙盒测试模式：跳过真实计划任务创建。'
    err_engine_script_missing = '引擎目录中缺少 install.ps1 ({0})，已取消启用自动修复。'
    ok_autoheal_enabled = '已启用宿主升级自动恢复计划任务 ({0} 登录触发 + 每 4 小时巡检)'
    label_engine_script = '    引擎脚本：{0}'
    label_disable_cmd = '    停用命令：powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DisableAutoHeal'
    reason_anchor_missing = '未找到注入锚点'
    reason_asar_unparseable = '无法解析 app.asar'
    warn_ah_retry = '{0} (inspect {1}/3)，宿主可能仍在写入 app.asar，{2} 秒后重试...'
    warn_ah_retry_done = '{0} (inspect {1}/3)，已停止重试。'
    warn_ah_anchor_skip = '检测到 Antigravity 已升级且注入锚点发生变化，已安全跳过自动恢复。请运行 install.ps1 -Update 更新主题包。'
    err_ah_inspect_failed = '自愈检测异常：{0}'
    log_ah_deferred = 'Antigravity 正在运行或 app.asar 被占用 ({0})，等待下次登录或定时巡检'
    info_ah_deferred = '检测到 Antigravity 正在运行，已记录日志并延后至下次登录或空闲周期自动恢复。'
    log_ah_perm_denied = '无法写入 {0}（{1}），请以管理员身份运行 install.bat 重新安装'
    warn_ah_perm_denied = '自动恢复无法写入 {0}，已保持 app.asar 不变。请右键 install.bat 选择「以管理员身份运行」重新安装。'
    info_ah_restoring = '检测到宿主升级覆盖了 app.asar ({0})，正在静默恢复主题注入...'
    err_missing_updater = '缺少更新引擎 core\updater.js —— 请在完整的主题包目录内运行本脚本。'
    info_upd_checking = '正在检查并拉取最新发行版 ({0})...'
    err_upd_check_failed = '检查更新失败：{0}'
    label_upd_notes = "`n本次版本更新描述 ({0})："
    err_upd_dir_readonly = '[X] 目标目录不可写，无法执行在线更新（已终止，未开始下载）：{0}'
    info_upd_downloading = '发现新版本 {0}，正在下载并校验签名与 SHA256SUMS.txt...'
    err_upd_dl_failed = '下载、Ed25519 签名或 SHA256 校验失败：{0}'
    err_upd_sig_failed = '下载包未通过 Ed25519 签名或 SHA256SUMS.txt 完整性校验，已终止更新。'
    ok_upd_verified = 'Ed25519 签名 (key={0}) 与 ZIP 完整性校验通过 (SHA256SUMS.txt)'
    info_upd_hot = 'Hook 无需变动，执行零中断热更新...'
    err_upd_hot_apply = '热更新文件同步失败：{0}'
    ok_upd_hot_done = '热更新完成：{0} -> {1}！在 Antigravity 窗口按 Ctrl + R 即可秒级生效。'
    info_upd_reinject = '检测到需要重新注入 app.asar (hookChanged={0}, state={1})，正在同步文件并重新安装...'
    err_upd_apply = '更新文件同步失败：{0}'
    err_missing_payload_build = '缺少主题文件 {0} —— 请确认 dist\runtime 或当前包目录完整，可先运行 pnpm build。'
    err_program_files_admin = '目标客户端位于受保护的 Program Files 目录（{0}）。请右键 {1} 选择「以管理员身份运行」后重试。'
    err_running_noninteractive = '检测到 Antigravity 正在运行，非交互模式下无法自动关闭。请先关闭客户端后重试。'
    warn_app_running = '检测到目标目录的 Antigravity 正在运行（{0} 个进程）。'
    prompt_quit_app = '自动关闭它并继续？(Y/N) [默认 Y]'
    err_quit_failed = '关闭 Antigravity 失败（进程仍在运行，PID: {0}），可能需要管理员权限或请手动关闭后重试。'
    err_asar_locked = 'app.asar 文件句柄尚未释放，请稍后或手动关闭相关进程后重试。'
    ok_app_closed = '已关闭 Antigravity'
    err_quit_manual = '请手动关闭 Antigravity 后重新运行本脚本。'
    err_uninst_unparseable = '无法解析当前 app.asar，已保持原文件不变（{0}）。请运行 install.ps1 -Doctor 查看诊断信息。'
    warn_uninst_strip_verify = '剥离结果未通过纯净校验：{0}'
    warn_uninst_strip_failed = '逆向剥离当前 app.asar 失败：{0}'
    err_replace_asar = '替换 app.asar 失败：{0}'
    err_protocol_mismatch = '检测到 app.asar 内置 Hook 协议版本高于当前安装器支持上限，请使用最新版 antigravity-theme 重新安装或卸载。'
    ok_uninst_stripped = '已从当前 app.asar 无损剥离主题钩子（保留当前客户端版本），并清理原厂备份'
    warn_uninst_checking_bak = '正在检查原厂备份是否属于当前客户端版本...'
    err_uninst_no_safe_bak = '无法安全还原 app.asar：剥离失败，且没有与当前客户端版本一致的原厂备份。已保持 app.asar 不变，请重新安装 Antigravity 客户端。'
    err_bak_copy_verify = '备份副本校验异常：{0}'
    err_bak_copy_hash = '备份副本哈希与原厂备份不一致'
    err_uninst_restore_failed = '从原厂备份还原 app.asar 失败：{0}。请重新安装 Antigravity 客户端。'
    ok_uninst_restored_bak = '已从同版本原厂备份还原 app.asar 并清理备份'
    warn_uninst_no_hook_stale = '当前 app.asar 未检测到主题钩子（客户端可能已自动升级）。'
    warn_uninst_no_hook_detail = '    为避免把新版客户端回滚成旧版，已跳过还原，仅清理主题文件与过期备份。'
    ok_uninst_already_clean = '当前 app.asar 已是原厂纯净状态'
    ok_deleted_legacy_theme = '已删除旧版应用包主题目录 {0}'
    ok_deleted_path = '已删除 {0}'
    ok_uninst_task_removed = '已停用并删除计划任务 ({0})'
    ok_uninst_periodic_removed = '已停用并删除定时巡检任务 ({0})'
    warn_delete_dir_failed = '无法删除 {0}（{1}）；请关闭占用文件的程序并在需要时手动清理残留目录。'
    ok_deleted_engine = '已删除自动修复引擎目录 {0}'
    ok_uninst_done = "`n卸载完成。重启 Antigravity 即恢复原版外观。"
    err_inst_unparseable = '解析 app.asar 失败或未找到注入锚点（可运行 install.ps1 -Doctor 查看诊断信息）：{0}'
    ok_bak_refreshed = '检测到客户端版本已升级，已自动更新原生备份：{0}'
    ok_bak_verified = '原厂备份已存在且哈希一致 -> {0}'
    ok_bak_created = '已备份原版 app.asar -> {0}'
    info_bak_healing = '检测到 app.asar 已含钩子但原生备份缺失，正在通过逆向剥离引擎自愈重建备份...'
    err_bak_heal_verify = '重建的原厂备份未通过纯净校验（原备份保持不变）：{0}'
    err_bak_heal_replace = '原子替换重建的原厂备份失败（原备份保持不变）：{0}'
    ok_bak_healed = '已重建原厂纯净备份 -> {0}'
    warn_bak_heal_skipped = '重建原厂备份跳过（{0}），继续执行主题更新。'
    ok_bak_ok = '原厂纯净备份校验正常 -> {0}'
    err_payload_copy_missing = '缺少主题文件 {0} —— 无法复制载荷。'
    ok_legacy_app_theme_cleaned = '已清理旧版应用包主题目录：{0}'
    ok_payloads_deployed = '主题文件已安装到用户数据目录：{0}'
    err_inject_build = '注入构建失败：{0}'
    err_inject_tmp_verify = '临时文件完整性校验失败：{0}'
    ok_injected = 'app.asar 补丁完成（净增 {0} 字节，钩子版本 {1}）'
    warn_rolled_back = '已从 app.asar.stock 自动回滚 app.asar。'
    err_auto_rollback_failed = "[X] 自动回滚失败：{0}。请手动执行: Copy-Item -LiteralPath `"{1}`" -Destination `"{2}`" -Force"
    err_no_backup_rollback = '[X] 未找到 app.asar.stock 备份，无法自动回滚，请手动恢复 app.asar 或重新安装 Antigravity。'
    info_no_rollback_needed = '原 app.asar 未被改动，无需回滚。'
    note_no_rollback_needed = '（原 app.asar 未被改动，无需回滚）'
    err_write_verify_asar = '写入或校验 app.asar 失败{0}：{1}'
    err_final_rolled_back = '自检失败（已回滚到原厂备份）：{0}'
    err_final_rollback_failed = '自检失败且自动回滚失败：{0}'
    err_final_no_backup = '自检失败（未找到 app.asar.stock 备份，请手动恢复或重新安装 Antigravity）：{0}'
    ok_final_verify = '自检通过：钩子已注入且整包与分块 integrity 一致'
    banner_done_title = '================ 安装完成 ================'
    banner_done_body = ' 启动 Antigravity，点击右上角主题按钮即可切换 14 款极光主题（7 大色系 × Dark/Light）与原版外观。'
    banner_done_autoheal = ' 自愈守护：powershell -ExecutionPolicy Bypass -File install.ps1 -EnableAutoHeal'
    banner_done_uninstall = ' 卸载：powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall'
    banner_done_doctor = ' 诊断：powershell -ExecutionPolicy Bypass -File install.ps1 -Doctor'
    err_invalid_payload_policy = '无效的 PayloadPolicy: {0}（仅支持 record 或 block）'
    err_write_lock_timeout = '等待写锁超时：{0}'
    err_payload_stage_fail = '暂存或替换主题载荷失败（{0}），已回滚原有文件。'
    err_payload_block_verify = 'block 策略下写后载荷完整性校验失败，已在修改 app.asar 前终止并回滚。'
}
#endregion I18nZh

function Get-Msg {
    param(
        [Parameter(Mandatory = $true)][string]$Key,
        [Parameter(ValueFromRemainingArguments = $true)][object[]]$Values
    )
    $table = if ($Script:InstallerLang -eq 'zh') { $Script:MessagesZh } else { $Script:MessagesEn }
    $template = if ($table.ContainsKey($Key)) { [string]$table[$Key] } elseif ($Script:MessagesEn.ContainsKey($Key)) { [string]$Script:MessagesEn[$Key] } else { $Key }
    if ($null -ne $Values -and @($Values).Count -gt 0) {
        return ($template -f $Values)
    }
    return $template
}

function Get-JsonProp {
    param(
        $Object,
        [Parameter(Mandatory = $true)][string]$Name,
        $Default = $null
    )
    if ($null -eq $Object) { return $Default }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -ne $prop -and $null -ne $prop.Value) { return $prop.Value }
    return $Default
}

function Get-CurrentPowerShellExe {
    try {
        $proc = Get-Process -Id $PID -ErrorAction SilentlyContinue
        if ($null -ne $proc -and $null -ne $proc.PSObject.Properties['Path'] -and -not [string]::IsNullOrWhiteSpace([string]$proc.Path)) {
            if (Test-Path -LiteralPath ([string]$proc.Path) -PathType Leaf) {
                return [string]$proc.Path
            }
        }
    } catch { [void]$_ }
    return 'powershell.exe'
}

function Die([string]$msg)  {
    Write-Host "[X] $msg" -ForegroundColor Red
    Write-AutoHealLog -Result 'ERROR' -Detail $msg
    Exit-WriteLock
    exit 1
}
function Ok([string]$msg)   { Write-Host "[OK] $msg" -ForegroundColor Green }
function Warn([string]$msg) { Write-Host "[!] $msg" -ForegroundColor Yellow }
function Info([string]$msg) { Write-Host "[*] $msg" -ForegroundColor Cyan }

# 只接受由 [0-9A-Za-z.+-] 组成的版本号，其他值记为 unknown（写入 JSON 时无需转义）
function ConvertTo-SafeVersionToken([string]$Value) {
    if ($Value -cmatch '^[0-9A-Za-z.+-]+\z') { return $Value }
    return 'unknown'
}

function Get-HostVersion {
    if (-not $ResDir) { return 'unknown' }
    $appExe = Join-Path (Split-Path -Parent $ResDir) 'Antigravity.exe'
    $ver = ''
    if (Test-Path -LiteralPath $appExe -PathType Leaf) {
        try { $ver = [string]((Get-Item -LiteralPath $appExe).VersionInfo.ProductVersion) } catch { $ver = '' }
    }
    return (ConvertTo-SafeVersionToken ($ver.Trim()))
}

# Auto-heal appends exactly one result line per run (including Die and unhandled errors):
# <ISO-8601 local time with offset> <RESULT> host=<host version> hook=<hookVersion> theme=<theme version>
# Windows shows no notification; a failure reason goes on a [X] / [!] line right before the result line.
function Write-AutoHealLog {
    param([string]$Result, [string]$Detail = '')
    if (-not $AutoHealMode -or $script:AutoHealLogged) { return }
    $script:AutoHealLogged = $true
    try {
        $hostVersion = 'unknown'
        try { $hostVersion = Get-HostVersion } catch { $hostVersion = 'unknown' }
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        if (-not (Test-Path -LiteralPath $UserDataDir)) {
            New-Item -ItemType Directory -Path $UserDataDir -Force | Out-Null
        }
        if (Test-Path -LiteralPath $AutoHealLog) {
            $item = Get-Item -LiteralPath $AutoHealLog -ErrorAction SilentlyContinue
            if ($item -and $item.Length -gt 262144) {
                $tail = @(Get-Content -LiteralPath $AutoHealLog -Tail 200 -Encoding UTF8 -ErrorAction SilentlyContinue)
                [System.IO.File]::WriteAllText($AutoHealLog, (($tail -join "`n") + "`n"), $utf8NoBom)
            }
        }
        $text = ''
        if ($Detail) {
            $prefix = if ($Result -eq 'ERROR') { '[X]' } else { '[!]' }
            $text += $prefix + ' ' + ($Detail -replace '\s*\r?\n\s*', ' ').Trim() + "`n"
        }
        $ts = (Get-Date).ToString("yyyy-MM-dd'T'HH:mm:sszzz", [System.Globalization.CultureInfo]::InvariantCulture)
        $text += "$ts $Result host=$hostVersion hook=$(ConvertTo-SafeVersionToken $HookVersion) theme=$(ConvertTo-SafeVersionToken $CurrentVersion)`n"
        [System.IO.File]::AppendAllText($AutoHealLog, $text, $utf8NoBom)
    } catch { [void]$_ } # Best-effort log append; never crash caller on log I/O failure.
}

# Unhandled terminating errors during auto-heal also log a single ERROR; break keeps the default termination and exit code.
trap {
    Write-AutoHealLog -Result 'ERROR' -Detail $_.Exception.Message
    Exit-WriteLock
    break
}

$Script:PayloadPolicyArg = ''
if ($StrictPayload) {
    $Script:PayloadPolicyArg = 'block'
} elseif (-not [string]::IsNullOrWhiteSpace($PayloadPolicy)) {
    $normPolicy = $PayloadPolicy.Trim().ToLowerInvariant()
    if ($normPolicy -notin @('record', 'block')) {
        Write-Host "[X] $(Get-Msg 'err_invalid_payload_policy' $PayloadPolicy)" -ForegroundColor Red
        exit 1
    }
    $Script:PayloadPolicyArg = $normPolicy
}

function Enter-WriteLock {
    param([string]$Entry = 'install.ps1')
    if ($Script:IsLockOwner -and $Script:LockToken) { return }
    $lockDir = Join-Path $UserDataDir 'custom-theme.lock'
    $ownerFile = Join-Path $lockDir 'owner.json'
    $Script:LockDirPath = $lockDir

    $envToken = if ($env:AGT_LOCK_TOKEN) { $env:AGT_LOCK_TOKEN.Trim() } else { '' }
    if ($envToken -and (Test-Path -LiteralPath $ownerFile -PathType Leaf)) {
        try {
            $owner = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($owner -and [string]$owner.token -eq $envToken) {
                $Script:IsLockOwner = $false
                $Script:LockToken = $envToken
                return
            }
        } catch { [void]$_ }
    }

    if (-not (Test-Path -LiteralPath $UserDataDir -PathType Container)) {
        New-Item -ItemType Directory -Path $UserDataDir -Force | Out-Null
    }
    $timeoutSec = 30.0
    if ($env:AG_LOCK_TIMEOUT_SEC -match '^\d+(?:\.\d+)?$') {
        $timeoutSec = [double]$env:AG_LOCK_TIMEOUT_SEC
    }
    $timeoutMs = [Math]::Max(50, [int]($timeoutSec * 1000))
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $token = [System.Guid]::NewGuid().ToString('N')
    $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false

    while ($true) {
        $created = $false
        try {
            if (-not (Test-Path -LiteralPath $lockDir)) {
                New-Item -ItemType Directory -Path $lockDir -ErrorAction Stop | Out-Null
                $created = $true
            }
        } catch { [void]$_ }

        if ($created) {
            $ownerMeta = [ordered]@{
                pid       = $PID
                token     = $token
                createdAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
                entry     = $Entry
            }
            $tmpOwner = Join-Path $lockDir ".owner.$PID.tmp"
            [System.IO.File]::WriteAllText($tmpOwner, ($ownerMeta | ConvertTo-Json), $utf8NoBom)
            Move-Item -LiteralPath $tmpOwner -Destination $ownerFile -Force
            $Script:IsLockOwner = $true
            $Script:LockToken = $token
            $env:AGT_LOCK_TOKEN = $token
            return
        }

        $shouldReclaim = $false
        $stalePid = 'unknown'
        if (Test-Path -LiteralPath $ownerFile -PathType Leaf) {
            try {
                $owner = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($owner -and $null -ne $owner.pid) {
                    $opid = [int]$owner.pid
                    $stalePid = [string]$opid
                    $alive = $null -ne (Get-Process -Id $opid -ErrorAction SilentlyContinue)
                    if (-not $alive) {
                        $shouldReclaim = $true
                    }
                }
            } catch { [void]$_ }
        } elseif (Test-Path -LiteralPath $lockDir -PathType Container) {
            try {
                $dirInfo = Get-Item -LiteralPath $lockDir -Force
                if (((Get-Date) - $dirInfo.LastWriteTime).TotalSeconds -gt 5) {
                    $shouldReclaim = $true
                }
            } catch { [void]$_ }
        }

        if ($shouldReclaim) {
            $staleTmp = "$lockDir.stale.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
            try {
                Move-Item -LiteralPath $lockDir -Destination $staleTmp -ErrorAction Stop
                Remove-Item -LiteralPath $staleTmp -Recurse -Force -ErrorAction SilentlyContinue
                $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
                [System.IO.File]::AppendAllText((Join-Path $UserDataDir 'custom-theme-runtime.log'), "$ts event=lock.stale.reclaimed pid=$stalePid entry=$Entry`n", $utf8NoBom)
                continue
            } catch { [void]$_ }
        }

        if ($sw.ElapsedMilliseconds -ge $timeoutMs) {
            Die (Get-Msg 'err_write_lock_timeout' $lockDir)
        }
        Start-Sleep -Milliseconds 100
    }
}

function Exit-WriteLock {
    if (-not $Script:IsLockOwner -or -not $Script:LockToken -or -not $Script:LockDirPath) { return }
    try {
        if (Test-Path -LiteralPath $Script:LockDirPath -PathType Container) {
            $ownerFile = Join-Path $Script:LockDirPath 'owner.json'
            $canRemove = $true
            if (Test-Path -LiteralPath $ownerFile -PathType Leaf) {
                try {
                    $owner = Get-Content -LiteralPath $ownerFile -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ($owner -and [string]$owner.token -ne $Script:LockToken) { $canRemove = $false }
                } catch { [void]$_ }
            }
            if ($canRemove) {
                Remove-Item -LiteralPath $Script:LockDirPath -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    } finally {
        $Script:IsLockOwner = $false
        $Script:LockToken = ''
        Remove-Item Env:\AGT_LOCK_TOKEN -ErrorAction SilentlyContinue
    }
}

function Set-ThemeDirOwnerOnlyAcl([string]$DirPath) {
    if (-not $DirPath -or -not (Test-Path -LiteralPath $DirPath -PathType Container)) { return }
    if ($env:USERNAME) {
        try {
            $null = Invoke-ProcessCaptured -FilePath 'icacls.exe' -Arguments @($DirPath, '/inheritance:r', '/grant:r', "$($env:USERNAME):(OI)(CI)F") -UseOemEncoding
        } catch { [void]$_ }
    }
}

function Read-PrefsPayloadPolicy([string]$ThemeDir) {
    $prefsPath = Join-Path $ThemeDir 'prefs.json'
    if (-not (Test-Path -LiteralPath $prefsPath -PathType Leaf)) { return 'record' }
    try {
        $obj = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $pl = Get-JsonProp $obj 'payload' $null
        $pol = Get-JsonProp $pl 'policy' 'record'
        if ([string]$pol -eq 'block') { return 'block' }
    } catch { [void]$_ }
    return 'record'
}

function Write-PrefsPayloadPolicy([string]$ThemeDir, [string]$Policy) {
    if (-not (Test-Path -LiteralPath $ThemeDir -PathType Container)) {
        New-Item -ItemType Directory -Path $ThemeDir -Force | Out-Null
    }
    Set-ThemeDirOwnerOnlyAcl $ThemeDir
    $prefsPath = Join-Path $ThemeDir 'prefs.json'
    $tmpPrefs = Join-Path $ThemeDir ".prefs.$PID.tmp"
    $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
    $data = [ordered]@{}
    if (Test-Path -LiteralPath $prefsPath -PathType Leaf) {
        try {
            $existing = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($existing) {
                foreach ($prop in $existing.PSObject.Properties) {
                    $data[$prop.Name] = $prop.Value
                }
            }
        } catch { [void]$_ }
    }
    if (-not $data.Contains('schema') -or -not ($data['schema'] -is [int] -or $data['schema'] -is [long])) {
        $data['schema'] = 1
    }
    $plData = [ordered]@{}
    if ($data.Contains('payload') -and $null -ne $data['payload']) {
        foreach ($prop in $data['payload'].PSObject.Properties) {
            $plData[$prop.Name] = $prop.Value
        }
    }
    $plData['policy'] = $Policy
    $data['payload'] = $plData
    [System.IO.File]::WriteAllText($tmpPrefs, (($data | ConvertTo-Json -Depth 10) + "`n"), $utf8NoBom)
    Move-FileAtomically -SourceTmp $tmpPrefs -TargetPath $prefsPath
}

function Get-Sha256Hex([string]$Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = [System.IO.File]::OpenRead($Path)
    try {
        return ([System.BitConverter]::ToString($sha.ComputeHash($fs))).Replace('-', '').ToLowerInvariant()
    } finally {
        $fs.Dispose()
        $sha.Dispose()
    }
}

function Test-IsSandboxPath([string]$PathValue) {
    if (-not $PathValue) { return $false }
    $norm = $PathValue.Replace('/', '\').ToLowerInvariant()
    $sysTemp = ([System.IO.Path]::GetTempPath()).TrimEnd('\').Replace('/', '\').ToLowerInvariant()
    if ($sysTemp -and $norm.StartsWith($sysTemp)) { return $true }
    if ($env:TEMP) {
        $envTemp = ($env:TEMP).TrimEnd('\').Replace('/', '\').ToLowerInvariant()
        if ($envTemp -and $norm.StartsWith($envTemp)) { return $true }
    }
    if ($norm -match '^[a-z]:\\(tmp|temp)\\' -or $norm.StartsWith('\tmp\')) { return $true }
    return $false
}

function Remove-ScheduledTaskIfExists([string]$TaskName) {
    try {
        $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($existing) {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
            return $true
        }
    } catch { [void]$_ } # Fall back to schtasks.exe when ScheduledTasks module is unavailable.
    $q = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Query', '/TN', $TaskName) -UseOemEncoding
    if ($q.ExitCode -eq 0) {
        $del = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Delete', '/TN', $TaskName, '/F') -UseOemEncoding
        return ($del.ExitCode -eq 0)
    }
    return $false
}

# Returns $null when the task does not exist or cannot be queried.
function Get-ScheduledTaskXml([string]$TaskName) {
    try {
        $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($task) {
            $exported = Export-ScheduledTask -TaskName $TaskName -ErrorAction Stop
            if ($exported) { return $exported }
        }
    } catch { [void]$_ } # Fall back to schtasks.exe when ScheduledTasks module is unavailable.
    $q = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Query', '/TN', $TaskName, '/XML') -UseOemEncoding
    if ($q.ExitCode -ne 0 -or -not $q.Stdout) { return $null }
    return $q.Stdout
}

#region AutoHealTaskTarget
# Self-contained (no script globals): tests/test-asar-patcher.mjs extracts this region and runs it on fake task XML.
# Returns the -File script of the task's Exec action, or $null when the XML cannot be read.
function Get-AutoHealTaskScriptPath {
    param([string]$TaskXml)
    if (-not $TaskXml) { return $null }
    $doc = New-Object System.Xml.XmlDocument
    $doc.XmlResolver = $null
    try {
        $doc.LoadXml((($TaskXml.TrimStart([char]0xFEFF)) -replace '^\s*<\?xml[^>]*\?>', ''))
    } catch {
        return $null
    }
    foreach ($exec in @($doc.GetElementsByTagName('Exec'))) {
        foreach ($child in @($exec.ChildNodes)) {
            if ($child.LocalName -ne 'Arguments') { continue }
            $m = [regex]::Match([string]$child.InnerText, '(?i)(?:^|\s)-File\s+(?:"([^"]+)"|(\S+))')
            if ($m.Success) {
                if ($m.Groups[1].Success) { return $m.Groups[1].Value }
                return $m.Groups[2].Value
            }
        }
    }
    return $null
}

# True only when the task runs exactly the engine's install.ps1 (Windows paths compare case-insensitively).
function Test-AutoHealTaskTargetsEngine {
    param([string]$TaskXml, [string]$EngineScript)
    $target = Get-AutoHealTaskScriptPath -TaskXml $TaskXml
    if (-not $target -or -not $EngineScript) { return $false }
    try {
        $actual = [System.IO.Path]::GetFullPath($target)
        $expected = [System.IO.Path]::GetFullPath($EngineScript)
    } catch {
        return $false
    }
    return [string]::Equals($actual, $expected, [System.StringComparison]::OrdinalIgnoreCase)
}
#endregion AutoHealTaskTarget

#region AutoHealTaskRegistration
# Self-contained (no script globals): tests/test-asar-patcher.mjs extracts this region to verify task definitions without mutating the host scheduler.
function Test-SupportsHeadlessConhost {
    param(
        [int]$OsBuild = [System.Environment]::OSVersion.Version.Build,
        [string]$ConhostPath = (Join-Path ([System.Environment]::GetFolderPath('System')) 'conhost.exe')
    )
    return ($OsBuild -ge 22621) -and (Test-Path -LiteralPath $ConhostPath -PathType Leaf)
}

function Test-AutoHealTaskNeedsMigration {
    param([string]$TaskXml, [string]$EngineScript)
    if (-not (Test-AutoHealTaskTargetsEngine -TaskXml $TaskXml -EngineScript $EngineScript)) {
        return $true
    }
    if ($TaskXml -match '(?i)<DisallowStartIfOnBatteries>\s*true\s*</DisallowStartIfOnBatteries>') {
        return $true
    }
    return $false
}

function New-AutoHealTaskSpec {
    param(
        [Parameter(Mandatory = $true)][string]$EngineScript,
        [string]$AppPath = '',
        [string]$UserId = $env:USERNAME,
        [string]$TaskName = 'AntigravityTheme-AutoHeal',
        [Nullable[bool]]$UseConhostHeadless = $null
    )
    $psArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$EngineScript`" -AutoHeal"
    if ($AppPath) {
        # Drop trailing slashes: in "C:\dir\" the \" would be parsed as an escaped quote.
        $cleanAppPath = $AppPath.Trim().Trim('"').TrimEnd('\', '/')
        if ($cleanAppPath) {
            $psArgs += " -AppPath `"$cleanAppPath`""
        }
    }
    $useHeadless = if ($null -ne $UseConhostHeadless) { [bool]$UseConhostHeadless } else { Test-SupportsHeadlessConhost }
    $execute = if ($useHeadless) { 'conhost.exe' } else { 'powershell.exe' }
    $argument = if ($useHeadless) { "--headless powershell.exe $psArgs" } else { $psArgs }

    $action = New-ScheduledTaskAction -Execute $execute -Argument $argument
    $logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $UserId
    $periodicTrigger = New-ScheduledTaskTrigger -Once -At ([DateTime]::Now.AddMinutes(5)) -RepetitionInterval (New-TimeSpan -Hours 4)
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable
    $principal = New-ScheduledTaskPrincipal -UserId $UserId -LogonType Interactive -RunLevel Limited

    return [pscustomobject]@{
        TaskName = $TaskName
        Action = $action
        Triggers = @($logonTrigger, $periodicTrigger)
        Settings = $settings
        Principal = $principal
        UseConhostHeadless = $useHeadless
    }
}

function Register-AutoHealScheduledTask {
    param(
        [Parameter(Mandatory = $true)]$TaskSpec,
        [scriptblock]$RegisterFn = $null
    )
    if ($null -eq $RegisterFn) {
        Register-ScheduledTask `
            -TaskName $TaskSpec.TaskName `
            -Action $TaskSpec.Action `
            -Trigger $TaskSpec.Triggers `
            -Settings $TaskSpec.Settings `
            -Principal $TaskSpec.Principal `
            -Force `
            -ErrorAction Stop | Out-Null
    } else {
        & $RegisterFn $TaskSpec
    }
}
#endregion AutoHealTaskRegistration

#region UpdatePermissionHelpers
# Self-contained: walks up to the nearest existing ancestor dir and verifies real file creation before downloading.
function Test-DirectoryWritable {
    param([Parameter(Mandatory = $true)][string]$DirPath)
    $probeDir = $DirPath
    while ($probeDir -and -not (Test-Path -LiteralPath $probeDir -PathType Container)) {
        $parent = Split-Path -Parent $probeDir
        if (-not $parent -or ($parent -eq $probeDir)) {
            $probeDir = $null
            break
        }
        $probeDir = $parent
    }
    if (-not $probeDir) { return $false }
    $probeFile = Join-Path $probeDir ('.agt-write-probe-' + [System.Guid]::NewGuid().ToString('N'))
    try {
        $stream = [System.IO.File]::Open($probeFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $stream.Dispose()
        Remove-Item -LiteralPath $probeFile -Force -ErrorAction SilentlyContinue
        return $true
    } catch {
        if (Test-Path -LiteralPath $probeFile) { Remove-Item -LiteralPath $probeFile -Force -ErrorAction SilentlyContinue }
        return $false
    }
}
#endregion UpdatePermissionHelpers

if (-not (Test-Path -LiteralPath $ManifestPath)) {
    Die (Get-Msg 'err_missing_manifest')
}
$Manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

$CurrentVersion = [string](Get-JsonProp $Manifest 'version' 'v0.2.0')
$Repo           = [string](Get-JsonProp $Manifest 'repo' 'Django9944/antigravity-theme')
$HookVersion    = [string](Get-JsonProp $Manifest 'hookVersion' 'v3')
$ExpectedPatchState = "PATCHED_$($HookVersion.ToUpperInvariant())"
$PayloadDir     = ([string](Get-JsonProp $Manifest 'payloadDir' 'dist\runtime')) -replace '/', '\'
$rawPayloads    = Get-JsonProp $Manifest 'payloads' $null
$Payloads       = if ($null -ne $rawPayloads) { @($rawPayloads) } else { @('current.css', 'current.js') }
$ReleasesUrl    = "https://github.com/$Repo/releases/latest"

function Resolve-PayloadFile([string]$FileName) {
    $candidates = @(
        (Join-Path $ScriptDir (Join-Path $PayloadDir $FileName)),
        (Join-Path $ScriptDir (Join-Path 'dist\runtime' $FileName)),
        (Join-Path $ScriptDir $FileName)
    )
    foreach ($p in $candidates) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {
            return $p
        }
    }
    return $null
}

#region RuntimeProbeHelpers
function Format-CmdArg([string]$Arg) {
    if ([string]::IsNullOrEmpty($Arg)) { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }
    return '"' + ($Arg -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Invoke-ProcessCaptured {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 0,
        [switch]$UseOemEncoding
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = (($Arguments | ForEach-Object { Format-CmdArg $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $outEncoding = [System.Text.Encoding]::UTF8
    if ($UseOemEncoding) {
        try { [System.Text.Encoding]::RegisterProvider([System.Text.CodePagesEncodingProvider]::Instance) } catch { [void]$_ }
        try {
            $oemCp = [System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage
            $outEncoding = [System.Text.Encoding]::GetEncoding($oemCp)
        } catch {
            try { $outEncoding = [System.Console]::OutputEncoding } catch { $outEncoding = [System.Text.Encoding]::Default }
        }
    }
    $psi.StandardOutputEncoding = $outEncoding
    $psi.StandardErrorEncoding = $outEncoding
    foreach ($k in $Environment.Keys) {
        $psi.EnvironmentVariables[$k] = [string]$Environment[$k]
    }
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $timedOut = $false
    if ($TimeoutMs -gt 0) {
        if (-not $proc.WaitForExit($TimeoutMs)) {
            $timedOut = $true
            try { $proc.Kill() } catch { [void]$_ } # Process may have exited before Kill.
            try { [void]$proc.WaitForExit(1000) } catch { [void]$_ }
        }
    } else {
        $proc.WaitForExit()
    }
    $exitCode = if ($timedOut) { 5 } else { $proc.ExitCode }
    $stdoutText = ''
    $stderrText = ''
    if (-not $timedOut) {
        $stdoutText = $stdoutTask.GetAwaiter().GetResult().Trim()
        $stderrText = $stderrTask.GetAwaiter().GetResult().Trim()
    }
    return [PSCustomObject]@{
        ExitCode = $exitCode
        Stdout   = $stdoutText
        Stderr   = $stderrText
        TimedOut = $timedOut
    }
}

function Test-JsRuntimeBinary {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 0
    )
    if ($TimeoutMs -le 0) {
        $envTimeout = 0
        if ($env:AG_PROBE_TIMEOUT_MS -and [int]::TryParse($env:AG_PROBE_TIMEOUT_MS, [ref]$envTimeout) -and $envTimeout -gt 0) {
            $TimeoutMs = $envTimeout
        } else {
            $TimeoutMs = 10000
        }
    }
    try {
        $probe = Invoke-ProcessCaptured -FilePath $FilePath -Arguments @('-e', "process.stdout.write('AGT_NODE_OK')") -Environment $Environment -TimeoutMs $TimeoutMs
        return ((-not $probe.TimedOut) -and ($probe.ExitCode -eq 0) -and ($probe.Stdout -ceq 'AGT_NODE_OK'))
    } catch {
        return $false
    }
}
#endregion RuntimeProbeHelpers

function Find-UpdaterRuntime {
    $candidates = @()
    $skipDefaultElectron = $false
    if ($AppPath) {
        $cleanApp = $AppPath.Trim().Trim('"').TrimEnd('\', '/')
        if ($cleanApp) {
            $candidates += (Join-Path $cleanApp 'Antigravity.exe')
            $candidates += (Join-Path (Split-Path -Parent $cleanApp) 'Antigravity.exe')
            if ($cleanApp.StartsWith([System.IO.Path]::GetTempPath().TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) {
                $skipDefaultElectron = $true
            }
        }
    }
    if (-not $skipDefaultElectron -and $env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe')
    }
    foreach ($exe in $candidates) {
        if ($exe -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
            $envMap = @{ 'ELECTRON_RUN_AS_NODE' = '1'; 'ELECTRON_NO_ASAR' = '1' }
            if (Test-JsRuntimeBinary -FilePath $exe -Environment $envMap) {
                return [PSCustomObject]@{
                    Binary = $exe
                    Env    = $envMap
                }
            }
        }
    }
    foreach ($cmd in @(Get-Command node -All -ErrorAction SilentlyContinue)) {
        if ($cmd.Source -and (Test-JsRuntimeBinary -FilePath $cmd.Source -Environment @{ 'ELECTRON_NO_ASAR' = '1' })) {
            return [PSCustomObject]@{
                Binary = $cmd.Source
                Env    = @{ 'ELECTRON_NO_ASAR' = '1' }
            }
        }
    }
    return $null
}

# ---------- 检查更新分支 ----------
if ($CheckUpdate) {
    Info (Get-Msg 'info_checking_update' $Repo)
    try {
        $remoteTag = ''
        $publishedAt = Get-Msg 'label_recent'
        $htmlUrl = $ReleasesUrl
        $hasUpdate = $false
        $summary = ''
        $usedUpdater = $false

        $optRuntime = if (Test-Path -LiteralPath $UpdaterScript) { Find-UpdaterRuntime } else { $null }
        if ($optRuntime) {
            $chk = Invoke-ProcessCaptured -FilePath $optRuntime.Binary -Arguments @($UpdaterScript, 'check', '--platform', 'windows', '--format', 'env') -Environment $optRuntime.Env
            if ($chk.ExitCode -eq 0 -and $chk.Stdout) {
                $summaryLines = @()
                foreach ($line in ($chk.Stdout -split "`r?`n")) {
                    $eq = $line.IndexOf('=')
                    if ($eq -le 0) { continue }
                    $k = $line.Substring(0, $eq)
                    $v = $line.Substring($eq + 1)
                    switch ($k) {
                        'REMOTE_TAG'   { $remoteTag = $v }
                        'PUBLISHED_AT' { if ($v) { $publishedAt = $v } }
                        'HTML_URL'     { if ($v -and ($v -match '^https://github\.com/')) { $htmlUrl = $v } }
                        'HAS_UPDATE'   { $hasUpdate = ($v -eq '1') }
                        'SUMMARY_LINE' { if ($v) { $summaryLines += $v } }
                    }
                }
                if (@($summaryLines).Count -gt 0) { $summary = $summaryLines -join "`n" }
                if ($remoteTag) { $usedUpdater = $true }
            }
        }

        if (-not $usedUpdater) {
            try {
                $proto = [Net.ServicePointManager]::SecurityProtocol
                if ($proto -ne [Net.SecurityProtocolType]::SystemDefault) {
                    [Net.ServicePointManager]::SecurityProtocol = $proto -bor [Net.SecurityProtocolType]::Tls12
                }
            } catch { [void]$_ } # Ignore when runtime defaults already manage TLS 1.2+.

            $apiUrl  = "https://api.github.com/repos/$Repo/releases/latest"
            $headers = @{ 'User-Agent' = 'Antigravity-Theme-Updater' }
            $release = Invoke-RestMethod -Uri $apiUrl -Headers $headers -TimeoutSec 10 -ErrorAction Stop

            $remoteTag = [string](Get-JsonProp $release 'tag_name' '')
            $rawPublishedAt = Get-JsonProp $release 'published_at' $null
            if ($rawPublishedAt) {
                if ($rawPublishedAt -is [datetime]) {
                    $publishedAt = $rawPublishedAt.ToString('yyyy-MM-dd')
                } else {
                    $parsedDt = [datetime]::MinValue
                    $rawPub = [string]$rawPublishedAt
                    if ([datetime]::TryParse($rawPub, [ref]$parsedDt)) {
                        $publishedAt = $parsedDt.ToString('yyyy-MM-dd')
                    } elseif ($rawPub.Length -ge 10) {
                        $publishedAt = $rawPub.Substring(0, 10)
                    }
                }
            }

            $rawHtmlUrl = [string](Get-JsonProp $release 'html_url' '')
            if ($rawHtmlUrl -match '^https://github\.com/') {
                $htmlUrl = $rawHtmlUrl
            }

            if ($remoteTag) {
                $rClean = ($remoteTag.Trim().TrimStart('v', 'V') -split '-')[0]
                $cClean = ($CurrentVersion.Trim().TrimStart('v', 'V') -split '-')[0]
                $rVer = $null; $cVer = $null
                if ([version]::TryParse($rClean, [ref]$rVer) -and [version]::TryParse($cClean, [ref]$cVer)) {
                    $hasUpdate = ($rVer -gt $cVer)
                } else {
                    $hasUpdate = ($remoteTag.Trim().ToLower() -ne $CurrentVersion.Trim().ToLower())
                }
            }
            $releaseBody = [string](Get-JsonProp $release 'body' '')
            if ($releaseBody) {
                $summary = ($releaseBody -split "`r?`n" | Where-Object { $_ -match '^(?:###\s+(?!🚀|🔒)|[-*]\s+|\d+\.\s+)' -and $_ -notmatch '^\*\*Full Changelog\*\*' } | Select-Object -First 8) -join "`n"
            }
        }

        Write-Host ""
        if ($hasUpdate) {
            Ok (Get-Msg 'ok_new_version' $remoteTag $CurrentVersion)
            Write-Host (Get-Msg 'label_published_at' $publishedAt) -ForegroundColor Gray
            if ($summary) {
                Write-Host (Get-Msg 'label_release_notes') -ForegroundColor Yellow
                Write-Host $summary -ForegroundColor Gray
            }
            Write-Host ""
            if (-not $NonInteractive) {
                $open = Read-Host (Get-Msg 'prompt_update_choice')
                if ($open -eq '' -or $open -match '^[Yy]') {
                    $reArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path, '-Update')
                    if ($AppPath) { $reArgs += @('-AppPath', $AppPath) }
                    & (Get-CurrentPowerShellExe) @reArgs
                    exit $LASTEXITCODE
                } elseif ($open -match '^[Bb]') {
                    Start-Process $htmlUrl
                    Ok (Get-Msg 'ok_browser_opened')
                }
            }
        } else {
            Ok (Get-Msg 'ok_up_to_date' $CurrentVersion)
        }
    } catch {
        Warn (Get-Msg 'warn_check_update_failed' $_.Exception.Message)
        Write-Host (Get-Msg 'hint_open_browser') -ForegroundColor Gray
        Write-Host "    $ReleasesUrl" -ForegroundColor Cyan
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $PatcherScript)) {
    Die (Get-Msg 'err_missing_patcher')
}

# ---------- 定位 Antigravity 客户端 ----------
function Resolve-CustomResources([string]$InputPath) {
    $clean = $InputPath.Trim().Trim('"').TrimEnd('\', '/')
    if (-not $clean) { return $null }
    if ((Test-Path -LiteralPath $clean -PathType Leaf) -and ((Split-Path -Leaf $clean) -ieq 'app.asar')) {
        return (Split-Path -Parent $clean)
    }
    if (Test-Path -LiteralPath (Join-Path $clean 'app.asar')) {
        return $clean
    }
    if (Test-Path -LiteralPath (Join-Path $clean 'resources\app.asar')) {
        return (Join-Path $clean 'resources')
    }
    return $null
}

function Get-ClientResources {
    if ($AppPath) {
        $resolved = Resolve-CustomResources $AppPath
        if ($resolved) { return @($resolved) }
        Die (Get-Msg 'err_custom_path_missing' $AppPath)
    }

    $found = @()
    $default = Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\resources'
    if (Test-Path -LiteralPath (Join-Path $default 'app.asar')) { $found += $default }

    $regPaths = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    $props = Get-ItemProperty $regPaths -ErrorAction SilentlyContinue
    foreach ($prop in $props) {
        if (-not $prop.DisplayName -or $prop.DisplayName -notlike 'Antigravity*') { continue }
        if ($prop.DisplayName -like '*IDE*') { continue }
        try {
            $candidates = @()
            if ($prop.DisplayIcon) {
                $exe = (($prop.DisplayIcon -split ',')[0]).Trim().Trim('"')
                if ($exe) {
                    $parent = Split-Path -Parent $exe
                    if ($parent) { $candidates += (Join-Path $parent 'resources') }
                }
            }
            if ($prop.InstallLocation) {
                $loc = ([string]$prop.InstallLocation).Trim().Trim('"')
                if ($loc) { $candidates += (Join-Path $loc 'resources') }
            }
            foreach ($res in $candidates) {
                if ((Test-Path -LiteralPath (Join-Path $res 'app.asar')) -and ($found -notcontains $res)) {
                    $found += $res
                }
            }
        } catch {
            continue
        }
    }
    return $found
}

function Select-AsarRuntime([string]$ResourcesDir) {
    $appRoot = Split-Path -Parent $ResourcesDir
    $electronExe = Join-Path $appRoot 'Antigravity.exe'
    if (Test-Path -LiteralPath $electronExe -PathType Leaf) {
        $envMap = @{ 'ELECTRON_RUN_AS_NODE' = '1'; 'ELECTRON_NO_ASAR' = '1' }
        if (Test-JsRuntimeBinary -FilePath $electronExe -Environment $envMap) {
            return [PSCustomObject]@{
                Binary = $electronExe
                Env    = $envMap
            }
        }
    }

    foreach ($cmd in @(Get-Command node -All -ErrorAction SilentlyContinue)) {
        if ($cmd.Source -and (Test-JsRuntimeBinary -FilePath $cmd.Source -Environment @{ 'ELECTRON_NO_ASAR' = '1' })) {
            return [PSCustomObject]@{
                Binary = $cmd.Source
                Env    = @{ 'ELECTRON_NO_ASAR' = '1' }
            }
        }
    }

    Die (Get-Msg 'err_no_runtime')
}

function Invoke-AsarEngine {
    param(
        [Parameter(Mandatory = $true)]$Runtime,
        [Parameter(Mandatory = $true)][string]$Action,
        [Parameter(Mandatory = $true)][string]$TargetAsar,
        [string]$OutputAsar = '',
        [string[]]$ExtraArgs = @()
    )
    $argList = @($PatcherScript, $Action, $TargetAsar)
    if ($OutputAsar) { $argList += $OutputAsar }
    if ($null -ne $ExtraArgs -and @($ExtraArgs).Count -gt 0) {
        $argList += @($ExtraArgs)
    }
    return (Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments $argList -Environment $Runtime.Env)
}

function Get-RunningClientProcesses([string]$ResourcesDir) {
    $appRoot = (Split-Path -Parent $ResourcesDir).TrimEnd('\') + '\'
    $matched = @()
    foreach ($p in (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) {
        $exePath = $null
        try {
            $exePath = $p.MainModule.FileName
        } catch {
            try {
                $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
                if ($cim) { $exePath = $cim.ExecutablePath }
            } catch { [void]$_ } # Process may exit concurrently before CIM query.
        }
        if ($exePath -and $exePath.StartsWith($appRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            $matched += $p
        }
    }
    return $matched
}

function Wait-FileUnlocked([string]$FilePath, [int]$TimeoutMs = 5000) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
        try {
            $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
            $fs.Dispose()
            return $true
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    return $false
}

$locations = @(Get-ClientResources)
if (@($locations).Count -eq 0) {
    Die (Get-Msg 'err_app_not_found')
}
$ResDir           = $locations[0]
$AsarPath         = Join-Path $ResDir 'app.asar'
$BackupDir        = if ($env:AG_BACKUP_DIR) { $env:AG_BACKUP_DIR } else { Join-Path $UserDataDir 'custom-theme-backup' }
$BackupPath       = Join-Path $BackupDir 'app.asar.stock'
$BackupMetaPath   = "$BackupPath.json"
$LegacyBackupPath = Join-Path $ResDir 'app.asar.stock-backup'
$LegacyAppThemeDir = Join-Path $ResDir 'custom-theme'
$ThemeDirs        = @(
    (Join-Path $UserDataDir 'custom-theme')
)
$IsSandbox = Test-IsSandboxPath $ResDir
# Sandbox clients (%TEMP%) leave the real engine dir alone unless a test redirects it with AG_ENGINE_DIR;
# real scheduled tasks are never touched from a sandbox.
$EngineOpsAllowed = (-not $IsSandbox) -or [bool]$env:AG_ENGINE_DIR

# ---------- Auto-heal engine dir (sibling temp dir -> verify -> swap) ----------
function Test-EngineDirIsOurs {
    if (-not (Test-Path -LiteralPath $EngineDir -PathType Container)) { return $false }
    $item = Get-Item -LiteralPath $EngineDir -Force
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
    if (Test-Path -LiteralPath (Join-Path $EngineDir $EngineMarker) -PathType Leaf) { return $true }
    return (@(Get-ChildItem -LiteralPath $EngineDir -Force).Count -eq 0)
}

# Skipped when this script already runs from the engine dir; throws on failure and keeps the old engine dir.
function Sync-EngineDir {
    $engineFull = [System.IO.Path]::GetFullPath($EngineDir).TrimEnd('\')
    $scriptFull = [System.IO.Path]::GetFullPath($ScriptDir).TrimEnd('\')
    if ([string]::Equals($engineFull, $scriptFull, [System.StringComparison]::OrdinalIgnoreCase)) { return }
    if ((Test-Path -LiteralPath $engineFull) -and -not (Test-EngineDirIsOurs)) {
        throw (Get-Msg 'err_engine_foreign' $engineFull)
    }
    $parent = Split-Path -Parent $engineFull
    $leaf = Split-Path -Leaf $engineFull
    $suffix = [System.Guid]::NewGuid().ToString('N').Substring(0, 8)
    $tmp = Join-Path $parent ".$leaf.tmp-$suffix"
    $old = Join-Path $parent ".$leaf.old-$suffix"
    if (-not (Test-Path -LiteralPath $parent)) { [void][System.IO.Directory]::CreateDirectory($parent) }
    try {
        [void][System.IO.Directory]::CreateDirectory((Join-Path $tmp 'core'))
        [void][System.IO.Directory]::CreateDirectory((Join-Path $tmp 'dist\runtime'))
        foreach ($rel in $EngineFiles) {
            Copy-Item -LiteralPath (Join-Path $ScriptDir $rel) -Destination (Join-Path $tmp $rel) -Force
        }
        foreach ($f in $Payloads) {
            $src = Resolve-PayloadFile $f
            if (-not $src) { throw (Get-Msg 'err_missing_payload' $f) }
            Copy-Item -LiteralPath $src -Destination (Join-Path $tmp (Join-Path 'dist\runtime' $f)) -Force
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText((Join-Path $tmp $EngineMarker), "$CurrentVersion`n", $utf8NoBom)
        $expected = @($EngineFiles) + @($Payloads | ForEach-Object { Join-Path 'dist\runtime' $_ })
        foreach ($rel in $expected) {
            if (-not (Test-Path -LiteralPath (Join-Path $tmp $rel) -PathType Leaf)) { throw (Get-Msg 'err_engine_copy_missing' $rel) }
        }
        $hadOld = Test-Path -LiteralPath $engineFull
        if ($hadOld) { [System.IO.Directory]::Move($engineFull, $old) }
        try {
            [System.IO.Directory]::Move($tmp, $engineFull)
        } catch {
            if ($hadOld) { try { [System.IO.Directory]::Move($old, $engineFull) } catch { [void]$_ } } # Best-effort rollback of previous engine dir.
            throw
        }
        if ($hadOld) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Ok (Get-Msg 'ok_engine_synced' $engineFull)
}

function Remove-EngineDir {
    if (-not (Test-Path -LiteralPath $EngineDir)) { return $false }
    if (-not (Test-EngineDirIsOurs)) {
        Warn (Get-Msg 'warn_engine_delete_foreign' $EngineDir)
        return $false
    }
    try {
        Remove-Item -LiteralPath $EngineDir -Recurse -Force
    } catch {
        Warn (Get-Msg 'warn_engine_delete_failed' $_.Exception.Message $EngineDir)
        return $false
    }
    if (-not $env:AG_ENGINE_DIR) {
        $engineParent = Split-Path -Parent $EngineDir
        if ((Test-Path -LiteralPath $engineParent) -and (@(Get-ChildItem -LiteralPath $engineParent -Force).Count -eq 0)) {
            Remove-Item -LiteralPath $engineParent -Force -ErrorAction SilentlyContinue
        }
    }
    return $true
}

# ---------- Auto-heal scheduled tasks: the command always runs the engine's install.ps1 ----------
function Register-AutoHealTasks {
    $spec = New-AutoHealTaskSpec -TaskName $AutoHealTaskName -EngineScript $EngineScript -AppPath $AppPath -UserId $env:USERNAME
    try {
        Register-AutoHealScheduledTask -TaskSpec $spec
    } catch {
        throw (Get-Msg 'err_create_task_failed' $_.Exception.Message)
    }
    [void](Remove-ScheduledTaskIfExists $AutoHealPeriodicTask)
}

# Every install repoints legacy schtasks or stale tasks that do not run the engine copy and drops the legacy task name;
# it never creates tasks nobody enabled.
function Update-AutoHealTasks {
    $needRegister = $false
    $mainXml = Get-ScheduledTaskXml $AutoHealTaskName
    if ($mainXml -and (Test-AutoHealTaskNeedsMigration -TaskXml $mainXml -EngineScript $EngineScript)) {
        $needRegister = $true
    }
    $hasPeriodic = ($null -ne (Get-ScheduledTaskXml $AutoHealPeriodicTask))
    $hasLegacy = ($null -ne (Get-ScheduledTaskXml $LegacyAutoHealTask))
    if ($hasPeriodic) { $needRegister = $true }
    if (-not $needRegister -and -not $hasLegacy) { return }
    try {
        Register-AutoHealTasks
        Ok (Get-Msg 'ok_task_migrated' $EngineScript)
    } catch {
        Warn (Get-Msg 'warn_task_migrate_failed' $_.Exception.Message)
        return
    }
    if ($hasLegacy -and (Remove-ScheduledTaskIfExists $LegacyAutoHealTask)) {
        Ok (Get-Msg 'ok_legacy_task_removed' $LegacyAutoHealTask)
    }
}

# After a successful install and after -Update: sync the engine dir, then fix the tasks (never from a sandbox).
function Update-EngineAndTasks {
    if (-not $EngineOpsAllowed) { return }
    try {
        Sync-EngineDir
    } catch {
        Warn (Get-Msg 'warn_engine_sync_keep_existing' $_.Exception.Message)
        return
    }
    if (-not $IsSandbox) { Update-AutoHealTasks }
}

# ---------- Read-only doctor report: tasks, their target script, last result, last 5 log lines ----------
function Write-AutoHealDoctorReport {
    Write-Host '--- Auto-Heal Status ---'
    $engineState = if (Test-Path -LiteralPath $EngineScript -PathType Leaf) { 'install.ps1 present' } else { 'install.ps1 missing' }
    Write-Host ("{0,-15}: {1} ({2})" -f 'Engine Dir', $EngineDir, $engineState)
    foreach ($name in @($AutoHealTaskName, $AutoHealPeriodicTask, $LegacyAutoHealTask)) {
        $xml = Get-ScheduledTaskXml $name
        if (-not $xml) {
            Write-Host ("{0,-15}: {1} (not installed)" -f 'Task', $name)
            continue
        }
        Write-Host ("{0,-15}: {1} (installed)" -f 'Task', $name)
        $target = Get-AutoHealTaskScriptPath -TaskXml $xml
        if ($target) {
            $targetState = if (Test-Path -LiteralPath $target -PathType Leaf) { 'exists' } else { 'missing' }
            Write-Host ("{0,-15}: {1} ({2})" -f '  Script', $target, $targetState)
        } else {
            Write-Host ("{0,-15}: <unreadable task action>" -f '  Script')
        }
        $lastResult = 'unavailable'
        try {
            $taskInfo = Get-ScheduledTaskInfo -TaskName $name -ErrorAction Stop
            $lastResult = '{0} (0x{0:X8})' -f [int64]$taskInfo.LastTaskResult
        } catch { [void]$_ } # ScheduledTaskInfo unavailable on restricted sessions.
        Write-Host ("{0,-15}: {1}" -f '  Last Result', $lastResult)
    }
    if (Test-Path -LiteralPath $AutoHealLog -PathType Leaf) {
        Write-Host ("{0,-15}: {1} (last 5 lines)" -f 'Auto-Heal Log', $AutoHealLog)
        foreach ($line in @(Get-Content -LiteralPath $AutoHealLog -Tail 5 -Encoding UTF8)) {
            Write-Host "    $line"
        }
    } else {
        Write-Host ("{0,-15}: {1} (not found)" -f 'Auto-Heal Log', $AutoHealLog)
    }
    Write-Host '------------------------'
}

# ---------- 原厂备份元数据 (app.asar.stock.json) 与卸载判定辅助函数 ----------
function Write-StockBackupMetadata {
    $tmpMeta = "$BackupMetaPath.tmp"
    try {
        $backupItem = Get-Item -LiteralPath $BackupPath -ErrorAction Stop
        $createdAt = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
        $lines = @(
            '{',
            ('  "hostVersion": "' + (Get-HostVersion) + '",'),
            ('  "asarSha256": "' + (Get-Sha256Hex $BackupPath) + '",'),
            ('  "sizeBytes": ' + [string]$backupItem.Length + ','),
            ('  "createdAt": "' + $createdAt + '",'),
            ('  "themeVersion": "' + (ConvertTo-SafeVersionToken $CurrentVersion) + '",'),
            ('  "hookVersion": "' + (ConvertTo-SafeVersionToken $HookVersion) + '"'),
            '}'
        )
        # 每行一个键、2 空格缩进、LF、无 BOM，与 install.sh 写出的格式一致
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText($tmpMeta, (($lines -join "`n") + "`n"), $utf8NoBom)
        Move-Item -LiteralPath $tmpMeta -Destination $BackupMetaPath -Force
    } catch {
        if (Test-Path -LiteralPath $tmpMeta) { Remove-Item -LiteralPath $tmpMeta -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $BackupMetaPath) { Remove-Item -LiteralPath $BackupMetaPath -Force -ErrorAction SilentlyContinue }
        Warn (Get-Msg 'warn_meta_write_failed' $_.Exception.Message)
    }
}

function Clear-StockBackup {
    foreach ($p in @($BackupPath, $BackupMetaPath)) {
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
    }
}

# strip 失败时，只有元数据确认属于当前客户端版本、SHA-256 一致且通过 verify-clean 的备份才可用于还原
function Test-StockBackupMatchesHost {
    if (-not (Test-Path -LiteralPath $BackupPath -PathType Leaf)) {
        Warn (Get-Msg 'warn_bak_missing' $BackupPath)
        return $false
    }
    if (-not (Test-Path -LiteralPath $BackupMetaPath -PathType Leaf)) {
        Warn (Get-Msg 'warn_bak_meta_missing' $BackupMetaPath)
        return $false
    }
    $metaVersion = ''
    $metaSha = ''
    try {
        $meta = Get-Content -LiteralPath $BackupMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($meta) {
            $metaVersion = [string](Get-JsonProp $meta 'hostVersion' '')
            $metaSha = [string](Get-JsonProp $meta 'asarSha256' '')
        }
    } catch {
        $metaVersion = ''
        $metaSha = ''
    }
    $curHostVersion = Get-HostVersion
    if (($metaVersion -cnotmatch '^[0-9A-Za-z.+-]+\z') -or ($metaVersion -ceq 'unknown') -or ($metaVersion -cne $curHostVersion)) {
        Warn (Get-Msg 'warn_bak_ver_mismatch' $metaVersion $curHostVersion)
        return $false
    }
    $backupSha = ''
    try { $backupSha = Get-Sha256Hex $BackupPath } catch { $backupSha = '' }
    if (($metaSha -cnotmatch '^[0-9a-f]{64}\z') -or ($backupSha -cne $metaSha)) {
        Warn (Get-Msg 'warn_bak_sha_mismatch')
        return $false
    }
    $vBackup = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $BackupPath
    if ($vBackup.ExitCode -ne 0) {
        Warn (Get-Msg 'warn_bak_verify_clean' $vBackup.Stderr)
        return $false
    }
    return $true
}

# 用已通过 verify-clean 的同目录临时文件替换目标文件（优先 ReplaceFile 原子替换，目标不存在或跨卷时回退 Move-Item）
function Move-FileAtomically([string]$SourceTmp, [string]$TargetPath) {
    if (Test-Path -LiteralPath $TargetPath -PathType Leaf) {
        try {
            [System.IO.File]::Replace($SourceTmp, $TargetPath, $null, $true)
            return
        } catch {
            Move-Item -LiteralPath $SourceTmp -Destination $TargetPath -Force -ErrorAction Stop
            return
        }
    }
    Move-Item -LiteralPath $SourceTmp -Destination $TargetPath -Force -ErrorAction Stop
}

function Copy-StockBackupAtomically([string]$SourcePath) {
    $tmpBak = "$BackupPath.tmp.$PID"
    try {
        if (Test-Path -LiteralPath $tmpBak) { Remove-Item -LiteralPath $tmpBak -Force -ErrorAction SilentlyContinue }
        $srcHash = Get-Sha256Hex $SourcePath
        Copy-Item -LiteralPath $SourcePath -Destination $tmpBak -Force -ErrorAction Stop
        if ((Get-Sha256Hex $tmpBak) -cne $srcHash) {
            throw (Get-Msg 'err_tmp_bak_sha_mismatch')
        }
        Move-FileAtomically -SourceTmp $tmpBak -TargetPath $BackupPath
    } catch {
        if (Test-Path -LiteralPath $tmpBak) { Remove-Item -LiteralPath $tmpBak -Force -ErrorAction SilentlyContinue }
        Die (Get-Msg 'err_write_bak_failed' $_.Exception.Message)
    }
    Write-StockBackupMetadata
}

function Restore-AsarFromBackup {
    $tmpRollback = "$AsarPath.rollback.tmp.$PID"
    try {
        if (Test-Path -LiteralPath $tmpRollback) { Remove-Item -LiteralPath $tmpRollback -Force -ErrorAction SilentlyContinue }
        $bakHash = Get-Sha256Hex $BackupPath
        Copy-Item -LiteralPath $BackupPath -Destination $tmpRollback -Force -ErrorAction Stop
        if ((Get-Sha256Hex $tmpRollback) -cne $bakHash) {
            throw (Get-Msg 'err_rollback_tmp_sha_mismatch')
        }
        Move-FileAtomically -SourceTmp $tmpRollback -TargetPath $AsarPath
    } finally {
        if (Test-Path -LiteralPath $tmpRollback) { Remove-Item -LiteralPath $tmpRollback -Force -ErrorAction SilentlyContinue }
    }
}

# 用已通过 verify-clean 的同目录临时文件替换 app.asar（沿用 ReplaceFile 原子替换，失败时回退 Move-Item）
function Move-CleanAsarIntoPlace([string]$CleanTmp) {
    $expectedHash = Get-Sha256Hex $CleanTmp
    Move-FileAtomically -SourceTmp $CleanTmp -TargetPath $AsarPath
    if ((Get-Sha256Hex $AsarPath) -ne $expectedHash) {
        throw (Get-Msg 'err_replace_asar_hash')
    }
}
Ok (Get-Msg 'ok_client_located' $ResDir)

# ---------- 停用宿主升级自动恢复 (-DisableAutoHeal) ----------
if ($DisableAutoHeal) {
    Enter-WriteLock -Entry 'disable-auto-heal'
    try {
        if ($IsSandbox) {
            Ok (Get-Msg 'ok_sandbox_skip_disable')
            exit 0
        }
        $removed = Remove-ScheduledTaskIfExists $AutoHealTaskName
        $removedPeriodic = Remove-ScheduledTaskIfExists $AutoHealPeriodicTask
        $removedLegacy = Remove-ScheduledTaskIfExists $LegacyAutoHealTask
        if ($removed -or $removedPeriodic -or $removedLegacy) {
            Ok (Get-Msg 'ok_tasks_removed' $AutoHealTaskName $AutoHealPeriodicTask)
        } else {
            Ok (Get-Msg 'ok_tasks_not_enabled')
        }
        exit 0
    } finally {
        Exit-WriteLock
    }
}

# ---------- 只读诊断模式 (-Doctor) ----------
if ($Doctor) {
    $Runtime = Select-AsarRuntime -ResourcesDir $ResDir
    $appExe = Join-Path (Split-Path -Parent $ResDir) 'Antigravity.exe'
    $appVer = 'unknown'
    if (Test-Path -LiteralPath $appExe) {
        try { $appVer = (Get-Item -LiteralPath $appExe).VersionInfo.ProductVersion } catch { [void]$_ } # Keep 'unknown' fallback if file version cannot be read.
    }
    Info "Antigravity Version: $appVer | Runtime: $($Runtime.Binary)"
    $res = Invoke-AsarEngine -Runtime $Runtime -Action 'doctor' -TargetAsar $AsarPath -ExtraArgs @('--user-data-dir', $UserDataDir)
    if ($res.Stdout) { Write-Host $res.Stdout }
    if ($res.Stderr) { Write-Host $res.Stderr -ForegroundColor Yellow }
    # The exit code still comes from the engine doctor alone.
    try { Write-AutoHealDoctorReport } catch { Warn (Get-Msg 'warn_doctor_autoheal_failed' $_.Exception.Message) }
    exit $res.ExitCode
}

# ---------- 启用宿主升级自动恢复 (-EnableAutoHeal) ----------
if ($EnableAutoHeal) {
    Enter-WriteLock -Entry 'enable-auto-heal'
    try {
        if ($EngineOpsAllowed) {
            try {
                Sync-EngineDir
            } catch {
                Die (Get-Msg 'err_engine_sync_failed' $_.Exception.Message)
            }
        }
        if ($IsSandbox) {
            Ok (Get-Msg 'ok_sandbox_skip_enable')
            exit 0
        }
        if (-not (Test-Path -LiteralPath $EngineScript -PathType Leaf)) {
            Die (Get-Msg 'err_engine_script_missing' $EngineScript)
        }
        try {
            Register-AutoHealTasks
        } catch {
            Die $_.Exception.Message
        }
        if (Remove-ScheduledTaskIfExists $LegacyAutoHealTask) {
            Ok (Get-Msg 'ok_legacy_task_removed' $LegacyAutoHealTask)
        }
        Ok (Get-Msg 'ok_autoheal_enabled' $AutoHealTaskName)
        Write-Host (Get-Msg 'label_engine_script' $EngineScript) -ForegroundColor Gray
        Write-Host (Get-Msg 'label_disable_cmd') -ForegroundColor Gray
        exit 0
    } finally {
        Exit-WriteLock
    }
}

$Runtime = Select-AsarRuntime -ResourcesDir $ResDir

# ---------- 静默自愈模式 (-AutoHeal) ----------
if ($AutoHeal) {
    $NonInteractive = $true
    Enter-WriteLock -Entry 'auto-heal'
    try {
        # A host update may still be writing app.asar: inspect up to 3 times before concluding.
        $retryDelay = 10
        if ($env:AG_AUTOHEAL_RETRY_DELAY -match '^\d+$') { $retryDelay = [int]$env:AG_AUTOHEAL_RETRY_DELAY }
        $ahCheck = $null
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            $ahCheck = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath
            if ($ahCheck.ExitCode -eq 0) { break }
            $reason = if ($ahCheck.ExitCode -eq 2) { Get-Msg 'reason_anchor_missing' } else { Get-Msg 'reason_asar_unparseable' }
            if ($attempt -lt 3) {
                Warn (Get-Msg 'warn_ah_retry' $reason $attempt $retryDelay)
                Start-Sleep -Seconds $retryDelay
            } else {
                Warn (Get-Msg 'warn_ah_retry_done' $reason $attempt)
            }
        }
        if ($ahCheck.ExitCode -eq 0 -and $ahCheck.Stdout -eq $ExpectedPatchState) {
            Write-AutoHealLog -Result 'OK'
            exit 0
        }
        if ($ahCheck.ExitCode -eq 2) {
            Write-AutoHealLog -Result 'ANCHOR_MISSING'
            Warn (Get-Msg 'warn_ah_anchor_skip')
            exit 2
        }
        if ($ahCheck.ExitCode -ne 0) {
            Die (Get-Msg 'err_ah_inspect_failed' $ahCheck.Stderr)
        }
        $runningAh = @(Get-RunningClientProcesses -ResourcesDir $ResDir)
        if (@($runningAh).Count -gt 0 -or (-not (Wait-FileUnlocked -FilePath $AsarPath -TimeoutMs 1500))) {
            Write-AutoHealLog -Result 'DEFERRED' -Detail (Get-Msg 'log_ah_deferred' $ahCheck.Stdout)
            Info (Get-Msg 'info_ah_deferred')
            exit 0
        }
        # Probe with a real file before writing the app dir: permission bits do not reveal a denied write.
        $probePath = Join-Path $ResDir (".agt-write-probe-$PID.tmp")
        try {
            [System.IO.File]::WriteAllBytes($probePath, [byte[]]@())
            Remove-Item -LiteralPath $probePath -Force
        } catch {
            $probeError = $_.Exception.Message
            if (Test-Path -LiteralPath $probePath) { Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue }
            Write-AutoHealLog -Result 'PERMISSION_DENIED' -Detail (Get-Msg 'log_ah_perm_denied' $ResDir $probeError)
            Warn (Get-Msg 'warn_ah_perm_denied' $ResDir)
            exit 3
        }
        Info (Get-Msg 'info_ah_restoring' $ahCheck.Stdout)
    } catch {
        Exit-WriteLock
        throw
    }
}

# ---------- 一键在线自动更新 (-Update) ----------
if ($Update) {
    if (-not (Test-Path -LiteralPath $UpdaterScript)) {
        Die (Get-Msg 'err_missing_updater')
    }
    Enter-WriteLock -Entry 'update'
    try {
        if ($Script:PayloadPolicyArg) {
            foreach ($d in $ThemeDirs) {
                Write-PrefsPayloadPolicy $d $Script:PayloadPolicyArg
            }
        }
        $effectiveUpdPolicy = if ($Script:PayloadPolicyArg) { $Script:PayloadPolicyArg } else { Read-PrefsPayloadPolicy $ThemeDirs[0] }
        Info (Get-Msg 'info_upd_checking' $Repo)
        $chk = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments @($UpdaterScript, 'check', '--platform', 'windows', '--format', 'env') -Environment $Runtime.Env
        if ($chk.ExitCode -ne 0) {
            Die (Get-Msg 'err_upd_check_failed' $chk.Stderr)
        }
        $chkRemoteTag = ''
        $chkHasUpdate = $false
        $chkSummaryLines = @()
        foreach ($line in ($chk.Stdout -split "`r?`n")) {
            $eq = $line.IndexOf('=')
            if ($eq -le 0) { continue }
            $k = $line.Substring(0, $eq)
            $v = $line.Substring($eq + 1)
            switch ($k) {
                'REMOTE_TAG'   { $chkRemoteTag = $v }
                'HAS_UPDATE'   { $chkHasUpdate = ($v -eq '1') }
                'SUMMARY_LINE' { if ($v) { $chkSummaryLines += $v } }
            }
        }
        if (-not $chkHasUpdate) {
            Ok (Get-Msg 'ok_up_to_date' $CurrentVersion)
            exit 0
        }

        if (@($chkSummaryLines).Count -gt 0) {
            Write-Host (Get-Msg 'label_upd_notes' $chkRemoteTag) -ForegroundColor Yellow
            Write-Host ($chkSummaryLines -join "`n") -ForegroundColor Gray
            Write-Host ""
        }

        $dirsToCheck = @($ScriptDir) + @($ThemeDirs)
        if ($EngineOpsAllowed) { $dirsToCheck += $EngineDir }
        foreach ($d in $dirsToCheck) {
            if (-not (Test-DirectoryWritable -DirPath $d)) {
                Write-Host (Get-Msg 'err_upd_dir_readonly' $d) -ForegroundColor Red
                exit 3
            }
        }

        Info (Get-Msg 'info_upd_downloading' $chkRemoteTag)
        $tmpUpdDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ag-theme-update-" + [System.Guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            $dl = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments @($UpdaterScript, 'download', $tmpUpdDir, '--platform', 'windows', '--format', 'env') -Environment $Runtime.Env
            if ($dl.ExitCode -ne 0) {
                if ($dl.ExitCode -eq 4) {
                    Write-Host "[X] $(Get-Msg 'err_upd_dl_failed' $dl.Stderr)" -ForegroundColor Red
                    exit 4
                }
                Die (Get-Msg 'err_upd_dl_failed' $dl.Stderr)
            }
            $dlRemoteTag = ''
            $dlStagingDir = ''
            $dlHookChanged = $false
            $dlSigOk = $false
            $dlSigKeyId = ''
            $dlChecksumOk = $false
            foreach ($line in ($dl.Stdout -split "`r?`n")) {
                $eq = $line.IndexOf('=')
                if ($eq -le 0) { continue }
                $k = $line.Substring(0, $eq)
                $v = $line.Substring($eq + 1)
                switch ($k) {
                    'REMOTE_TAG'         { $dlRemoteTag = $v }
                    'STAGING_DIR'        { $dlStagingDir = $v }
                    'HOOK_CHANGED'       { $dlHookChanged = ($v -eq '1') }
                    'SIGNATURE_VERIFIED' { $dlSigOk = ($v -eq '1') }
                    'SIGNING_KEY_ID'     { $dlSigKeyId = $v }
                    'CHECKSUM_VERIFIED'  { $dlChecksumOk = ($v -eq '1') }
                }
            }
            if ((-not $dlSigOk) -or (-not $dlChecksumOk)) {
                Write-Host "[X] $(Get-Msg 'err_upd_sig_failed')" -ForegroundColor Red
                exit 4
            }
            $sigKeyLabel = if ($dlSigKeyId) { $dlSigKeyId } else { 'unknown' }
            Ok (Get-Msg 'ok_upd_verified' $sigKeyLabel)

            $curStateRes = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath
            $curState = if ($curStateRes.ExitCode -eq 0) { $curStateRes.Stdout } else { 'UNKNOWN' }

            if ((-not $dlHookChanged) -and ($curState -eq $ExpectedPatchState)) {
                Info (Get-Msg 'info_upd_hot')
                $applyArgs = @($UpdaterScript, 'apply', '--platform', 'windows', $dlStagingDir, $ScriptDir) + $ThemeDirs
                $applyEnv = @{}
                foreach ($kv in $Runtime.Env.GetEnumerator()) { $applyEnv[$kv.Key] = $kv.Value }
                $applyEnv['AGT_PAYLOAD_POLICY'] = $effectiveUpdPolicy
                $ap = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments $applyArgs -Environment $applyEnv
                if ($ap.ExitCode -ne 0) {
                    if ($ap.ExitCode -eq 4 -or $ap.ExitCode -eq 6) {
                        Write-Host "[X] $(Get-Msg 'err_upd_hot_apply' $ap.Stderr)" -ForegroundColor Red
                        exit $ap.ExitCode
                    }
                    Die (Get-Msg 'err_upd_hot_apply' $ap.Stderr)
                }
                foreach ($d in $ThemeDirs) { Set-ThemeDirOwnerOnlyAcl $d }
                # The update lands next to this script first; syncing the engine makes auto-heal use it too.
                Update-EngineAndTasks
                Ok (Get-Msg 'ok_upd_hot_done' $CurrentVersion $dlRemoteTag)
                exit 0
            } else {
                Info (Get-Msg 'info_upd_reinject' $dlHookChanged $curState)
                $applyEnv = @{}
                foreach ($kv in $Runtime.Env.GetEnumerator()) { $applyEnv[$kv.Key] = $kv.Value }
                $applyEnv['AGT_PAYLOAD_POLICY'] = $effectiveUpdPolicy
                $ap = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments @($UpdaterScript, 'apply', '--platform', 'windows', $dlStagingDir, $ScriptDir) -Environment $applyEnv
                if ($ap.ExitCode -ne 0) {
                    if ($ap.ExitCode -eq 4 -or $ap.ExitCode -eq 6) {
                        Write-Host "[X] $(Get-Msg 'err_upd_apply' $ap.Stderr)" -ForegroundColor Red
                        exit $ap.ExitCode
                    }
                    Die (Get-Msg 'err_upd_apply' $ap.Stderr)
                }
            }
        } finally {
            if (Test-Path -LiteralPath $tmpUpdDir) {
                Remove-Item -LiteralPath $tmpUpdDir -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
        Exit-WriteLock
        $reArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path, '-AppPath', (Split-Path -Parent $ResDir), '-PayloadPolicy', $effectiveUpdPolicy)
        if ($NonInteractive) { $reArgs += '-NonInteractive' }
        & (Get-CurrentPowerShellExe) @reArgs
        exit $LASTEXITCODE
    } finally {
        Exit-WriteLock
    }
}

if (-not $Uninstall) {
    foreach ($f in $Payloads) {
        if (-not (Resolve-PayloadFile $f)) {
            Die (Get-Msg 'err_missing_payload_build' $f)
        }
    }
}

$machineRoots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
$needsAdmin = $false
foreach ($root in $machineRoots) {
    $prefix = $root.TrimEnd('\') + '\'
    if ($ResDir.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        $needsAdmin = $true
        break
    }
}
if ($needsAdmin) {
    $isAdmin = $false
    try {
        $identity  = [System.Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object System.Security.Principal.WindowsPrincipal -ArgumentList $identity
        $isAdmin   = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch { [void]$_ } # Keep $isAdmin = $false if WindowsIdentity check fails.
    if (-not $isAdmin) {
        $launcherName = if ($Uninstall) { 'uninstall.bat' } else { 'install.bat' }
        Die (Get-Msg 'err_program_files_admin' $ResDir $launcherName)
    }
}

$running = @(Get-RunningClientProcesses -ResourcesDir $ResDir)
if (@($running).Count -gt 0) {
    if ($NonInteractive) {
        Die (Get-Msg 'err_running_noninteractive')
    }
    Write-Host (Get-Msg 'warn_app_running' @($running).Count)
    $ans = Read-Host (Get-Msg 'prompt_quit_app')
    if ([string]::IsNullOrWhiteSpace($ans) -or ($ans -match '^[Yy]')) {
        foreach ($p in $running) {
            try {
                if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
                    $null = $p.CloseMainWindow()
                }
            } catch { [void]$_ } # Ignore processes exiting while sending close signal.
        }
        $ids = @($running | ForEach-Object { $_.Id })
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $alive = @($running)
        while ($sw.ElapsedMilliseconds -lt 5000) {
            $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
            if (@($alive).Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
        }
        if (@($alive).Count -gt 0) {
            $alive | Stop-Process -Force -ErrorAction SilentlyContinue
            $sw.Restart()
            while ($sw.ElapsedMilliseconds -lt 5000) {
                $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
                if (@($alive).Count -eq 0) { break }
                Start-Sleep -Milliseconds 250
            }
        }
        if (@($alive).Count -gt 0) {
            foreach ($p in $alive) {
                try { & taskkill.exe /F /T /PID $p.Id 2>$null | Out-Null } catch { [void]$_ } # Ignore already-exited PIDs.
            }
            $sw.Restart()
            while ($sw.ElapsedMilliseconds -lt 3000) {
                $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
                if (@($alive).Count -eq 0) { break }
                Start-Sleep -Milliseconds 250
            }
        }
        $stillRunning = @(Get-RunningClientProcesses -ResourcesDir $ResDir)
        if (@($stillRunning).Count -gt 0) {
            $runningIds = ($stillRunning | ForEach-Object { $_.Id }) -join ', '
            Die (Get-Msg 'err_quit_failed' $runningIds)
        }
        if (-not (Wait-FileUnlocked -FilePath $AsarPath -TimeoutMs 5000)) {
            Die (Get-Msg 'err_asar_locked')
        }
        Ok (Get-Msg 'ok_app_closed')
    } else {
        Die (Get-Msg 'err_quit_manual')
    }
}

# ---------- 卸载流程 ----------
# 只依据 hook 标记决定是否改写 app.asar：找不到锚点通常说明宿主已升级，绝不能用旧备份覆盖新版客户端。
if ($Uninstall) {
    # '--json' 与 doctor 一样作为第三个参数传给 inspect；退出码只表示 app.asar 能否解析
    $curInspect = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath -OutputAsar '--json'
    $inspectObj = $null
    if ($curInspect.ExitCode -eq 0) {
        try { $inspectObj = $curInspect.Stdout | ConvertFrom-Json } catch { $inspectObj = $null }
    }
    $hookFlags = @('hasCurrentHook', 'hasOutdatedHook', 'hasLegacyHook')
    $inspectOk = ($null -ne $inspectObj)
    if ($inspectOk) {
        foreach ($flag in $hookFlags) {
            $flagVal = Get-JsonProp $inspectObj $flag $null
            if (-not ($flagVal -is [bool])) { $inspectOk = $false }
        }
    }
    if (-not $inspectOk) {
        Die (Get-Msg 'err_uninst_unparseable' $curInspect.Stderr)
    }
    $hasHook = $false
    foreach ($flag in $hookFlags) {
        if ([bool](Get-JsonProp $inspectObj $flag $false)) { $hasHook = $true }
    }

    if ((-not (Test-Path -LiteralPath $BackupPath)) -and (Test-Path -LiteralPath $LegacyBackupPath)) {
        if (-not (Test-Path -LiteralPath $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null }
        Move-Item -LiteralPath $LegacyBackupPath -Destination $BackupPath -Force -ErrorAction SilentlyContinue
    }

    if ($hasHook) {
        $tmpRestore = "$AsarPath.restore.tmp"
        if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
        $stripped = $false
        $stripRes = Invoke-AsarEngine -Runtime $Runtime -Action 'strip' -TargetAsar $AsarPath -OutputAsar $tmpRestore
        if ($stripRes.ExitCode -eq 5) {
            if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
            Write-Host "[X] $(Get-Msg 'err_protocol_mismatch')" -ForegroundColor Red
            exit 5
        }
        if ($stripRes.ExitCode -eq 0) {
            $vStrip = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $tmpRestore
            if ($vStrip.ExitCode -eq 0) {
                $stripped = $true
            } else {
                Warn (Get-Msg 'warn_uninst_strip_verify' $vStrip.Stderr)
            }
        } else {
            Warn (Get-Msg 'warn_uninst_strip_failed' $stripRes.Stderr)
        }

        if ($stripped) {
            try {
                Move-CleanAsarIntoPlace $tmpRestore
            } catch {
                if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_replace_asar' $_.Exception.Message)
            }
            Clear-StockBackup
            Ok (Get-Msg 'ok_uninst_stripped')
        } else {
            if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
            Warn (Get-Msg 'warn_uninst_checking_bak')
            if (-not (Test-StockBackupMatchesHost)) {
                Die (Get-Msg 'err_uninst_no_safe_bak')
            }
            try {
                Copy-Item -LiteralPath $BackupPath -Destination $tmpRestore -Force
                $vCopy = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $tmpRestore
                if ($vCopy.ExitCode -ne 0) {
                    throw (Get-Msg 'err_bak_copy_verify' $vCopy.Stderr)
                }
                if ((Get-Sha256Hex $tmpRestore) -ne (Get-Sha256Hex $BackupPath)) {
                    throw (Get-Msg 'err_bak_copy_hash')
                }
                Move-CleanAsarIntoPlace $tmpRestore
            } catch {
                if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_uninst_restore_failed' $_.Exception.Message)
            }
            Clear-StockBackup
            Ok (Get-Msg 'ok_uninst_restored_bak')
        }
    } elseif ((Test-Path -LiteralPath $BackupPath) -or (Test-Path -LiteralPath $BackupMetaPath)) {
        Clear-StockBackup
        Warn (Get-Msg 'warn_uninst_no_hook_stale')
        Write-Host (Get-Msg 'warn_uninst_no_hook_detail') -ForegroundColor Yellow
    } else {
        Ok (Get-Msg 'ok_uninst_already_clean')
    }

    if (Test-Path -LiteralPath $LegacyBackupPath) {
        Remove-Item -LiteralPath $LegacyBackupPath -Force -ErrorAction SilentlyContinue
    }

#region UninstallCleanup
    function Invoke-UninstallCleanup {
        param(
            [string]$LegacyAppDir,
            [string[]]$UserThemeDirs,
            [string]$AutoHealEngineDir
        )
        # Remove scheduled tasks first so locked theme files cannot leave orphan auto-heal tasks behind.
        if (-not $IsSandbox) {
            if (Remove-ScheduledTaskIfExists $AutoHealTaskName) {
                Ok (Get-Msg 'ok_uninst_task_removed' $AutoHealTaskName)
            }
            if (Remove-ScheduledTaskIfExists $AutoHealPeriodicTask) {
                Ok (Get-Msg 'ok_uninst_periodic_removed' $AutoHealPeriodicTask)
            }
            if (Remove-ScheduledTaskIfExists $LegacyAutoHealTask) {
                Ok (Get-Msg 'ok_legacy_task_removed' $LegacyAutoHealTask)
            }
        }
        # Delete the engine dir only after the tasks, so no task is left pointing at a missing script.
        if ($EngineOpsAllowed -and (Remove-EngineDir)) {
            Ok (Get-Msg 'ok_deleted_engine' $AutoHealEngineDir)
        }
        if ($LegacyAppDir -and (Test-Path -LiteralPath $LegacyAppDir)) {
            try {
                Remove-Item -LiteralPath $LegacyAppDir -Recurse -Force
                Ok (Get-Msg 'ok_deleted_legacy_theme' $LegacyAppDir)
            } catch {
                Warn (Get-Msg 'warn_delete_dir_failed' $LegacyAppDir $_.Exception.Message)
            }
        }
        foreach ($d in @($UserThemeDirs)) {
            if ($d -and (Test-Path -LiteralPath $d)) {
                try {
                    foreach ($fname in @('current.css', 'current.js', 'integrity.json')) {
                        $fp = Join-Path $d $fname
                        if (Test-Path -LiteralPath $fp -PathType Leaf) {
                            Remove-Item -LiteralPath $fp -Force
                        }
                    }
                    foreach ($tmpSub in @(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '.staging.*' -or $_.Name -like '.rollback.*' })) {
                        Remove-Item -LiteralPath $tmpSub.FullName -Recurse -Force -ErrorAction SilentlyContinue
                    }
                    if (@(Get-ChildItem -LiteralPath $d -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                        Remove-Item -LiteralPath $d -Force
                    }
                    Ok (Get-Msg 'ok_deleted_path' $d)
                } catch {
                    Warn (Get-Msg 'warn_delete_dir_failed' $d $_.Exception.Message)
                }
            }
        }
    }
#endregion UninstallCleanup
    Enter-WriteLock -Entry 'uninstall'
    try {
        $healthFile = Join-Path $UserDataDir 'custom-theme-health.json'
        if (Test-Path -LiteralPath $healthFile -PathType Leaf) {
            Remove-Item -LiteralPath $healthFile -Force -ErrorAction SilentlyContinue
        }
        Invoke-UninstallCleanup -LegacyAppDir $LegacyAppThemeDir -UserThemeDirs $ThemeDirs -AutoHealEngineDir $EngineDir
        Write-Host (Get-Msg 'ok_uninst_done')
        exit 0
    } finally {
        Exit-WriteLock
    }
}

Enter-WriteLock -Entry 'install'
try {
if ($Script:PayloadPolicyArg) {
    foreach ($d in $ThemeDirs) {
        Write-PrefsPayloadPolicy $d $Script:PayloadPolicyArg
    }
}
$EffectivePayloadPolicy = if ($Script:PayloadPolicyArg) { $Script:PayloadPolicyArg } else { Read-PrefsPayloadPolicy $ThemeDirs[0] }

# ---------- 安装流程：1) 预检 app.asar ----------
$inspectRes = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath
if ($inspectRes.ExitCode -ne 0) {
    Die (Get-Msg 'err_inst_unparseable' $inspectRes.Stderr)
}
$asarState = $inspectRes.Stdout

# ---------- 安装流程：2) 原厂备份与自愈 ----------
if (-not (Test-Path -LiteralPath $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}
if ((-not (Test-Path -LiteralPath $BackupPath)) -and (Test-Path -LiteralPath $LegacyBackupPath)) {
    Move-Item -LiteralPath $LegacyBackupPath -Destination $BackupPath -Force -ErrorAction SilentlyContinue
}
if (Test-Path -LiteralPath $LegacyBackupPath) {
    Remove-Item -LiteralPath $LegacyBackupPath -Force -ErrorAction SilentlyContinue
}

if ($asarState -eq 'CLEAN') {
    if (Test-Path -LiteralPath $BackupPath) {
        $currentHash = Get-Sha256Hex $AsarPath
        $backupHash  = Get-Sha256Hex $BackupPath
        if ($currentHash -ne $backupHash) {
            Copy-StockBackupAtomically -SourcePath $AsarPath
            Ok (Get-Msg 'ok_bak_refreshed' $BackupPath)
        } else {
            if (-not (Test-Path -LiteralPath $BackupMetaPath -PathType Leaf)) {
                Write-StockBackupMetadata
            }
            Ok (Get-Msg 'ok_bak_verified' $BackupPath)
        }
    } else {
        Copy-StockBackupAtomically -SourcePath $AsarPath
        Ok (Get-Msg 'ok_bak_created' $BackupPath)
    }
} else {
    $needHeal = $false
    if (-not (Test-Path -LiteralPath $BackupPath)) {
        $needHeal = $true
    } else {
        $bakCheck = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $BackupPath
        if ($bakCheck.ExitCode -ne 0 -or $bakCheck.Stdout -ne 'CLEAN') {
            $needHeal = $true
        }
    }
    if ($needHeal) {
        Info (Get-Msg 'info_bak_healing')
        $tmpStock = "$BackupPath.tmp.$PID"
        if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
        $healRes = Invoke-AsarEngine -Runtime $Runtime -Action 'strip' -TargetAsar $AsarPath -OutputAsar $tmpStock
        if ($healRes.ExitCode -eq 5) {
            if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
            Write-Host "[X] $(Get-Msg 'err_protocol_mismatch')" -ForegroundColor Red
            exit 5
        }
        if ($healRes.ExitCode -eq 0) {
            $vClean = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $tmpStock
            if ($vClean.ExitCode -ne 0) {
                if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_bak_heal_verify' $vClean.Stderr)
            }
            try {
                Move-FileAtomically -SourceTmp $tmpStock -TargetPath $BackupPath
            } catch {
                if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
                Die (Get-Msg 'err_bak_heal_replace' $_.Exception.Message)
            }
            Write-StockBackupMetadata
            Ok (Get-Msg 'ok_bak_healed' $BackupPath)
        } else {
            if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
            Warn (Get-Msg 'warn_bak_heal_skipped' $healRes.Stderr)
        }
    } else {
        if (-not (Test-Path -LiteralPath $BackupMetaPath -PathType Leaf)) {
            Write-StockBackupMetadata
        }
        Ok (Get-Msg 'ok_bak_ok' $BackupPath)
    }
}

# ---------- 安装流程：3) 分发主题文件到用户目录（.staging.<PID> 事务 + integrity.json + block 前置核验） ----------
$utf8NoBomPayload = New-Object System.Text.UTF8Encoding -ArgumentList $false
$pureThemeVer = $CurrentVersion.TrimStart('v', 'V')
$rollbackEntries = @()

function Restore-WinDeployedPayloads {
    param($Entries)
    foreach ($entry in $Entries) {
        $dir = $entry.Dir
        $rbDir = $entry.RollbackDir
        foreach ($name in (@($Payloads) + @('integrity.json'))) {
            $dst = Join-Path $dir $name
            $bak = Join-Path $rbDir $name
            if (Test-Path -LiteralPath $bak -PathType Leaf) {
                Move-Item -LiteralPath $bak -Destination $dst -Force -ErrorAction SilentlyContinue
            } elseif (Test-Path -LiteralPath $dst -PathType Leaf) {
                Remove-Item -LiteralPath $dst -Force -ErrorAction SilentlyContinue
            }
        }
        if (Test-Path -LiteralPath $entry.StagingDir) { Remove-Item -LiteralPath $entry.StagingDir -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $rbDir) { Remove-Item -LiteralPath $rbDir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

try {
    foreach ($d in $ThemeDirs) {
        if (-not (Test-Path -LiteralPath $d -PathType Container)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
        Set-ThemeDirOwnerOnlyAcl $d
        $stagingDir = Join-Path $d ".staging.$PID"
        $rbDir = Join-Path $d ".rollback.$PID"
        if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $rbDir) { Remove-Item -LiteralPath $rbDir -Recurse -Force -ErrorAction SilentlyContinue }
        New-Item -ItemType Directory -Path $stagingDir -Force | Out-Null
        New-Item -ItemType Directory -Path $rbDir -Force | Out-Null
        $rollbackEntries += [pscustomobject]@{ Dir = $d; StagingDir = $stagingDir; RollbackDir = $rbDir }

        $stagedHashes = @{}
        foreach ($f in $Payloads) {
            $srcFile = Resolve-PayloadFile $f
            if (-not $srcFile) {
                throw (Get-Msg 'err_payload_copy_missing' $f)
            }
            if ($IsSandbox -and ($env:AG_SIMULATE_PAYLOAD_FAIL -eq $f)) {
                throw "Simulated staging failure for $f"
            }
            $dstStage = Join-Path $stagingDir $f
            Copy-Item -LiteralPath $srcFile -Destination $dstStage -Force
            $stagedHashes[$f] = 'sha256:' + (Get-Sha256Hex $dstStage)
        }

        $integObj = [ordered]@{
            schema       = 1
            themeVersion = (ConvertTo-SafeVersionToken $pureThemeVer)
            writtenAt    = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
            files        = [ordered]@{
                'current.js'  = [string]$stagedHashes['current.js']
                'current.css' = [string]$stagedHashes['current.css']
            }
        }
        $integStage = Join-Path $stagingDir 'integrity.json'
        [System.IO.File]::WriteAllText($integStage, (($integObj | ConvertTo-Json -Depth 5) + "`n"), $utf8NoBomPayload)
        foreach ($item in (@($Payloads) + @('integrity.json'))) {
            $curPath = Join-Path $d $item
            if (Test-Path -LiteralPath $curPath -PathType Leaf) {
                Move-Item -LiteralPath $curPath -Destination (Join-Path $rbDir $item) -Force
            }
        }
        foreach ($item in (@($Payloads) + @('integrity.json'))) {
            if ($IsSandbox -and ($env:AG_SIMULATE_COMMIT_FAIL -eq $item)) {
                throw "Simulated commit failure for $item"
            }
            Move-Item -LiteralPath (Join-Path $stagingDir $item) -Destination (Join-Path $d $item) -Force
        }
        if (Test-Path -LiteralPath $stagingDir) { Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue }
        $integFinal = Join-Path $d 'integrity.json'
        $latestPayloadTime = [DateTime]::MinValue
        foreach ($f in $Payloads) {
            $pItem = Get-Item -LiteralPath (Join-Path $d $f)
            if ($pItem.LastWriteTimeUtc -gt $latestPayloadTime) { $latestPayloadTime = $pItem.LastWriteTimeUtc }
        }
        $integItem = Get-Item -LiteralPath $integFinal
        if ($integItem.LastWriteTimeUtc -lt $latestPayloadTime) {
            [System.IO.File]::SetLastWriteTimeUtc($integFinal, $latestPayloadTime)
        }
    }
} catch {
    Restore-WinDeployedPayloads $rollbackEntries
    Die (Get-Msg 'err_payload_stage_fail' $_.Exception.Message)
}

if ($EffectivePayloadPolicy -eq 'block') {
    $blockFailed = $false
    foreach ($d in $ThemeDirs) {
        if ($IsSandbox -and ($env:AG_TEST_SIMULATE_TAMPER -eq '1')) {
            [System.IO.File]::AppendAllText((Join-Path $d 'current.js'), "`n/* tampered */`n", $utf8NoBomPayload)
        }
        try {
            $integ = Get-Content -LiteralPath (Join-Path $d 'integrity.json') -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($f in $Payloads) {
                $exp = ([string](Get-JsonProp $integ.files $f '') -replace '^sha256:', '').ToLowerInvariant()
                $act = (Get-Sha256Hex (Join-Path $d $f)).ToLowerInvariant()
                if (-not $exp -or $act -ne $exp) { $blockFailed = $true; break }
            }
        } catch {
            $blockFailed = $true
        }
        if ($blockFailed) { break }
    }
    if ($blockFailed) {
        Restore-WinDeployedPayloads $rollbackEntries
        Write-Host "[X] $(Get-Msg 'err_payload_block_verify')" -ForegroundColor Red
        exit 6
    }
}

foreach ($entry in $rollbackEntries) {
    if (Test-Path -LiteralPath $entry.RollbackDir) { Remove-Item -LiteralPath $entry.RollbackDir -Recurse -Force -ErrorAction SilentlyContinue }
}

if (Test-Path -LiteralPath $LegacyAppThemeDir) {
    Remove-Item -LiteralPath $LegacyAppThemeDir -Recurse -Force
    Ok (Get-Msg 'ok_legacy_app_theme_cleaned' $LegacyAppThemeDir)
}
Ok (Get-Msg 'ok_payloads_deployed' ($ThemeDirs -join ', '))

# ---------- 安装流程：4) 注入跨平台 Hook ----------
$TmpPath = "$AsarPath.tmp.$PID"
if (Test-Path -LiteralPath $TmpPath) { Remove-Item -LiteralPath $TmpPath -Force }

$asarTouched = $false
try {
    $injectRes = Invoke-AsarEngine -Runtime $Runtime -Action 'inject' -TargetAsar $AsarPath -OutputAsar $TmpPath
    if ($injectRes.ExitCode -eq 5) {
        Write-Host "[X] $(Get-Msg 'err_protocol_mismatch')" -ForegroundColor Red
        exit 5
    }
    if ($injectRes.ExitCode -ne 0) {
        throw (Get-Msg 'err_inject_build' $injectRes.Stderr)
    }
    $verifyTmp = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-patched' -TargetAsar $TmpPath
    if ($verifyTmp.ExitCode -ne 0) {
        throw (Get-Msg 'err_inject_tmp_verify' $verifyTmp.Stderr)
    }
    Move-FileAtomically -SourceTmp $TmpPath -TargetPath $AsarPath
    $asarTouched = $true
    $deltaBytes = $injectRes.Stdout -replace '^INJECT_OK:', ''
    Ok (Get-Msg 'ok_injected' $deltaBytes $HookVersion)
} catch {
    if ($asarTouched) {
        if (Test-Path -LiteralPath $BackupPath -PathType Leaf) {
            try {
                Restore-AsarFromBackup
                Warn (Get-Msg 'warn_rolled_back')
            } catch {
                Write-Host (Get-Msg 'err_auto_rollback_failed' $_.Exception.Message $BackupPath $AsarPath) -ForegroundColor Red
            }
        } else {
            Write-Host (Get-Msg 'err_no_backup_rollback') -ForegroundColor Red
        }
    } else {
        Info (Get-Msg 'info_no_rollback_needed')
    }
    $rollbackNote = if ($asarTouched) { '' } else { Get-Msg 'note_no_rollback_needed' }
    Die (Get-Msg 'err_write_verify_asar' $rollbackNote $_.Exception.Message)
} finally {
    if (Test-Path -LiteralPath $TmpPath) {
        Remove-Item -LiteralPath $TmpPath -Force -ErrorAction SilentlyContinue
    }
}

# ---------- 安装流程：5) 最终线上只读自检 ----------
$finalVerify = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-patched' -TargetAsar $AsarPath
if ($finalVerify.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $BackupPath -PathType Leaf) {
        $rollbackOk = $false
        $rollbackErr = ''
        try {
            Restore-AsarFromBackup
            $rollbackOk = $true
        } catch {
            $rollbackErr = $_.Exception.Message
        }
        if ($rollbackOk) {
            Warn (Get-Msg 'warn_rolled_back')
            Die (Get-Msg 'err_final_rolled_back' $finalVerify.Stderr)
        }
        Write-Host (Get-Msg 'err_auto_rollback_failed' $rollbackErr $BackupPath $AsarPath) -ForegroundColor Red
        Die (Get-Msg 'err_final_rollback_failed' $finalVerify.Stderr)
    }
    Die (Get-Msg 'err_final_no_backup' $finalVerify.Stderr)
}
Ok (Get-Msg 'ok_final_verify')

# ---------- Install step 6: refresh the engine dir and repoint auto-heal tasks at it ----------
# Auto-heal itself never syncs: it may run from an old extracted folder and would downgrade the engine.
if (-not $AutoHealMode) {
    Update-EngineAndTasks
}
Write-AutoHealLog -Result 'HEALED'

Write-Host ""
Write-Host (Get-Msg 'banner_done_title') -ForegroundColor Cyan
Write-Host (Get-Msg 'banner_done_body')
Write-Host (Get-Msg 'banner_done_autoheal')
Write-Host (Get-Msg 'banner_done_uninstall')
Write-Host (Get-Msg 'banner_done_doctor')
Write-Host "=========================================="
} finally {
    Exit-WriteLock
}
