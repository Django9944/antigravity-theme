# =====================================================================
#  Antigravity Theme - One-Click Installer (Windows)
#  Copyright (c) 2026 Django9944, licensed under the MIT License.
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

$Script:InstallerSelfPath = $MyInvocation.MyCommand.Path
$Script:ScriptDir = Split-Path -Parent $Script:InstallerSelfPath

function Confirm-InstallerSubmodules {
    $engineListFile = Join-Path $Script:ScriptDir 'lib\engine-files.ps1'
    if (-not (Test-Path -LiteralPath $engineListFile -PathType Leaf)) {
        [Console]::Error.WriteLine('[X] MISSING_SUBMODULE: lib/engine-files.ps1')
        exit 1
    }
    . $engineListFile
    foreach ($reqRel in @(Get-EngineFilesList)) {
        if (-not $reqRel) { continue }
        $reqFull = Join-Path $Script:ScriptDir ($reqRel.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $reqFull -PathType Leaf)) {
            [Console]::Error.WriteLine("[X] MISSING_SUBMODULE: $reqRel")
            exit 1
        }
    }
}

Confirm-InstallerSubmodules

. (Join-Path $Script:ScriptDir 'lib\engine-files.ps1')
. (Join-Path $Script:ScriptDir 'i18n\en.ps1')
. (Join-Path $Script:ScriptDir 'i18n\zh.ps1')
. (Join-Path $Script:ScriptDir 'lib\i18n.ps1')
. (Join-Path $Script:ScriptDir 'lib\paths.ps1')
. (Join-Path $Script:ScriptDir 'lib\manifest.ps1')
. (Join-Path $Script:ScriptDir 'lib\lock.ps1')
. (Join-Path $Script:ScriptDir 'lib\runtime.ps1')
. (Join-Path $Script:ScriptDir 'lib\backup.ps1')
. (Join-Path $Script:ScriptDir 'lib\engine.ps1')
. (Join-Path $Script:ScriptDir 'lib\autoheal.ps1')
. (Join-Path $Script:ScriptDir 'lib\maintenance-ops.ps1')
. (Join-Path $Script:ScriptDir 'lib\update-ops.ps1')
. (Join-Path $Script:ScriptDir 'lib\install-ops.ps1')

$Script:ManifestPath = Join-Path $Script:ScriptDir 'manifest.json'
$Script:PatcherScript = Join-Path $Script:ScriptDir 'core\asar-patcher.js'
$Script:UpdaterScript = Join-Path $Script:ScriptDir 'core\updater.js'
$Script:AutoHealTaskName = 'AntigravityTheme-AutoHeal'
$Script:AutoHealPeriodicTask = 'AntigravityTheme-AutoHeal-Periodic'
$Script:LegacyAutoHealTask = 'AntigravityCustomThemes-AutoHeal'
$Script:AutoHealMode = [bool]$AutoHeal
$Script:UserDataDir = if ($env:AG_USER_DATA_DIR) { $env:AG_USER_DATA_DIR } else { Join-Path $env:APPDATA 'Antigravity' }
$Script:AutoHealLog = Join-Path $Script:UserDataDir 'custom-theme-autoheal.log'
$Script:AutoHealState = Join-Path $Script:UserDataDir 'autoheal-notify.state'
$Script:EngineDir = if ($env:AG_ENGINE_DIR) { $env:AG_ENGINE_DIR.TrimEnd('\', '/') } else { Join-Path $env:LOCALAPPDATA 'antigravity-theme\engine' }
$Script:EngineScript = Join-Path $Script:EngineDir 'install.ps1'
$Script:EngineMarker = '.antigravity-theme-engine'
$Script:ThemeDirs = @((Join-Path $Script:UserDataDir 'custom-theme'))
$Script:Runtime = $null
$Script:ResDir = $null
$Script:CurrentVersion = 'unknown'
$Script:HookVersion = 'unknown'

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

if (-not (Test-Path -LiteralPath $Script:ManifestPath)) {
    Die (Get-Msg 'err_missing_manifest')
}
$Script:Manifest = Get-Content -LiteralPath $Script:ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$Script:CurrentVersion = [string](Get-JsonProp $Script:Manifest 'version' 'v0.2.0')
$Script:Repo = [string](Get-JsonProp $Script:Manifest 'repo' 'Django9944/antigravity-theme')
$Script:HookVersion = [string](Get-JsonProp $Script:Manifest 'hookVersion' 'v4')
$Script:ExpectedPatchState = "PATCHED_$($Script:HookVersion.ToUpperInvariant())"
$Script:PayloadDir = ([string](Get-JsonProp $Script:Manifest 'payloadDir' 'dist\runtime')) -replace '/', '\'
$rawPayloads = Get-JsonProp $Script:Manifest 'payloads' $null
$Script:Payloads = if ($null -ne $rawPayloads) { @($rawPayloads) } else { @('current.css', 'current.js') }
$Script:ReleasesUrl = "https://github.com/$Script:Repo/releases/latest"
$Script:AppPath = $AppPath
$Script:NonInteractive = [bool]$NonInteractive
$Script:Uninstall = [bool]$Uninstall

if ($CheckUpdate) { Invoke-CheckUpdateAction }

if (-not (Test-Path -LiteralPath $Script:PatcherScript)) {
    Die (Get-Msg 'err_missing_patcher')
}

if ($AutoHeal -and (-not $Script:AppPath)) {
    $savedAh = Read-PrefsAutoHeal $Script:ThemeDirs[0]
    if ($savedAh.AppPath) { $Script:AppPath = $savedAh.AppPath }
}

$locations = @(Get-ClientResources)
if (@($locations).Count -eq 0) {
    Die (Get-Msg 'err_app_not_found')
}
$Script:ResDir = $locations[0]
$Script:AsarPath = Join-Path $Script:ResDir 'app.asar'
$Script:BackupDir = if ($env:AG_BACKUP_DIR) { $env:AG_BACKUP_DIR } else { Join-Path $Script:UserDataDir 'custom-theme-backup' }
$Script:BackupPath = Join-Path $Script:BackupDir 'app.asar.stock'
$Script:BackupMetaPath = "$Script:BackupPath.json"
$Script:LegacyBackupPath = Join-Path $Script:ResDir 'app.asar.stock-backup'
$Script:LegacyAppThemeDir = Join-Path $Script:ResDir 'custom-theme'
$Script:IsSandbox = Test-IsSandboxPath $Script:ResDir
$Script:EngineOpsAllowed = (-not $Script:IsSandbox) -or [bool]$env:AG_ENGINE_DIR

Ok (Get-Msg 'ok_client_located' $Script:ResDir)

if ($DisableAutoHeal) { Invoke-DisableAutoHealAction }

$Script:Runtime = Select-AsarRuntime -ResourcesDir $Script:ResDir
if ($Doctor) { Invoke-DoctorAction }
if ($EnableAutoHeal) { Invoke-EnableAutoHealAction }
if ($AutoHeal) { Invoke-AutoHealAction }
if ($Update) { Invoke-UpdateAction }

Stop-RunningClientIfNeeded
if ($Uninstall) { Invoke-UninstallAction }
Invoke-InstallAction
