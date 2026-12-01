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
    [switch]$NonInteractive
)
$ErrorActionPreference = 'Stop'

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
$script:AutoHealLogged = $false

function Die([string]$msg)  {
    Write-Host "[X] $msg" -ForegroundColor Red
    Write-AutoHealLog -Result 'ERROR' -Detail $msg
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
    break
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
    $q = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Query', '/TN', $TaskName)
    if ($q.ExitCode -eq 0) {
        $del = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Delete', '/TN', $TaskName, '/F')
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
    $q = Invoke-ProcessCaptured -FilePath 'schtasks.exe' -Arguments @('/Query', '/TN', $TaskName, '/XML')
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
    Die "缺少清单文件 manifest.json —— 请在完整的主题包目录内运行本脚本。"
}
$Manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

$CurrentVersion = if ($Manifest.version)     { [string]$Manifest.version }     else { 'v0.2.0' }
$Repo           = if ($Manifest.repo)        { [string]$Manifest.repo }        else { 'Django9944/antigravity-theme' }
$HookVersion        = if ($Manifest.hookVersion) { [string]$Manifest.hookVersion } else { 'v3' }
$ExpectedPatchState = "PATCHED_$($HookVersion.ToUpperInvariant())"
$PayloadDir     = if ($Manifest.payloadDir)  { ([string]$Manifest.payloadDir) -replace '/', '\' } else { 'dist\runtime' }
$Payloads       = if ($Manifest.payloads)    { @($Manifest.payloads) }         else { @('current.css', 'current.js') }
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
    if ($null -eq $Arg) { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }
    return '"' + ($Arg -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Invoke-ProcessCaptured {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 0
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = (($Arguments | ForEach-Object { Format-CmdArg $_ }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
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
    Info "正在检测 GitHub 最新发行版 ($Repo)..."
    try {
        $remoteTag = ''
        $publishedAt = '近期'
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
                if ($summaryLines.Count -gt 0) { $summary = $summaryLines -join "`n" }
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

            $remoteTag = [string]$release.tag_name
            if ($release.published_at) {
                if ($release.published_at -is [datetime]) {
                    $publishedAt = $release.published_at.ToString('yyyy-MM-dd')
                } else {
                    $parsedDt = [datetime]::MinValue
                    $rawPub = [string]$release.published_at
                    if ([datetime]::TryParse($rawPub, [ref]$parsedDt)) {
                        $publishedAt = $parsedDt.ToString('yyyy-MM-dd')
                    } elseif ($rawPub.Length -ge 10) {
                        $publishedAt = $rawPub.Substring(0, 10)
                    }
                }
            }

            if ($release.html_url -and ([string]$release.html_url -match '^https://github\.com/')) {
                $htmlUrl = [string]$release.html_url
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
            if ($release.body) {
                $summary = ($release.body -split "`r?`n" | Where-Object { $_ -match '^(?:###\s+(?!🚀|🔒)|[-*]\s+|\d+\.\s+)' -and $_ -notmatch '^\*\*Full Changelog\*\*' } | Select-Object -First 8) -join "`n"
            }
        }

        Write-Host ""
        if ($hasUpdate) {
            Write-Host "[!] 发现新版本：$remoteTag （当前版本：$CurrentVersion）" -ForegroundColor Green
            Write-Host "    发布时间：$publishedAt" -ForegroundColor Gray
            if ($summary) {
                Write-Host "`n更新内容描述：" -ForegroundColor Yellow
                Write-Host $summary -ForegroundColor Gray
            }
            Write-Host ""
            if (-not $NonInteractive) {
                $open = Read-Host "是否立即自动下载校验并更新？(Y=自动更新 / B=仅打开浏览器 / N=取消) [默认 Y]"
                if ($open -eq '' -or $open -match '^[Yy]') {
                    $reArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path, '-Update')
                    if ($AppPath) { $reArgs += @('-AppPath', $AppPath) }
                    & powershell.exe @reArgs
                    exit $LASTEXITCODE
                } elseif ($open -match '^[Bb]') {
                    Start-Process $htmlUrl
                    Ok "已调起默认浏览器打开发布页面。"
                }
            }
        } else {
            Ok "当前已是最新版本 ($CurrentVersion)，无需更新。"
        }
    } catch {
        Warn "检查更新失败（$($_.Exception.Message)）。"
        Write-Host "    您也可以随时直接在浏览器中访问：" -ForegroundColor Gray
        Write-Host "    $ReleasesUrl" -ForegroundColor Cyan
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $PatcherScript)) {
    Die "缺少共享补丁引擎 core\asar-patcher.js —— 请在完整的主题包目录内运行本脚本。"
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
        Die "指定的路径下未找到 resources\app.asar: $AppPath"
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

    Die "未找到可用的 Node.js 运行时（Antigravity.exe / node），无法调用 core\asar-patcher.js。"
}

function Invoke-AsarEngine {
    param(
        [Parameter(Mandatory = $true)]$Runtime,
        [Parameter(Mandatory = $true)][string]$Action,
        [Parameter(Mandatory = $true)][string]$TargetAsar,
        [string]$OutputAsar = ''
    )
    $argList = @($PatcherScript, $Action, $TargetAsar)
    if ($OutputAsar) { $argList += $OutputAsar }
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
if ($locations.Count -eq 0) {
    Die "未找到 Antigravity 客户端。请确认已安装官方 Antigravity（默认位于 %LOCALAPPDATA%\Programs\Antigravity）。"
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
        throw "引擎目录已存在且不是本主题创建的：$engineFull"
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
            if (-not $src) { throw "缺少主题文件 $f" }
            Copy-Item -LiteralPath $src -Destination (Join-Path $tmp (Join-Path 'dist\runtime' $f)) -Force
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText((Join-Path $tmp $EngineMarker), "$CurrentVersion`n", $utf8NoBom)
        $expected = @($EngineFiles) + @($Payloads | ForEach-Object { Join-Path 'dist\runtime' $_ })
        foreach ($rel in $expected) {
            if (-not (Test-Path -LiteralPath (Join-Path $tmp $rel) -PathType Leaf)) { throw "引擎目录副本缺少 $rel" }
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
    Ok "已同步自动修复引擎目录 -> $engineFull"
}

function Remove-EngineDir {
    if (-not (Test-Path -LiteralPath $EngineDir)) { return $false }
    if (-not (Test-EngineDirIsOurs)) {
        Warn "引擎目录不是本主题创建的，已跳过删除：$EngineDir"
        return $false
    }
    try {
        Remove-Item -LiteralPath $EngineDir -Recurse -Force
    } catch {
        Warn "删除自动修复引擎目录失败（$($_.Exception.Message)）：$EngineDir"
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
        throw "创建计划任务失败：$($_.Exception.Message)"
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
        Ok "自动修复计划任务已迁移并指向引擎目录中的脚本 ($EngineScript)"
    } catch {
        Warn "改写自动修复计划任务失败（$($_.Exception.Message)），请运行 install.ps1 -EnableAutoHeal 重试。"
        return
    }
    if ($hasLegacy -and (Remove-ScheduledTaskIfExists $LegacyAutoHealTask)) {
        Ok "已清理旧版计划任务 ($LegacyAutoHealTask)"
    }
}

# After a successful install and after -Update: sync the engine dir, then fix the tasks (never from a sandbox).
function Update-EngineAndTasks {
    if (-not $EngineOpsAllowed) { return }
    try {
        Sync-EngineDir
    } catch {
        Warn "同步自动修复引擎目录失败（$($_.Exception.Message)），已保留原有引擎目录与计划任务。"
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
        Warn "写入原厂备份元数据失败（$($_.Exception.Message)），卸载时只依赖逆向剥离。"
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
        Warn "未找到原厂备份 ($BackupPath)。"
        return $false
    }
    if (-not (Test-Path -LiteralPath $BackupMetaPath -PathType Leaf)) {
        Warn "原厂备份缺少版本元数据 ($BackupMetaPath)，无法确认它属于当前客户端版本。"
        return $false
    }
    $metaVersion = ''
    $metaSha = ''
    try {
        $meta = Get-Content -LiteralPath $BackupMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($meta) {
            $metaVersion = [string]$meta.hostVersion
            $metaSha = [string]$meta.asarSha256
        }
    } catch {
        $metaVersion = ''
        $metaSha = ''
    }
    $curHostVersion = Get-HostVersion
    if (($metaVersion -cnotmatch '^[0-9A-Za-z.+-]+\z') -or ($metaVersion -ceq 'unknown') -or ($metaVersion -cne $curHostVersion)) {
        Warn "原厂备份记录的客户端版本 ($metaVersion) 与当前客户端版本 ($curHostVersion) 不一致或无法确认。"
        return $false
    }
    $backupSha = ''
    try { $backupSha = Get-Sha256Hex $BackupPath } catch { $backupSha = '' }
    if (($metaSha -cnotmatch '^[0-9a-f]{64}\z') -or ($backupSha -cne $metaSha)) {
        Warn "原厂备份的 SHA-256 与元数据记录不一致。"
        return $false
    }
    $vBackup = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $BackupPath
    if ($vBackup.ExitCode -ne 0) {
        Warn "原厂备份未通过纯净校验 (verify-clean)：$($vBackup.Stderr)"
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
            throw "临时备份文件哈希校验不一致"
        }
        Move-FileAtomically -SourceTmp $tmpBak -TargetPath $BackupPath
    } catch {
        if (Test-Path -LiteralPath $tmpBak) { Remove-Item -LiteralPath $tmpBak -Force -ErrorAction SilentlyContinue }
        Die "写入原厂备份失败（原备份保持不变）：$($_.Exception.Message)"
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
            throw "回滚临时文件哈希校验不一致"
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
        throw "替换后 app.asar 哈希校验失败"
    }
}
Ok "已定位客户端：$ResDir"

# ---------- 停用宿主升级自动恢复 (-DisableAutoHeal) ----------
if ($DisableAutoHeal) {
    if ($IsSandbox) {
        Ok "沙盒测试模式：跳过真实计划任务停用。"
        exit 0
    }
    $removed = Remove-ScheduledTaskIfExists $AutoHealTaskName
    $removedPeriodic = Remove-ScheduledTaskIfExists $AutoHealPeriodicTask
    $removedLegacy = Remove-ScheduledTaskIfExists $LegacyAutoHealTask
    if ($removed -or $removedPeriodic -or $removedLegacy) {
        Ok "已停用并删除计划任务 ($AutoHealTaskName / $AutoHealPeriodicTask)"
    } else {
        Ok "当前未启用宿主升级自动恢复计划任务。"
    }
    exit 0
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
    $res = Invoke-AsarEngine -Runtime $Runtime -Action 'doctor' -TargetAsar $AsarPath
    if ($res.Stdout) { Write-Host $res.Stdout }
    if ($res.Stderr) { Write-Host $res.Stderr -ForegroundColor Yellow }
    # The exit code still comes from the engine doctor alone.
    try { Write-AutoHealDoctorReport } catch { Warn "自动修复状态读取失败：$($_.Exception.Message)" }
    exit $res.ExitCode
}

# ---------- 启用宿主升级自动恢复 (-EnableAutoHeal) ----------
if ($EnableAutoHeal) {
    if ($EngineOpsAllowed) {
        try {
            Sync-EngineDir
        } catch {
            Die "同步自动修复引擎目录失败：$($_.Exception.Message)"
        }
    }
    if ($IsSandbox) {
        Ok "沙盒测试模式：跳过真实计划任务创建。"
        exit 0
    }
    if (-not (Test-Path -LiteralPath $EngineScript -PathType Leaf)) {
        Die "引擎目录中缺少 install.ps1 ($EngineScript)，已取消启用自动修复。"
    }
    try {
        Register-AutoHealTasks
    } catch {
        Die $_.Exception.Message
    }
    if (Remove-ScheduledTaskIfExists $LegacyAutoHealTask) {
        Ok "已清理旧版计划任务 ($LegacyAutoHealTask)"
    }
    Ok "已启用宿主升级自动恢复计划任务 ($AutoHealTaskName 登录触发 + 每 4 小时巡检)"
    Write-Host "    引擎脚本：$EngineScript" -ForegroundColor Gray
    Write-Host "    停用命令：powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DisableAutoHeal" -ForegroundColor Gray
    exit 0
}

$Runtime = Select-AsarRuntime -ResourcesDir $ResDir

# ---------- 静默自愈模式 (-AutoHeal) ----------
if ($AutoHeal) {
    $NonInteractive = $true
    # A host update may still be writing app.asar: inspect up to 3 times before concluding.
    $retryDelay = 10
    if ($env:AG_AUTOHEAL_RETRY_DELAY -match '^\d+$') { $retryDelay = [int]$env:AG_AUTOHEAL_RETRY_DELAY }
    $ahCheck = $null
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $ahCheck = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath
        if ($ahCheck.ExitCode -eq 0) { break }
        $reason = if ($ahCheck.ExitCode -eq 2) { '未找到注入锚点' } else { '无法解析 app.asar' }
        if ($attempt -lt 3) {
            Warn "$reason (inspect $attempt/3)，宿主可能仍在写入 app.asar，$retryDelay 秒后重试..."
            Start-Sleep -Seconds $retryDelay
        } else {
            Warn "$reason (inspect $attempt/3)，已停止重试。"
        }
    }
    if ($ahCheck.ExitCode -eq 0 -and $ahCheck.Stdout -eq $ExpectedPatchState) {
        Write-AutoHealLog -Result 'OK'
        exit 0
    }
    if ($ahCheck.ExitCode -eq 2) {
        Write-AutoHealLog -Result 'ANCHOR_MISSING'
        Warn "检测到 Antigravity 已升级且注入锚点发生变化，已安全跳过自动恢复。请运行 install.ps1 -Update 更新主题包。"
        exit 2
    }
    if ($ahCheck.ExitCode -ne 0) {
        Die "自愈检测异常：$($ahCheck.Stderr)"
    }
    $runningAh = @(Get-RunningClientProcesses -ResourcesDir $ResDir)
    if ($runningAh.Count -gt 0 -or (-not (Wait-FileUnlocked -FilePath $AsarPath -TimeoutMs 1500))) {
        Write-AutoHealLog -Result 'DEFERRED' -Detail "Antigravity 正在运行或 app.asar 被占用 ($($ahCheck.Stdout))，等待下次登录或定时巡检"
        Info "检测到 Antigravity 正在运行，已记录日志并延后至下次登录或空闲周期自动恢复。"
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
        Write-AutoHealLog -Result 'PERMISSION_DENIED' -Detail "无法写入 $ResDir（$probeError），请以管理员身份运行 install.bat 重新安装"
        Warn "自动恢复无法写入 $ResDir，已保持 app.asar 不变。请右键 install.bat 选择「以管理员身份运行」重新安装。"
        exit 3
    }
    Info "检测到宿主升级覆盖了 app.asar ($($ahCheck.Stdout))，正在静默恢复主题注入..."
}

# ---------- 一键在线自动更新 (-Update) ----------
if ($Update) {
    if (-not (Test-Path -LiteralPath $UpdaterScript)) {
        Die "缺少更新引擎 core\updater.js —— 请在完整的主题包目录内运行本脚本。"
    }
    Info "正在检查并拉取最新发行版 ($Repo)..."
    $chk = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments @($UpdaterScript, 'check', '--platform', 'windows', '--format', 'env') -Environment $Runtime.Env
    if ($chk.ExitCode -ne 0) {
        Die "检查更新失败：$($chk.Stderr)"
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
        Ok "当前已是最新版本 ($CurrentVersion)，无需更新。"
        exit 0
    }

    if ($chkSummaryLines.Count -gt 0) {
        Write-Host "`n本次版本更新描述 ($chkRemoteTag)：" -ForegroundColor Yellow
        Write-Host ($chkSummaryLines -join "`n") -ForegroundColor Gray
        Write-Host ""
    }

    $dirsToCheck = @($ScriptDir) + @($ThemeDirs)
    if ($EngineOpsAllowed) { $dirsToCheck += $EngineDir }
    foreach ($d in $dirsToCheck) {
        if (-not (Test-DirectoryWritable -DirPath $d)) {
            Write-Host "[X] 目标目录不可写，无法执行在线更新（已终止，未开始下载）：$d" -ForegroundColor Red
            exit 3
        }
    }

    Info "发现新版本 $chkRemoteTag，正在下载并校验签名与 SHA256SUMS.txt..."
    $tmpUpdDir = Join-Path ([System.IO.Path]::GetTempPath()) ("ag-theme-update-" + [System.Guid]::NewGuid().ToString('N').Substring(0, 8))
    try {
        $dl = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments @($UpdaterScript, 'download', $tmpUpdDir, '--platform', 'windows', '--format', 'env') -Environment $Runtime.Env
        if ($dl.ExitCode -ne 0) {
            Die "下载、Ed25519 签名或 SHA256 校验失败：$($dl.Stderr)"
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
            Die "下载包未通过 Ed25519 签名或 SHA256SUMS.txt 完整性校验，已终止更新。"
        }
        $sigKeyLabel = if ($dlSigKeyId) { $dlSigKeyId } else { 'unknown' }
        Ok "Ed25519 签名 (key=$sigKeyLabel) 与 ZIP 完整性校验通过 (SHA256SUMS.txt)"

        $curStateRes = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath
        $curState = if ($curStateRes.ExitCode -eq 0) { $curStateRes.Stdout } else { 'UNKNOWN' }

        if ((-not $dlHookChanged) -and ($curState -eq $ExpectedPatchState)) {
            Info "Hook 无需变动，执行零中断热更新..."
            $applyArgs = @($UpdaterScript, 'apply', '--platform', 'windows', $dlStagingDir, $ScriptDir) + $ThemeDirs
            $ap = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments $applyArgs -Environment $Runtime.Env
            if ($ap.ExitCode -ne 0) {
                Die "热更新文件同步失败：$($ap.Stderr)"
            }
            # The update lands next to this script first; syncing the engine makes auto-heal use it too.
            Update-EngineAndTasks
            Ok "热更新完成：$CurrentVersion -> $dlRemoteTag！在 Antigravity 窗口按 Ctrl + R 即可秒级生效。"
            exit 0
        } else {
            Info "检测到需要重新注入 app.asar (hookChanged=$dlHookChanged, state=$curState)，正在同步文件并重新安装..."
            $ap = Invoke-ProcessCaptured -FilePath $Runtime.Binary -Arguments @($UpdaterScript, 'apply', '--platform', 'windows', $dlStagingDir, $ScriptDir) -Environment $Runtime.Env
            if ($ap.ExitCode -ne 0) {
                Die "更新文件同步失败：$($ap.Stderr)"
            }
        }
    } finally {
        if (Test-Path -LiteralPath $tmpUpdDir) {
            Remove-Item -LiteralPath $tmpUpdDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $reArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $MyInvocation.MyCommand.Path, '-AppPath', (Split-Path -Parent $ResDir))
    if ($NonInteractive) { $reArgs += '-NonInteractive' }
    & powershell.exe @reArgs
    exit $LASTEXITCODE
}

if (-not $Uninstall) {
    foreach ($f in $Payloads) {
        if (-not (Resolve-PayloadFile $f)) {
            Die "缺少主题文件 $f —— 请确认 dist\runtime 或当前包目录完整，可先运行 pnpm build。"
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
        Die "目标客户端位于受保护的 Program Files 目录（$ResDir）。请右键 $launcherName 选择「以管理员身份运行」后重试。"
    }
}

$running = @(Get-RunningClientProcesses -ResourcesDir $ResDir)
if ($running.Count -gt 0) {
    if ($NonInteractive) {
        Die "检测到 Antigravity 正在运行，非交互模式下无法自动关闭。请先关闭客户端后重试。"
    }
    Write-Host "检测到目标目录的 Antigravity 正在运行（$($running.Count) 个进程）。"
    $ans = Read-Host "自动关闭它并继续？(Y/N)"
    if ($ans -match '^[Yy]') {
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
            if ($alive.Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
        }
        if ($alive.Count -gt 0) {
            $alive | Stop-Process -Force -ErrorAction SilentlyContinue
            $sw.Restart()
            while ($sw.ElapsedMilliseconds -lt 5000) {
                $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
                if ($alive.Count -eq 0) { break }
                Start-Sleep -Milliseconds 250
            }
        }
        if ($alive.Count -gt 0) {
            foreach ($p in $alive) {
                try { & taskkill.exe /F /T /PID $p.Id 2>$null | Out-Null } catch { [void]$_ } # Ignore already-exited PIDs.
            }
            $sw.Restart()
            while ($sw.ElapsedMilliseconds -lt 3000) {
                $alive = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
                if ($alive.Count -eq 0) { break }
                Start-Sleep -Milliseconds 250
            }
        }
        $stillRunning = @(Get-RunningClientProcesses -ResourcesDir $ResDir)
        if ($stillRunning.Count -gt 0) {
            Die "关闭 Antigravity 失败（进程仍在运行，PID: $(($stillRunning | ForEach-Object { $_.Id }) -join ', ')），可能需要管理员权限或请手动关闭后重试。"
        }
        if (-not (Wait-FileUnlocked -FilePath $AsarPath -TimeoutMs 5000)) {
            Die "app.asar 文件句柄尚未释放，请稍后或手动关闭相关进程后重试。"
        }
        Ok "已关闭 Antigravity"
    } else {
        Die "请手动关闭 Antigravity 后重新运行本脚本。"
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
            if (-not ($inspectObj.$flag -is [bool])) { $inspectOk = $false }
        }
    }
    if (-not $inspectOk) {
        Die "无法解析当前 app.asar，已保持原文件不变（$($curInspect.Stderr)）。请运行 install.ps1 -Doctor 查看诊断信息。"
    }
    $hasHook = $false
    foreach ($flag in $hookFlags) {
        if ($inspectObj.$flag) { $hasHook = $true }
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
        if ($stripRes.ExitCode -eq 0) {
            $vStrip = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $tmpRestore
            if ($vStrip.ExitCode -eq 0) {
                $stripped = $true
            } else {
                Warn "剥离结果未通过纯净校验：$($vStrip.Stderr)"
            }
        } else {
            Warn "逆向剥离当前 app.asar 失败：$($stripRes.Stderr)"
        }

        if ($stripped) {
            try {
                Move-CleanAsarIntoPlace $tmpRestore
            } catch {
                if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
                Die "替换 app.asar 失败：$($_.Exception.Message)"
            }
            Clear-StockBackup
            Ok "已从当前 app.asar 无损剥离主题钩子（保留当前客户端版本），并清理原厂备份"
        } else {
            if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
            Warn "正在检查原厂备份是否属于当前客户端版本..."
            if (-not (Test-StockBackupMatchesHost)) {
                Die "无法安全还原 app.asar：剥离失败，且没有与当前客户端版本一致的原厂备份。已保持 app.asar 不变，请重新安装 Antigravity 客户端。"
            }
            try {
                Copy-Item -LiteralPath $BackupPath -Destination $tmpRestore -Force
                $vCopy = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $tmpRestore
                if ($vCopy.ExitCode -ne 0) {
                    throw "备份副本校验异常：$($vCopy.Stderr)"
                }
                if ((Get-Sha256Hex $tmpRestore) -ne (Get-Sha256Hex $BackupPath)) {
                    throw "备份副本哈希与原厂备份不一致"
                }
                Move-CleanAsarIntoPlace $tmpRestore
            } catch {
                if (Test-Path -LiteralPath $tmpRestore) { Remove-Item -LiteralPath $tmpRestore -Force -ErrorAction SilentlyContinue }
                Die "从原厂备份还原 app.asar 失败：$($_.Exception.Message)。请重新安装 Antigravity 客户端。"
            }
            Clear-StockBackup
            Ok "已从同版本原厂备份还原 app.asar 并清理备份"
        }
    } elseif ((Test-Path -LiteralPath $BackupPath) -or (Test-Path -LiteralPath $BackupMetaPath)) {
        Clear-StockBackup
        Warn "当前 app.asar 未检测到主题钩子（客户端可能已自动升级）。"
        Write-Host "    为避免把新版客户端回滚成旧版，已跳过还原，仅清理主题文件与过期备份。" -ForegroundColor Yellow
    } else {
        Ok "当前 app.asar 已是原厂纯净状态"
    }

    if (Test-Path -LiteralPath $LegacyBackupPath) {
        Remove-Item -LiteralPath $LegacyBackupPath -Force -ErrorAction SilentlyContinue
    }

    if (Test-Path -LiteralPath $LegacyAppThemeDir) {
        Remove-Item -LiteralPath $LegacyAppThemeDir -Recurse -Force
        Ok "已删除旧版应用包主题目录 $LegacyAppThemeDir"
    }
    foreach ($d in $ThemeDirs) {
        if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force; Ok "已删除 $d" }
    }
    if (-not $IsSandbox) {
        if (Remove-ScheduledTaskIfExists $AutoHealTaskName) {
            Ok "已停用并删除计划任务 ($AutoHealTaskName)"
        }
        if (Remove-ScheduledTaskIfExists $AutoHealPeriodicTask) {
            Ok "已停用并删除定时巡检任务 ($AutoHealPeriodicTask)"
        }
        if (Remove-ScheduledTaskIfExists $LegacyAutoHealTask) {
            Ok "已清理旧版计划任务 ($LegacyAutoHealTask)"
        }
    }
    # Delete the engine dir only after the tasks, so no task is left pointing at a missing script.
    if ($EngineOpsAllowed -and (Remove-EngineDir)) {
        Ok "已删除自动修复引擎目录 $EngineDir"
    }
    Write-Host "`n卸载完成。重启 Antigravity 即恢复原版外观。"
    exit 0
}

# ---------- 安装流程：1) 预检 app.asar ----------
$inspectRes = Invoke-AsarEngine -Runtime $Runtime -Action 'inspect' -TargetAsar $AsarPath
if ($inspectRes.ExitCode -ne 0) {
    Die "解析 app.asar 失败或未找到注入锚点（可运行 install.ps1 -Doctor 查看诊断信息）：$($inspectRes.Stderr)"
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
            Ok "检测到客户端版本已升级，已自动更新原生备份：$BackupPath"
        } else {
            if (-not (Test-Path -LiteralPath $BackupMetaPath -PathType Leaf)) {
                Write-StockBackupMetadata
            }
            Ok "原厂备份已存在且哈希一致 -> $BackupPath"
        }
    } else {
        Copy-StockBackupAtomically -SourcePath $AsarPath
        Ok "已备份原版 app.asar -> $BackupPath"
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
        Info "检测到 app.asar 已含钩子但原生备份缺失，正在通过逆向剥离引擎自愈重建备份..."
        $tmpStock = "$BackupPath.tmp.$PID"
        if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
        $healRes = Invoke-AsarEngine -Runtime $Runtime -Action 'strip' -TargetAsar $AsarPath -OutputAsar $tmpStock
        if ($healRes.ExitCode -eq 0) {
            $vClean = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-clean' -TargetAsar $tmpStock
            if ($vClean.ExitCode -ne 0) {
                if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
                Die "重建的原厂备份未通过纯净校验（原备份保持不变）：$($vClean.Stderr)"
            }
            try {
                Move-FileAtomically -SourceTmp $tmpStock -TargetPath $BackupPath
            } catch {
                if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
                Die "原子替换重建的原厂备份失败（原备份保持不变）：$($_.Exception.Message)"
            }
            Write-StockBackupMetadata
            Ok "已重建原厂纯净备份 -> $BackupPath"
        } else {
            if (Test-Path -LiteralPath $tmpStock) { Remove-Item -LiteralPath $tmpStock -Force -ErrorAction SilentlyContinue }
            Warn "重建原厂备份跳过（$($healRes.Stderr)），继续执行主题更新。"
        }
    } else {
        if (-not (Test-Path -LiteralPath $BackupMetaPath -PathType Leaf)) {
            Write-StockBackupMetadata
        }
        Ok "原厂纯净备份校验正常 -> $BackupPath"
    }
}

# ---------- 安装流程：3) 分发主题文件到用户目录并清理旧版应用包目录 ----------
foreach ($d in $ThemeDirs) {
    if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
    foreach ($f in $Payloads) {
        $srcFile = Resolve-PayloadFile $f
        if (-not $srcFile) {
            Die "缺少主题文件 $f —— 无法复制载荷。"
        }
        Copy-Item -LiteralPath $srcFile -Destination (Join-Path $d $f) -Force
    }
}
if (Test-Path -LiteralPath $LegacyAppThemeDir) {
    Remove-Item -LiteralPath $LegacyAppThemeDir -Recurse -Force
    Ok "已清理旧版应用包主题目录：$LegacyAppThemeDir"
}
Ok ("主题文件已安装到用户数据目录：{0}" -f ($ThemeDirs -join ', '))

# ---------- 安装流程：4) 注入跨平台 Hook ----------
$TmpPath = "$AsarPath.tmp.$PID"
if (Test-Path -LiteralPath $TmpPath) { Remove-Item -LiteralPath $TmpPath -Force }

$asarTouched = $false
try {
    $injectRes = Invoke-AsarEngine -Runtime $Runtime -Action 'inject' -TargetAsar $AsarPath -OutputAsar $TmpPath
    if ($injectRes.ExitCode -ne 0) {
        throw "注入构建失败：$($injectRes.Stderr)"
    }
    $verifyTmp = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-patched' -TargetAsar $TmpPath
    if ($verifyTmp.ExitCode -ne 0) {
        throw "临时文件完整性校验失败：$($verifyTmp.Stderr)"
    }
    Move-FileAtomically -SourceTmp $TmpPath -TargetPath $AsarPath
    $asarTouched = $true
    $deltaBytes = $injectRes.Stdout -replace '^INJECT_OK:', ''
    Ok "app.asar 补丁完成（净增 $deltaBytes 字节，钩子版本 $HookVersion）"
} catch {
    if ($asarTouched) {
        if (Test-Path -LiteralPath $BackupPath -PathType Leaf) {
            try {
                Restore-AsarFromBackup
                Warn "已从 app.asar.stock 自动回滚 app.asar。"
            } catch {
                Write-Host "[X] 自动回滚失败：$($_.Exception.Message)。请手动执行: Copy-Item -LiteralPath `"$BackupPath`" -Destination `"$AsarPath`" -Force" -ForegroundColor Red
            }
        } else {
            Write-Host "[X] 未找到 app.asar.stock 备份，无法自动回滚，请手动恢复 app.asar 或重新安装 Antigravity。" -ForegroundColor Red
        }
    } else {
        Info "原 app.asar 未被改动，无需回滚。"
    }
    $rollbackNote = if ($asarTouched) { '' } else { '（原 app.asar 未被改动，无需回滚）' }
    Die "写入或校验 app.asar 失败${rollbackNote}：$($_.Exception.Message)"
} finally {
    if (Test-Path -LiteralPath $TmpPath) {
        Remove-Item -LiteralPath $TmpPath -Force -ErrorAction SilentlyContinue
    }
}

# ---------- 安装流程：5) 最终线上只读自检 ----------
$finalVerify = Invoke-AsarEngine -Runtime $Runtime -Action 'verify-patched' -TargetAsar $AsarPath
if ($finalVerify.ExitCode -ne 0) {
    if (Test-Path -LiteralPath $BackupPath -PathType Leaf) {
        try {
            Restore-AsarFromBackup
            Warn "已从 app.asar.stock 自动回滚 app.asar。"
            Die "自检失败（已回滚到原厂备份）：$($finalVerify.Stderr)"
        } catch {
            Write-Host "[X] 自动回滚失败：$($_.Exception.Message)。请手动执行: Copy-Item -LiteralPath `"$BackupPath`" -Destination `"$AsarPath`" -Force" -ForegroundColor Red
            Die "自检失败且自动回滚失败：$($finalVerify.Stderr)"
        }
    }
    Die "自检失败（未找到 app.asar.stock 备份，请手动恢复或重新安装 Antigravity）：$($finalVerify.Stderr)"
}
Ok "自检通过：钩子已注入且整包与分块 integrity 一致"

# ---------- Install step 6: refresh the engine dir and repoint auto-heal tasks at it ----------
# Auto-heal itself never syncs: it may run from an old extracted folder and would downgrade the engine.
if (-not $AutoHealMode) {
    Update-EngineAndTasks
}
Write-AutoHealLog -Result 'HEALED'

Write-Host ""
Write-Host "================ 安装完成 ================" -ForegroundColor Cyan
Write-Host " 启动 Antigravity，点击右上角主题按钮即可切换 14 款极光主题（7 大色系 × Dark/Light）与原版外观。"
Write-Host " 自愈守护：powershell -ExecutionPolicy Bypass -File install.ps1 -EnableAutoHeal"
Write-Host " 卸载：powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall"
Write-Host " 诊断：powershell -ExecutionPolicy Bypass -File install.ps1 -Doctor"
Write-Host "=========================================="
